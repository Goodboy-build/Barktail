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

#[test]
fn counts_unpushed_commits_with_a_non_utf8_remote_ref() {
    let fixture = tempdir().unwrap();
    let root = fixture.path();
    run(
        root,
        &["-c", "init.defaultRefFormat=files", "init", "-b", "main"],
    );
    commit(root, "first");
    let first_commit = repository::git(root, &["rev-parse".as_ref(), "HEAD".as_ref()]).unwrap();
    let common_dir = repository::common_dir(root).unwrap();
    // A packed ref does not require the filesystem to accept a non-UTF-8 filename.
    let mut packed_ref = first_commit.trim().as_bytes().to_vec();
    packed_ref.extend_from_slice(b" refs/remotes/origin/latin1-\xe9\n");
    fs::write(common_dir.join("packed-refs"), packed_ref).unwrap();
    commit(root, "second");

    let activity = collect(&common_dir, |roots| {
        Ok(roots.iter().map(|root| root.join("logs")).collect())
    })
    .unwrap();
    assert_eq!(
        activity[0].git,
        Some(GitState {
            has_remote: true,
            unpushed: 1,
            ..GitState::default()
        })
    );
}

#[cfg(unix)]
#[test]
fn counts_files_whose_names_are_not_utf8() {
    use std::os::unix::ffi::OsStrExt;

    let fixture = tempdir().unwrap();
    let root = fixture.path();
    run(root, &["init", "-b", "main"]);
    // macOS can reject these bytes on disk. Git can still track such a path
    // in the index and report its raw name in NUL-delimited status output.
    let blob = repository::git(
        root,
        &["hash-object".as_ref(), "-w".as_ref(), "--stdin".as_ref()],
    )
    .unwrap();
    repository::git(
        root,
        &[
            "update-index".as_ref(),
            "--add".as_ref(),
            "--cacheinfo".as_ref(),
            "100644".as_ref(),
            blob.trim().as_ref(),
            OsStr::from_bytes(b"latin1-\xe9.txt"),
        ],
    )
    .unwrap();

    let state = git_state(root, false).unwrap();
    assert_eq!(state.staged, 1);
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
