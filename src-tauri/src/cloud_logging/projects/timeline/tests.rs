use super::*;
use crate::cloud_logging::projects::{api::LogTimestamp, digest_hex};
use std::fs;

const START: &str = "2026-12-14T17:00:00Z";
const END: &str = "2026-12-21T17:00:00Z";

fn interval() -> CloudLogInterval {
    CloudLogInterval {
        start: millis(timestamp(START).unwrap()),
        end: millis(timestamp(END).unwrap()),
    }
}

fn page(times: &[&str], next: Option<&str>) -> TimestampPage {
    TimestampPage {
        entries: times
            .iter()
            .map(|time| LogTimestamp {
                timestamp: (*time).into(),
            })
            .collect(),
        next_page_token: next.map(str::to_owned),
    }
}

fn busy_range_page(token: Option<&str>) -> TimestampPage {
    let offset = token.map_or(0, |token| token.parse::<usize>().unwrap());
    page(&[START; PAGE_SIZE], Some(&(offset + PAGE_SIZE).to_string()))
}

#[test]
fn scans_the_full_range_with_the_saved_filter_and_follows_empty_pages() {
    let query = r#"severity = WARNING
-jsonPayload.outcome = "DENY"
AND sample(insertId, 0.1)
-- trailing comment"#;
    let result = summarize(interval(), Some(query), |filter, token| {
        assert_eq!(
            filter,
            format!("timestamp >= \"{START}\"\nAND timestamp < \"{END}\"\nAND (\n{query}\n)")
        );
        Ok(match token {
            None => page(&["2026-12-21T10:00:00Z"], Some("empty")),
            Some("empty") => page(&[], Some("oldest")),
            Some("oldest") => page(&[START], None),
            _ => panic!("unexpected cursor"),
        })
    })
    .unwrap();

    assert_eq!(result.sample_rate, 1.0);
    assert_eq!(
        result.timestamps,
        [
            interval().start,
            millis(timestamp("2026-12-21T10:00:00Z").unwrap())
        ]
    );
}

#[test]
fn replaces_a_capped_scan_with_a_complete_sample_of_the_original_range() {
    let query = r#"textPayload : "mention \"sample(insertId, 0.1)\""
AND sample(labels.random, 0.5)
-- sample(insertId, 0.1)"#;
    let result = summarize(interval(), Some(query), |filter, token| {
        assert!(filter.starts_with(&format!(
            "timestamp >= \"{START}\"\nAND timestamp < \"{END}\""
        )));
        assert!(filter.contains(query));
        if filter.ends_with("sample(insertId, 0.1)") {
            assert!(token.is_none());
            Ok(page(&[START, "2026-12-21T16:59:59.999999Z"], None))
        } else {
            Ok(busy_range_page(token))
        }
    })
    .unwrap();

    assert_eq!(result.sample_rate, 0.1);
    assert_eq!(result.timestamps, [interval().start, interval().end - 1]);
}

#[test]
fn a_capped_insert_id_sample_asks_for_a_narrower_query() {
    for query in [
        "sample(insertId, 0.1)",
        "NOT SaMpLe \n( -- keep only unsampled entries\n \"InSeRtId\" , 0.1)",
    ] {
        let result = summarize(interval(), Some(query), |filter, token| {
            assert_eq!(
                filter,
                format!("timestamp >= \"{START}\"\nAND timestamp < \"{END}\"\nAND (\n{query}\n)")
            );
            Ok(busy_range_page(token))
        });

        assert!(matches!(
            result,
            Err(CloudProjectError::Request { message }) if message.contains("narrow the filter")
        ));
    }
}

#[test]
fn caches_timeline_counts_by_query_and_range_and_removes_them_with_the_project() {
    let fixture = tempfile::tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    let project = "sample-project";
    store.add_cloud_project(project, None).unwrap();
    store
        .save_cloud_log_view(project, None, "Errors", "severity >= ERROR".into())
        .unwrap();
    let all = CloudLogTarget::resolve(&store, project.into(), None).unwrap();
    let errors = CloudLogTarget::resolve(&store, project.into(), Some("Errors".into())).unwrap();
    let timeline = CloudLogTimeline {
        interval: interval(),
        timestamps: vec![interval().start],
        sample_rate: 0.1,
    };
    cache::remember(&store, &errors, CloudLogRange::Week, &timeline);
    let unrelated = store
        .cloud_timeline_cache()
        .join(format!("{project}-unrelated.json"));
    fs::write(&unrelated, "{}").unwrap();

    let reopened = SettingsStore::new(fixture.path().to_owned());
    let restored = cached(&reopened, &errors, CloudLogRange::Week).unwrap();
    assert_eq!(restored.timestamps, timeline.timestamps);
    assert_eq!(restored.sample_rate, 0.1);
    assert!(cached(&reopened, &errors, CloudLogRange::Day).is_none());
    assert!(cached(&reopened, &all, CloudLogRange::Week).is_none());

    let _purge_lock = purge_project(&store, project).unwrap();
    let competing_lock = fs::OpenOptions::new()
        .write(true)
        .open(store.cloud_timeline_cache().join("cache.lock"))
        .unwrap();
    assert!(matches!(
        competing_lock.try_lock(),
        Err(fs::TryLockError::WouldBlock)
    ));
    assert!(cached(&reopened, &errors, CloudLogRange::Week).is_none());
    assert_eq!(fs::read_to_string(unrelated).unwrap(), "{}");
}

#[test]
fn keeps_cached_timeline_counts_for_the_account_that_loaded_them() {
    let fixture = tempfile::tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    let project = "sample-project";
    let first_account = Some("first@example.com".into());
    store
        .add_cloud_project(project, first_account.clone())
        .unwrap();
    let first = CloudLogTarget::resolve(&store, project.into(), None).unwrap();
    let timeline = CloudLogTimeline {
        interval: interval(),
        timestamps: vec![interval().start],
        sample_rate: 1.0,
    };
    cache::remember(&store, &first, CloudLogRange::Week, &timeline);

    store
        .set_cloud_project_account(project, Some("second@example.com".into()))
        .unwrap();
    let second = CloudLogTarget::resolve(&store, project.into(), None).unwrap();
    assert!(cached(&store, &second, CloudLogRange::Week).is_none());
    cache::remember(&store, &first, CloudLogRange::Day, &timeline);

    store
        .set_cloud_project_account(project, first_account)
        .unwrap();
    let restored = cached(&store, &first, CloudLogRange::Week).unwrap();
    assert_eq!(restored.timestamps, timeline.timestamps);
    assert!(cached(&store, &first, CloudLogRange::Day).is_none());
}

#[test]
fn cache_trimming_only_removes_timeline_files() {
    let fixture = tempfile::tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    let project = "sample-project";
    store.add_cloud_project(project, None).unwrap();
    let target = CloudLogTarget::resolve(&store, project.into(), None).unwrap();
    let directory = store.cloud_timeline_cache();
    fs::create_dir(&directory).unwrap();

    let old_timeline = directory.join(format!("{project}-{}.json", digest_hex("old")));
    let unrelated = directory.join(format!("{project}-{}.json", "g".repeat(64)));
    for path in [&old_timeline, &unrelated] {
        fs::File::create(path)
            .unwrap()
            .set_len(9 * 1024 * 1024)
            .unwrap();
    }
    let timeline = CloudLogTimeline {
        interval: interval(),
        timestamps: vec![interval().start],
        sample_rate: 1.0,
    };
    cache::remember(&store, &target, CloudLogRange::Week, &timeline);

    assert!(!old_timeline.exists());
    assert!(unrelated.exists());
    assert!(cached(&store, &target, CloudLogRange::Week).is_some());
}

#[test]
fn cached_insert_id_samples_require_an_exact_scan() {
    let fixture = tempfile::tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    let project = "sample-project";
    store.add_cloud_project(project, None).unwrap();
    store
        .save_cloud_log_view(project, None, "Sampled", "sample(insertId, 0.1)".into())
        .unwrap();
    let target = CloudLogTarget::resolve(&store, project.into(), Some("Sampled".into())).unwrap();
    let mut timeline = CloudLogTimeline {
        interval: interval(),
        timestamps: vec![interval().start],
        sample_rate: 0.1,
    };
    cache::remember(&store, &target, CloudLogRange::Week, &timeline);
    assert!(cached(&store, &target, CloudLogRange::Week).is_none());

    timeline.sample_rate = 1.0;
    cache::remember(&store, &target, CloudLogRange::Week, &timeline);
    let restored = cached(&store, &target, CloudLogRange::Week).unwrap();
    assert_eq!(restored.timestamps, timeline.timestamps);
    assert_eq!(restored.sample_rate, 1.0);
}
