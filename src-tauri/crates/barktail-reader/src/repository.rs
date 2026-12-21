use crate::command::run_with_timeout;
use rayon::{prelude::*, ThreadPool, ThreadPoolBuilder};
use serde::{Deserialize, Serialize};
use std::{
    ffi::OsStr,
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::LazyLock,
    time::Duration,
};

const GIT_TIMEOUT: Duration = Duration::from_secs(30);

// Shared across projects, including nested worktree refreshes and startup.
static GIT_POOL: LazyLock<ThreadPool> = LazyLock::new(|| {
    ThreadPoolBuilder::new()
        .num_threads(4)
        .thread_name(|id| format!("barktail-git-{id}"))
        .build()
        .expect("could not start Git workers")
});

pub fn parallel_map<T: Send, U: Send>(items: Vec<T>, map: impl Fn(T) -> U + Sync + Send) -> Vec<U> {
    GIT_POOL.install(|| items.into_par_iter().map(map).collect())
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Repository {
    pub common_dir: PathBuf,
    pub name: String,
    pub worktrees: Vec<WorktreeEntry>,
    pub ssh_user: Option<String>,
    pub initial_root: Option<PathBuf>,
    pub unavailable: Option<String>,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeList {
    pub worktrees: Vec<WorktreeEntry>,
    pub ssh_user: Option<String>,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeEntry {
    pub root: PathBuf,
    head: Option<String>,
    branch: Option<String>,
    detached: bool,
    bare: bool,
    locked: bool,
    missing: bool,
    prunable: bool,
}

impl WorktreeEntry {
    pub fn available(&self) -> bool {
        !self.bare && !self.missing && !self.prunable
    }
}

pub fn git(folder: &Path, args: &[&OsStr]) -> Result<String, String> {
    String::from_utf8(run_git(folder, args)?)
        .map_err(|_| "Git returned a path or branch with invalid UTF-8.".into())
}

pub(crate) fn git_lossy(folder: &Path, args: &[&OsStr]) -> Result<String, String> {
    Ok(String::from_utf8_lossy(&run_git(folder, args)?).into_owned())
}

fn run_git(folder: &Path, args: &[&OsStr]) -> Result<Vec<u8>, String> {
    let mut command = Command::new("git");
    command.current_dir(folder).args(args);
    let output = GIT_POOL
        .install(|| run_with_timeout(command, GIT_TIMEOUT, usize::MAX))
        .map_err(|error| format!("Could not run Git in {}: {error}", folder.display()))?;

    if !output.status.success() {
        let mut message = format!("Git failed in {} ({}).", folder.display(), output.status);
        let diagnostic = String::from_utf8_lossy(&output.stderr);
        let diagnostic = diagnostic.trim();
        if !diagnostic.is_empty() {
            message.push('\n');
            message.push_str(diagnostic);
        }
        return Err(message);
    }
    Ok(output.stdout)
}

pub fn open(folder: &Path) -> Result<Repository, String> {
    let folder =
        fs::canonicalize(folder).map_err(|error| format!("Could not open folder: {error}"))?;
    let common_dir = common_dir(&folder)?;
    let worktrees = list(&common_dir)?.worktrees;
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
        ssh_user: None,
        initial_root,
        unavailable: None,
    })
}

pub fn resolve(folder: &Path) -> Result<(PathBuf, PathBuf), String> {
    let root = git_path(folder, "--show-toplevel")?;
    Ok((common_dir(&root)?, root))
}

pub fn common_dir(folder: &Path) -> Result<PathBuf, String> {
    fs::canonicalize(git_path(folder, "--git-common-dir")?)
        .map_err(|error| format!("Could not open Git's common directory: {error}"))
}

fn git_path(folder: &Path, flag: &str) -> Result<PathBuf, String> {
    let output = git(
        folder,
        &[
            "rev-parse".as_ref(),
            "--path-format=absolute".as_ref(),
            flag.as_ref(),
        ],
    )?;
    Ok(PathBuf::from(output.strip_suffix('\n').unwrap_or(&output)))
}

pub fn list(common_dir: &Path) -> Result<WorktreeList, String> {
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
    Ok(WorktreeList {
        worktrees: parse_worktrees(&result, |root| !root.is_dir()),
        ssh_user: None,
    })
}

fn parse_worktrees(output: &str, is_missing: impl Fn(&Path) -> bool) -> Vec<WorktreeEntry> {
    output
        .split("\0\0")
        .filter_map(|record| {
            let mut fields = record.split_terminator('\0');
            let root = PathBuf::from(fields.next()?.strip_prefix("worktree ")?);
            let mut entry = WorktreeEntry {
                missing: is_missing(&root),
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
mod tests;
