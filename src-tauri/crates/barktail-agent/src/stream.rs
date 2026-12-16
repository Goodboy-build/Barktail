use barktail_reader::{
    protocol::{Frame, MAX_FRAME_BYTES},
    tail::{poll_delay, FileSelection, Line, Status, Tail},
};
use std::{
    io::{self, Write},
    path::Path,
    sync::mpsc::{self, RecvTimeoutError},
    thread,
    time::{Duration, Instant},
};

const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(4);
const UPDATE_TARGET_BYTES: usize = 1024 * 1024;
// Frame::Update, assembled from the encoded status and encoded lines so we
// can split batches without serializing any line twice.
const UPDATE_START: &[u8] = br#"{"kind":"update","status":"#;
const LINES_START: &[u8] = br#","lines":["#;
const UPDATE_END: &[u8] = b"]}";
const MAX_STATUS_BYTES: usize =
    MAX_FRAME_BYTES - UPDATE_START.len() - LINES_START.len() - UPDATE_END.len();
const FILE_LIST_WARNING: &str =
    "The log file list is too large to display in full. Log streaming continues for the directory.";
const STATUS_WARNING: &str =
    "The log reader could not send the full status over SSH. Log streaming continues.";

pub fn run(
    directory: &Path,
    selected: FileSelection,
    input: io::Stdin,
    output: &mut impl Write,
) -> Result<(), String> {
    if !directory.is_absolute() || directory.as_os_str().as_encoded_bytes().contains(&0) {
        return Err("Expected an absolute path for the log directory.".into());
    }

    // Keep the reader and its cursors alive across file selection changes.
    // Closing stdin disconnects the channel and wakes an idle poller.
    let (files, changes) = mpsc::sync_channel::<FileSelection>(1);
    thread::Builder::new()
        .name("barktail-agent-input".into())
        .spawn(move || {
            let mut input = input.lock();
            while let Ok(selected) = crate::read_request(&mut input) {
                if files.send(selected).is_err() {
                    break;
                }
            }
        })
        .map_err(|error| format!("Could not monitor the Barktail agent input. {error}"))?;

    let mut tail = Tail::default();
    tail.set_files(selected);
    let mut previous_status = None;
    let mut consecutive = 0;
    let mut heartbeat = Instant::now() + HEARTBEAT_INTERVAL;
    loop {
        let (status, lines) = tail.poll(directory);
        let changed = previous_status.as_ref() != Some(&status);
        if changed || !lines.is_empty() {
            write_update(output, changed.then_some(&status), lines)?;
            previous_status = Some(status);
            heartbeat = Instant::now() + HEARTBEAT_INTERVAL;
        } else if Instant::now() >= heartbeat {
            let frame = serde_json::to_vec(&Frame::Heartbeat).map_err(encode_error)?;
            write_frame(output, &frame)?;
            heartbeat = Instant::now() + HEARTBEAT_INTERVAL;
        }

        match changes.recv_timeout(poll_delay(tail.has_backlog(), &mut consecutive)) {
            Ok(files) => tail.set_files(changes.try_iter().last().unwrap_or(files)),
            Err(RecvTimeoutError::Disconnected) => return Ok(()),
            Err(RecvTimeoutError::Timeout) => {}
        }
    }
}

fn write_update(
    output: &mut impl Write,
    status: Option<&Status>,
    lines: Vec<Line>,
) -> Result<(), String> {
    let mut frame = Vec::new();
    start_update(&mut frame, status)?;
    let mut can_split = status.is_some();
    let mut has_lines = false;
    let mut encoded_line = Vec::new();
    for line in lines {
        encoded_line.clear();
        serde_json::to_writer(&mut encoded_line, &line).map_err(encode_error)?;
        let frame_bytes =
            frame.len() + usize::from(has_lines) + encoded_line.len() + UPDATE_END.len();
        if can_split && frame_bytes > UPDATE_TARGET_BYTES {
            frame.extend_from_slice(UPDATE_END);
            write_frame(output, &frame)?;
            frame.clear();
            start_update(&mut frame, None)?;
            has_lines = false;
        }
        if has_lines {
            frame.push(b',');
        }
        frame.extend_from_slice(&encoded_line);
        has_lines = true;
        can_split = true;
    }
    frame.extend_from_slice(UPDATE_END);
    write_frame(output, &frame)
}

fn start_update(frame: &mut Vec<u8>, status: Option<&Status>) -> Result<(), String> {
    frame.extend_from_slice(UPDATE_START);
    if let Some(status) = status {
        if !try_write_status(frame, status)? {
            let bounded = shorten_status(status)?;
            serde_json::to_writer(&mut *frame, &bounded).map_err(encode_error)?;
        }
    } else {
        frame.extend_from_slice(b"null");
    }
    frame.extend_from_slice(LINES_START);
    Ok(())
}

// Stop at the transport limit instead of allocating an oversized status and
// discovering the problem after serialization.
fn try_write_status(bytes: &mut Vec<u8>, status: &Status) -> Result<bool, String> {
    let start = bytes.len();
    let writer = StatusWriter {
        bytes,
        limit: start + MAX_STATUS_BYTES,
    };
    match serde_json::to_writer(writer, status) {
        Ok(()) => Ok(true),
        Err(error) if error.io_error_kind() == Some(io::ErrorKind::WriteZero) => {
            bytes.truncate(start);
            Ok(false)
        }
        Err(error) => Err(encode_error(error)),
    }
}

struct StatusWriter<'a> {
    bytes: &'a mut Vec<u8>,
    limit: usize,
}

impl Write for StatusWriter<'_> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if self.bytes.len() + bytes.len() > self.limit {
            return Ok(0);
        }
        self.bytes.write(bytes)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn shorten_status(status: &Status) -> Result<Status, String> {
    let Status::Watching { files, warning } = status else {
        return Ok(Status::Unavailable {
            message: "The log reader could not send the full error message over SSH.".into(),
        });
    };
    let warning = warning.as_ref().map_or_else(
        || FILE_LIST_WARNING.to_owned(),
        |warning| format!("{warning}\n{FILE_LIST_WARNING}"),
    );
    let mut bounded = Status::Watching {
        files: Vec::new(),
        warning: Some(warning),
    };
    let mut encoded = Vec::new();
    if !try_write_status(&mut encoded, &bounded)? {
        bounded = Status::Watching {
            files: Vec::new(),
            warning: Some(STATUS_WARNING.into()),
        };
        serde_json::to_writer(&mut encoded, &bounded).map_err(encode_error)?;
    }

    let mut status_bytes = encoded.len();
    if let Status::Watching { files: kept, .. } = &mut bounded {
        for file in files {
            encoded.clear();
            serde_json::to_writer(&mut encoded, file).map_err(encode_error)?;
            let next_size = status_bytes + usize::from(!kept.is_empty()) + encoded.len();
            if next_size > MAX_STATUS_BYTES {
                break;
            }
            kept.push(file.clone());
            status_bytes = next_size;
        }
    }
    Ok(bounded)
}

fn write_frame(output: &mut impl Write, bytes: &[u8]) -> Result<(), String> {
    if bytes.len() > MAX_FRAME_BYTES {
        return Err("The Barktail agent log update was too large.".into());
    }
    output
        .write_all(bytes)
        .and_then(|_| output.write_all(b"\n"))
        .and_then(|_| output.flush())
        .map_err(|error| format!("Could not send the Barktail agent log update. {error}"))
}

fn encode_error(error: serde_json::Error) -> String {
    format!("Could not encode the Barktail agent log update. {error}")
}

#[cfg(test)]
mod tests;
