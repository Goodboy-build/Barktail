use super::*;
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
