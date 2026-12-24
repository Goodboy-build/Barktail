use super::{CloudLogRange, CloudLogTarget, CloudLogTimeline, SettingsStore};
use crate::cloud_logging::projects::{json_cache_key, purge_project_json_cache};
use std::{
    fs::{self, DirBuilder, File, OpenOptions},
    io::{self, Read},
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

const MAX_FILE_BYTES: u64 = 128 * 1024;
const MAX_TOTAL_BYTES: u64 = 8 * 1024 * 1024;

fn path(directory: &Path, target: &CloudLogTarget, range: CloudLogRange) -> PathBuf {
    let query = target.filter.as_deref().unwrap_or_default();
    let key = format!("{}\n{query}", range.duration().whole_days());
    directory.join(format!(
        "{}-{}.json",
        target.project_id,
        target.cache_key(&key)
    ))
}

fn lock(directory: &Path) -> io::Result<File> {
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(directory)?;
    let lock = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(directory.join("cache.lock"))?;
    lock.lock()?;
    Ok(lock)
}

fn files(directory: &Path) -> impl Iterator<Item = (PathBuf, fs::Metadata)> {
    fs::read_dir(directory)
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let path = entry.path();
            json_cache_key(&path)?;
            if !entry.file_type().ok()?.is_file() {
                return None;
            }
            Some((path, entry.metadata().ok()?))
        })
}

fn trim(directory: &Path, current: &Path) {
    let mut files = files(directory).collect::<Vec<_>>();
    files.sort_by_cached_key(|(path, metadata)| (path == current, metadata.modified().ok()));
    let mut bytes = files
        .iter()
        .map(|(_, metadata)| metadata.len())
        .sum::<u64>();
    for (path, metadata) in files {
        if bytes <= MAX_TOTAL_BYTES {
            break;
        }
        if fs::remove_file(path).is_ok() {
            bytes -= metadata.len();
        }
    }
}

pub(crate) fn cached(
    settings: &SettingsStore,
    target: &CloudLogTarget,
    range: CloudLogRange,
) -> Option<CloudLogTimeline> {
    let file = File::open(path(&settings.cloud_timeline_cache(), target, range)).ok()?;
    let timeline: CloudLogTimeline = serde_json::from_reader(file.take(MAX_FILE_BYTES)).ok()?;
    timeline
        .usable(target.filter.as_deref())
        .then_some(timeline)
}

pub(super) fn remember(
    settings: &SettingsStore,
    target: &CloudLogTarget,
    range: CloudLogRange,
    timeline: &CloudLogTimeline,
) {
    let write = || -> io::Result<()> {
        let directory = settings.cloud_timeline_cache();
        let _lock = lock(&directory)?;
        if !target.is_saved(settings)
            || cached(settings, target, range)
                .is_some_and(|earlier| earlier.interval.end > timeline.interval.end)
        {
            return Ok(());
        }
        let path = path(&directory, target, range);
        let mut file = NamedTempFile::new_in(&directory)?;
        serde_json::to_writer(file.as_file_mut(), timeline)?;
        file.persist(&path).map_err(|error| error.error)?;
        trim(&directory, &path);
        Ok(())
    };
    if let Err(error) = write() {
        eprintln!("Could not cache Google Cloud timeline ({error}).");
    }
}

pub(crate) fn purge_project(settings: &SettingsStore, project_id: &str) -> io::Result<File> {
    let directory = settings.cloud_timeline_cache();
    let lock = lock(&directory)?;
    purge_project_json_cache(&directory, project_id)?;
    // Keep in-flight timeline writes blocked until the project leaves settings.
    Ok(lock)
}
