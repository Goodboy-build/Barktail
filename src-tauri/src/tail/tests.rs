use super::*;
use std::{fs::OpenOptions, io::Write};

fn temp_log_directory() -> tempfile::TempDir {
    let parent = std::env::temp_dir().canonicalize().unwrap();
    tempfile::tempdir_in(parent).unwrap()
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

#[cfg(unix)]
#[test]
fn skips_symlinks_during_log_discovery() {
    use std::os::unix::fs::symlink;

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

    assert!(log_paths(directory.path()).unwrap().paths.is_empty());
    for path in [linked_directory.join("."), linked_directory.join("logs")] {
        let (status, lines) = Tail::default().poll(&path);
        assert!(matches!(status, Status::Unavailable { .. }));
        assert!(lines.is_empty());
    }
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
