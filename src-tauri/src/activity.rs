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
mod tests;
