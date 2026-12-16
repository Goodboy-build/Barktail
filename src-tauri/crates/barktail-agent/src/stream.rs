use barktail_reader::{
    protocol::{Frame, MAX_FRAME_BYTES},
    tail::{poll_delay, Line, Status, Tail},
};
use std::{
    io::{self, Read, Write},
    path::Path,
    sync::mpsc::{self, RecvTimeoutError},
    thread,
    time::{Duration, Instant},
};

const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(4);
const UPDATE_LINE_BYTES: usize = 1024 * 1024;

pub fn run(directory: &Path, input: io::Stdin, output: &mut impl Write) -> Result<(), String> {
    if !directory.is_absolute() || directory.as_os_str().as_encoded_bytes().contains(&0) {
        return Err("Expected an absolute path for the log directory.".into());
    }

    // SSH keeps stdin open after the request. Closing it wakes the poller even
    // if the log directory is idle.
    let (input_open, cancelled) = mpsc::channel::<()>();
    thread::Builder::new()
        .name("barktail-agent-input".into())
        .spawn(move || {
            let _ = input.lock().read_exact(&mut [0]);
            drop(input_open);
        })
        .map_err(|error| format!("Could not monitor the Barktail agent input. {error}"))?;

    let mut tail = Tail::default();
    let mut previous_status = None;
    let mut consecutive = 0;
    let mut heartbeat = Instant::now() + HEARTBEAT_INTERVAL;
    loop {
        let (status, lines) = tail.poll(directory);
        let changed = previous_status.as_ref() != Some(&status);
        if changed || !lines.is_empty() {
            write_update(output, changed.then(|| status.clone()), lines)?;
            previous_status = Some(status);
            heartbeat = Instant::now() + HEARTBEAT_INTERVAL;
        } else if Instant::now() >= heartbeat {
            write_frame(output, Frame::Heartbeat)?;
            heartbeat = Instant::now() + HEARTBEAT_INTERVAL;
        }

        if cancelled.recv_timeout(poll_delay(tail.has_backlog(), &mut consecutive))
            != Err(RecvTimeoutError::Timeout)
        {
            return Ok(());
        }
    }
}

fn write_update(
    output: &mut impl Write,
    mut status: Option<Status>,
    lines: Vec<Line>,
) -> Result<(), String> {
    // Buffered partial lines can complete together. Count their encoded bytes
    // separately from the reader's limit on bytes read from disk.
    let mut batch = Vec::new();
    let mut batch_bytes = 0;
    let mut encoded_line = Vec::new();
    for line in lines {
        encoded_line.clear();
        serde_json::to_writer(&mut encoded_line, &line).map_err(encode_error)?;
        let line_bytes = encoded_line.len() + 1;
        if batch_bytes + line_bytes > UPDATE_LINE_BYTES && !batch.is_empty() {
            write_frame(
                output,
                Frame::Update {
                    status: status.take(),
                    lines: std::mem::take(&mut batch),
                },
            )?;
            batch_bytes = 0;
        }
        batch_bytes += line_bytes;
        batch.push(line);
    }
    write_frame(
        output,
        Frame::Update {
            status,
            lines: batch,
        },
    )
}

fn write_frame(output: &mut impl Write, frame: Frame) -> Result<(), String> {
    let mut bytes = serde_json::to_vec(&frame).map_err(encode_error)?;
    if bytes.len() > MAX_FRAME_BYTES {
        return Err("The Barktail agent log update was too large.".into());
    }
    bytes.push(b'\n');
    output
        .write_all(&bytes)
        .and_then(|_| output.flush())
        .map_err(|error| format!("Could not send the Barktail agent log update. {error}"))
}

fn encode_error(error: serde_json::Error) -> String {
    format!("Could not encode the Barktail agent log update. {error}")
}
