use super::*;
use crate::cloud_logging::projects::parse_log;
use serde_json::json;

fn entry(time: &str, insert_id: usize) -> CloudProjectLog {
    parse_log(
        &json!({
            "logName": "projects/sample-project/logs/stdout",
            "timestamp": time,
            "insertId": format!("{insert_id:03}"),
            "textPayload": format!("entry {insert_id}")
        })
        .to_string(),
    )
    .unwrap()
}

fn older_page(
    mut entries: Vec<CloudProjectLog>,
    boundary: Option<(OffsetDateTime, usize)>,
) -> CloudLogPage {
    entries.reverse();
    page(entries, boundary, PageDirection::Older).unwrap()
}

#[test]
fn intersects_the_selected_window_and_saved_query() {
    let cutoff = timestamp("2026-12-01T10:00:00Z").unwrap();
    let before = timestamp("2026-12-15T12:00:00.123456789Z").unwrap();
    let filter = "severity >= ERROR OR log_id(\"requests\")\n-- saved comment";
    assert_eq!(
        history_filter(Some(filter), cutoff, None, Some((before, PageDirection::Older))),
        format!("timestamp >= \"2026-12-01T10:00:00Z\"\nAND timestamp <= \"2026-12-15T12:00:00.123456789Z\"\nAND (\n{filter}\n)")
    );
    assert_eq!(
        history_filter(None, cutoff, None, None),
        "timestamp >= \"2026-12-01T10:00:00Z\""
    );
}

#[test]
fn ranges_have_the_configured_durations() {
    for (range, days) in [
        (CloudLogRange::Day, 1),
        (CloudLogRange::Week, 7),
        (CloudLogRange::Fortnight, 14),
        (CloudLogRange::Month, 30),
    ] {
        assert_eq!(range.duration(), Duration::days(days));
    }
}

#[test]
fn interval_pagination_keeps_every_page_between_the_same_endpoints() {
    let start = timestamp("2026-12-15T12:00:00Z").unwrap();
    let end = timestamp("2026-12-15T13:00:00Z").unwrap();
    let boundary = timestamp("2026-12-15T12:45:00.123456789Z").unwrap();
    let filter = Some("severity = WARNING");
    let older = history_filter(
        filter,
        start,
        Some(end),
        Some((boundary, PageDirection::Older)),
    );
    let newer = history_filter(
        filter,
        start,
        Some(end),
        Some((boundary, PageDirection::Newer)),
    );
    assert_eq!(
        older,
        "timestamp >= \"2026-12-15T12:00:00Z\"\nAND timestamp < \"2026-12-15T13:00:00Z\"\nAND timestamp <= \"2026-12-15T12:45:00.123456789Z\"\nAND (\nseverity = WARNING\n)"
    );
    assert_eq!(
        newer,
        "timestamp >= \"2026-12-15T12:00:00Z\"\nAND timestamp < \"2026-12-15T13:00:00Z\"\nAND timestamp >= \"2026-12-15T12:45:00.123456789Z\"\nAND (\nseverity = WARNING\n)"
    );
}

#[test]
fn pages_through_equal_timestamps_without_skipping_or_repeating_entries() {
    let time = "2026-12-15T12:00:00.123456789Z";
    let earlier = "2026-12-15T12:00:00Z";
    let total = 2 * RECENT_LIMIT + 1;
    let peer = |id| entry(time, id);

    let first = older_page((total - RECENT_LIMIT - 1..total).map(peer).collect(), None);
    assert_eq!(first.entries.len(), RECENT_LIMIT);
    assert_eq!(
        first.entries[0].cloud_entry.message,
        format!("entry {}", total - RECENT_LIMIT)
    );
    let cursor = first.older.unwrap();
    assert_eq!(cursor.timestamp, time);
    assert_eq!(cursor.count as usize, RECENT_LIMIT);

    let second = older_page(
        (0..total).map(peer).collect(),
        Some((timestamp(time).unwrap(), RECENT_LIMIT)),
    );
    assert_eq!(second.entries.len(), RECENT_LIMIT);
    assert_eq!(second.entries[0].cloud_entry.message, "entry 1");
    let cursor = second.older.unwrap();
    assert_eq!(cursor.count as usize, 2 * RECENT_LIMIT);

    let mut entries = vec![entry(earlier, total)];
    entries.extend((0..total).map(peer));
    let third = older_page(entries, Some((timestamp(time).unwrap(), 2 * RECENT_LIMIT)));
    assert_eq!(
        third.entries[0].cloud_entry.message,
        format!("entry {total}")
    );
    assert_eq!(third.entries[1].cloud_entry.message, "entry 0");
    assert!(third.older.is_none());
}

#[test]
fn loads_the_nearest_newer_entries_first_and_resumes_within_equal_timestamps() {
    let time = "2026-12-15T12:00:00.123456789Z";
    let later = "2026-12-15T12:00:00.123456790Z";
    let peer = |id| entry(time, id);

    let first = page(
        (0..=RECENT_LIMIT).map(peer).collect(),
        Some((timestamp(time).unwrap(), 0)),
        PageDirection::Newer,
    )
    .unwrap();
    assert_eq!(first.entries.len(), RECENT_LIMIT);
    assert_eq!(first.entries[0].cloud_entry.message, "entry 0");
    assert!(first.older.is_none());
    let next = first.newer.unwrap();
    assert_eq!(next.timestamp, time);
    assert_eq!(next.count as usize, RECENT_LIMIT);

    let mut entries: Vec<_> = (0..=RECENT_LIMIT).map(peer).collect();
    entries.push(entry(later, RECENT_LIMIT + 1));
    let second = page(
        entries,
        Some((timestamp(&next.timestamp).unwrap(), next.count as usize)),
        PageDirection::Newer,
    )
    .unwrap();
    assert_eq!(second.entries.len(), 2);
    assert_eq!(second.entries[0].cloud_entry.message, "entry 50");
    assert_eq!(second.entries[1].cloud_entry.message, "entry 51");
    assert!(second.newer.is_none());
}

#[test]
fn rejects_a_continuation_cursor_above_the_same_timestamp_limit() {
    let time = "2026-12-15T12:00:00.123456789Z";
    let boundary = timestamp(time).unwrap();
    let entries: Vec<_> = (0..=MAX_SAME_TIMESTAMP + RECENT_LIMIT)
        .map(|id| entry(time, id))
        .collect();

    for direction in [PageDirection::Older, PageDirection::Newer] {
        let at_limit = page(
            entries[..=MAX_SAME_TIMESTAMP].to_vec(),
            Some((boundary, MAX_SAME_TIMESTAMP - RECENT_LIMIT)),
            direction,
        )
        .unwrap();
        let cursor = at_limit.older.or(at_limit.newer).unwrap();
        assert_eq!(cursor.count as usize, MAX_SAME_TIMESTAMP);

        assert!(matches!(
            page(entries.clone(), Some((boundary, MAX_SAME_TIMESTAMP)), direction),
            Err(CloudProjectError::Request { message })
                if message == "Many entries share this timestamp. Narrow the view filter to load more."
        ));
    }
}

#[test]
fn pagination_resumes_from_the_last_entry_that_fits_the_byte_limit() {
    let time = "2026-12-15T12:00:00.123456789Z";
    let entry_bytes = 256 * 1024;
    let entries: Vec<_> = (0..RECENT_LIMIT)
        .map(|id| {
            let mut log = entry(time, id);
            log.text
                .extend(std::iter::repeat_n(' ', entry_bytes - log.text.len()));
            log
        })
        .collect();
    let first = older_page(entries.clone(), None);
    let shown = cache::MAX_PAGE_BYTES / entry_bytes;
    assert_eq!(first.entries.len(), shown);
    assert_eq!(
        first.entries[0].cloud_entry.message,
        format!("entry {}", RECENT_LIMIT - shown)
    );
    let cursor = first.older.unwrap();
    assert_eq!(cursor.timestamp, time);
    assert_eq!(cursor.count as usize, shown);
    let second = older_page(
        entries,
        Some((timestamp(&cursor.timestamp).unwrap(), cursor.count as usize)),
    );
    assert_eq!(second.entries.len(), RECENT_LIMIT - shown);
    assert_eq!(second.entries[0].cloud_entry.message, "entry 0");
    assert_eq!(
        second.entries.last().unwrap().cloud_entry.message,
        format!("entry {}", RECENT_LIMIT - shown - 1)
    );
    assert!(second.older.is_none());
}
