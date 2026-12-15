use crate::cloud_logging::{self, CloudLogSummary};
use serde::Serialize;
use std::{
    collections::{BTreeMap, VecDeque},
    ffi::OsStr,
    fs::{self, File, Metadata},
    io::{self, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

const READ_BYTES: u64 = 64 * 1024;
const RECENT_LINES: usize = 100;
const BATCH_LINES: usize = 3_000;
const BATCH_BYTES: u64 = 4 * READ_BYTES;
const MAX_LINE_BYTES: usize = 16 * 1024;
const CHECKPOINT_BYTES: usize = 32;
const MAX_SUBDIRECTORY_DEPTH: usize = 2;

#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(rename = "TailStatus"))]
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Status {
    WaitingForDirectory,
    Watching {
        files: Vec<String>,
        warning: Option<String>,
    },
    Unavailable {
        message: String,
    },
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(rename = "StreamedLogLine"))]
#[cfg_attr(test, ts(optional_fields))]
#[derive(Debug, Serialize)]
pub(crate) struct Line {
    pub source: String,
    pub text: String,
    #[serde(rename = "cloudEntry", skip_serializing_if = "Option::is_none")]
    pub cloud_entry: Option<CloudLogSummary>,
}

#[derive(Default)]
pub struct Tail {
    files: BTreeMap<PathBuf, TrackedLog>,
    resume_at: usize,
    initialized: bool,
    backlog: bool,
}

// Hold each inode until its last complete line has been consumed. Multiple
// rotations can occur while an earlier generation is still catching up.
#[derive(Default)]
struct TrackedLog {
    current: Option<FileTail>,
    rotated: VecDeque<FileTail>,
}

impl TrackedLog {
    fn observe(&mut self, path: &Path, backfill: bool) -> io::Result<()> {
        let metadata = fs::symlink_metadata(path)?;
        if !metadata.is_file()
            || self
                .current
                .as_ref()
                .is_some_and(|tail| tail.identity == file_identity(&metadata))
        {
            return Ok(());
        }
        let file = File::open(path)?;
        let metadata = file.metadata()?;
        if metadata.is_file() {
            let next = FileTail::start(file, &metadata, backfill)?;
            self.retire();
            self.current = Some(next);
        }
        Ok(())
    }

    fn retire(&mut self) {
        if let Some(mut old) = self.current.take() {
            // A writer may keep the old handle open indefinitely. Drain what
            // was present at rotation, then give the replacement its turn.
            old.retired_end = old.file.metadata().ok().map(|metadata| metadata.len());
            self.rotated.push_back(old);
        }
    }

    fn read(&mut self, line_limit: usize, remaining: &mut u64) -> io::Result<(Vec<String>, bool)> {
        while let Some(old) = self.rotated.front_mut() {
            let (lines, more) = old.read(line_limit, remaining)?;
            if !more {
                self.rotated.pop_front();
            }
            if more || !lines.is_empty() {
                return Ok((lines, !self.rotated.is_empty() || self.current.is_some()));
            }
        }
        match &mut self.current {
            Some(current) => current.read(line_limit, remaining),
            None => Ok((Vec::new(), false)),
        }
    }
}

impl Tail {
    pub fn has_backlog(&self) -> bool {
        self.backlog
    }

    pub fn poll(&mut self, directory: &Path) -> (Status, Vec<Line>) {
        self.backlog = false;
        let (scan, waiting) = match log_paths(directory) {
            Ok(scan) => (scan, false),
            Err(error) if error.kind() == io::ErrorKind::NotFound => (LogPaths::default(), true),
            Err(error) => {
                let message = format!("Could not list log files: {error}");
                return (Status::Unavailable { message }, Vec::new());
            }
        };
        let relative = |path: &Path| {
            path.strip_prefix(directory)
                .unwrap_or(path)
                .to_string_lossy()
                .into_owned()
        };
        let unreadable = |path: &Path| {
            scan.unreadable_directories
                .iter()
                .any(|(folder, _)| path.starts_with(folder))
        };
        let mut warning = scan.unreadable_directories.first().map(|(folder, error)| {
            format!("Could not list log files in {}: {error}", relative(folder))
        });
        let mut files = Vec::with_capacity(scan.paths.len());
        for path in &scan.paths {
            let source = relative(path);
            if let Err(error) = self
                .files
                .entry(path.clone())
                .or_default()
                .observe(path, !self.initialized)
            {
                if error.kind() != io::ErrorKind::NotFound {
                    warning.get_or_insert_with(|| format!("Could not open {source}: {error}"));
                }
            }
            files.push(source);
        }
        self.initialized = true;
        for (path, log) in &mut self.files {
            if scan.paths.binary_search(path).is_err() && !unreadable(path) {
                log.retire();
            }
        }

        // Give each path one chunk per round. Resume with the next path when
        // a large burst fills a channel batch so quiet files still get a turn.
        let mut lines = Vec::new();
        let mut remaining = BATCH_BYTES;
        let mut paths: Vec<_> = self.files.iter_mut().collect();
        let count = paths.len();
        if count > 0 {
            paths.rotate_left(self.resume_at % count);
        }
        let start = std::mem::take(&mut self.resume_at);
        for (index, (path, log)) in paths.into_iter().enumerate() {
            // Reserve enough room for an entire initial history window.
            if remaining < READ_BYTES || BATCH_LINES - lines.len() < RECENT_LINES {
                self.resume_at = (start + index) % count;
                self.backlog = true;
                break;
            }
            if unreadable(path) {
                continue;
            }
            match log.read(BATCH_LINES - lines.len(), &mut remaining) {
                Ok((new_lines, more)) => {
                    self.backlog |= more;
                    if new_lines.is_empty() {
                        continue;
                    }
                    let source = relative(path);
                    for text in new_lines {
                        lines.push(Line {
                            source: source.clone(),
                            cloud_entry: cloud_logging::summarize(&text),
                            text,
                        });
                    }
                }
                Err(error) => {
                    warning.get_or_insert_with(|| {
                        format!("Could not read {}: {error}", relative(path))
                    });
                }
            }
        }
        self.files
            .retain(|_, log| log.current.is_some() || !log.rotated.is_empty());
        let status = if waiting {
            Status::WaitingForDirectory
        } else {
            Status::Watching { files, warning }
        };
        (status, lines)
    }
}

#[derive(Default)]
pub struct LogPaths {
    pub paths: Vec<PathBuf>,
    unreadable_directories: Vec<(PathBuf, io::Error)>,
}

pub fn log_paths(directory: &Path) -> io::Result<LogPaths> {
    let directory = directory.components().as_path();
    let prefixes: Vec<_> = directory
        .ancestors()
        .filter(|path| !path.as_os_str().is_empty())
        .collect();
    // Check parents before accessing any entries inside them.
    for path in prefixes.into_iter().rev() {
        if fs::symlink_metadata(path)?.is_symlink() {
            return Err(io::Error::new(
                io::ErrorKind::NotADirectory,
                format!(
                    "The log directory path contains a symbolic link at {}.",
                    path.display()
                ),
            ));
        }
    }

    let mut scan = LogPaths::default();
    scan_log_directory(directory, MAX_SUBDIRECTORY_DEPTH, &mut scan)?;
    scan.paths.sort_unstable();
    Ok(scan)
}

fn scan_log_directory(
    directory: &Path,
    remaining_depth: usize,
    scan: &mut LogPaths,
) -> io::Result<()> {
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let file_type = match entry.file_type() {
            Ok(file_type) => file_type,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        };
        let path = entry.path();
        if file_type.is_dir() && remaining_depth > 0 {
            match scan_log_directory(&path, remaining_depth - 1, scan) {
                Ok(()) => {}
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
                    ) => {}
                Err(error) => scan.unreadable_directories.push((path, error)),
            }
        } else if file_type.is_file() && path.extension() == Some(OsStr::new("log")) {
            scan.paths.push(path);
        }
    }
    Ok(())
}

struct FileTail {
    file: File,
    initial_end: Option<u64>,
    retired_end: Option<u64>,
    identity: FileIdentity,
    offset: u64,
    checkpoint: Vec<u8>,
    pending: Vec<u8>,
    skip_partial: bool,
    line_truncated: bool,
}

impl FileTail {
    fn start(mut file: File, metadata: &Metadata, backfill: bool) -> io::Result<Self> {
        let offset = if backfill {
            metadata.len().saturating_sub(READ_BYTES)
        } else {
            0
        };
        let mut checkpoint = vec![0; offset.min(CHECKPOINT_BYTES as u64) as usize];
        file.seek(SeekFrom::Start(offset - checkpoint.len() as u64))?;
        file.read_exact(&mut checkpoint)?;

        Ok(Self {
            file,
            initial_end: backfill.then_some(metadata.len()),
            retired_end: None,
            identity: file_identity(metadata),
            offset,
            skip_partial: checkpoint.last().is_some_and(|byte| *byte != b'\n'),
            checkpoint,
            pending: Vec::new(),
            line_truncated: false,
        })
    }

    fn can_continue(&mut self, metadata: &Metadata) -> io::Result<bool> {
        let file = &mut self.file;
        if metadata.len() < self.offset {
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

    fn read(&mut self, line_limit: usize, remaining: &mut u64) -> io::Result<(Vec<String>, bool)> {
        let metadata = self.file.metadata()?;
        if !self.can_continue(&metadata)? {
            self.offset = 0;
            self.pending.clear();
            self.checkpoint.clear();
            self.skip_partial = false;
            self.line_truncated = false;
            self.initial_end = None;
        }

        // A newly discovered file may wait for its turn in a large scan.
        // Apply the history cap only to bytes that predate the subscription.
        let end = self
            .retired_end
            .unwrap_or(metadata.len())
            .min(metadata.len());
        let available = end.saturating_sub(self.offset);
        let window = self.initial_end.map_or(READ_BYTES, |end| end - self.offset);
        let limit = available.min(window).min(*remaining);
        let mut bytes = Vec::new();
        self.file.seek(SeekFrom::Start(self.offset))?;
        (&mut self.file).take(limit).read_to_end(&mut bytes)?;
        let mut consumed = 0;
        let mut lines = Vec::new();
        for fragment in bytes.split_inclusive(|byte| *byte == b'\n') {
            consumed += fragment.len();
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
                if self.initial_end.is_none() && lines.len() == line_limit {
                    break;
                }
            }
        }

        self.offset += consumed as u64;
        *remaining -= consumed as u64;
        let suffix = &bytes[consumed.saturating_sub(CHECKPOINT_BYTES)..consumed];
        let retained = CHECKPOINT_BYTES - suffix.len();
        self.checkpoint
            .drain(..self.checkpoint.len().saturating_sub(retained));
        self.checkpoint.extend_from_slice(suffix);

        if self.initial_end.take().is_some() {
            lines.drain(..lines.len().saturating_sub(RECENT_LINES));
        }
        Ok((lines, self.offset < end))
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
mod tests;
