use crate::{remote, settings::SavedProject};
pub(crate) use barktail_reader::repository::{
    list, open, parallel_map, resolve, Repository, WorktreeList,
};

pub fn restore(project: SavedProject) -> Repository {
    let SavedProject {
        common_dir,
        name,
        ssh_user,
        cached_worktrees,
    } = project;
    // The UI lists saved SSH projects independently once local panes are usable.
    // An unreachable host must not occupy a Git worker or hold up load_workspace.
    let restored = match remote::split(&common_dir) {
        Ok(Some(_)) => {
            return Repository {
                common_dir,
                name,
                worktrees: cached_worktrees,
                ssh_user,
                initial_root: None,
                unavailable: None,
            };
        }
        Ok(None) => list(&common_dir),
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
