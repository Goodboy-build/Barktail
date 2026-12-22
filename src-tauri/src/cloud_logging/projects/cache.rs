use super::{
    digest_hex,
    history::{timestamp, PageBoundary},
    parse_log, purge_project_json_cache, timeline, CloudLogTarget, CloudProjectLog, RECENT_LIMIT,
};
use crate::settings::SettingsStore;
use rusqlite::{named_params, params, Connection, OpenFlags, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, DirBuilder, File, OpenOptions},
    io::ErrorKind,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::Path,
    time::Duration,
};
use time::OffsetDateTime;

mod legacy;

const DATABASE_FILE: &str = "logs.sqlite3";
// Version 1 has the current schema and can have legacy files left to import.
const MIGRATION_PENDING: i64 = 1;
const MIGRATION_COMPLETE: i64 = 2;
const MAX_DATABASE_BYTES: i64 = 512 * 1024 * 1024;
pub(super) const MAX_PAGE_BYTES: usize = 8 * 1024 * 1024;
const UNDATED: (i64, u32) = (i64::MIN, 0);

type CacheResult<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
pub(crate) struct CachedCloudLogCursor {
    timestamp: Option<String>,
    // Omit the key when starting from a timestamp in a pane fed by live logs.
    key: Option<String>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
pub(crate) struct CachedCloudLogPage {
    entries: Vec<CloudProjectLog>,
    older: Option<CachedCloudLogCursor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    newer: Option<CachedCloudLogCursor>,
}

fn query_key(target: &CloudLogTarget) -> String {
    digest_hex(target.filter.as_deref().unwrap_or_default())
}

fn open(directory: &Path) -> CacheResult<Connection> {
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(directory)?;
    // macOS paths such as /var can contain system symlinks. Resolve the
    // directory before creating or opening the database itself.
    let path = directory.canonicalize()?.join(DATABASE_FILE);
    // Create the private file without following a symlink. SQLite checks the
    // existing file with NOFOLLOW and only opens files already on disk.
    match OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&path)
    {
        Ok(_) => {}
        Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error.into()),
    }
    let flags = OpenFlags::default().difference(OpenFlags::SQLITE_OPEN_CREATE)
        | OpenFlags::SQLITE_OPEN_NOFOLLOW;
    let mut connection = Connection::open_with_flags(path, flags)?;
    connection.busy_timeout(Duration::from_secs(5))?;
    let page_size = pragma(&connection, "page_size")?;
    connection.pragma_update(None, "max_page_count", MAX_DATABASE_BYTES / page_size)?;
    connection.pragma_update(None, "secure_delete", true)?;
    let version = pragma(&connection, "user_version")?;
    if version < MIGRATION_COMPLETE {
        if version == 0 {
            connection.pragma_update(None, "auto_vacuum", "FULL")?;
        }
        initialize(&mut connection, directory)?;
    }
    Ok(connection)
}

fn initialize(connection: &mut Connection, directory: &Path) -> CacheResult<()> {
    let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let version = pragma(&tx, "user_version")?;
    if version >= MIGRATION_COMPLETE {
        return Ok(());
    }
    if version == 0 {
        tx.execute_batch(
            "CREATE TABLE log_entries (
                project TEXT NOT NULL,
                query TEXT NOT NULL,
                entry_key TEXT NOT NULL,
                seconds INTEGER NOT NULL,
                nanos INTEGER NOT NULL,
                payload TEXT NOT NULL,
                UNIQUE (project, query, entry_key)
            );
            CREATE INDEX log_entries_by_query_time
                ON log_entries (project, query, seconds, nanos, entry_key);
            CREATE INDEX log_entries_by_time ON log_entries (seconds, nanos);",
        )?;
    }
    let (paths, pending) = legacy::import(&tx, directory)?;
    let version = if pending {
        MIGRATION_PENDING
    } else {
        MIGRATION_COMPLETE
    };
    tx.pragma_update(None, "user_version", version)?;
    tx.commit()?;
    for path in paths {
        let Err(error) = fs::remove_file(path) else {
            continue;
        };
        if error.kind() != ErrorKind::NotFound {
            eprintln!("Could not remove a migrated Google Cloud cache file ({error}).");
        }
    }
    Ok(())
}

fn pragma(connection: &Connection, name: &str) -> rusqlite::Result<i64> {
    connection.pragma_query_value(None, name, |row| row.get(0))
}

fn retention_pages(connection: &Connection) -> rusqlite::Result<i64> {
    // Keep headroom for incoming records and index pages under the hard page limit.
    Ok((MAX_DATABASE_BYTES - 4 * MAX_PAGE_BYTES as i64) / pragma(connection, "page_size")?)
}

fn trim(connection: &Connection, max_pages: i64) -> rusqlite::Result<()> {
    while pragma(connection, "page_count")? - pragma(connection, "freelist_count")? > max_pages {
        let removed = connection.execute(
            "DELETE FROM log_entries WHERE rowid IN (
                SELECT rowid FROM log_entries ORDER BY seconds, nanos LIMIT 128
            )",
            [],
        )?;
        if removed == 0 {
            break;
        }
    }
    Ok(())
}

fn time_key(time: OffsetDateTime) -> (i64, u32) {
    (time.unix_timestamp(), time.nanosecond())
}

fn entry_time(timestamp_value: Option<&str>) -> (i64, u32) {
    timestamp_value
        .and_then(timestamp)
        .map_or(UNDATED, time_key)
}

fn insert_logs(
    connection: &Connection,
    project: &str,
    query: &str,
    entries: &[CloudProjectLog],
) -> rusqlite::Result<()> {
    let max_pages = retention_pages(connection)?;
    let mut insert = connection.prepare(
        "INSERT INTO log_entries (project, query, entry_key, seconds, nanos, payload)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT (project, query, entry_key) DO NOTHING",
    )?;
    for log in entries
        .iter()
        .filter(|log| log.text.len() <= MAX_PAGE_BYTES)
    {
        let (seconds, nanos) = entry_time(log.cloud_entry.timestamp.as_deref());
        if insert.execute(params![project, query, log.key, seconds, nanos, log.text])? > 0 {
            trim(connection, max_pages)?;
        }
    }
    Ok(())
}

pub(super) fn read(
    settings: &SettingsStore,
    target: &CloudLogTarget,
    cutoff: OffsetDateTime,
    until: Option<OffsetDateTime>,
    paging: PageBoundary<'_, CachedCloudLogCursor>,
) -> CacheResult<CachedCloudLogPage> {
    let connection = open(&settings.cloud_log_cache())?;
    let (start_s, start_ns) = time_key(cutoff);
    let (end_s, end_ns) = until.map_or((i64::MAX, 0), time_key);
    let start = (start_s, start_ns, "");
    let end = (end_s, end_ns, "");
    let (lower, upper, descending) = match paging {
        PageBoundary::Before(before) => {
            let upper = before.map_or(end, |cursor| {
                let (seconds, nanos) = entry_time(cursor.timestamp.as_deref());
                match cursor.key.as_deref() {
                    Some(key) => (seconds, nanos, key),
                    // Include the cursor's whole timestamp when it has no key.
                    None => (seconds, nanos + 1, ""),
                }
            });
            (start, upper.min(end), true)
        }
        PageBoundary::After(cursor) => {
            let (seconds, nanos) = entry_time(cursor.timestamp.as_deref());
            let lower = (seconds, nanos, cursor.key.as_deref().unwrap_or(""));
            (lower.max(start), end, false)
        }
    };
    // Undated entries are a separate index range below all dated entries.
    let (undated_s, undated_ns, undated_key) = upper.min((UNDATED.0, UNDATED.1 + 1, ""));
    let order = if descending { "DESC" } else { "ASC" };
    // Seek on the full index key, including within groups of equal timestamps.
    let mut statement = connection.prepare(&format!(
        "SELECT payload, seconds, nanos, entry_key FROM log_entries
         WHERE project = :project AND query = :query
           AND (seconds, nanos, entry_key) > (:lower_s, :lower_ns, :lower_key)
           AND (seconds, nanos, entry_key) < (:upper_s, :upper_ns, :upper_key)
         UNION ALL
         SELECT payload, seconds, nanos, entry_key FROM log_entries
         WHERE project = :project AND query = :query AND :undated
           AND (seconds, nanos) >= (:missing_s, 0)
           AND (seconds, nanos, entry_key) < (:undated_s, :undated_ns, :undated_key)
         ORDER BY seconds {order}, nanos {order}, entry_key {order} LIMIT :limit"
    ))?;
    let mut rows = statement.query(named_params! {
        ":project": target.project_id,
        ":query": query_key(target),
        ":lower_s": lower.0,
        ":lower_ns": lower.1,
        ":lower_key": lower.2,
        ":upper_s": upper.0,
        ":upper_ns": upper.1,
        ":upper_key": upper.2,
        ":undated": until.is_none() && descending,
        ":missing_s": UNDATED.0,
        ":undated_s": undated_s,
        ":undated_ns": undated_ns,
        ":undated_key": undated_key,
        ":limit": (RECENT_LIMIT + 1) as i64,
    })?;
    let mut entries = Vec::<CloudProjectLog>::new();
    let mut bytes = 0;
    let mut next = None;
    while let Some(row) = rows.next()? {
        let payload = row.get_ref(0)?.as_str()?;
        if entries.len() == RECENT_LIMIT || bytes + payload.len() > MAX_PAGE_BYTES {
            next = entries.last().map(|log| CachedCloudLogCursor {
                timestamp: log.cloud_entry.timestamp.clone(),
                key: Some(log.key.clone()),
            });
            break;
        }
        if let Ok(log) = parse_log(payload) {
            bytes += payload.len();
            entries.push(log);
        }
    }
    let (older, newer) = if descending {
        entries.reverse();
        (next, None)
    } else {
        (None, next)
    };
    Ok(CachedCloudLogPage {
        entries,
        older,
        newer,
    })
}

fn write(
    settings: &SettingsStore,
    target: &CloudLogTarget,
    entries: &[CloudProjectLog],
) -> CacheResult<()> {
    if entries.is_empty() {
        return Ok(());
    }
    let mut connection = open(&settings.cloud_log_cache())?;
    let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    // Check inside the write transaction so project removal also clears any in-flight writes.
    if target.is_saved(settings) {
        insert_logs(&tx, &target.project_id, &query_key(target), entries)?;
    }
    tx.commit()?;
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

fn purge_project(settings: &SettingsStore, project_id: &str) -> CacheResult<(Connection, File)> {
    let directory = settings.cloud_log_cache();
    let mut connection = open(&directory)?;
    // Keep cache writers blocked after the purge commits and until the settings change.
    connection.pragma_update(None, "locking_mode", "EXCLUSIVE")?;
    let tx = connection.transaction_with_behavior(TransactionBehavior::Exclusive)?;
    tx.execute("DELETE FROM log_entries WHERE project = ?1", [project_id])?;
    let timeline_lock = timeline::purge_project(settings, project_id)?;
    purge_project_json_cache(&directory, project_id)?;
    tx.commit()?;
    Ok((connection, timeline_lock))
}

pub(crate) fn remove_project(settings: &SettingsStore, project_id: &str) -> Result<(), String> {
    let _locks = purge_project(settings, project_id).map_err(|error| {
        eprintln!("Could not remove cached Google Cloud data ({error}).");
        "Could not remove cached Google Cloud data. Try again.".to_owned()
    })?;
    settings.remove_cloud_project(project_id)
}

#[cfg(test)]
mod tests;
