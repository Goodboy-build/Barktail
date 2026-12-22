use super::*;
use std::{
    fs::{self, OpenOptions},
    io::Write,
    os::unix::fs::symlink,
};

fn temp_log_directory() -> tempfile::TempDir {
    let parent = std::env::temp_dir().canonicalize().unwrap();
    tempfile::tempdir_in(parent).unwrap()
}

#[test]
fn disabled_logs_are_listed_without_opening_or_advancing_them() {
    let temp = temp_log_directory();
    let root = temp.path();
    let api = root.join("api.log");
    let worker = root.join("worker.log");
    fs::write(&api, "ready\npart").unwrap();
    fs::write(&worker, "unselected\n").unwrap();
    let mut tail = Tail::default();
    tail.set_files(Some(BTreeSet::from(["api.log".into()])));
    let (status, lines) = tail.poll(root);
    assert_eq!(
        status,
        Status::Watching {
            files: vec!["api.log".into(), "worker.log".into()],
            warning: None
        }
    );
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0].text, "ready");
    assert!(tail.files[&worker].current.is_none());

    tail.set_files(Some(BTreeSet::new()));
    OpenOptions::new()
        .append(true)
        .open(&api)
        .unwrap()
        .write_all(b"ial\n")
        .unwrap();
    fs::write(&worker, "noisy\n".repeat(100_000)).unwrap();
    fs::write(root.join("new.log"), "new\n").unwrap();
    let (status, lines) = tail.poll(root);
    assert!(matches!(status, Status::Watching { files, .. } if files.len() == 3));
    assert!(lines.is_empty());
    assert!(!tail.has_backlog());
    let paused = tail.files[&api].current.as_ref().unwrap();
    assert!(paused.handle.is_none());
    assert_eq!(paused.cursor.offset, 10);
    assert!(tail.files[&worker].current.is_none());

    tail.set_files(Some(BTreeSet::from(["api.log".into()])));
    let (_, lines) = tail.poll(root);
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0].text, "partial");
    assert_eq!(lines[0].live, Some(false));
    tail.set_files(None);
    let (_, lines) = tail.poll(root);
    assert_eq!(lines.len(), RECENT_LINES + 1);
    assert_eq!(lines[0].text, "new");
    assert!(tail.poll(root).1.is_empty());
}

#[test]
fn a_rewrite_while_paused_resumes_with_a_bounded_preview() {
    let temp = temp_log_directory();
    let root = temp.path();
    let path = root.join("api.log");
    fs::write(&path, "old\n".repeat(20_000)).unwrap();
    let mut tail = Tail::default();
    assert_eq!(tail.poll(root).1.len(), RECENT_LINES);
    tail.set_files(Some(BTreeSet::new()));
    fs::write(&path, "new\n".repeat(20_000)).unwrap();
    assert!(tail.poll(root).1.is_empty());
    tail.set_files(None);
    let (_, lines) = tail.poll(root);
    assert_eq!(lines.len(), RECENT_LINES);
    assert!(lines.iter().all(|line| line.text == "new"));
    assert!(!tail.has_backlog());
}

#[test]
fn waits_for_directory_and_reads_appends_without_replaying() {
    let workspace = temp_log_directory();
    let directory = workspace.path().join("tmp").join("logs");
    let mut tail = Tail::default();
    assert_eq!(tail.poll(&directory).0, Status::WaitingForDirectory);

    fs::create_dir_all(&directory).unwrap();
    fs::write(directory.join("api.log"), "api ready\n").unwrap();
    fs::write(directory.join("frontend.log"), "frontend ready\n").unwrap();
    fs::write(directory.join("api.log.1"), "old log\n").unwrap();
    fs::write(directory.join("quiet.log"), "").unwrap();
    let (status, lines) = tail.poll(&directory);
    assert_eq!(
        status,
        Status::Watching {
            files: vec!["api.log".into(), "frontend.log".into(), "quiet.log".into()],
            warning: None
        }
    );
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[0].source, "api.log");
    assert_eq!(lines[1].source, "frontend.log");
    assert!(tail.poll(&directory).1.is_empty());

    let mut api = OpenOptions::new()
        .append(true)
        .open(directory.join("api.log"))
        .unwrap();
    api.write_all(b"request \xf0\x9f").unwrap();
    assert!(tail.poll(&directory).1.is_empty());
    api.write_all(b"\x90\x95\r\n").unwrap();
    assert_eq!(tail.poll(&directory).1[0].text, "request 🐕");
}

#[test]
fn discovers_and_tails_nested_logs_with_matching_filenames() {
    let directory = temp_log_directory();
    let root = directory.path();
    fs::write(root.join("app.log"), "root ready\n").unwrap();
    let mut tail = Tail::default();
    let (root_status, lines) = tail.poll(root);
    assert_eq!(lines[0].source, "app.log");

    let relative_log = Path::new("services").join("api").join("app.log");
    let nested_log = root.join(&relative_log);
    fs::create_dir_all(nested_log.parent().unwrap()).unwrap();
    let service_log = Path::new("services").join("app.log");
    fs::write(root.join(&service_log), "services ready\n").unwrap();
    fs::write(&nested_log, "api ready\n").unwrap();
    fs::write(nested_log.with_extension("log.1"), "old log\n").unwrap();
    let archive = root.join("services").join("api").join("archive");
    fs::create_dir(&archive).unwrap();
    fs::write(archive.join("app.log"), "archive log\n").unwrap();
    let source = relative_log.to_str().unwrap();
    let service_source = service_log.to_str().unwrap();

    let (status, lines) = tail.poll(root);
    assert_eq!(
        status,
        Status::Watching {
            files: vec!["app.log".into(), source.into(), service_source.into()],
            warning: None,
        }
    );
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[0].source, source);
    assert_eq!(lines[0].text, "api ready");
    assert_eq!(lines[1].source, service_source);
    assert_eq!(lines[1].text, "services ready");

    OpenOptions::new()
        .append(true)
        .open(&nested_log)
        .unwrap()
        .write_all(b"request received\n")
        .unwrap();
    let (_, lines) = tail.poll(root);
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0].source, source);
    assert_eq!(lines[0].text, "request received");

    fs::remove_dir_all(root.join("services")).unwrap();
    let (status, lines) = tail.poll(root);
    assert_eq!(status, root_status);
    assert!(lines.is_empty());
}

// APFS rejects invalid UTF-8 when creating the fixture.
#[cfg(target_os = "linux")]
#[test]
fn skips_invalid_utf8_components_without_aliasing_valid_log_sources() {
    use std::os::unix::ffi::OsStrExt;

    let directory = temp_log_directory();
    let root = directory.path();
    let valid = "\u{fffd}.log";
    fs::write(root.join(valid), "valid\n").unwrap();
    fs::write(root.join(OsStr::from_bytes(b"\xff.log")), "invalid\n").unwrap();
    let nested = root.join(OsStr::from_bytes(b"\xfe"));
    fs::create_dir(&nested).unwrap();
    fs::write(nested.join("app.log"), "nested\n").unwrap();

    let mut tail = Tail::default();
    tail.set_files(Some(BTreeSet::from([valid.into()])));
    let (status, lines) = tail.poll(root);
    assert_eq!(
        status,
        Status::Watching {
            files: vec![valid.into()],
            warning: None,
        }
    );
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0].source, valid);
    assert_eq!(lines[0].text, "valid");
}

#[cfg(unix)]
#[test]
fn skips_symlinks_during_log_discovery() {
    let directory = temp_log_directory();
    let external = temp_log_directory();
    let external_log = external.path().join("app.log");
    fs::write(&external_log, "external log\n").unwrap();
    let external_logs = external.path().join("logs");
    fs::create_dir(&external_logs).unwrap();
    fs::write(external_logs.join("app.log"), "nested log\n").unwrap();
    symlink(&external_log, directory.path().join("linked.log")).unwrap();
    let linked_directory = directory.path().join("external");
    symlink(external.path(), &linked_directory).unwrap();
    symlink(directory.path(), directory.path().join("loop")).unwrap();

    assert_eq!(
        Tail::default().poll(directory.path()).0,
        Status::Watching {
            files: vec![],
            warning: None
        }
    );
    for path in [linked_directory.join("."), linked_directory.join("logs")] {
        let (status, lines) = Tail::default().poll(&path);
        assert!(matches!(status, Status::Unavailable { .. }));
        assert!(lines.is_empty());
    }
}

#[test]
fn a_symlink_swapped_in_for_a_directory_cannot_redirect_the_scan() {
    let workspace = temp_log_directory();
    let directory = workspace.path().join("logs");
    let external = temp_log_directory();
    fs::create_dir_all(directory.join("nested")).unwrap();
    fs::create_dir(external.path().join("nested")).unwrap();
    fs::write(directory.join("nested/app.log"), "inside\n").unwrap();
    fs::write(external.path().join("nested/app.log"), "outside\n").unwrap();
    let handle = open_log_directory(&directory).unwrap();
    fs::rename(&directory, workspace.path().join("renamed")).unwrap();
    symlink(external.path(), &directory).unwrap();

    let mut scan = LogPaths::default();
    let mut lines = Vec::new();
    let mut remaining = BATCH_BYTES;
    scan_log_directory(
        handle,
        &directory,
        MAX_SUBDIRECTORY_DEPTH,
        &mut scan,
        &mut |parent, name, path, stat| {
            let mut log = TrackedLog::default();
            log.observe(parent, name, stat, true).unwrap();
            lines.extend(log.read(path, BATCH_LINES, &mut remaining).unwrap().0);
        },
    )
    .unwrap();
    assert_eq!(scan.paths, [directory.join("nested/app.log")]);
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0].text, "inside");
}

#[test]
fn skips_a_file_replaced_by_a_symlink_or_fifo_between_stat_and_open() {
    let directory = temp_log_directory();
    let external = temp_log_directory();
    let outside = external.path().join("outside.log");
    fs::write(&outside, "outside\n").unwrap();
    fs::write(directory.path().join("linked.log"), "linked\n").unwrap();
    fs::write(directory.path().join("pipe.log"), "pipe\n").unwrap();

    let scan = scan_logs(directory.path(), |parent, name, path, stat| {
        fs::remove_file(path).unwrap();
        if name.to_bytes() == b"linked.log" {
            symlink(&outside, path).unwrap();
        } else {
            assert!(std::process::Command::new("mkfifo")
                .arg(path)
                .status()
                .unwrap()
                .success());
        }
        let mut log = TrackedLog::default();
        log.observe(parent, name, stat, false).unwrap();
        assert!(log.current.is_none());
    })
    .unwrap();
    assert_eq!(scan.paths.len(), 2);
    assert!(latest_log_modified_at(directory.path()).is_none());
}

#[test]
fn reopening_a_log_preserves_partial_lines_and_detects_rewrites_and_rotation() {
    let dir = temp_log_directory();
    let path = dir.path().join("app.log");
    let mut tail = Tail::default();
    fs::write(&path, "first\npart").unwrap();
    assert_eq!(tail.poll(dir.path()).1[0].text, "first");

    // Exercise the uncached path even when this test has plenty of descriptors.
    let poll = |tail: &mut Tail| {
        let log = tail.files.get_mut(&path).unwrap().current.as_mut().unwrap();
        log.handle = None;
        let (status, lines) = tail.poll(dir.path());
        assert!(matches!(status, Status::Watching { warning: None, .. }));
        lines.into_iter().map(|line| line.text).collect::<Vec<_>>()
    };
    assert!(poll(&mut tail).is_empty());
    OpenOptions::new()
        .append(true)
        .open(&path)
        .unwrap()
        .write_all(b"ial\n")
        .unwrap();
    assert_eq!(poll(&mut tail), ["partial"]);
    assert!(poll(&mut tail).is_empty());
    fs::write(&path, "a longer replacement\n").unwrap();
    assert_eq!(poll(&mut tail), ["a longer replacement"]);
    fs::rename(&path, path.with_extension("log.1")).unwrap();
    fs::write(&path, "new file\n").unwrap();
    assert_eq!(poll(&mut tail), ["new file"]);
    assert!(poll(&mut tail).is_empty());
}

#[test]
fn drains_an_uncached_rotation_before_its_replacement_in_bounded_batches() {
    let dir = temp_log_directory();
    let path = dir.path().join("app.log");
    let archive = dir.path().join("app.log.1");
    fs::write(&path, "first\npar").unwrap();
    let mut tail = Tail::default();
    assert_eq!(tail.poll(dir.path()).1[0].text, "first");
    tail.files
        .get_mut(&path)
        .unwrap()
        .current
        .as_mut()
        .unwrap()
        .handle = None;
    let mut writer = OpenOptions::new().append(true).open(&path).unwrap();
    write!(writer, "tial\n{}", format!("{:01023}\n", 1).repeat(96)).unwrap();
    fs::rename(&path, &archive).unwrap();
    fs::write(&path, "replacement\n").unwrap();

    let mut lines = tail.poll(dir.path()).1;
    assert_eq!(lines[0].text, "partial");
    assert!(lines.len() < 97);
    assert!(tail.has_backlog());
    // The archive can move again while its cursor is pending. Writes after
    // rotation should not keep the new log waiting.
    fs::rename(&archive, dir.path().join("app.log.2")).unwrap();
    writeln!(writer, "late").unwrap();
    for _ in 0..4 {
        lines.extend(tail.poll(dir.path()).1);
    }
    assert_eq!(lines.len(), 98);
    assert!(lines[1..97].iter().all(|line| line.text.len() == 1023));
    assert_eq!(lines[97].text, "replacement");
    assert!(lines.iter().all(|line| line.source == "app.log"));
}

#[test]
fn an_uncached_rotation_keeps_its_final_append_when_the_log_disappears() {
    let dir = temp_log_directory();
    let path = dir.path().join("app.log");
    fs::write(&path, "initial\n").unwrap();
    let mut tail = Tail::default();
    tail.poll(dir.path());
    tail.files
        .get_mut(&path)
        .unwrap()
        .current
        .as_mut()
        .unwrap()
        .handle = None;
    fs::write(&path, "initial\nfinal\n").unwrap();
    fs::rename(&path, dir.path().join("app.log.1")).unwrap();
    let lines = tail.poll(dir.path()).1;
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0].text, "final");
    assert!(tail.poll(dir.path()).1.is_empty());
}

#[test]
fn reopening_a_log_rejects_an_ancestor_swapped_for_a_symlink() {
    let dir = temp_log_directory();
    let root = dir.path().join("logs");
    let moved = dir.path().join("moved");
    fs::create_dir(&root).unwrap();
    let path = root.join("app.log");
    fs::write(&path, "inside\n").unwrap();
    let mut log = TrackedLog::default();
    scan_logs(&root, |parent, name, _, stat| {
        log.observe(parent, name, stat, true).unwrap();
    })
    .unwrap();
    log.current.as_mut().unwrap().handle = None;
    fs::rename(&root, &moved).unwrap();
    symlink(&moved, &root).unwrap();
    let mut remaining = BATCH_BYTES;
    let error = log.read(&path, BATCH_LINES, &mut remaining).unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::NotADirectory);
}

#[test]
fn reads_new_content_after_rotation_or_truncation() {
    let directory = temp_log_directory();
    let log = directory.path().join("api.log");
    let mut tail = Tail::default();
    fs::write(&log, "first entry\nunfinished").unwrap();
    assert_eq!(tail.poll(directory.path()).1[0].text, "first entry");

    fs::rename(&log, log.with_extension("log.1")).unwrap();
    fs::write(&log, "replaced file\n").unwrap();
    assert_eq!(tail.poll(directory.path()).1[0].text, "replaced file");

    fs::write(&log, "short\n").unwrap();
    assert_eq!(tail.poll(directory.path()).1[0].text, "short");

    fs::write(&log, "rewritten and already longer\n").unwrap();
    assert_eq!(
        tail.poll(directory.path()).1[0].text,
        "rewritten and already longer"
    );
    assert!(tail.poll(directory.path()).1.is_empty());
}

#[test]
fn backfills_recent_lines_and_caps_partial_lines() {
    let directory = temp_log_directory();
    let log = directory.path().join("api.log");
    let mut contents = (0..20_000)
        .map(|i| format!("line {i}\n"))
        .collect::<String>();
    contents.push_str(&"x".repeat(MAX_LINE_BYTES + 10));
    fs::write(&log, contents).unwrap();

    let mut tail = Tail::default();
    let lines = tail.poll(directory.path()).1;
    assert_eq!(lines.len(), RECENT_LINES);
    assert_eq!(lines[0].text, "line 19900");
    assert_eq!(lines.last().unwrap().text, "line 19999");

    let mut file = OpenOptions::new().append(true).open(log).unwrap();
    file.write_all(b"\nnext\n").unwrap();
    let lines = tail.poll(directory.path()).1;
    assert_eq!(
        lines[0].text,
        format!("{} … [line truncated]", "x".repeat(MAX_LINE_BYTES))
    );
    assert_eq!(lines[1].text, "next");
}

#[test]
fn drains_rotations_in_order_without_starving_other_files() {
    let dir = temp_log_directory();
    let root = dir.path();
    let log = root.join("api.log");
    let other = root.join("web.log");
    fs::write(&log, "").unwrap();
    let mut tail = Tail::default();
    tail.poll(root);

    // Exactly 1 MiB, with numbered lines so loss or replay fails the comparison.
    let burst = (0..1024)
        .map(|id| format!("{id:01023}\n"))
        .collect::<String>();
    fs::write(&log, &burst).unwrap();
    let mut lines = tail.poll(root).1;
    assert_eq!(lines.len(), 64);
    fs::rename(&log, root.join("api.log.1")).unwrap();
    fs::write(&log, "second\n").unwrap();
    fs::write(&other, "still live\n").unwrap();
    let next = tail.poll(root).1;
    assert!(next.iter().any(|line| line.text == "still live"));
    lines.extend(next.into_iter().filter(|line| line.source == "api.log"));
    fs::rename(&log, root.join("api.log.2")).unwrap();
    fs::write(&log, "third\n").unwrap();
    for _ in 0..20 {
        lines.extend(tail.poll(root).1);
    }
    let actual = lines
        .iter()
        .map(|line| line.text.as_str())
        .collect::<Vec<_>>();
    assert_eq!(actual.len(), 1026);
    assert!(actual
        .into_iter()
        .eq(burst.lines().chain(["second", "third"])));
}

#[test]
fn drains_a_removed_file_and_does_not_splice_unfinished_lines() {
    let dir = temp_log_directory();
    let log = dir.path().join("app.log");
    fs::write(&log, "in").unwrap();
    let mut tail = Tail::default();
    tail.poll(dir.path());
    OpenOptions::new()
        .append(true)
        .open(&log)
        .unwrap()
        .write_all(b" flight\nunfinished")
        .unwrap();
    fs::remove_file(&log).unwrap();
    let removed = tail.poll(dir.path()).1;
    assert_eq!(removed.len(), 1);
    assert_eq!(removed[0].text, "in flight");
    fs::write(&log, "fresh\n").unwrap();
    assert_eq!(tail.poll(dir.path()).1[0].text, "fresh");
}

#[test]
fn catches_up_in_bounded_batches_when_a_replacement_appears_after_a_gap() {
    let dir = temp_log_directory();
    let log = dir.path().join("app.log");
    fs::write(&log, "first\n").unwrap();
    let mut tail = Tail::default();
    tail.poll(dir.path());
    fs::remove_file(&log).unwrap();
    tail.poll(dir.path());

    fs::write(&log, "x\n".repeat(12_001)).unwrap();
    let mut count = 0;
    for _ in 0..5 {
        let (_, batch) = tail.poll(dir.path());
        assert!(batch.len() <= BATCH_LINES);
        count += batch.len();
        assert_eq!(tail.has_backlog(), count < 12_001);
    }
    assert_eq!(count, 12_001);
}

#[test]
fn the_first_append_to_an_empty_log_is_live() {
    let dir = temp_log_directory();
    let log = dir.path().join("app.log");
    fs::write(&log, "").unwrap();
    let mut tail = Tail::default();
    assert!(tail.poll(dir.path()).1.is_empty());

    fs::write(&log, "first line\n").unwrap();
    let lines = tail.poll(dir.path()).1;
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0].live, Some(true));
}

#[test]
fn reads_a_live_burst_when_the_directory_did_not_exist_at_startup() {
    let dir = temp_log_directory();
    let logs = dir.path().join("logs");
    let mut tail = Tail::default();
    assert_eq!(tail.poll(&logs).0, Status::WaitingForDirectory);
    fs::create_dir(&logs).unwrap();
    fs::write(logs.join("api.log"), "request\n".repeat(200)).unwrap();
    let lines = tail.poll(&logs).1;
    assert_eq!(lines.len(), 200);
    assert!(lines.iter().all(|line| line.live == Some(true)));
    assert!(!tail.has_backlog());
}

#[test]
fn unfinished_lines_count_towards_the_byte_budget() {
    let dir = temp_log_directory();
    let mut tail = Tail::default();
    tail.poll(dir.path());
    for id in 0..BATCH_BYTES / READ_BYTES {
        fs::write(
            dir.path().join(format!("{id}.log")),
            vec![b'x'; READ_BYTES as usize],
        )
        .unwrap();
    }
    fs::write(dir.path().join("z.log"), "next round\n").unwrap();
    assert!(tail.poll(dir.path()).1.is_empty());
    assert!(tail.has_backlog());
    assert_eq!(tail.poll(dir.path()).1[0].text, "next round");
    assert!(!tail.has_backlog());
}

#[test]
fn a_deferred_initial_read_only_limits_preexisting_lines() {
    let dir = temp_log_directory();
    let mut tail = Tail::default();
    for id in 0..BATCH_BYTES / READ_BYTES {
        fs::write(
            dir.path().join(format!("{id}.log")),
            "log\n".repeat(READ_BYTES as usize / 4),
        )
        .unwrap();
    }
    let last = dir.path().join("z.log");
    fs::write(&last, "old\n".repeat(200)).unwrap();
    let initial = tail.poll(dir.path()).1;
    assert!(!initial.is_empty());
    assert!(initial.iter().all(|line| line.live == Some(false)));
    assert!(tail.has_backlog());
    OpenOptions::new()
        .append(true)
        .open(&last)
        .unwrap()
        .write_all("live\n".repeat(200).as_bytes())
        .unwrap();
    OpenOptions::new()
        .append(true)
        .open(dir.path().join("0.log"))
        .unwrap()
        .write_all(b"another live line\n")
        .unwrap();

    let mixed = tail.poll(dir.path()).1;
    assert_eq!(mixed.len(), RECENT_LINES + 1);
    assert!(mixed[..RECENT_LINES]
        .iter()
        .all(|line| line.text == "old" && line.live == Some(false)));
    assert_eq!(mixed[RECENT_LINES].text, "another live line");
    assert_eq!(mixed[RECENT_LINES].live, Some(true));
    assert!(tail.has_backlog());
    let live = tail.poll(dir.path()).1;
    assert_eq!(live.len(), 200);
    assert!(live
        .iter()
        .all(|line| line.text == "live" && line.live == Some(true)));
    assert!(!tail.has_backlog());
}

#[test]
fn resumes_at_the_next_path_after_a_full_batch() {
    let dir = temp_log_directory();
    let mut tail = Tail::default();
    tail.poll(dir.path());
    fs::write(dir.path().join("a.log"), "busy\n".repeat(BATCH_LINES * 2)).unwrap();
    fs::write(dir.path().join("z.log"), "quiet\n").unwrap();
    assert_eq!(tail.poll(dir.path()).1.len(), BATCH_LINES);
    assert!(tail.has_backlog());
    let lines = tail.poll(dir.path()).1;
    assert_eq!(lines[0].text, "quiet");
}
