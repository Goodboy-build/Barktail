use crate::remote;
pub(crate) use barktail_reader::repository::{
    open, parallel_map, resolve, Repository, WorktreeList,
};
use std::path::{Path, PathBuf};

pub fn list(common_dir: &Path) -> Result<WorktreeList, String> {
    match remote::split(common_dir)? {
        Some((host, path)) => remote::git::list(host, path),
        None => barktail_reader::repository::list(common_dir),
    }
}

pub fn restore(common_dir: PathBuf, name: String) -> Repository {
    // The UI lists saved SSH projects independently once local panes are usable.
    // An unreachable host must not occupy a Git worker or hold up load_workspace.
    let restored = match remote::split(&common_dir) {
        Ok(Some(_)) => Ok(WorktreeList::default()),
        Ok(None) => barktail_reader::repository::list(&common_dir),
        Err(error) => Err(error),
    };
    let (listing, unavailable) = match restored {
        Ok(listing) => (listing, None),
        Err(error) => (WorktreeList::default(), Some(error)),
    };
    let initial_root = listing
        .worktrees
        .iter()
        .find(|entry| entry.available())
        .map(|entry| entry.root.clone());
    Repository {
        common_dir,
        name,
        worktrees: listing.worktrees,
        ssh_user: listing.ssh_user,
        initial_root,
        unavailable,
    }
}

#[cfg(test)]
mod tests;
