use super::Line;
use barktail_reader::tail::{self, Tail};
use serde_json::json;
use std::{fs, hint::black_box, time::Instant};

#[test]
fn preserves_structured_log_text_and_adds_the_cloud_summary() {
    let text = r#"{ "severity": "INFO", "message": "request received", "id": 42 }"#;
    let line = Line::from(tail::Line {
        source: "services/api.log".into(),
        position: Default::default(),
        text: text.into(),
        live: None,
    });
    assert_eq!(
        serde_json::to_value(line).unwrap(),
        json!({
            "source": "services/api.log",
            "position": {"file":"", "start":0, "end":0, "check":0},
            "text": text,
            "cloudEntry": {
                "message": "request received",
                "severity": "INFO",
            },
        }),
    );
}

#[test]
#[ignore = "manual throughput benchmark"]
fn benchmark_log_burst() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let mut tail = Tail::default();
    tail.poll(&root);
    let contents = (0..100_000)
        .map(|id| format!(r#"{{"severity":"INFO","message":"request {id}","id":{id}}}"#) + "\n")
        .collect::<String>();
    fs::write(root.join("burst.log"), &contents).unwrap();
    let started = Instant::now();
    let mut received = 0;
    let mut polls = 0;
    loop {
        let (_, lines) = tail.poll(&root);
        for line in lines {
            black_box(Line::from(line));
            received += 1;
        }
        polls += 1;
        if !tail.has_backlog() {
            break;
        }
        assert!(polls <= 200);
    }
    assert_eq!(received, 100_000);
    let elapsed = started.elapsed();
    println!(
        "{received} structured lines, {polls} polls in {elapsed:?} ({:.1} MiB/s)",
        contents.len() as f64 / 1048576.0 / elapsed.as_secs_f64()
    );
}
