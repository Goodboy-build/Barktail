use super::*;
use serde_json::json;
use std::{
    fs::{self, OpenOptions},
    io::Write,
    sync::mpsc,
    time::{Duration, Instant},
};
use tempfile::tempdir;

#[test]
fn streams_using_the_packaged_agent_and_preserves_original_json() {
    let temp = tempdir().unwrap();
    let directory = temp.path().canonicalize().unwrap();
    let source = "services/api/app.log";
    let log = directory.join(source);
    let record = r#"{"severity":"INFO","message":"request received","id":9007199254740993}"#;
    fs::create_dir_all(log.parent().unwrap()).unwrap();
    fs::write(&log, format!("{record}\n")).unwrap();
    let status = Status::Watching {
        files: vec![source.into()],
        warning: None,
    };

    let (stop, cancelled) = mpsc::channel();
    let mut previous_status = None;
    let mut updates = Vec::new();
    let started = Instant::now();
    crate::remote::ssh::local_stream(&Request::Tail { directory }, &cancelled, |frame| {
        assert!(started.elapsed() < Duration::from_secs(8));
        receive(frame, &mut previous_status, &mut |status, lines| {
            if updates.is_empty() {
                let mut file = OpenOptions::new().append(true).open(&log).unwrap();
                writeln!(file, "a plain line").unwrap();
            } else {
                stop.send(()).unwrap();
            }
            updates.push((status, lines));
            Ok(())
        })
    })
    .unwrap();

    assert_eq!(updates.len(), 2);
    assert_eq!(updates[0].0, status);
    assert_eq!(updates[1].0, status);
    assert_eq!(
        serde_json::to_value(&updates[0].1).unwrap(),
        json!([{
            "source": source,
            "text": record,
            "cloudEntry": {"severity": "INFO", "message": "request received"},
        }])
    );
    assert_eq!(
        serde_json::to_value(&updates[1].1).unwrap(),
        json!([{"source": source, "text": "a plain line"}])
    );
}

#[test]
fn rejects_malformed_updates_and_lines_before_the_initial_status() {
    let mut previous_status = None;
    let mut on_update = |_, _| panic!("the invalid frame must not reach the application");

    let malformed = receive(b"{", &mut previous_status, &mut on_update).unwrap_err();
    assert!(malformed.contains("unexpected response"), "{malformed}");
    assert_eq!(
        receive(
            br#"{"kind":"update","status":null,"lines":[{"source":"app.log","text":"line"}]}"#,
            &mut previous_status,
            &mut on_update,
        )
        .unwrap_err(),
        "The remote log reader sent lines before its initial status."
    );
}
