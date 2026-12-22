use super::*;
use std::os::unix::fs::symlink;
use tempfile::tempdir;

fn entry(second: u32) -> CloudProjectLog {
    parse_log(&format!(
        r#"{{"logName":"projects/sample-project/logs/app","timestamp":"2026-01-01T10:00:{second:02}Z","insertId":"{second}"}}"#
    )).unwrap()
}

fn cutoff() -> OffsetDateTime {
    timestamp("2026-01-01T10:00:00Z").unwrap()
}

fn load(store: &SettingsStore, target: &CloudLogTarget) -> Vec<CloudProjectLog> {
    read(store, target, cutoff(), None, PageBoundary::Before(None))
        .unwrap()
        .entries
}

#[test]
fn rejects_a_database_symlink_without_creating_its_target() {
    let fixture = tempdir().unwrap();
    let directory = fixture.path().join("cache");
    fs::create_dir(&directory).unwrap();
    let target = fixture.path().join("other.sqlite3");
    symlink(&target, directory.join(DATABASE_FILE)).unwrap();

    assert!(open(&directory).is_err());
    assert!(!target.exists());
}

#[test]
fn reopens_an_ordered_cache_without_repeating_entries_or_mixing_queries() {
    let fixture = tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    let project = "sample-project";
    store.add_cloud_project(project).unwrap();
    store
        .save_cloud_log_view(
            project,
            None,
            "Errors",
            "severity >= ERROR".into(),
            Default::default(),
        )
        .unwrap();
    let all = CloudLogTarget::resolve(&store, project.into(), None).unwrap();
    let errors = CloudLogTarget::resolve(&store, project.into(), Some("Errors".into())).unwrap();
    write(&store, &all, &[entry(3), entry(1)]).unwrap();
    write(&store, &all, &[entry(2), entry(3)]).unwrap();
    write(&store, &errors, &[entry(3)]).unwrap();

    let reopened = SettingsStore::new(fixture.path().to_owned());
    assert_eq!(
        load(&reopened, &all)
            .into_iter()
            .map(|log| log.key)
            .collect::<Vec<_>>(),
        [entry(1).key, entry(2).key, entry(3).key]
    );
    assert_eq!(load(&reopened, &errors).len(), 1);
    store
        .save_cloud_log_view(
            project,
            Some("Errors"),
            "Errors",
            "severity = ALERT".into(),
            Default::default(),
        )
        .unwrap();
    let changed = CloudLogTarget::resolve(&store, project.into(), Some("Errors".into())).unwrap();
    assert!(load(&store, &changed).is_empty());

    remove_project(&store, project).unwrap();
    write(&store, &all, &[entry(4)]).unwrap();
    assert!(load(&store, &all).is_empty());
}

#[test]
fn keeps_the_project_saved_when_the_cache_cannot_be_removed() {
    let fixture = tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    let project = "sample-project";
    store.add_cloud_project(project).unwrap();
    let target = CloudLogTarget::resolve(&store, project.into(), None).unwrap();
    write(&store, &target, &[entry(1)]).unwrap();

    let path = store.cloud_log_cache().join(DATABASE_FILE);
    let backup = path.with_extension("backup");
    fs::rename(&path, &backup).unwrap();
    fs::create_dir(&path).unwrap();
    assert!(remove_project(&store, project).is_err());
    assert!(store.cloud_project(project).is_ok());

    fs::remove_dir(&path).unwrap();
    fs::rename(&backup, &path).unwrap();
    let timelines = store.cloud_timeline_cache();
    fs::write(&timelines, b"file occupying the cache directory").unwrap();
    assert!(remove_project(&store, project).is_err());
    assert!(store.cloud_project(project).is_ok());
    assert_eq!(load(&store, &target).len(), 1);

    fs::remove_file(&timelines).unwrap();
    fs::create_dir(&timelines).unwrap();
    let timeline_path = timelines.join(format!("{project}-{}.json", query_key(&target)));
    fs::write(&timeline_path, b"{}").unwrap();
    remove_project(&store, project).unwrap();
    assert!(store.cloud_project(project).is_err());
    assert!(load(&store, &target).is_empty());
    assert!(!timeline_path.exists());
}

#[test]
fn holds_the_write_lock_after_committing_the_purge() {
    let fixture = tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    let project = "sample-project";
    store.add_cloud_project(project).unwrap();
    let target = CloudLogTarget::resolve(&store, project.into(), None).unwrap();
    write(&store, &target, &[entry(1)]).unwrap();

    let directory = store.cloud_log_cache();
    let purge = purge_project(&store, project).unwrap();
    let mut writer = Connection::open(directory.join(DATABASE_FILE)).unwrap();
    writer.busy_timeout(Duration::ZERO).unwrap();
    let error = writer
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap_err();
    assert_eq!(
        error.sqlite_error_code(),
        Some(rusqlite::ErrorCode::DatabaseBusy)
    );
    drop(purge);
    assert!(writer
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .is_ok());
}

#[test]
fn imports_legacy_entries_on_first_read_and_removes_the_file_after_commit() {
    let fixture = tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    store.add_cloud_project("sample-project").unwrap();
    let target = CloudLogTarget::resolve(&store, "sample-project".into(), None).unwrap();
    let directory = store.cloud_log_cache();
    fs::create_dir(&directory).unwrap();
    let path = directory.join(format!("sample-project-{}.json", query_key(&target)));
    let original = entry(1);
    fs::write(&path, format!("[{},{}]", original.text, original.text)).unwrap();

    let logs = load(&store, &target);
    assert_eq!(logs.len(), 1);
    assert_eq!(logs[0].text, original.text);
    assert!(!path.exists());
    assert!(directory.join(DATABASE_FILE).is_file());

    write(&store, &target, &[entry(2)]).unwrap();
    assert_eq!(load(&store, &target).len(), 2);
}

#[test]
fn honors_the_original_json_cache_size_limit() {
    const LIMIT: usize = 8 * 1024 * 1024;
    for (size, accepted) in [(LIMIT, true), (LIMIT + 1, false)] {
        let fixture = tempdir().unwrap();
        let store = SettingsStore::new(fixture.path().to_owned());
        store.add_cloud_project("sample-project").unwrap();
        let target = CloudLogTarget::resolve(&store, "sample-project".into(), None).unwrap();
        let directory = store.cloud_log_cache();
        fs::create_dir(&directory).unwrap();
        let path = directory.join(format!("sample-project-{}.json", query_key(&target)));
        let mut contents = format!("[{}]", entry(1).text).into_bytes();
        contents.resize(size, b' ');
        fs::write(&path, contents).unwrap();

        assert_eq!(load(&store, &target).len(), usize::from(accepted));
        assert_eq!(path.exists(), !accepted);
    }
}

#[test]
fn retries_legacy_files_left_by_an_existing_version_one_cache() {
    let fixture = tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    store.add_cloud_project("sample-project").unwrap();
    let target = CloudLogTarget::resolve(&store, "sample-project".into(), None).unwrap();
    write(&store, &target, &[entry(1)]).unwrap();

    let directory = store.cloud_log_cache();
    let connection = open(&directory).unwrap();
    connection
        .pragma_update(None, "user_version", MIGRATION_PENDING)
        .unwrap();
    drop(connection);
    let path = directory.join(format!("sample-project-{}.json", query_key(&target)));
    fs::write(&path, format!("[{}]", entry(2).text)).unwrap();

    let logs = load(&store, &target);
    assert_eq!(
        logs.into_iter().map(|log| log.key).collect::<Vec<_>>(),
        [entry(1).key, entry(2).key]
    );
    assert!(!path.exists());
    assert_eq!(
        pragma(&open(&directory).unwrap(), "user_version").unwrap(),
        MIGRATION_COMPLETE
    );
}

#[test]
fn pages_through_more_than_the_legacy_limit_at_the_same_timestamp() {
    let fixture = tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    store.add_cloud_project("sample-project").unwrap();
    let target = CloudLogTarget::resolve(&store, "sample-project".into(), None).unwrap();
    let boundary = "2026-01-01T10:00:01.000000001Z";
    let entries = (0..3_003)
        .map(|id| {
            parse_log(&format!(
                r#"{{"logName":"projects/sample-project/logs/app","timestamp":"{boundary}","insertId":"{id:04}"}}"#
            )).unwrap()
        })
        .collect::<Vec<_>>();
    write(&store, &target, &entries).unwrap();
    write(&store, &target, &[entry(1), entry(2)]).unwrap();

    let end = timestamp("2026-01-01T10:00:02Z").unwrap();
    let mut keys = Vec::new();
    let mut before = None;
    loop {
        let page = read(
            &store,
            &target,
            cutoff(),
            Some(end),
            PageBoundary::Before(before.as_ref()),
        )
        .unwrap();
        assert!(page.entries.len() <= RECENT_LIMIT);
        keys.extend(page.entries.into_iter().rev().map(|log| log.key));
        before = page.older;
        if before.is_none() {
            break;
        }
    }

    let mut expected = entries
        .into_iter()
        .rev()
        .map(|log| log.key)
        .collect::<Vec<_>>();
    expected.push(entry(1).key);
    assert_eq!(keys, expected);
}

#[test]
fn includes_a_timestamp_only_cursor_within_the_exclusive_interval() {
    let fixture = tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    store.add_cloud_project("sample-project").unwrap();
    let target = CloudLogTarget::resolve(&store, "sample-project".into(), None).unwrap();
    let before_end = parse_log(
        r#"{"logName":"projects/sample-project/logs/app","timestamp":"2026-01-01T10:00:02.999999999Z","insertId":"2"}"#,
    )
    .unwrap();
    let logs = [entry(0), entry(1), before_end, entry(3), entry(4)];
    write(&store, &target, &logs).unwrap();

    let start = timestamp(logs[1].cloud_entry.timestamp.as_deref().unwrap()).unwrap();
    let end = timestamp(logs[3].cloud_entry.timestamp.as_deref().unwrap()).unwrap();
    for boundary in &logs[2..] {
        let before = CachedCloudLogCursor {
            timestamp: boundary.cloud_entry.timestamp.clone(),
            key: None,
        };
        let page = read(
            &store,
            &target,
            start,
            Some(end),
            PageBoundary::Before(Some(&before)),
        )
        .unwrap();
        assert_eq!(
            page.entries.iter().map(|log| &log.key).collect::<Vec<_>>(),
            [&logs[1].key, &logs[2].key]
        );
        assert!(page.older.is_none());
    }
}

#[test]
fn pages_newer_cached_rows_in_order_within_the_exclusive_interval() {
    let fixture = tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    store.add_cloud_project("sample-project").unwrap();
    let target = CloudLogTarget::resolve(&store, "sample-project".into(), None).unwrap();
    let time = "2026-01-01T10:00:02.000000001Z";
    let logs: Vec<_> = (0..=RECENT_LIMIT)
        .map(|id| {
            parse_log(&format!(
                r#"{{"logName":"projects/sample-project/logs/app","timestamp":"{time}","insertId":"{id:03}"}}"#
            )).unwrap()
        })
        .collect();
    write(&store, &target, &logs).unwrap();
    write(&store, &target, &[entry(1), entry(3)]).unwrap();

    let end = timestamp("2026-01-01T10:00:03Z").unwrap();
    let mut cursor = CachedCloudLogCursor {
        timestamp: Some(time.to_owned()),
        key: None,
    };
    let first = read(
        &store,
        &target,
        cutoff(),
        Some(end),
        PageBoundary::After(&cursor),
    )
    .unwrap();
    assert_eq!(first.entries.len(), RECENT_LIMIT);
    assert_eq!(first.entries[0].key, logs[0].key);
    assert!(first.older.is_none());
    cursor = first.newer.unwrap();
    assert_eq!(cursor.key.as_ref().unwrap(), &logs[RECENT_LIMIT - 1].key);

    let second = read(
        &store,
        &target,
        cutoff(),
        Some(end),
        PageBoundary::After(&cursor),
    )
    .unwrap();
    assert_eq!(second.entries.len(), 1);
    assert_eq!(second.entries[0].key, logs[RECENT_LIMIT].key);
    assert!(second.newer.is_none());
}

#[test]
fn continues_through_undated_rows_when_the_page_reaches_its_byte_limit() {
    let fixture = tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    store.add_cloud_project("sample-project").unwrap();
    let target = CloudLogTarget::resolve(&store, "sample-project".into(), None).unwrap();
    let padding = "x".repeat(MAX_PAGE_BYTES / 2);
    let [older, newer] = ["1", "2"].map(|id| {
        parse_log(&format!(
            r#"{{"logName":"projects/sample-project/logs/app","insertId":"{id}","jsonPayload":{{"padding":"{padding}"}}}}"#
        )).unwrap()
    });
    let logs = [older, newer, entry(1)];
    write(&store, &target, &logs).unwrap();

    let page = read(&store, &target, cutoff(), None, PageBoundary::Before(None)).unwrap();
    assert_eq!(
        page.entries.iter().map(|log| &log.key).collect::<Vec<_>>(),
        [&logs[1].key, &logs[2].key]
    );
    let before = page.older.unwrap();
    assert_eq!(before.timestamp, None);
    assert_eq!(before.key.as_ref(), Some(&logs[1].key));
    let page = read(
        &store,
        &target,
        cutoff(),
        None,
        PageBoundary::Before(Some(&before)),
    )
    .unwrap();
    assert_eq!(page.entries.len(), 1);
    assert_eq!(page.entries[0].key, logs[0].key);
    assert!(page.older.is_none());

    let end = timestamp("2026-01-01T10:00:02Z").unwrap();
    let interval = read(
        &store,
        &target,
        cutoff(),
        Some(end),
        PageBoundary::Before(None),
    )
    .unwrap();
    assert_eq!(interval.entries.len(), 1);
    assert_eq!(interval.entries[0].key, logs[2].key);
    assert!(interval.older.is_none());
}

#[test]
fn evicts_the_oldest_entries_and_reclaims_database_pages() {
    let fixture = tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    store.add_cloud_project("sample-project").unwrap();
    let target = CloudLogTarget::resolve(&store, "sample-project".into(), None).unwrap();
    let payload = "x".repeat(4_000);
    let entries = (0..256)
        .map(|id| {
            parse_log(&format!(
                r#"{{"logName":"projects/sample-project/logs/app","timestamp":"2026-01-01T10:00:00.{id:03}Z","insertId":"{id}","textPayload":"{payload}"}}"#
            )).unwrap()
        })
        .collect::<Vec<_>>();
    write(&store, &target, &entries).unwrap();

    let mut connection = open(&store.cloud_log_cache()).unwrap();
    let page_size = pragma(&connection, "page_size").unwrap();
    assert_eq!(
        pragma(&connection, "max_page_count").unwrap() * page_size,
        MAX_DATABASE_BYTES
    );
    let initial_pages = pragma(&connection, "page_count").unwrap();
    let tx = connection.transaction().unwrap();
    trim(&tx, initial_pages - 8).unwrap();
    tx.commit().unwrap();
    assert!(pragma(&connection, "page_count").unwrap() <= initial_pages - 8);

    let retained = connection
        .prepare("SELECT entry_key FROM log_entries ORDER BY seconds, nanos")
        .unwrap()
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    assert!(!retained.contains(&entries[0].key));
    assert_eq!(retained.last(), entries.last().map(|log| &log.key));
}
