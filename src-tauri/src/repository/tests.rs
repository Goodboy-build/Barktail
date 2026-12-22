use super::*;
use barktail_reader::repository::{common_dir, git};
use std::path::PathBuf;
use tempfile::tempdir;

#[test]
fn restores_a_remote_project_without_attempting_to_connect() {
    let path = PathBuf::from("ssh://offline.invalid/src/demo/.git");
    let project = restore(SavedProject {
        common_dir: path.clone(),
        name: "demo".into(),
        ssh_user: Some("dev".into()),
        cached_worktrees: Vec::new(),
    });
    assert_eq!(project.common_dir, path);
    assert_eq!(project.name, "demo");
    assert_eq!(project.ssh_user.as_deref(), Some("dev"));
    assert!(project.unavailable.is_none());
    assert!(project.worktrees.is_empty());
    assert!(project.initial_root.is_none());
}

#[test]
fn restores_in_saved_order_even_when_one_repository_is_unavailable() {
    let dir = tempdir().unwrap();
    git(
        dir.path(),
        &["init".as_ref(), "-b".as_ref(), "main".as_ref()],
    )
    .unwrap();
    let available = common_dir(dir.path()).unwrap();
    let missing = dir.path().join("offline");
    let repositories = parallel_map(vec![missing, available], |common_dir| {
        restore(SavedProject {
            common_dir,
            name: "example".into(),
            ssh_user: None,
            cached_worktrees: Vec::new(),
        })
    });
    assert!(repositories[0].unavailable.is_some());
    assert!(repositories[0].worktrees.is_empty());
    assert!(repositories[1].unavailable.is_none());
    assert_eq!(
        repositories[1].initial_root,
        Some(dir.path().canonicalize().unwrap())
    );
}
