use super::{insert_logs, parse_log, CacheResult};
use crate::cloud_logging::projects::json_cache_key;
use rusqlite::Connection;
use serde_json::value::RawValue;
use std::{
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
};

// Size limit of the original JSON cache, including the array delimiters.
const MAX_LEGACY_CACHE_BYTES: usize = 8 * 1024 * 1024;

pub(super) fn import(
    connection: &Connection,
    directory: &Path,
) -> CacheResult<(Vec<PathBuf>, bool)> {
    let mut imported = Vec::new();
    let mut pending = false;
    for file in fs::read_dir(directory)? {
        let file = file?;
        let path = file.path();
        let Some((project, query)) = json_cache_key(&path) else {
            continue;
        };
        if !file.file_type()?.is_file() {
            continue;
        }

        let mut bytes = Vec::new();
        if let Err(error) = File::open(&path).and_then(|file| {
            file.take(MAX_LEGACY_CACHE_BYTES as u64 + 1)
                .read_to_end(&mut bytes)
        }) {
            eprintln!("Could not read a legacy Google Cloud cache file ({error}).");
            pending = true;
            continue;
        }
        if bytes.len() > MAX_LEGACY_CACHE_BYTES {
            continue;
        }
        let Ok(entries) = serde_json::from_slice::<Vec<&RawValue>>(&bytes) else {
            continue;
        };
        let entries = entries
            .into_iter()
            .filter_map(|entry| parse_log(entry.get()).ok())
            .collect::<Vec<_>>();
        insert_logs(connection, project, query, &entries)?;
        imported.push(path);
    }
    Ok((imported, pending))
}
