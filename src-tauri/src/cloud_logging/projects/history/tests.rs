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

#[test]
fn intersects_the_selected_window_and_saved_query() {
    let cutoff = timestamp("2026-12-01T10:00:00Z").unwrap();
    let before = timestamp("2026-12-15T12:00:00.123456789Z").unwrap();
    let filter = "severity >= ERROR OR log_id(\"requests\")\n-- saved comment";
    assert_eq!(
        history_filter(Some(filter), cutoff, Some(before)),
        format!("timestamp >= \"2026-12-01T10:00:00Z\"\nAND timestamp <= \"2026-12-15T12:00:00.123456789Z\"\nAND (\n{filter}\n)")
    );
    assert_eq!(
        history_filter(None, cutoff, None),
        "timestamp >= \"2026-12-01T10:00:00Z\""
    );
    for (range, days) in [
        (CloudLogRange::Day, 1),
        (CloudLogRange::Week, 7),
        (CloudLogRange::Fortnight, 14),
        (CloudLogRange::Month, 30),
    ] {
        let start = OffsetDateTime::now_utc() - Duration::days(days);
        assert!(range.cutoff() >= start);
        assert!(range.cutoff() < start + Duration::seconds(1));
    }
}

#[test]
fn pages_through_equal_timestamps_without_skipping_or_repeating_entries() {
    let time = "2026-12-15T12:00:00.123456789Z";
    let earlier = "2026-12-15T12:00:00Z";
    let total = 2 * RECENT_LIMIT + 1;
    let peer = |id| entry(time, id);

    let first = page((total - RECENT_LIMIT - 1..total).map(peer).collect(), None);
    assert_eq!(first.entries.len(), RECENT_LIMIT);
    assert_eq!(
        first.entries[0].cloud_entry.message,
        format!("entry {}", total - RECENT_LIMIT)
    );
    let cursor = first.older.unwrap();
    assert_eq!(cursor.timestamp, time);
    assert_eq!(cursor.count as usize, RECENT_LIMIT);

    let second = page(
        (0..total).map(peer).collect(),
        Some((timestamp(time).unwrap(), RECENT_LIMIT)),
    );
    assert_eq!(second.entries.len(), RECENT_LIMIT);
    assert_eq!(second.entries[0].cloud_entry.message, "entry 1");
    let cursor = second.older.unwrap();
    assert_eq!(cursor.count as usize, 2 * RECENT_LIMIT);

    let mut entries = vec![entry(earlier, total)];
    entries.extend((0..total).map(peer));
    let third = page(entries, Some((timestamp(time).unwrap(), 2 * RECENT_LIMIT)));
    assert_eq!(
        third.entries[0].cloud_entry.message,
        format!("entry {total}")
    );
    assert_eq!(third.entries[1].cloud_entry.message, "entry 0");
    assert!(third.older.is_none());
}
