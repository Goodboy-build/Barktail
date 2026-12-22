use rustix::{
    fd::{AsFd, BorrowedFd, OwnedFd},
    fs::{self, AtFlags, Dev, Dir, FileType, Mode, OFlags, Stat},
    io::Errno,
    process::{getrlimit, Resource},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    ffi::{CStr, OsStr},
    fs::{File, Metadata},
    io::{self, Read, Seek, SeekFrom},
    os::unix::fs::MetadataExt,
    path::{Component, Path, PathBuf},
    sync::{
        atomic::{AtomicUsize, Ordering},
        LazyLock,
    },
    time::{Duration, SystemTime},
};

pub mod history;

const READ_BYTES: u64 = 64 * 1024;
const RECENT_LINES: usize = 100;
const BATCH_LINES: usize = 3_000;
const BATCH_BYTES: u64 = 4 * READ_BYTES;
const MAX_LINE_BYTES: usize = 16 * 1024;
const MAX_PENDING_ROTATIONS: usize = 32;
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
    pub position: LogPosition,
    // History pages and older agents omit this field.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub live: Option<bool>,
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct LogPosition {
    pub file: String,
    pub start: u64,
    pub end: u64,
    pub check: u32,
}

fn file_key(metadata: &Metadata) -> String {
    format!("{:x}:{:x}", metadata.dev(), metadata.ino())
}

fn line_check(bytes: &[u8]) -> u32 {
    bytes
        .iter()
        .take(CHECKPOINT_BYTES)
        .fold(0_u32, |hash, byte| {
            hash.wrapping_mul(31).wrapping_add(u32::from(*byte))
        })
}

fn line_text(bytes: &[u8], truncated: bool) -> String {
    let mut text = String::from_utf8_lossy(bytes.strip_suffix(b"\r").unwrap_or(bytes)).into_owned();
    if truncated {
        text.push_str(" … [line truncated]");
    }
    text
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

// None follows all paths, including new ones. An empty set only lists files.
pub type FileSelection = Option<BTreeSet<String>>;

#[derive(Default)]
pub struct Tail {
    selected: FileSelection,
    files: BTreeMap<PathBuf, TrackedLog>,
    resume_at: usize,
    initialized: bool,
    backlog: bool,
}

// All panes share the process descriptor limit. Leave at least half for Git,
// SSH, directory scans, settings and the webview, even during pane switches.
static HANDLE_LIMIT: LazyLock<usize> = LazyLock::new(|| {
    let limit = getrlimit(Resource::Nofile).current.unwrap_or(u64::MAX);
    (limit / 2).min(256) as usize
});
static HELD_FILES: AtomicUsize = AtomicUsize::new(0);

struct HeldFile(File);

impl HeldFile {
    fn keep(file: File, active: bool) -> Option<Self> {
        // Leave slots for changed files, incomplete lines and pending rotations
        // even when a large history of idle logs was discovered at startup.
        let limit = if active {
            *HANDLE_LIMIT
        } else {
            *HANDLE_LIMIT / 2
        };
        HELD_FILES
            .try_update(Ordering::Relaxed, Ordering::Relaxed, |count| {
                (count < limit).then_some(count + 1)
            })
            .ok()
            .map(|_| Self(file))
    }
}

impl Drop for HeldFile {
    fn drop(&mut self) {
        HELD_FILES.fetch_sub(1, Ordering::Relaxed);
    }
}

#[derive(PartialEq)]
struct Revision {
    size: i64,
    modified: (i64, u32),
    changed: (i64, u32),
}

impl From<&Stat> for Revision {
    fn from(stat: &Stat) -> Self {
        Self {
            size: stat.st_size,
            modified: (stat.st_mtime, stat.st_mtime_nsec as u32),
            changed: (stat.st_ctime, stat.st_ctime_nsec as u32),
        }
    }
}

struct CurrentLog {
    identity: FileIdentity,
    revision: Revision,
    needs_read: bool,
    handle: Option<HeldFile>,
    cursor: FileTail,
}

// A name can change between stat and open. Never follow a symlink or block on
// a FIFO, and only use the handle if it still refers to the scanned inode.
fn open_log(
    parent: impl AsFd,
    name: impl rustix::path::Arg,
    identity: FileIdentity,
) -> io::Result<Option<(File, Stat)>> {
    let file = match fs::openat(parent, name, LOG_FLAGS, Mode::empty()) {
        Ok(file) => file,
        Err(Errno::LOOP | Errno::NOENT) => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    let metadata = fs::fstat(&file)?;
    if FileType::from_raw_mode(metadata.st_mode) != FileType::RegularFile
        || file_identity(&metadata) != identity
    {
        return Ok(None);
    }
    Ok(Some((File::from(file), metadata)))
}

// When the descriptor budget was full at the last scan, the writer may have
// appended more bytes before renaming the file. Find that same inode even if
// its new name no longer ends in .log. Never follow a link to an archive.
fn reopen_rotated(path: &Path, identity: FileIdentity) -> io::Result<Option<File>> {
    let parent = path.parent().expect("scanned log has a parent");
    let directory = match open_log_directory(parent) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        result => result?,
    };
    let mut entries = Dir::new(directory)?;
    while let Some(entry) = entries.read() {
        let entry = entry?;
        if entry.ino() != identity.1
            || !matches!(entry.file_type(), FileType::RegularFile | FileType::Unknown)
        {
            continue;
        }
        if let Some((file, _)) = open_log(entries.fd()?, entry.file_name(), identity)? {
            return Ok(Some(file));
        }
    }
    Ok(None)
}

#[derive(Default)]
struct TrackedLog {
    current: Option<CurrentLog>,
    rotated: VecDeque<CurrentLog>,
    paused: bool,
}

impl TrackedLog {
    fn pause(&mut self) {
        self.paused = true;
        self.rotated.clear();
        if let Some(log) = &mut self.current {
            log.handle = None;
        }
    }

    fn observe(
        &mut self,
        parent: BorrowedFd<'_>,
        name: &CStr,
        metadata: &Stat,
        backfill: bool,
    ) -> io::Result<()> {
        let identity = file_identity(metadata);
        let resuming = self.paused;
        if resuming {
            // Resume from the saved cursor for small appends. For a replacement
            // or a large gap, use the same bounded preview as a first scan.
            let size = u64::try_from(metadata.st_size).unwrap_or_default();
            if let Some(log) = &mut self.current {
                if log.identity == identity
                    && size
                        .checked_sub(log.cursor.offset)
                        .is_some_and(|gap| gap <= READ_BYTES)
                {
                    log.cursor.initial_end = Some(size);
                    log.needs_read = true;
                } else {
                    self.current = None;
                }
            }
        }
        if let Some(log) = self.current.as_mut().filter(|log| log.identity == identity) {
            self.paused = false;
            let revision = Revision::from(metadata);
            log.needs_read |= log.revision != revision;
            log.revision = revision;
            return Ok(());
        }
        if let Some((mut file, metadata)) = open_log(parent, name, identity)? {
            let backfill = backfill || resuming;
            let size = u64::try_from(metadata.st_size).unwrap_or_default();
            let cursor = FileTail::start(&mut file, size, backfill)?;
            self.paused = false;
            self.retire();
            self.current = Some(CurrentLog {
                identity,
                revision: Revision::from(&metadata),
                needs_read: true,
                handle: HeldFile::keep(file, !backfill),
                cursor,
            });
        }
        Ok(())
    }

    fn retire(&mut self) {
        if let Some(mut log) = self.current.take() {
            // A writer may keep the old handle open indefinitely. Drain what
            // was present at rotation, then give the replacement its turn.
            if let Some(file) = &log.handle {
                log.cursor.retired_end = file.0.metadata().ok().map(|metadata| metadata.len());
            }
            self.rotated.push_back(log);
        }
    }

    fn read(
        &mut self,
        path: &Path,
        line_limit: usize,
        remaining: &mut u64,
    ) -> io::Result<(Vec<FileLine>, bool)> {
        while let Some(mut old) = self.rotated.pop_front() {
            let mut reopened;
            let file = if let Some(file) = &mut old.handle {
                &mut file.0
            } else {
                let Some(mut file) = reopen_rotated(path, old.identity)? else {
                    continue;
                };
                let metadata = file.metadata()?;
                // Inode numbers can be reused after deletion. An unrelated
                // archive must never be treated as a rewritten live file.
                if !old.cursor.can_continue(&mut file, &metadata)? {
                    continue;
                }
                old.cursor.retired_end.get_or_insert(metadata.len());
                reopened = file;
                &mut reopened
            };
            let (lines, more) = old.cursor.read(file, line_limit, remaining)?;
            if more {
                self.rotated.push_front(old);
            }
            if more || !lines.is_empty() {
                return Ok((lines, !self.rotated.is_empty() || self.current.is_some()));
            }
        }
        let Some(log) = &mut self.current else {
            return Ok((Vec::new(), false));
        };
        if let Some(file) = &mut log.handle {
            return log.cursor.read(&mut file.0, line_limit, remaining);
        }
        if !log.needs_read {
            return Ok((Vec::new(), false));
        }

        // Uncached files keep their cursor, including the truncation checkpoint
        // and any partial line. Repeat the no-follow walk before reopening.
        let parent = open_log_directory(path.parent().expect("scanned log has a parent"))?;
        let name = path.file_name().expect("scanned log has a name");
        let Some((mut file, _)) = open_log(&parent, name, log.identity)? else {
            return Ok((Vec::new(), false));
        };
        let backfill = log.cursor.initial_end.is_some();
        let (lines, more) = log.cursor.read(&mut file, line_limit, remaining)?;
        log.needs_read = more;
        if more || !log.cursor.pending.is_empty() || !backfill {
            log.handle = HeldFile::keep(file, true);
        }
        Ok((lines, more))
    }
}

impl Tail {
    pub fn set_files(&mut self, selected: FileSelection) {
        self.selected = selected;
    }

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
        let selected = &self.selected;
        let enabled = |path: &Path| {
            selected.as_ref().is_none_or(|names| {
                names.contains(
                    path.strip_prefix(directory)
                        .unwrap_or(path)
                        .to_string_lossy()
                        .as_ref(),
                )
            })
        };
        let scan = scan_logs(directory, |parent, name, path, metadata| {
            let log = self.files.entry(path.to_path_buf()).or_default();
            if !enabled(path) {
                log.pause();
                return;
            }
            if let Err(error) = log.observe(parent, name, metadata, backfill) {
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
            if scan.paths.binary_search(path).is_err() {
                if !enabled(path) || log.paused {
                    *log = TrackedLog::default();
                } else if !unreadable(path) {
                    log.retire();
                }
            }
            // Uncached cursors do not count against the descriptor limit.
            if log.rotated.len() > MAX_PENDING_ROTATIONS {
                log.rotated.pop_front();
                warning.get_or_insert_with(|| {
                    format!(
                        "{} rotated too quickly to drain every file.",
                        relative(path)
                    )
                });
            }
        }

        // Give each path one chunk per round. Resume with the next path when
        // a large burst fills a channel batch so quiet files still get a turn.
        let mut lines = Vec::new();
        let mut remaining = BATCH_BYTES;
        let mut paths: Vec<_> = self
            .files
            .iter_mut()
            .filter(|(_, log)| !log.paused)
            .collect();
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
            match log.read(path, BATCH_LINES - lines.len(), &mut remaining) {
                Ok((new_lines, more)) => {
                    self.backlog |= more;
                    if new_lines.is_empty() {
                        continue;
                    }
                    let source = relative(path);
                    lines.extend(new_lines.into_iter().map(|line| Line {
                        source: source.clone(),
                        text: line.text,
                        position: line.position,
                        live: Some(line.live),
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
            .retain(|_, log| log.paused || log.current.is_some() || !log.rotated.is_empty());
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
        // Selection and history reopen sources by their UTF-8 relative path.
        // Skip unrepresentable components before descending or tracking a file.
        let Ok(filename) = name.to_str() else {
            continue;
        };
        if matches!(filename, "." | "..") {
            continue;
        }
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

#[derive(Debug)]
struct FileLine {
    position: LogPosition,
    text: String,
    live: bool,
}

struct FileTail {
    initial_end: Option<u64>,
    retired_end: Option<u64>,
    offset: u64,
    line_start: u64,
    checkpoint: Vec<u8>,
    pending: Vec<u8>,
    skip_partial: bool,
    line_truncated: bool,
}

impl FileTail {
    fn start(file: &mut File, size: u64, backfill: bool) -> io::Result<Self> {
        let offset = if backfill {
            size.saturating_sub(READ_BYTES)
        } else {
            0
        };
        let mut checkpoint = vec![0; offset.min(CHECKPOINT_BYTES as u64) as usize];
        file.seek(SeekFrom::Start(offset - checkpoint.len() as u64))?;
        file.read_exact(&mut checkpoint)?;

        Ok(Self {
            initial_end: backfill.then_some(size),
            retired_end: None,
            offset,
            line_start: offset,
            skip_partial: checkpoint.last().is_some_and(|byte| *byte != b'\n'),
            checkpoint,
            pending: Vec::new(),
            line_truncated: false,
        })
    }

    fn can_continue(&self, file: &mut File, metadata: &Metadata) -> io::Result<bool> {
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

    fn read(
        &mut self,
        file: &mut File,
        line_limit: usize,
        remaining: &mut u64,
    ) -> io::Result<(Vec<FileLine>, bool)> {
        let metadata = file.metadata()?;
        let end = self
            .retired_end
            .unwrap_or(metadata.len())
            .min(metadata.len());
        if !self.can_continue(file, &metadata)? {
            // A rewrite while hidden still gets a bounded preview. A live
            // truncation continues to stream the replacement from byte zero.
            *self = Self {
                retired_end: self.retired_end,
                ..Self::start(file, end, self.initial_end.is_some())?
            };
        }

        // A newly discovered file may wait for its turn in a large scan.
        // Apply the history cap only to bytes that predate the subscription.
        let live = self.initial_end.is_none();
        let available = end.saturating_sub(self.offset);
        let window = self.initial_end.map_or(READ_BYTES, |end| end - self.offset);
        let limit = available.min(window).min(*remaining);
        let mut bytes = Vec::new();
        file.seek(SeekFrom::Start(self.offset))?;
        file.take(limit).read_to_end(&mut bytes)?;
        let mut consumed = 0;
        let mut lines = Vec::new();
        let key = file_key(&metadata);
        for fragment in bytes.split_inclusive(|byte| *byte == b'\n') {
            consumed += fragment.len();
            let body = fragment.strip_suffix(b"\n");
            if self.skip_partial {
                self.skip_partial = body.is_none();
                self.line_start = self.offset + consumed as u64;
                continue;
            }

            let bytes = body.unwrap_or(fragment);
            let remaining = MAX_LINE_BYTES - self.pending.len();
            self.pending
                .extend_from_slice(&bytes[..bytes.len().min(remaining)]);
            self.line_truncated |= bytes.len() > remaining;

            if body.is_some() {
                let end = self.offset + consumed as u64;
                let position = LogPosition {
                    file: key.clone(),
                    start: self.line_start,
                    end,
                    check: line_check(&self.pending),
                };
                lines.push(FileLine {
                    position,
                    text: line_text(&self.pending, self.line_truncated),
                    live,
                });
                self.line_start = end;
                self.pending.clear();
                self.line_truncated = false;
                if live && lines.len() == line_limit {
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
