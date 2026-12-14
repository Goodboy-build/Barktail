use serde::Serialize;
use std::{
    ffi::OsStr,
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
    thread,
    time::{Duration, Instant},
};

/// Longer than any healthy Git call here, short enough that a hung one doesn't pile up.
const GIT_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Repository {
    pub common_dir: PathBuf,
    pub name: String,
    pub worktrees: Vec<WorktreeEntry>,
    pub initial_root: Option<PathBuf>,
    pub unavailable: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeEntry {
    root: PathBuf,
    head: Option<String>,
    branch: Option<String>,
    detached: bool,
    bare: bool,
    locked: bool,
    missing: bool,
    prunable: bool,
}

impl WorktreeEntry {
    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn available(&self) -> bool {
        !self.bare && !self.missing && !self.prunable
    }
}

pub fn git(folder: &Path, args: &[&OsStr]) -> Result<String, String> {
    String::from_utf8(run_git(folder, args)?)
        .map_err(|_| "Git returned a path or branch with invalid UTF-8.".into())
}

/// Runs Git like `git`, but replaces invalid UTF-8 instead of failing, for output whose paths are only counted.
pub fn git_lossy(folder: &Path, args: &[&OsStr]) -> Result<String, String> {
    Ok(String::from_utf8_lossy(&run_git(folder, args)?).into_owned())
}

fn run_git(folder: &Path, args: &[&OsStr]) -> Result<Vec<u8>, String> {
    let mut command = Command::new("git");
    command.current_dir(folder).args(args);
    let output = run_with_timeout(command, GIT_TIMEOUT)
        .map_err(|error| format!("Could not run Git in {}: {error}", folder.display()))?;

    if !output.status.success() {
        return Err(format!(
            "Git could not open this repository. {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(output.stdout)
}

/// Runs a command and kills it once it outlives the timeout, so a hung Git can't keep a thread and
/// a process alive on every sidebar refresh.
fn run_with_timeout(mut command: Command, timeout: Duration) -> io::Result<Output> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    // Drain both pipes while waiting, so a large output can't fill a pipe and stall the child.
    let stdout = read_in_background(child.stdout.take());
    let stderr = read_in_background(child.stderr.take());

    let deadline = Instant::now() + timeout;
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                format!("it took longer than {} seconds", timeout.as_secs()),
            ));
        }
        thread::sleep(Duration::from_millis(20));
    };

    Ok(Output {
        status,
        stdout: stdout.join().unwrap_or_default(),
        stderr: stderr.join().unwrap_or_default(),
    })
}

fn read_in_background(pipe: Option<impl Read + Send + 'static>) -> thread::JoinHandle<Vec<u8>> {
    thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(mut pipe) = pipe {
            let _ = pipe.read_to_end(&mut bytes);
        }
        bytes
    })
}

pub fn open(folder: &Path) -> Result<Repository, String> {
    let folder =
        fs::canonicalize(folder).map_err(|error| format!("Could not open folder: {error}"))?;
    let common_dir = common_dir(&folder)?;
    let worktrees = list(&common_dir)?;
    let initial_root = worktrees
        .iter()
        .filter(|entry| entry.available() && folder.starts_with(&entry.root))
        .max_by_key(|entry| entry.root.components().count())
        .or_else(|| worktrees.iter().find(|entry| entry.available()))
        .map(|entry| entry.root.clone());
    let name = worktrees
        .first()
        .and_then(|entry| entry.root.file_name())
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| common_dir.display().to_string());

    Ok(Repository {
        common_dir,
        name,
        worktrees,
        initial_root,
        unavailable: None,
    })
}

pub fn restore(common_dir: PathBuf, name: String) -> Repository {
    let (worktrees, unavailable) = match list(&common_dir) {
        Ok(worktrees) => (worktrees, None),
        Err(error) => (Vec::new(), Some(error)),
    };
    let initial_root = worktrees
        .iter()
        .find(|entry| entry.available())
        .map(|entry| entry.root.clone());
    Repository {
        common_dir,
        name,
        worktrees,
        initial_root,
        unavailable,
    }
}

pub fn common_dir(folder: &Path) -> Result<PathBuf, String> {
    let output = git(
        folder,
        &[
            "rev-parse".as_ref(),
            "--path-format=absolute".as_ref(),
            "--git-common-dir".as_ref(),
        ],
    )?;
    fs::canonicalize(output.strip_suffix('\n').unwrap_or(&output))
        .map_err(|error| format!("Could not open Git's common directory: {error}"))
}

pub fn list(common_dir: &Path) -> Result<Vec<WorktreeEntry>, String> {
    let result = git(
        common_dir,
        &[
            "--git-dir".as_ref(),
            common_dir.as_os_str(),
            "worktree".as_ref(),
            "list".as_ref(),
            "--porcelain".as_ref(),
            "-z".as_ref(),
        ],
    )?;
    Ok(parse(&result))
}

fn parse(output: &str) -> Vec<WorktreeEntry> {
    output
        .split("\0\0")
        .filter_map(|record| {
            let mut fields = record.split_terminator('\0');
            let root = PathBuf::from(fields.next()?.strip_prefix("worktree ")?);
            let mut entry = WorktreeEntry {
                missing: !root.is_dir(),
                root,
                head: None,
                branch: None,
                detached: false,
                bare: false,
                locked: false,
                prunable: false,
            };
            for field in fields {
                let (key, value) = field.split_once(' ').unwrap_or((field, ""));
                match key {
                    "HEAD" => entry.head = Some(value.into()),
                    "branch" => {
                        entry.branch =
                            Some(value.strip_prefix("refs/heads/").unwrap_or(value).into())
                    }
                    "detached" => entry.detached = true,
                    "bare" => entry.bare = true,
                    "locked" => entry.locked = true,
                    "prunable" => entry.prunable = true,
                    _ => {}
                }
            }
            Some(entry)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn run(folder: &Path, args: &[&str]) {
        let args = args.iter().map(OsStr::new).collect::<Vec<_>>();
        git(folder, &args).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn kills_a_command_that_outlives_its_timeout() {
        let mut command = Command::new("sleep");
        command.arg("5");
        let started = Instant::now();
        let error = run_with_timeout(command, Duration::from_millis(200)).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::TimedOut);
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[cfg(unix)]
    #[test]
    fn reads_output_larger_than_a_pipe_buffer() {
        let mut command = Command::new("head");
        command.args(["-c", "300000", "/dev/zero"]);
        let output = run_with_timeout(command, Duration::from_secs(10)).unwrap();
        assert!(output.status.success());
        assert_eq!(output.stdout.len(), 300_000);
    }

    #[test]
    fn discovers_the_same_repository_from_a_linked_checkout() {
        let fixture = tempdir().unwrap();
        let main = fixture.path().join("main");
        let linked = fixture.path().join("linked checkout");
        fs::create_dir(&main).unwrap();
        run(&main, &["init", "-b", "main"]);
        run(
            &main,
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
                "fixture",
            ],
        );
        run(
            &main,
            &[
                "worktree",
                "add",
                "--detach",
                linked.to_str().unwrap(),
                "HEAD",
            ],
        );
        run(
            &main,
            &[
                "worktree",
                "lock",
                "--reason",
                "offline\nlater",
                linked.to_str().unwrap(),
            ],
        );

        let from_main = open(&main).unwrap();
        let from_linked = open(&linked).unwrap();
        assert_eq!(from_main.common_dir, from_linked.common_dir);
        assert_eq!(from_main.worktrees.len(), 2);
        assert_eq!(
            from_linked.initial_root,
            Some(linked.canonicalize().unwrap())
        );
        assert_eq!(from_linked.worktrees[0].branch.as_deref(), Some("main"));
        assert!(from_linked.worktrees[1].detached);
        assert_eq!(from_linked.worktrees[1].head, from_linked.worktrees[0].head);
        assert_eq!(
            from_linked.worktrees[1].head.as_ref().map(String::len),
            Some(40)
        );
        assert!(from_linked.worktrees[1].locked);

        fs::rename(&linked, fixture.path().join("offline")).unwrap();
        assert!(list(&from_linked.common_dir).unwrap()[1].missing);
    }

    #[test]
    fn parses_newlines_in_paths_and_prune_reasons() {
        let entries = parse(
            "worktree /one\n two\0detached\0prunable first\nsecond\0\0worktree /three\0bare\0\0",
        );
        assert_eq!(entries[0].root, Path::new("/one\n two"));
        assert!(entries[0].prunable);
        assert_eq!(entries[0].head, None);
        assert!(entries[1].bare);
    }
}
