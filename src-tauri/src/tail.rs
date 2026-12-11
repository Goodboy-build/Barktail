use crate::cloud_logging::{self, CloudLogSummary};
use serde::Serialize;
use std::{
    collections::HashMap,
    ffi::OsStr,
    fs::{self, File, Metadata},
    io::{self, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

const READ_BYTES: u64 = 64 * 1024;
const RECENT_LINES: usize = 100;
const MAX_LINE_BYTES: usize = 16 * 1024;
const CHECKPOINT_BYTES: usize = 32;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Status {
    WaitingForDirectory,
    Watching {
        files: Vec<String>,
        warning: Option<String>,
    },
    Unavailable {
        message: String,
    },
}

#[derive(Debug, Serialize)]
pub struct Line {
    pub source: String,
    pub text: String,
    #[serde(rename = "cloudEntry", skip_serializing_if = "Option::is_none")]
    pub cloud_entry: Option<CloudLogSummary>,
}

#[derive(Default)]
pub struct Tail {
    files: HashMap<PathBuf, FileTail>,
}

impl Tail {
    pub fn poll(&mut self, directory: &Path) -> (Status, Vec<Line>) {
        let paths = match log_paths(directory) {
            Ok(paths) => paths,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                self.files.clear();
                return (Status::WaitingForDirectory, Vec::new());
            }
            Err(error) => {
                let message = format!("Could not list log files: {error}");
                return (Status::Unavailable { message }, Vec::new());
            }
        };

        self.files
            .retain(|path, _| paths.binary_search(path).is_ok());
        let mut lines = Vec::new();
        let mut files = Vec::with_capacity(paths.len());
        let mut warning = None;

        // Files seen in the same scan are read in filename order.
        for path in &paths {
            let source = path.file_name().unwrap_or_default().to_string_lossy();
            match self.read_log(path) {
                Ok(new_lines) => lines.extend(new_lines.into_iter().map(|text| Line {
                    source: source.to_string(),
                    cloud_entry: cloud_logging::summarize(&text),
                    text,
                })),
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => {
                    warning.get_or_insert_with(|| format!("Could not read {source}: {error}"));
                }
            }
            files.push(source.into_owned());
        }

        (Status::Watching { files, warning }, lines)
    }

    fn read_log(&mut self, path: &Path) -> io::Result<Vec<String>> {
        let mut file = File::open(path)?;
        let metadata = file.metadata()?;
        if !metadata.is_file() {
            return Ok(Vec::new());
        }

        if let Some(tail) = self.files.get_mut(path) {
            if tail.can_continue(&mut file, &metadata)? {
                return tail.read(&mut file);
            }
        }

        let mut tail = FileTail::start(&mut file, &metadata)?;
        let mut lines = tail.read(&mut file)?;
        lines.drain(..lines.len().saturating_sub(RECENT_LINES));
        self.files.insert(path.to_path_buf(), tail);
        Ok(lines)
    }
}

fn log_paths(directory: &Path) -> io::Result<Vec<PathBuf>> {
    let mut paths = Vec::new();
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let path = entry.path();
        if path.extension() == Some(OsStr::new("log")) && entry.file_type()?.is_file() {
            paths.push(path);
        }
    }
    paths.sort_unstable();
    Ok(paths)
}

struct FileTail {
    identity: FileIdentity,
    offset: u64,
    checkpoint: Vec<u8>,
    pending: Vec<u8>,
    skip_partial: bool,
    line_truncated: bool,
}

impl FileTail {
    fn start(file: &mut File, metadata: &Metadata) -> io::Result<Self> {
        let offset = metadata.len().saturating_sub(READ_BYTES);
        let mut checkpoint = vec![0; offset.min(CHECKPOINT_BYTES as u64) as usize];
        file.seek(SeekFrom::Start(offset - checkpoint.len() as u64))?;
        file.read_exact(&mut checkpoint)?;

        Ok(Self {
            identity: file_identity(metadata),
            offset,
            skip_partial: checkpoint.last().is_some_and(|byte| *byte != b'\n'),
            checkpoint,
            pending: Vec::new(),
            line_truncated: false,
        })
    }

    fn can_continue(&self, file: &mut File, metadata: &Metadata) -> io::Result<bool> {
        if self.identity != file_identity(metadata) || metadata.len() < self.offset {
            return Ok(false);
        }

        // A log can be truncated and grow past the last offset between polls.
        let mut previous_bytes = [0; CHECKPOINT_BYTES];
        let previous_bytes = &mut previous_bytes[..self.checkpoint.len()];
        file.seek(SeekFrom::Start(self.offset - self.checkpoint.len() as u64))?;
        match file.read_exact(previous_bytes) {
            Ok(()) => Ok(previous_bytes == self.checkpoint),
            Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => Ok(false),
            Err(error) => Err(error),
        }
    }

    fn read(&mut self, file: &mut File) -> io::Result<Vec<String>> {
        file.seek(SeekFrom::Start(self.offset))?;
        let mut bytes = Vec::new();
        file.take(READ_BYTES).read_to_end(&mut bytes)?;
        self.offset += bytes.len() as u64;

        let suffix = &bytes[bytes.len().saturating_sub(CHECKPOINT_BYTES)..];
        let retained = CHECKPOINT_BYTES - suffix.len();
        self.checkpoint
            .drain(..self.checkpoint.len().saturating_sub(retained));
        self.checkpoint.extend_from_slice(suffix);

        let mut lines = Vec::new();
        for fragment in bytes.split_inclusive(|byte| *byte == b'\n') {
            let body = fragment.strip_suffix(b"\n");
            if self.skip_partial {
                self.skip_partial = body.is_none();
                continue;
            }

            let bytes = body.unwrap_or(fragment);
            let remaining = MAX_LINE_BYTES - self.pending.len();
            self.pending
                .extend_from_slice(&bytes[..bytes.len().min(remaining)]);
            self.line_truncated |= bytes.len() > remaining;

            if body.is_some() {
                let text = self.pending.strip_suffix(b"\r").unwrap_or(&self.pending);
                let mut text = String::from_utf8_lossy(text).into_owned();
                if self.line_truncated {
                    text.push_str(" … [line truncated]");
                }
                lines.push(text);
                self.pending.clear();
                self.line_truncated = false;
            }
        }
        Ok(lines)
    }
}

#[cfg(unix)]
type FileIdentity = (u64, u64);

#[cfg(unix)]
fn file_identity(metadata: &Metadata) -> FileIdentity {
    use std::os::unix::fs::MetadataExt;
    (metadata.dev(), metadata.ino())
}

#[cfg(not(unix))]
type FileIdentity = Option<std::time::SystemTime>;

#[cfg(not(unix))]
fn file_identity(metadata: &Metadata) -> FileIdentity {
    metadata.created().ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs::OpenOptions, io::Write};
    use tempfile::tempdir;

    #[test]
    fn waits_for_directory_and_reads_appends_without_replaying() {
        let workspace = tempdir().unwrap();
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
    fn reads_new_content_after_rotation_or_truncation() {
        let directory = tempdir().unwrap();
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
        let directory = tempdir().unwrap();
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
}
