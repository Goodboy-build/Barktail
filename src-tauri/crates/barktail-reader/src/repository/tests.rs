use super::*;
use tempfile::tempdir;

fn run(folder: &Path, args: &[&str]) {
    let args = args.iter().map(OsStr::new).collect::<Vec<_>>();
    git(folder, &args).unwrap();
}

#[test]
fn git_failures_include_the_folder_status_and_diagnostic() {
    let fixture = tempdir().unwrap();
    let option = "--barktail-invalid-fixture-option";
    let error = git(fixture.path(), &[option.as_ref()]).unwrap_err();
    assert!(error.contains(fixture.path().to_str().unwrap()));
    assert!(error.contains("exit status: 129"));
    assert!(error.contains(option));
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
    let head = git(&main, &["rev-parse".as_ref(), "HEAD".as_ref()]).unwrap();
    for worktree in &from_linked.worktrees {
        assert_eq!(worktree.head.as_deref(), Some(head.trim()));
    }
    assert!(from_linked.worktrees[1].locked);

    fs::rename(&linked, fixture.path().join("offline")).unwrap();
    let listing = list(&from_linked.common_dir).unwrap();
    assert!(listing.worktrees[1].missing);
    assert!(listing.ssh_user.is_none());
}

#[test]
fn parses_newlines_in_paths_and_prune_reasons() {
    let entries = parse_worktrees(
        "worktree /one\n two\0detached\0prunable first\nsecond\0\0worktree /three\0bare\0\0",
        |_| true,
    );
    assert_eq!(entries[0].root, Path::new("/one\n two"));
    assert!(entries[0].prunable);
    assert_eq!(entries[0].head, None);
    assert!(entries[1].bare);
}
