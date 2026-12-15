use crate::{repository, settings::SettingsStore, tail};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    thread,
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeActivity {
    root: PathBuf,
    git: Option<GitState>,
    logs_changed_at: Option<u64>,
    created_at: Option<u64>,
}

#[derive(Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitState {
    staged: u32,
    unstaged: u32,
    untracked: u32,
    conflicted: u32,
    unpushed: u32,
    has_remote: bool,
}

struct Status {
    state: GitState,
    has_upstream: bool,
    has_commits: bool,
}

pub fn collect(
    common_dir: &Path,
    settings: &SettingsStore,
) -> Result<Vec<WorktreeActivity>, String> {
    let roots = repository::list(common_dir)?
        .into_iter()
        .filter(repository::WorktreeEntry::available)
        .map(|entry| entry.root().to_owned())
        .collect::<Vec<_>>();
    let log_directories = settings.log_directories(common_dir, &roots)?;
    let has_remotes = has_remotes(common_dir);

    Ok(thread::scope(|scope| {
        let readers = roots
            .into_iter()
            .zip(log_directories)
            .map(|(root, log_directory)| {
                scope.spawn(move || WorktreeActivity {
                    git: git_state(&root, has_remotes).ok(),
                    logs_changed_at: logs_changed_at(&log_directory),
                    created_at: created_at(&root),
                    root,
                })
            })
            .collect::<Vec<_>>();
        readers
            .into_iter()
            .filter_map(|reader| reader.join().ok())
            .collect()
    }))
}

fn has_remotes(common_dir: &Path) -> bool {
    repository::git(
        common_dir,
        &[
            "--git-dir".as_ref(),
            common_dir.as_os_str(),
            "for-each-ref".as_ref(),
            "--count=1".as_ref(),
            "refs/remotes".as_ref(),
        ],
    )
    .is_ok_and(|output| !output.is_empty())
}

fn git_state(root: &Path, has_remotes: bool) -> Result<GitState, String> {
    // Optional locks would make a background refresh compete with the user's own Git commands.
    // Only the record kinds are read, so a file name that isn't valid UTF-8 must not fail the read.
    let output = repository::git_lossy(
        root,
        &[
            "--no-optional-locks".as_ref(),
            "status".as_ref(),
            "--porcelain=v2".as_ref(),
            "--branch".as_ref(),
            "--untracked-files=normal".as_ref(),
            "-z".as_ref(),
        ],
    )?;
    let Status {
        mut state,
        has_upstream,
        has_commits,
    } = parse_status(&output);
    state.has_remote = has_remotes || has_upstream;

    if !has_upstream && has_commits && has_remotes {
        let count = repository::git(
            root,
            &[
                "rev-list".as_ref(),
                "--count".as_ref(),
                "HEAD".as_ref(),
                "--not".as_ref(),
                "--remotes".as_ref(),
            ],
        )?;
        state.unpushed = count.trim().parse().unwrap_or_default();
    }
    Ok(state)
}

fn parse_status(output: &str) -> Status {
    let mut status = Status {
        state: GitState::default(),
        has_upstream: false,
        has_commits: true,
    };
    let mut fields = output.split_terminator('\0');
    while let Some(field) = fields.next() {
        let (kind, rest) = field.split_once(' ').unwrap_or((field, ""));
        match kind {
            "#" => {
                let (key, value) = rest.split_once(' ').unwrap_or((rest, ""));
                match key {
                    "branch.oid" => status.has_commits = value != "(initial)",
                    "branch.ab" => {
                        status.has_upstream = true;
                        status.state.unpushed = value
                            .split(' ')
                            .find_map(|count| count.strip_prefix('+'))
                            .and_then(|count| count.parse().ok())
                            .unwrap_or_default();
                    }
                    _ => {}
                }
            }
            "1" | "2" => {
                let mut changes = rest.chars();
                if changes.next().is_some_and(|change| change != '.') {
                    status.state.staged += 1;
                }
                if changes.next().is_some_and(|change| change != '.') {
                    status.state.unstaged += 1;
                }
                if kind == "2" {
                    fields.next();
                }
            }
            "u" => status.state.conflicted += 1,
            "?" => status.state.untracked += 1,
            _ => {}
        }
    }
    status
}

fn created_at(root: &Path) -> Option<u64> {
    // Only a linked worktree has a `.git` file. In the main checkout it's a folder that dates from the clone.
    let metadata = fs::metadata(root.join(".git")).ok()?;
    if !metadata.is_file() {
        return None;
    }
    unix_millis(metadata.created().ok()?)
}

fn logs_changed_at(directory: &Path) -> Option<u64> {
    let changed_at = tail::log_paths(directory)
        .ok()?
        .paths
        .iter()
        .filter_map(|path| {
            fs::metadata(path)
                .and_then(|metadata| metadata.modified())
                .ok()
        })
        .max()?;
    unix_millis(changed_at)
}

fn unix_millis(time: SystemTime) -> Option<u64> {
    let elapsed = time.duration_since(UNIX_EPOCH).ok()?;
    u64::try_from(elapsed.as_millis()).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsStr;
    use tempfile::tempdir;

    fn run(folder: &Path, args: &[&str]) {
        let args = args.iter().map(OsStr::new).collect::<Vec<_>>();
        repository::git(folder, &args).unwrap();
    }

    fn commit(folder: &Path, message: &str) {
        run(
            folder,
            &[
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=fixture@example.invalid",
                "-c",
                "core.hooksPath=/dev/null",
                "commit",
                "--no-gpg-sign",
                "--allow-empty",
                "-m",
                message,
            ],
        );
    }

    #[test]
    fn counts_changes_by_kind() {
        let status = parse_status(concat!(
            "# branch.oid 0123456789abcdef0123456789abcdef01234567\0",
            "# branch.head feat/sidebar\0",
            "# branch.upstream origin/feat/sidebar\0",
            "# branch.ab +2 -5\0",
            "1 M. N... 100644 100644 100644 aaa bbb staged.rs\0",
            "1 .M N... 100644 100644 100644 aaa aaa changed.rs\0",
            "1 MM N... 100644 100644 100644 aaa bbb both.rs\0",
            "2 R. N... 100644 100644 100644 aaa aaa R100 new name.rs\0old name.rs\0",
            "u UU N... 100644 100644 100644 100644 aaa bbb ccc conflict.rs\0",
            "? new.rs\0",
            "? 1 M. looks like a change.rs\0",
        ));
        assert!(status.has_upstream);
        assert!(status.has_commits);
        assert_eq!(
            status.state,
            GitState {
                staged: 3,
                unstaged: 2,
                untracked: 2,
                conflicted: 1,
                unpushed: 2,
                has_remote: false,
            }
        );
    }

    #[test]
    fn notices_a_repository_without_commits() {
        let status = parse_status("# branch.oid (initial)\0# branch.head main\0");
        assert!(!status.has_commits);
        assert!(!status.has_upstream);
    }

    #[test]
    fn reads_the_state_of_a_checkout() {
        let fixture = tempdir().unwrap();
        let root = fixture.path();
        run(root, &["init", "-b", "main"]);
        fs::write(root.join("tracked.txt"), "one").unwrap();
        run(root, &["add", "tracked.txt"]);
        commit(root, "first");
        assert_eq!(git_state(root, false).unwrap(), GitState::default());

        run(root, &["update-ref", "refs/remotes/origin/main", "HEAD"]);
        commit(root, "second");
        commit(root, "third");
        fs::write(root.join("tracked.txt"), "two").unwrap();
        fs::write(root.join("staged.txt"), "new").unwrap();
        run(root, &["add", "staged.txt"]);
        fs::write(root.join("untracked.txt"), "new").unwrap();

        let common_dir = repository::common_dir(root).unwrap();
        assert!(has_remotes(&common_dir));
        assert_eq!(
            git_state(root, true).unwrap(),
            GitState {
                staged: 1,
                unstaged: 1,
                untracked: 1,
                conflicted: 0,
                unpushed: 2,
                has_remote: true,
            }
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn counts_files_whose_names_are_not_utf8() {
        use std::os::unix::ffi::OsStrExt;

        let fixture = tempdir().unwrap();
        let root = fixture.path();
        run(root, &["init", "-b", "main"]);
        fs::write(root.join(OsStr::from_bytes(b"latin1-\xe9.txt")), "new").unwrap();

        let state = git_state(root, false).unwrap();
        assert_eq!(state.untracked, 1);
    }

    #[test]
    fn dates_linked_worktrees_but_not_the_main_checkout() {
        let fixture = tempdir().unwrap();
        let root = fixture.path().join("main");
        let linked = fixture.path().join("linked");
        fs::create_dir(&root).unwrap();
        run(&root, &["init", "-b", "main"]);
        commit(&root, "first");
        run(
            &root,
            &["worktree", "add", "--detach", linked.to_str().unwrap()],
        );

        assert_eq!(created_at(&root), None);
        let metadata = fs::metadata(linked.join(".git")).unwrap();
        let created = metadata.created().ok().and_then(unix_millis);
        #[cfg(target_os = "macos")]
        assert!(created.is_some());
        assert_eq!(created_at(&linked), created);
    }

    #[test]
    fn finds_when_logs_last_changed() {
        let fixture = tempfile::tempdir_in(std::env::temp_dir().canonicalize().unwrap()).unwrap();
        let logs = fixture.path().join("logs");
        assert_eq!(logs_changed_at(&logs), None);

        fs::create_dir(&logs).unwrap();
        fs::write(logs.join("notes.txt"), "not a log").unwrap();
        assert_eq!(logs_changed_at(&logs), None);

        fs::write(logs.join("api.log"), "INFO started\n").unwrap();
        let modified = fs::metadata(logs.join("api.log"))
            .unwrap()
            .modified()
            .unwrap()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis();
        assert_eq!(logs_changed_at(&logs), Some(modified as u64));
    }
}
