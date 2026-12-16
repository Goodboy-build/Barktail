use barktail_reader::{
    protocol::{Frame, Request, MAX_REQUEST_BYTES},
    tail::{Line, Status},
};
use std::{
    fs::{self, OpenOptions},
    io::{BufRead, BufReader, Write},
    os::unix::fs::symlink,
    path::Path,
    process::{Child, ChildStdin, Command, Stdio},
    sync::mpsc::{self, Receiver, RecvTimeoutError},
    thread,
    time::Duration,
};
use tempfile::tempdir;

const TIMEOUT: Duration = Duration::from_secs(8);

fn agent() -> Command {
    Command::new(env!("CARGO_BIN_EXE_barktail-agent"))
}

struct AgentStream {
    child: Child,
    input: Option<ChildStdin>,
    frames: Receiver<Vec<u8>>,
}

impl AgentStream {
    fn start(directory: &Path) -> Self {
        let mut child = agent()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("start the compiled agent");
        let mut input = child.stdin.take().unwrap();
        let output = child.stdout.take().unwrap();
        let (send, frames) = mpsc::channel();
        thread::spawn(move || {
            for frame in BufReader::new(output).split(b'\n').map_while(Result::ok) {
                if send.send(frame).is_err() {
                    break;
                }
            }
        });
        serde_json::to_writer(
            &mut input,
            &Request::Tail {
                directory: directory.to_path_buf(),
                selected: None,
            },
        )
        .unwrap();
        writeln!(input).unwrap();
        Self {
            child,
            input: Some(input),
            frames,
        }
    }

    fn frame(&self) -> Vec<u8> {
        self.frames.recv_timeout(TIMEOUT).expect("an agent frame")
    }

    fn update(&self) -> (Option<Status>, Vec<Line>) {
        match serde_json::from_slice(&self.frame()).unwrap() {
            Frame::Update { status, lines } => (status, lines),
            Frame::Heartbeat => panic!("expected an update frame"),
        }
    }
}

impl Drop for AgentStream {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn append(path: &Path, contents: &[u8]) {
    OpenOptions::new()
        .append(true)
        .open(path)
        .unwrap()
        .write_all(contents)
        .unwrap();
}

#[test]
fn follows_logs_and_sends_heartbeats_until_stdin_closes() {
    let temp = tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let directory = root.join("logs $ ' [ssh]\n🐕");
    let mut stream = AgentStream::start(&directory);
    let (waiting, lines) = stream.update();
    assert_eq!(waiting, Some(Status::WaitingForDirectory));
    assert!(lines.is_empty());

    let ready = root.join("ready");
    fs::create_dir_all(ready.join("services/api/archive")).unwrap();
    let log = ready.join("services/api/app.log");
    let record = r#"{"severity":"INFO","message":"request received","id":9007199254740993}"#;
    fs::write(
        &log,
        format!("{record}\n{}unfinished ", "request\n".repeat(125)),
    )
    .unwrap();
    append(&log, b"\xf0\x9f");
    fs::write(ready.join("services/api/archive/too-deep.log"), "skip\n").unwrap();
    let outside = root.join("outside.log");
    fs::write(&outside, "skip\n").unwrap();
    symlink(outside, ready.join("linked.log")).unwrap();
    symlink(&root, ready.join("linked-directory")).unwrap();
    fs::rename(ready, &directory).unwrap();

    let (watching, lines) = stream.update();
    assert_eq!(
        watching,
        Some(Status::Watching {
            files: vec!["services/api/app.log".into()],
            warning: None,
        })
    );
    assert_eq!(lines.len(), 126);
    assert_eq!(lines[0].source, "services/api/app.log");
    assert_eq!(lines[0].text, record);

    append(&directory.join("services/api/app.log"), b"\x90\x95\r\n");
    let (unchanged, lines) = stream.update();
    assert_eq!(unchanged, None);
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0].text, "unfinished 🐕");

    assert!(matches!(
        serde_json::from_slice::<Frame>(&stream.frame()).unwrap(),
        Frame::Heartbeat
    ));
    drop(stream.input.take());
    assert_eq!(
        stream.frames.recv_timeout(Duration::from_secs(2)),
        Err(RecvTimeoutError::Disconnected)
    );
    assert!(stream.child.wait().unwrap().success());
}

#[test]
fn splits_large_escaped_batches_without_repeating_status() {
    let temp = tempdir().unwrap();
    let directory = temp.path().canonicalize().unwrap();
    let line = "\u{1}".repeat(16 * 1024 - 1);
    let names = ["0.log", "1.log", "2.log", "3.log"];
    for name in names {
        fs::write(directory.join(name), format!("{line}\n").repeat(4)).unwrap();
    }

    let stream = AgentStream::start(&directory);
    let mut sources = Vec::new();
    for expected in [
        Some(Status::Watching {
            files: names.map(str::to_owned).to_vec(),
            warning: None,
        }),
        None,
    ] {
        let frame = stream.frame();
        assert!(frame.len() <= 1024 * 1024);
        let Frame::Update { status, lines } = serde_json::from_slice(&frame).unwrap() else {
            panic!("expected an update frame");
        };
        assert_eq!(status, expected);
        for entry in lines {
            assert_eq!(entry.text, line);
            sources.push(entry.source);
        }
    }
    assert!(sources
        .iter()
        .map(String::as_str)
        .eq(names.into_iter().flat_map(|name| [name; 4])));
}

#[test]
fn rejects_incomplete_malformed_and_oversized_requests() {
    let oversized = vec![b' '; MAX_REQUEST_BYTES + 1];
    for (request, diagnostic) in [
        (&b"{}"[..], "request was incomplete"),
        (&b"{\n"[..], "Could not decode"),
        (&oversized, "request was too large"),
    ] {
        let mut child = agent()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("start the compiled agent");
        child.stdin.take().unwrap().write_all(request).unwrap();
        let result = child.wait_with_output().unwrap();
        assert_eq!(result.status.code(), Some(1));
        assert!(result.stdout.is_empty());
        let stderr = String::from_utf8_lossy(&result.stderr);
        assert!(stderr.contains(diagnostic), "{stderr}");
    }
}
