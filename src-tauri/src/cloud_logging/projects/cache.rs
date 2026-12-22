use super::{
    digest_hex,
    history::{timestamp, PageBoundary},
    parse_log, timeline, CloudLogTarget, CloudProjectLog, RECENT_LIMIT,
};
use crate::settings::SettingsStore;
use rusqlite::{named_params, params, Connection, OpenFlags, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::{
    fs::{DirBuilder, File, OpenOptions},
    io::ErrorKind,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::Path,
    time::Duration,
};
use time::OffsetDateTime;

const DATABASE_FILE: &str = "logs.sqlite3";
const SCHEMA_VERSION: i64 = 2;
const MAX_DATABASE_BYTES: i64 = 512 * 1024 * 1024;
pub(super) const MAX_PAGE_BYTES: usize = 8 * 1024 * 1024;
const SMALL_ENTRY_BYTES: usize = 4 * 1024;
const RETENTION_CHECK_INTERVAL: usize = 16;
// SQLite can rebalance up to five pages per level in each of four B-trees of
// up to 20 levels each. Budget 512 pages per small insert to cover overflow
// and auto-vacuum pointer maps as well.
const RETENTION_CHECK_PAGE_BUDGET: i64 = 512 * RETENTION_CHECK_INTERVAL as i64;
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
    if pragma(&connection, "user_version")? == 0 {
        connection.pragma_update(None, "auto_vacuum", "FULL")?;
        initialize(&mut connection)?;
    }
    Ok(connection)
}

fn initialize(connection: &mut Connection) -> rusqlite::Result<()> {
    let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    // Another connection may have created the schema while we waited for the write lock.
    if pragma(&tx, "user_version")? != 0 {
        return Ok(());
    }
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
    tx.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    tx.commit()
}

fn pragma(connection: &Connection, name: &str) -> rusqlite::Result<i64> {
    connection.pragma_query_value(None, name, |row| row.get(0))
}

fn retention_pages(connection: &Connection) -> rusqlite::Result<i64> {
    // Keep headroom for incoming records and index pages under the hard page limit.
    Ok((MAX_DATABASE_BYTES - 4 * MAX_PAGE_BYTES as i64) / pragma(connection, "page_size")?)
}

fn trim(connection: &Connection, retention_limit: i64) -> rusqlite::Result<i64> {
    loop {
        let pages = pragma(connection, "page_count")?;
        if pages <= retention_limit
            || pages - pragma(connection, "freelist_count")? <= retention_limit
        {
            return Ok(pages);
        }
        let removed = connection.execute(
            "DELETE FROM log_entries WHERE rowid IN (
                SELECT rowid FROM log_entries ORDER BY seconds, nanos LIMIT 128
            )",
            [],
        )?;
        if removed == 0 {
            return Ok(pages);
        }
    }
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
    tx: &Transaction<'_>,
    project: &str,
    query: &str,
    entries: &[CloudProjectLog],
    retention_limit: i64,
) -> rusqlite::Result<()> {
    let mut insert = tx.prepare(
        "INSERT INTO log_entries (project, query, entry_key, seconds, nanos, payload)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT (project, query, entry_key) DO NOTHING",
    )?;
    let batch_page_limit = retention_limit - RETENTION_CHECK_PAGE_BUDGET;
    let mut small_inserts_until_check = 0;
    for log in entries
        .iter()
        .filter(|log| log.text.len() <= MAX_PAGE_BYTES)
    {
        let (seconds, nanos) = entry_time(log.cloud_entry.timestamp.as_deref());
        if insert.execute(params![project, query, log.key, seconds, nanos, log.text])? == 0 {
            continue;
        }
        // The key goes into the table and two indexes.
        let entry_bytes = log.text.len() + 3 * log.key.len();
        if small_inserts_until_check > 0 && entry_bytes <= SMALL_ENTRY_BYTES {
            small_inserts_until_check -= 1;
            continue;
        }
        let allocated_pages = trim(tx, retention_limit)?;
        // Bound growth using allocated pages so even unchecked inserts leave
        // the retention headroom available to the next large entry.
        small_inserts_until_check = if allocated_pages <= batch_page_limit {
            RETENTION_CHECK_INTERVAL - 1
        } else {
            0
        };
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
        insert_logs(
            &tx,
            &target.project_id,
            &query_key(target),
            entries,
            retention_pages(&tx)?,
        )?;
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
