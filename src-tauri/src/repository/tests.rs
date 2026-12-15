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
    let head = git(&main, &["rev-parse".as_ref(), "HEAD".as_ref()]).unwrap();
    for worktree in &from_linked.worktrees {
        assert_eq!(worktree.head.as_deref(), Some(head.trim()));
    }
    assert!(from_linked.worktrees[1].locked);

    fs::rename(&linked, fixture.path().join("offline")).unwrap();
    assert!(list(&from_linked.common_dir).unwrap()[1].missing);
}

#[test]
fn parses_newlines_in_paths_and_prune_reasons() {
    let entries =
        parse("worktree /one\n two\0detached\0prunable first\nsecond\0\0worktree /three\0bare\0\0");
    assert_eq!(entries[0].root, Path::new("/one\n two"));
    assert!(entries[0].prunable);
    assert_eq!(entries[0].head, None);
    assert!(entries[1].bare);
}

#[test]
fn restores_in_saved_order_even_when_one_repository_is_unavailable() {
    let dir = tempdir().unwrap();
    run(dir.path(), &["init", "-b", "main"]);
    let available = common_dir(dir.path()).unwrap();
    let missing = dir.path().join("offline");
    let repositories = parallel_map(vec![missing, available], |path| {
        restore(path, "example".into())
    });
    assert!(repositories[0].unavailable.is_some());
    assert!(repositories[0].worktrees.is_empty());
    assert!(repositories[1].unavailable.is_none());
    assert_eq!(
        repositories[1].initial_root,
        Some(dir.path().canonicalize().unwrap())
    );
}
