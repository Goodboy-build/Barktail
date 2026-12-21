use super::*;
use barktail_reader::protocol::{RemoteDirectory, Request, MAX_REQUEST_BYTES};
use std::{fs, time::Duration};
use tauri::ipc::InvokeResponseBody;
use tempfile::tempdir;

fn updates() -> (Channel<TailUpdate>, Receiver<InvokeResponseBody>) {
    let (sender, receiver) = mpsc::channel();
    let channel = Channel::new(move |update| {
        let _ = sender.send(update);
        Ok(())
    });
    (channel, receiver)
}

#[test]
fn large_panes_leave_descriptors_for_settings_and_ssh() {
    // Apply the Finder launch limit only to this test, never to parallel tests.
    if std::env::var_os("BARKTAIL_TEST_LIMIT_FILES").is_none() {
        let output = std::process::Command::new("/bin/sh")
            .args(["-c", r#"ulimit -S -n 256 && exec "$0" --exact "$1""#])
            .arg(std::env::current_exe().unwrap())
            .arg("readers::tests::large_panes_leave_descriptors_for_settings_and_ssh")
            .env("BARKTAIL_TEST_LIMIT_FILES", "1")
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(
            output.status.success() && stdout.contains("1 passed"),
            "{stdout}\n{}",
            String::from_utf8_lossy(&output.stderr)
        );
        return;
    }

    let temp = tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let mut panes = [Tail::default(), Tail::default()];
    let logs = root.join("logs");
    fs::create_dir(&logs).unwrap();
    for id in 0..512 {
        fs::write(logs.join(format!("{id}.log")), "initial\n").unwrap();
    }
    for pane in &mut panes {
        let (status, lines) = pane.poll(&logs);
        assert!(
            matches!(status, Status::Watching { warning: None, .. }),
            "{status:?}"
        );
        assert_eq!(lines.len(), 512);
    }
    for id in 0..512 {
        fs::write(logs.join(format!("{id}.log")), "initial\nnext\n").unwrap();
    }
    for pane in &mut panes {
        let (status, lines) = pane.poll(&logs);
        assert!(
            matches!(status, Status::Watching { warning: None, .. }),
            "{status:?}"
        );
        assert_eq!(lines.len(), 512);
        assert!(lines.iter().all(|line| line.text == "next"));
    }

    let store = crate::settings::SettingsStore::new(root.join("settings"));
    store
        .add_project(&root.join(".git"), "demo", None, None)
        .unwrap();
    assert_eq!(store.workspace().unwrap().projects.len(), 1);
    let listing: RemoteDirectory = remote::ssh::local_request(&Request::Browse {
        folder: root.clone(),
    })
    .unwrap();
    assert!(listing.directories.iter().any(|name| name == "logs"));
    for pane in &mut panes {
        assert!(pane.poll(&logs).1.is_empty());
    }

    // Both panes are at the shared file limit. Neither may lose the last
    // append to a log when it moves out of the scan between polls.
    let path = logs.join("511.log");
    fs::write(&path, "initial\nnext\nlast\n").unwrap();
    fs::rename(&path, logs.join("511.log.1")).unwrap();
    fs::write(&path, "replacement\n").unwrap();
    for pane in &mut panes {
        let (_, lines) = pane.poll(&logs);
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].text, "last");
        assert_eq!(pane.poll(&logs).1[0].text, "replacement");
    }
}

#[test]
fn oversized_remote_filters_preserve_the_active_reader_and_its_selection() {
    let active = ActiveTails::default();
    let directory = PathBuf::from("ssh://devbox/srv/project/logs");
    let (stop, _cancelled) = mpsc::channel();
    let (files, changes) = mpsc::channel();
    let selected = Some(["api.log".to_owned()].into());
    active.0.lock().unwrap().insert(
        "first".into(),
        Reader {
            directory: directory.clone(),
            selected: selected.clone(),
            _stop: stop,
            files,
        },
    );

    // Escaping doubles the encoded size. The update by itself still fits,
    // but sending the directory on the next launch would exceed the limit.
    let too_large: FileSelection = Some(["\"".repeat(MAX_REQUEST_BYTES / 2 - 8)].into());
    assert!(serde_json::to_vec(&too_large).unwrap().len() < MAX_REQUEST_BYTES);
    assert!(remote::tail::validate_selection(Path::new("/local/logs"), &too_large).is_ok());
    assert!(active
        .set_files("first", too_large.clone())
        .unwrap_err()
        .contains("SSH request exceeds"));
    assert!(active
        .start("first".into(), directory, updates().0, too_large)
        .is_err());
    assert_eq!(active.0.lock().unwrap()["first"].selected, selected);
    assert_eq!(changes.try_recv(), Err(TryRecvError::Empty));
    active.set_files("first", None).unwrap();
    assert_eq!(changes.try_recv(), Ok(None));
}

#[test]
fn remote_reader_reports_a_reconnect_hint_unless_the_pane_was_stopped() {
    // Fail request encoding deterministically, before any SSH process starts.
    let path = PathBuf::from(format!("ssh://build/{}", "a".repeat(MAX_REQUEST_BYTES)));
    let (channel, messages) = updates();
    let (_stop, cancelled) = mpsc::channel();
    stream_logs(&path, channel, cancelled, None, mpsc::channel().1);
    let InvokeResponseBody::Json(body) = messages.recv().unwrap() else {
        panic!("expected a JSON update");
    };
    let update: serde_json::Value = serde_json::from_str(&body).unwrap();
    assert_eq!(update["status"]["kind"], "unavailable");
    let message = update["status"]["message"].as_str().unwrap();
    assert!(message.contains("SSH request exceeds"));
    assert!(message.ends_with("Select the worktree again to reconnect."));
    assert_eq!(update["lines"], serde_json::json!([]));
    assert!(matches!(
        messages.try_recv(),
        Err(TryRecvError::Disconnected)
    ));

    // Simulate a pane closing before the newly spawned worker gets scheduled.
    let active = ActiveTails::default();
    let (stop, cancelled) = mpsc::channel();
    active.0.lock().unwrap().insert(
        "pane".into(),
        Reader {
            directory: path.clone(),
            selected: None,
            _stop: stop,
            files: mpsc::channel().0,
        },
    );
    active.stop("pane").unwrap();
    let (channel, messages) = updates();
    stream_logs(&path, channel, cancelled, None, mpsc::channel().1);
    assert!(matches!(
        messages.try_recv(),
        Err(TryRecvError::Disconnected)
    ));
}

#[test]
fn filtering_a_live_pane_keeps_discovery_and_resumes_only_selected_files() {
    let temp = tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    fs::write(root.join("api.log"), "ready\n").unwrap();
    fs::write(root.join("worker.log"), "noisy\n".repeat(10_000)).unwrap();
    let active = ActiveTails::default();
    let (channel, messages) = updates();
    active
        .start(
            "pane".into(),
            root.clone(),
            channel,
            Some(["api.log".to_owned()].into()),
        )
        .unwrap();
    let receive = || {
        let InvokeResponseBody::Json(body) = messages.recv_timeout(Duration::from_secs(5)).unwrap()
        else {
            panic!("expected a JSON update");
        };
        serde_json::from_str::<serde_json::Value>(&body).unwrap()
    };
    let first = receive();
    let requests = [HistoryRequest {
        source: "api.log".into(),
        anchor: None,
        inclusive: false,
    }];
    assert_eq!(active.history_directory("pane", &requests).unwrap(), root);
    assert_eq!(
        first["status"]["files"],
        serde_json::json!(["api.log", "worker.log"])
    );
    assert_eq!(first["lines"].as_array().unwrap().len(), 1);
    assert_eq!(first["lines"][0]["source"], "api.log");
    assert_eq!(first["lines"][0]["text"], "ready");
    assert_eq!(first["lines"][0]["position"]["end"], 6);

    fs::write(root.join("new.log"), "later\n").unwrap();
    let discovery = receive();
    assert_eq!(
        discovery["status"]["files"],
        serde_json::json!(["api.log", "new.log", "worker.log"])
    );
    assert_eq!(discovery["lines"], serde_json::json!([]));
    active
        .set_files("pane", Some(["new.log".to_owned()].into()))
        .unwrap();
    let update = receive();
    assert!(active.history_directory("pane", &requests).is_err());
    assert_eq!(update["lines"].as_array().unwrap().len(), 1);
    assert_eq!(update["lines"][0]["source"], "new.log");
    assert_eq!(update["lines"][0]["text"], "later");
    active.stop("pane").unwrap();
}

#[test]
fn stopping_and_replacing_a_pane_leaves_the_other_reader_running() {
    let timeout = Duration::from_secs(5);
    let temp = tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let left = root.join("left");
    let right = root.join("right");
    fs::create_dir(&left).unwrap();
    fs::create_dir(&right).unwrap();

    let active = ActiveTails::default();
    let (first, original) = updates();
    let (second, survivor) = updates();
    active
        .start("first".into(), left.clone(), first, None)
        .unwrap();
    active
        .start("second".into(), right.clone(), second, None)
        .unwrap();
    let (third, third_updates) = updates();
    active
        .start("third".into(), right.clone(), third, None)
        .unwrap();
    original.recv_timeout(timeout).unwrap();
    survivor.recv_timeout(timeout).unwrap();
    third_updates.recv_timeout(timeout).unwrap();

    let (first, replacement) = updates();
    active.start("first".into(), left, first, None).unwrap();
    replacement.recv_timeout(timeout).unwrap();
    assert!(matches!(
        original.recv_timeout(timeout),
        Err(RecvTimeoutError::Disconnected)
    ));
    active.stop("first").unwrap();
    assert!(matches!(
        replacement.recv_timeout(timeout),
        Err(RecvTimeoutError::Disconnected)
    ));

    fs::write(right.join("app.log"), "still streaming\n").unwrap();
    let InvokeResponseBody::Json(update) = survivor.recv_timeout(timeout).unwrap() else {
        panic!("expected a JSON update");
    };
    assert!(update.contains("still streaming"));
    let InvokeResponseBody::Json(third_update) = third_updates.recv_timeout(timeout).unwrap()
    else {
        panic!("expected a JSON update");
    };
    assert!(third_update.contains("still streaming"));
    active.stop("second").unwrap();
    assert!(matches!(
        survivor.recv_timeout(timeout),
        Err(RecvTimeoutError::Disconnected)
    ));
}
