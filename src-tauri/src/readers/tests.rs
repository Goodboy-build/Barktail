use super::*;
use barktail_reader::protocol::MAX_REQUEST_BYTES;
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
fn remote_reader_reports_a_reconnect_hint_unless_the_pane_was_stopped() {
    // Fail request encoding deterministically, before any SSH process starts.
    let path = PathBuf::from(format!("ssh://build/{}", "a".repeat(MAX_REQUEST_BYTES)));
    let (channel, messages) = updates();
    let (_stop, cancelled) = mpsc::channel();
    stream_logs(&path, channel, cancelled);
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
    active.0.lock().unwrap().insert("pane".into(), stop);
    active.stop("pane").unwrap();
    let (channel, messages) = updates();
    stream_logs(&path, channel, cancelled);
    assert!(matches!(
        messages.try_recv(),
        Err(TryRecvError::Disconnected)
    ));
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
    active.start("first".into(), left.clone(), first).unwrap();
    active
        .start("second".into(), right.clone(), second)
        .unwrap();
    let (third, third_updates) = updates();
    active.start("third".into(), right.clone(), third).unwrap();
    original.recv_timeout(timeout).unwrap();
    survivor.recv_timeout(timeout).unwrap();
    third_updates.recv_timeout(timeout).unwrap();

    let (first, replacement) = updates();
    active.start("first".into(), left, first).unwrap();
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
