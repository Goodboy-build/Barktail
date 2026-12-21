use super::{digest_hex, parse_log, validate_project_id, CloudLogTarget, CloudProjectLog};
use crate::settings::SettingsStore;
use serde_json::value::RawValue;
use std::{
    collections::{hash_map::Entry, HashMap},
    fs::{self, DirBuilder, File, OpenOptions},
    io::{self, Read, Write},
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

const MAX_CACHE_BYTES: usize = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES: u64 = 64 * 1024 * 1024;
const MAX_ENTRIES: usize = 3_000;

fn cache_path(directory: &Path, target: &CloudLogTarget) -> PathBuf {
    // Sharing a query between views is safe. Changes to the query use a fresh cache.
    let query = target.filter.as_deref().unwrap_or_default();
    directory.join(format!("{}-{}.json", target.project_id, digest_hex(query)))
}

fn read(path: &Path) -> Vec<CloudProjectLog> {
    let mut bytes = Vec::new();
    let Ok(file) = File::open(path) else {
        return Vec::new();
    };
    if file
        .take(MAX_CACHE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .is_err()
        || bytes.len() > MAX_CACHE_BYTES
    {
        return Vec::new();
    }

    let Ok(entries) = serde_json::from_slice::<Vec<&RawValue>>(&bytes) else {
        return Vec::new();
    };
    entries
        .into_iter()
        .filter_map(|entry| parse_log(entry.get()).ok())
        .collect()
}

pub(crate) fn load(settings: &SettingsStore, target: &CloudLogTarget) -> Vec<CloudProjectLog> {
    read(&cache_path(&settings.cloud_log_cache(), target))
}

fn lock(directory: &Path) -> io::Result<File> {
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
            let (project, digest) = path.file_stem()?.to_str()?.rsplit_once('-')?;
            if path.extension()? != "json"
                || validate_project_id(project).is_err()
                || digest.len() != 64
                || !digest.bytes().all(|byte| byte.is_ascii_hexdigit())
                || !entry.file_type().ok()?.is_file()
            {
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

fn write(
    settings: &SettingsStore,
    target: &CloudLogTarget,
    incoming: &[CloudProjectLog],
) -> io::Result<()> {
    if incoming.is_empty() {
        return Ok(());
    }
    let directory = settings.cloud_log_cache();
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&directory)?;
    let _lock = lock(&directory)?;
    // A read or stream can finish after the project or filter was removed.
    if !target.is_saved(settings) {
        return Ok(());
    }
    let path = cache_path(&directory, target);
    let mut by_key: HashMap<_, _> = read(&path)
        .into_iter()
        .map(|log| (log.key.clone(), log))
        .collect();
    let mut changed = false;
    for log in incoming {
        if log.text.len() + 3 <= MAX_CACHE_BYTES {
            if let Entry::Vacant(slot) = by_key.entry(log.key.clone()) {
                slot.insert(log.clone());
                changed = true;
            }
        }
    }
    if !changed {
        return Ok(());
    }
    let mut entries: Vec<_> = by_key.into_values().collect();
    entries.sort_by_cached_key(|log| {
        (
            log.cloud_entry
                .timestamp
                .as_deref()
                .and_then(|value| OffsetDateTime::parse(value, &Rfc3339).ok()),
            log.key.clone(),
        )
    });

    let mut bytes = 2;
    let newest: Vec<_> = entries
        .iter()
        .rev()
        .take(MAX_ENTRIES)
        .take_while(|log| {
            bytes += log.text.len() + 1;
            bytes <= MAX_CACHE_BYTES
        })
        .collect();
    let mut file = NamedTempFile::new_in(&directory)?;
    file.write_all(b"[")?;
    for (index, log) in newest.into_iter().rev().enumerate() {
        if index != 0 {
            file.write_all(b",")?;
        }
        file.write_all(log.text.as_bytes())?;
    }
    file.write_all(b"]")?;
    file.persist(&path).map_err(|error| error.error)?;
    trim(&directory, &path);
    Ok(())
}

pub(crate) fn remember(
    settings: &SettingsStore,
    target: &CloudLogTarget,
    entries: &[CloudProjectLog],
) {
    if let Err(error) = write(settings, target, entries) {
        eprintln!("Could not cache Google Cloud logs ({error}).");
    }
}

pub(crate) fn remove_project(settings: &SettingsStore, project_id: &str) -> io::Result<()> {
    let directory = settings.cloud_log_cache();
    if !directory.is_dir() {
        return Ok(());
    }
    let _lock = lock(&directory)?;
    for (path, _) in files(&directory) {
        if path
            .file_stem()
            .and_then(|name| name.to_str())
            .and_then(|name| name.rsplit_once('-'))
            .is_some_and(|(project, _)| project == project_id)
        {
            fs::remove_file(path)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
