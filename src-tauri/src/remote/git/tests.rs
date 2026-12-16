use super::*;
use barktail_reader::repository;
use serde_json::{json, to_value};
use std::{
    collections::BTreeMap,
    ffi::OsStr,
    fs,
    time::{Duration, UNIX_EPOCH},
};
use tempfile::{tempdir, TempDir};

const HOST: &str = "dev@build-host";

fn run_git(folder: &Path, args: &[&str]) {
    let args = args.iter().map(OsStr::new).collect::<Vec<_>>();
    repository::git(folder, &args).unwrap();
}

fn commit(folder: &Path, message: &str) {
    run_git(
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

fn fixture() -> (TempDir, PathBuf, PathBuf) {
    let fixture = tempdir().unwrap();
    let base = fixture.path().canonicalize().unwrap();
    let main = base.join("main repo");
    let linked = base.join("dev's linked checkout #%?\n");
    fs::create_dir(&main).unwrap();
    run_git(&main, &["init", "-b", "main"]);
    fs::write(main.join("tracked.txt"), "one\n").unwrap();
    run_git(&main, &["add", "tracked.txt"]);
    commit(&main, "first");
    run_git(
        &main,
        &["worktree", "add", "--detach", linked.to_str().unwrap()],
    );
    (fixture, main, linked)
}

fn request<T: serde::de::DeserializeOwned>(input: &Request) -> T {
    ssh::local_request(input).unwrap()
}

#[test]
fn browses_canonical_folders_and_lists_direct_child_directories() {
    let fixture = tempdir().unwrap();
    let root = fixture.path().canonicalize().unwrap();
    fs::create_dir_all(root.join("z folder/nested")).unwrap();
    fs::create_dir(root.join(".hidden")).unwrap();
    fs::create_dir(root.join("alpha")).unwrap();
    fs::write(root.join("file.log"), "text").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(root.join("alpha"), root.join("alias")).unwrap();

    let folder = root.join("alpha/..");
    let listing: RemoteDirectory = request(&Request::Browse { folder });
    assert_eq!(Path::new(&listing.path), root);
    assert_eq!(listing.parent.as_deref().map(Path::new), root.parent());
    assert_eq!(listing.directories, [".hidden", "alpha", "z folder"]);

    let filesystem: RemoteDirectory = request(&Request::Browse { folder: "/".into() });
    assert_eq!(filesystem.path, "/");
    assert_eq!(filesystem.parent, None);
}

#[test]
fn expands_home_and_rejects_relative_folders() {
    let fixture = tempdir().unwrap();
    let root = fixture.path().canonicalize().unwrap();
    let child = root.join("child");
    fs::create_dir(&child).unwrap();
    for (folder, expected) in [("", &root), ("~", &root), ("~/child", &child)] {
        let listing: RemoteDirectory = ssh::local_request_with_env(
            &Request::Browse {
                folder: folder.into(),
            },
            &[("HOME", root.as_os_str())],
        )
        .unwrap();
        assert_eq!(Path::new(&listing.path), expected);
    }

    let error = ssh::local_request::<RemoteDirectory>(&Request::Browse {
        folder: "relative/path".into(),
    })
    .unwrap_err();
    assert!(error.contains("Enter an absolute folder path"));
}

#[test]
fn returns_the_ssh_login_without_rewriting_the_project_identity() {
    let (_fixture, main, _) = fixture();
    let common_dir = main.join(".git");
    let opened: Repository = ssh::local_request_with_env(
        &Request::Open { folder: main },
        &[
            ("USER", OsStr::new("dev")),
            ("LOGNAME", OsStr::new("fallback")),
        ],
    )
    .unwrap();
    let project = qualify_project("build-box", opened).unwrap();
    assert_eq!(project.ssh_user.as_deref(), Some("dev"));
    assert_eq!(
        project.common_dir,
        qualify("build-box", &common_dir).unwrap()
    );
    let listing: WorktreeList = ssh::local_request_with_env(
        &Request::List { common_dir },
        &[("USER", OsStr::new("")), ("LOGNAME", OsStr::new("dev"))],
    )
    .unwrap();
    assert_eq!(listing.ssh_user, project.ssh_user);
}

#[test]
fn discovers_the_same_project_from_a_linked_checkout_and_its_subfolder() {
    let (fixture, main, linked) = fixture();
    let child = linked.join("nested folder");
    fs::create_dir(&child).unwrap();
    run_git(
        &main,
        &[
            "worktree",
            "lock",
            "--reason",
            "offline\nlater",
            linked.to_str().unwrap(),
        ],
    );
    let main_response: Repository = request(&Request::Open {
        folder: main.clone(),
    });
    let linked_response: Repository = request(&Request::Open {
        folder: child.clone(),
    });
    let resolved: ResolvedWorktree = request(&Request::Resolve { folder: child });
    let common_dir = main.join(".git");
    assert_eq!(resolved.common_dir, common_dir);
    assert_eq!(resolved.root, linked);
    assert_eq!(main_response.common_dir, common_dir);
    assert_eq!(main_response.initial_root.as_deref(), Some(main.as_path()));
    assert_eq!(linked_response.common_dir, common_dir);

    let project = qualify_project(HOST, linked_response).unwrap();
    let qualified_main = qualify(HOST, &main).unwrap();
    let qualified_linked = qualify(HOST, &linked).unwrap();
    assert_eq!(project.common_dir, qualify(HOST, &common_dir).unwrap());
    assert_eq!(project.name, "main repo");
    assert_eq!(project.initial_root.as_ref(), Some(&qualified_linked));
    assert_eq!(project.worktrees.len(), 2);
    assert_eq!(project.worktrees[0].root, qualified_main);
    assert_eq!(project.worktrees[1].root, qualified_linked);
    let entry = to_value(&project.worktrees[1]).unwrap();
    assert_eq!(entry["locked"], true);
    assert_eq!(entry["detached"], true);
    assert_eq!(entry["prunable"], false);
    assert_eq!(entry["missing"], false);

    fs::rename(&linked, fixture.path().join("offline")).unwrap();
    let listing: WorktreeList = request(&Request::List { common_dir });
    let mut worktrees = listing.worktrees;
    qualify_worktrees(HOST, &mut worktrees).unwrap();
    assert_eq!(worktrees.len(), 2);
    assert!(worktrees[0].available());
    assert!(!worktrees[1].available());
    assert_eq!(worktrees[1].root, qualified_linked);
    let entry = to_value(&worktrees[1]).unwrap();
    assert_eq!(entry["locked"], true);
    assert_eq!(entry["missing"], true);
}

fn write_log(path: &Path, seconds: u64) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    let log = fs::File::create(path).unwrap();
    log.set_modified(UNIX_EPOCH + Duration::from_secs(seconds))
        .unwrap();
}

#[test]
fn reports_git_activity_and_uses_each_worktree_log_setting() {
    let (fixture, main, linked) = fixture();
    let common_dir = main.join(".git");
    fs::write(common_dir.join("info/exclude"), "/runtime-logs/\n").unwrap();
    run_git(&main, &["update-ref", "refs/remotes/origin/main", "HEAD"]);
    commit(&main, "second");
    fs::write(main.join("tracked.txt"), "two\n").unwrap();
    fs::write(main.join("staged.txt"), "new\n").unwrap();
    run_git(&main, &["add", "staged.txt"]);
    fs::write(main.join("untracked.txt"), "new\n").unwrap();

    let missing = fixture.path().join("offline");
    run_git(
        &main,
        &["worktree", "add", "--detach", missing.to_str().unwrap()],
    );
    fs::remove_dir_all(missing).unwrap();

    let override_directory = fixture.path().canonicalize().unwrap().join("central logs");
    write_log(&main.join("runtime-logs/nested/api.log"), 100);
    write_log(&linked.join("runtime-logs/ignored.log"), 300);
    write_log(&override_directory.join("worker.log"), 200);
    let response: Vec<WorktreeActivity> = request(&Request::Activity {
        common_dir,
        default_directory: "runtime-logs".into(),
        overrides: BTreeMap::from([(linked.clone(), override_directory)]),
    });
    let activity = qualify_activity(HOST, response).unwrap();
    assert_eq!(activity.len(), 2);
    assert_eq!(activity[0].root, qualify(HOST, &main).unwrap());
    assert_eq!(activity[1].root, qualify(HOST, &linked).unwrap());
    assert_eq!(activity[0].logs_changed_at, Some(100_000));
    assert_eq!(activity[1].logs_changed_at, Some(200_000));
    assert_eq!(activity[0].created_at, None);
    assert_eq!(
        to_value(&activity[0].git).unwrap(),
        json!({
            "staged": 1,
            "unstaged": 1,
            "untracked": 1,
            "conflicted": 0,
            "unpushed": 1,
            "hasRemote": true,
        })
    );
}
