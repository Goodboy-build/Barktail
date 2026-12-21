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
    let (_files, changes) = mpsc::channel();
    let mut previous_status = None;
    let mut updates = Vec::new();
    let started = Instant::now();
    crate::remote::ssh::local_stream(
        &Request::Tail {
            directory,
            selected: None,
        },
        &cancelled,
        &changes,
        |frame| {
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
        },
    )
    .unwrap();

    assert_eq!(updates.len(), 2);
    assert_eq!(updates[0].0, status);
    assert_eq!(updates[1].0, status);
    assert_eq!(updates[0].1[0].position.start, 0);
    assert_eq!(updates[1].1[0].position.start, record.len() as u64 + 1);
    assert_eq!(
        serde_json::to_value(&updates[0].1).unwrap(),
        json!([{
            "source": source,
            "position": updates[0].1[0].position,
            "text": record,
            "live": false,
            "cloudEntry": {"severity": "INFO", "message": "request received"},
        }])
    );
    assert_eq!(
        serde_json::to_value(&updates[1].1).unwrap(),
        json!([{
            "source": source,
            "position": updates[1].1[0].position,
            "text": "a plain line",
            "live": true,
        }])
    );
}

#[test]
fn accepts_line_updates_from_older_agents() {
    let mut received = Vec::new();
    receive(
        br#"{"kind":"update","status":{"kind":"watching","files":["app.log"],"warning":null},"lines":[{"source":"app.log","text":"older frame","position":{"file":"a","start":0,"end":12,"check":0}}]}"#,
        &mut None,
        &mut |_, lines| {
            received.extend(lines);
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(received.len(), 1);
    assert_eq!(received[0].text, "older frame");
    assert_eq!(received[0].live, None);
}

#[test]
fn packaged_agent_pages_only_the_requested_log() {
    let temp = tempdir().unwrap();
    let directory = temp.path().canonicalize().unwrap();
    fs::create_dir(directory.join("services")).unwrap();
    fs::write(directory.join("services/app.log"), "older\nlatest\n").unwrap();
    fs::write(directory.join("hidden.log"), "ignored\n").unwrap();
    let mut tail = barktail_reader::tail::Tail::default();
    tail.set_files(Some(["services/app.log".to_owned()].into()));
    let (_, mut live) = tail.poll(&directory);
    let request = Request::History {
        directory,
        requests: vec![crate::tail::HistoryRequest {
            source: "services/app.log".into(),
            anchor: Some(live.pop().unwrap().position),
            inclusive: false,
        }],
        newer: false,
    };
    let page: Vec<barktail_reader::tail::Line> =
        crate::remote::ssh::local_request(&request).unwrap();
    assert_eq!(page.len(), 1);
    assert_eq!(page[0].text, "older");
    assert_eq!(page[0].position.start, 0);
    assert_eq!(page[0].position.end, 6);
    assert_eq!(page[0].live, None);
}

#[test]
fn changes_the_packaged_agents_selection_without_restarting_it() {
    let temp = tempdir().unwrap();
    let directory = temp.path().canonicalize().unwrap();
    fs::write(directory.join("api.log"), "ready\n").unwrap();
    fs::write(directory.join("worker.log"), "worker started\n").unwrap();
    let request = Request::Tail {
        directory,
        selected: Some(["api.log".to_owned()].into()),
    };
    let (stop, cancelled) = mpsc::channel();
    let (files, changes) = mpsc::channel();
    let mut previous_status = None;
    let mut sources = Vec::new();
    let started = Instant::now();
    crate::remote::ssh::local_stream(&request, &cancelled, &changes, |frame| {
        assert!(started.elapsed() < Duration::from_secs(8));
        receive(frame, &mut previous_status, &mut |status, lines| {
            assert!(matches!(status, Status::Watching { files, .. } if files.len() == 2));
            assert_eq!(lines.len(), 1);
            sources.push(lines[0].source.clone());
            if sources.len() == 1 {
                files.send(None).unwrap();
            } else {
                stop.send(()).unwrap();
            }
            Ok(())
        })
    })
    .unwrap();
    assert_eq!(sources, ["api.log", "worker.log"]);
}

#[test]
fn rejects_malformed_updates_and_lines_before_the_initial_status() {
    let mut previous_status = None;
    let mut on_update = |_, _| panic!("the invalid frame must not reach the application");

    let malformed = receive(b"{", &mut previous_status, &mut on_update).unwrap_err();
    assert!(malformed.contains("unexpected response"), "{malformed}");
    assert_eq!(
        receive(
            br#"{"kind":"update","status":null,"lines":[{"source":"app.log","text":"line","position":{"file":"a","start":0,"end":5,"check":0}}]}"#,
            &mut previous_status,
            &mut on_update,
        )
        .unwrap_err(),
        "The remote log reader sent lines before its initial status."
    );
}
