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
const MAX_SUBDIRECTORY_DEPTH: usize = 2;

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
        let scan = match log_paths(directory) {
            Ok(scan) => scan,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                self.files.clear();
                return (Status::WaitingForDirectory, Vec::new());
            }
            Err(error) => {
                let message = format!("Could not list log files: {error}");
                return (Status::Unavailable { message }, Vec::new());
            }
        };

        // Keep offsets for directories that could not be scanned this time.
        self.files.retain(|path, _| {
            scan.paths.binary_search(path).is_ok()
                || scan
                    .unreadable_directories
                    .iter()
                    .any(|(folder, _)| path.starts_with(folder))
        });
        let mut lines = Vec::new();
        let mut files = Vec::with_capacity(scan.paths.len());
        let mut warning = scan.unreadable_directories.first().map(|(folder, error)| {
            let folder = folder.strip_prefix(directory).unwrap_or(folder);
            format!("Could not list log files in {}: {error}", folder.display())
        });

        // Files seen in the same scan are read in path order.
        for path in &scan.paths {
            let source = path
                .strip_prefix(directory)
                .unwrap_or(path)
                .to_string_lossy();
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

    fn temp_log_directory() -> tempfile::TempDir {
        let parent = std::env::temp_dir().canonicalize().unwrap();
        tempfile::tempdir_in(parent).unwrap()
    }

    #[test]
    fn waits_for_directory_and_reads_appends_without_replaying() {
        let workspace = temp_log_directory();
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
    fn discovers_and_tails_nested_logs_with_matching_filenames() {
        let directory = temp_log_directory();
        let root = directory.path();
        fs::write(root.join("app.log"), "root ready\n").unwrap();
        let mut tail = Tail::default();
        let (root_status, lines) = tail.poll(root);
        assert_eq!(lines[0].source, "app.log");

        let relative_log = Path::new("services").join("api").join("app.log");
        let nested_log = root.join(&relative_log);
        fs::create_dir_all(nested_log.parent().unwrap()).unwrap();
        let service_log = Path::new("services").join("app.log");
        fs::write(root.join(&service_log), "services ready\n").unwrap();
        fs::write(&nested_log, "api ready\n").unwrap();
        fs::write(nested_log.with_extension("log.1"), "old log\n").unwrap();
        let archive = root.join("services").join("api").join("archive");
        fs::create_dir(&archive).unwrap();
        fs::write(archive.join("app.log"), "archive log\n").unwrap();
        let source = relative_log.to_str().unwrap();
        let service_source = service_log.to_str().unwrap();

        let (status, lines) = tail.poll(root);
        assert_eq!(
            status,
            Status::Watching {
                files: vec!["app.log".into(), source.into(), service_source.into()],
                warning: None,
            }
        );
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].source, source);
        assert_eq!(lines[0].text, "api ready");
        assert_eq!(lines[1].source, service_source);
        assert_eq!(lines[1].text, "services ready");

        OpenOptions::new()
            .append(true)
            .open(&nested_log)
            .unwrap()
            .write_all(b"request received\n")
            .unwrap();
        let (_, lines) = tail.poll(root);
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].source, source);
        assert_eq!(lines[0].text, "request received");

        fs::remove_dir_all(root.join("services")).unwrap();
        let (status, lines) = tail.poll(root);
        assert_eq!(status, root_status);
        assert!(lines.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn skips_symlinks_during_log_discovery() {
        use std::os::unix::fs::symlink;

        let directory = temp_log_directory();
        let external = temp_log_directory();
        let external_log = external.path().join("app.log");
        fs::write(&external_log, "external log\n").unwrap();
        let external_logs = external.path().join("logs");
        fs::create_dir(&external_logs).unwrap();
        fs::write(external_logs.join("app.log"), "nested log\n").unwrap();
        symlink(&external_log, directory.path().join("linked.log")).unwrap();
        let linked_directory = directory.path().join("external");
        symlink(external.path(), &linked_directory).unwrap();
        symlink(directory.path(), directory.path().join("loop")).unwrap();

        assert!(log_paths(directory.path()).unwrap().paths.is_empty());
        for path in [linked_directory.join("."), linked_directory.join("logs")] {
            let (status, lines) = Tail::default().poll(&path);
            assert!(matches!(status, Status::Unavailable { .. }));
            assert!(lines.is_empty());
        }
    }

    #[test]
    fn reads_new_content_after_rotation_or_truncation() {
        let directory = temp_log_directory();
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
        let directory = temp_log_directory();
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
