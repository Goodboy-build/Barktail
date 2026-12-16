use super::{qualify, ssh};
use crate::settings::SettingsStore;
pub(crate) use barktail_reader::protocol::RemoteDirectory;
use barktail_reader::{
    activity::WorktreeActivity,
    protocol::{Request, ResolvedWorktree},
    repository::{Repository, WorktreeEntry, WorktreeList},
};
use std::path::{Path, PathBuf};

pub fn browse(host: &str, folder: &Path) -> Result<RemoteDirectory, String> {
    ssh::request(
        host,
        &Request::Browse {
            folder: folder.to_owned(),
        },
    )
}

pub fn open(host: &str, folder: &Path) -> Result<Repository, String> {
    let project = ssh::request(
        host,
        &Request::Open {
            folder: folder.to_owned(),
        },
    )?;
    qualify_project(host, project)
}

pub fn list(host: &str, common_dir: &Path) -> Result<WorktreeList, String> {
    let mut listing: WorktreeList = ssh::request(
        host,
        &Request::List {
            common_dir: common_dir.to_owned(),
        },
    )?;
    qualify_worktrees(host, &mut listing.worktrees)?;
    Ok(listing)
}

pub fn resolve(host: &str, folder: &Path) -> Result<(PathBuf, PathBuf), String> {
    let response: ResolvedWorktree = ssh::request(
        host,
        &Request::Resolve {
            folder: folder.to_owned(),
        },
    )?;
    Ok((
        qualify(host, &response.common_dir)?,
        qualify(host, &response.root)?,
    ))
}

pub fn collect(
    host: &str,
    common_dir: &Path,
    settings: &SettingsStore,
) -> Result<Vec<WorktreeActivity>, String> {
    let (default_directory, overrides) =
        settings.remote_directories(&qualify(host, common_dir)?)?;
    let activity = ssh::request(
        host,
        &Request::Activity {
            common_dir: common_dir.to_owned(),
            default_directory,
            overrides,
        },
    )?;
    qualify_activity(host, activity)
}

fn qualify_project(host: &str, mut project: Repository) -> Result<Repository, String> {
    project.common_dir = qualify(host, &project.common_dir)?;
    project.initial_root = project
        .initial_root
        .map(|root| qualify(host, &root))
        .transpose()?;
    qualify_worktrees(host, &mut project.worktrees)?;
    Ok(project)
}

fn qualify_worktrees(host: &str, worktrees: &mut [WorktreeEntry]) -> Result<(), String> {
    for entry in worktrees {
        entry.root = qualify(host, &entry.root)?;
    }
    Ok(())
}

fn qualify_activity(
    host: &str,
    mut worktrees: Vec<WorktreeActivity>,
) -> Result<Vec<WorktreeActivity>, String> {
    for entry in &mut worktrees {
        entry.root = qualify(host, &entry.root)?;
    }
    Ok(worktrees)
}

#[cfg(test)]
mod tests;
