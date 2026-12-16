use rustix::{
    fd::{BorrowedFd, OwnedFd},
    fs::{self, AtFlags, Dev, Dir, FileType, Mode, OFlags, Stat},
    io::Errno,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, VecDeque},
    ffi::{CStr, OsStr},
    fs::{File, Metadata},
    io::{self, Read, Seek, SeekFrom},
    os::unix::ffi::OsStrExt,
    path::{Component, Path, PathBuf},
    time::{Duration, SystemTime},
};

const READ_BYTES: u64 = 64 * 1024;
const RECENT_LINES: usize = 100;
const BATCH_LINES: usize = 3_000;
const BATCH_BYTES: u64 = 4 * READ_BYTES;
const MAX_LINE_BYTES: usize = 16 * 1024;
const CHECKPOINT_BYTES: usize = 32;
const MAX_SUBDIRECTORY_DEPTH: usize = 2;
const POLL_INTERVAL: Duration = Duration::from_millis(300);
const DIRECTORY_FLAGS: OFlags = OFlags::RDONLY
    .union(OFlags::DIRECTORY)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);
const LOG_FLAGS: OFlags = OFlags::RDONLY
    .union(OFlags::NOFOLLOW)
    .union(OFlags::NONBLOCK)
    .union(OFlags::NOCTTY)
    .union(OFlags::CLOEXEC);

// Ancestors only need search permission. Opening the directory to scan
// separately also checks that it can be read.
#[cfg(target_os = "linux")]
const SEARCH_FLAGS: OFlags = DIRECTORY_FLAGS.union(OFlags::PATH);
#[cfg(target_os = "macos")]
const SEARCH_FLAGS: OFlags = DIRECTORY_FLAGS.union(OFlags::from_bits_retain(libc::O_SEARCH as u32));
#[cfg(not(any(target_os = "linux", target_os = "macos")))]
const SEARCH_FLAGS: OFlags = DIRECTORY_FLAGS;

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[cfg_attr(feature = "bindings", ts(rename = "TailStatus"))]
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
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

#[derive(Debug, Deserialize, Serialize)]
pub struct Line {
    pub source: String,
    pub text: String,
}

pub fn poll_delay(backlog: bool, consecutive: &mut usize) -> Duration {
    if !backlog {
        *consecutive = 0;
        POLL_INTERVAL
    } else if *consecutive == 3 {
        // Give the receiver time to process updates during a continuous burst.
        *consecutive = 0;
        Duration::from_millis(16)
    } else {
        *consecutive += 1;
        Duration::ZERO
    }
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
    fn observe(
        &mut self,
        parent: BorrowedFd<'_>,
        name: &CStr,
        metadata: &Stat,
        backfill: bool,
    ) -> io::Result<()> {
        let identity = file_identity(metadata);
        if self
            .current
            .as_ref()
            .is_some_and(|tail| tail.identity == identity)
        {
            return Ok(());
        }
        // The name can change between stat and open. Open without following
        // symlinks or waiting on FIFOs, then verify the handle before reading.
        let file = match fs::openat(parent, name, LOG_FLAGS, Mode::empty()) {
            Ok(file) => file,
            Err(Errno::LOOP) => return Ok(()),
            Err(error) => return Err(error.into()),
        };
        let metadata = fs::fstat(&file)?;
        if FileType::from_raw_mode(metadata.st_mode) == FileType::RegularFile
            && file_identity(&metadata) == identity
        {
            let size = u64::try_from(metadata.st_size).unwrap_or_default();
            let next = FileTail::start(File::from(file), identity, size, backfill)?;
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
        let relative = |path: &Path| {
            path.strip_prefix(directory)
                .unwrap_or(path)
                .to_string_lossy()
                .into_owned()
        };
        let mut open_warning = None;
        let backfill = !self.initialized;
        let scan = scan_logs(directory, |parent, name, path, metadata| {
            if let Err(error) = self
                .files
                .entry(path.to_path_buf())
                .or_default()
                .observe(parent, name, metadata, backfill)
            {
                if error.kind() != io::ErrorKind::NotFound {
                    open_warning.get_or_insert_with(|| {
                        format!("Could not open {}: {error}", relative(path))
                    });
                }
            }
        });
        let (scan, waiting) = match scan {
            Ok(scan) => (scan, false),
            Err(error) if error.kind() == io::ErrorKind::NotFound => (LogPaths::default(), true),
            Err(error) => {
                let message = format!("Could not list log files: {error}");
                return (Status::Unavailable { message }, Vec::new());
            }
        };
        let unreadable = |path: &Path| {
            scan.unreadable_directories
                .iter()
                .any(|(folder, _)| path.starts_with(folder))
        };
        let mut warning = scan
            .unreadable_directories
            .first()
            .map(|(folder, error)| {
                format!("Could not list log files in {}: {error}", relative(folder))
            })
            .or(open_warning);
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
                    lines.extend(new_lines.into_iter().map(|text| Line {
                        source: source.clone(),
                        text,
                    }));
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
            Status::Watching {
                files: scan.paths.iter().map(|path| relative(path)).collect(),
                warning,
            }
        };
        (status, lines)
    }
}

#[derive(Default)]
struct LogPaths {
    paths: Vec<PathBuf>,
    unreadable_directories: Vec<(PathBuf, io::Error)>,
}

pub(crate) fn latest_log_modified_at(directory: &Path) -> Option<SystemTime> {
    let mut latest = None;
    scan_logs(directory, |_, _, _, metadata| {
        let seconds = Duration::from_secs(metadata.st_mtime.unsigned_abs());
        let time = if metadata.st_mtime < 0 {
            SystemTime::UNIX_EPOCH.checked_sub(seconds)
        } else {
            SystemTime::UNIX_EPOCH.checked_add(seconds)
        };
        let nanos = Duration::new(0, metadata.st_mtime_nsec as u32);
        latest = latest.max(time.and_then(|time| time.checked_add(nanos)));
    })
    .ok()?;
    latest
}

fn open_log_directory(path: &Path) -> io::Result<OwnedFd> {
    if path.as_os_str().is_empty() {
        return Err(Errno::NOENT.into());
    }
    let start = if path.is_absolute() { "/" } else { "." };
    let mut parent = fs::open(start, SEARCH_FLAGS, Mode::empty())?;
    let mut prefix = PathBuf::new();
    // Keep each parent open as we descend so a concurrent rename cannot
    // redirect the scan through a symlink.
    for component in path.components() {
        let name = component.as_os_str();
        prefix.push(name);
        if matches!(component, Component::RootDir | Component::CurDir) {
            continue;
        }
        parent = match fs::openat(&parent, name, SEARCH_FLAGS, Mode::empty()) {
            Ok(child) => child,
            Err(error) => {
                if error == Errno::LOOP
                    || (error == Errno::NOTDIR
                        && fs::statat(&parent, name, AtFlags::SYMLINK_NOFOLLOW).is_ok_and(|stat| {
                            FileType::from_raw_mode(stat.st_mode) == FileType::Symlink
                        }))
                {
                    return Err(io::Error::new(
                        io::ErrorKind::NotADirectory,
                        format!(
                            "The log directory path contains a symbolic link at {}.",
                            prefix.display()
                        ),
                    ));
                }
                return Err(error.into());
            }
        };
    }
    Ok(fs::openat(&parent, ".", DIRECTORY_FLAGS, Mode::empty())?)
}

fn scan_logs(
    directory: &Path,
    mut visit: impl FnMut(BorrowedFd<'_>, &CStr, &Path, &Stat),
) -> io::Result<LogPaths> {
    let directory = directory.components().as_path();
    let mut scan = LogPaths::default();
    scan_log_directory(
        open_log_directory(directory)?,
        directory,
        MAX_SUBDIRECTORY_DEPTH,
        &mut scan,
        &mut visit,
    )?;
    scan.paths.sort_unstable();
    Ok(scan)
}

fn scan_log_directory(
    handle: OwnedFd,
    directory: &Path,
    remaining_depth: usize,
    scan: &mut LogPaths,
    visit: &mut impl FnMut(BorrowedFd<'_>, &CStr, &Path, &Stat),
) -> io::Result<()> {
    let mut entries = Dir::new(handle)?;
    while let Some(entry) = entries.read() {
        let entry = entry?;
        let name = entry.file_name();
        if matches!(name.to_bytes(), b"." | b"..") {
            continue;
        }
        let filename = OsStr::from_bytes(name.to_bytes());
        let log_name = Path::new(filename).extension() == Some(OsStr::new("log"));
        let file_type = entry.file_type();
        let may_be_directory =
            remaining_depth > 0 && matches!(file_type, FileType::Directory | FileType::Unknown);
        let may_be_log = log_name && matches!(file_type, FileType::RegularFile | FileType::Unknown);
        if !may_be_directory && !may_be_log {
            continue;
        }
        let parent = entries.fd()?;
        // Some filesystems provide no type in their directory entries. Also
        // recheck a potential log before opening its name for reading.
        let metadata = if matches!(file_type, FileType::Unknown | FileType::RegularFile) {
            match fs::statat(parent, name, AtFlags::SYMLINK_NOFOLLOW) {
                Ok(stat) => Some(stat),
                Err(Errno::NOENT) => continue,
                Err(error) => return Err(error.into()),
            }
        } else {
            None
        };
        let file_type = metadata
            .as_ref()
            .map_or(file_type, |stat| FileType::from_raw_mode(stat.st_mode));
        if file_type == FileType::Directory && remaining_depth > 0 {
            let path = directory.join(filename);
            match fs::openat(parent, name, DIRECTORY_FLAGS, Mode::empty()) {
                Ok(child) => {
                    if let Err(error) =
                        scan_log_directory(child, &path, remaining_depth - 1, scan, visit)
                    {
                        scan.unreadable_directories.push((path, error));
                    }
                }
                Err(Errno::NOENT | Errno::NOTDIR | Errno::LOOP) => {}
                Err(error) => scan.unreadable_directories.push((path, error.into())),
            }
        } else if let Some(stat) =
            metadata.filter(|_| log_name && file_type == FileType::RegularFile)
        {
            let path = directory.join(filename);
            visit(parent, name, &path, &stat);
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
    fn start(
        mut file: File,
        identity: FileIdentity,
        size: u64,
        backfill: bool,
    ) -> io::Result<Self> {
        let offset = if backfill {
            size.saturating_sub(READ_BYTES)
        } else {
            0
        };
        let mut checkpoint = vec![0; offset.min(CHECKPOINT_BYTES as u64) as usize];
        file.seek(SeekFrom::Start(offset - checkpoint.len() as u64))?;
        file.read_exact(&mut checkpoint)?;

        Ok(Self {
            file,
            initial_end: backfill.then_some(size),
            retired_end: None,
            identity,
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

type FileIdentity = (Dev, u64);

fn file_identity(metadata: &Stat) -> FileIdentity {
    (metadata.st_dev, metadata.st_ino)
}

#[cfg(test)]
mod tests;
