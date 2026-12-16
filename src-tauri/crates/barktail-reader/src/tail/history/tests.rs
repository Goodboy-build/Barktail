use super::*;
use crate::tail::Tail;
use std::{fs, io::Write, os::unix::fs::symlink};

fn request(anchor: Option<LogPosition>) -> HistoryRequest {
    HistoryRequest {
        source: "app.log".into(),
        anchor,
        inclusive: false,
    }
}

#[test]
fn limits_each_scroll_to_one_small_page_across_all_sources() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let mut requests = Vec::new();
    for source in ["app.log", "worker.log"] {
        fs::write(root.join(source), "entry\n".repeat(10_000)).unwrap();
        requests.push(HistoryRequest {
            source: source.into(),
            ..request(None)
        });
    }

    let recent = read(&root, &requests, false).unwrap();
    assert_eq!(recent.len(), 32);
    for query in &mut requests {
        let rows: Vec<_> = recent
            .iter()
            .filter(|row| row.source == query.source)
            .collect();
        assert_eq!(rows.len(), 16);
        assert_eq!(rows[15].position.end, 60_000);
        query.anchor = Some(rows[0].position.clone());
    }
    let previous = read(&root, &requests, false).unwrap();
    assert_eq!(previous.len(), 32);
    assert_eq!(previous[15].position.end, recent[0].position.start);
    assert_eq!(previous[31].position.end, recent[16].position.start);
    let next = read(&root, &[request(Some(previous[0].position.clone()))], true).unwrap();
    assert_eq!(next.len(), 31);
    assert_eq!(next[0].position.start, previous[0].position.end);
}

#[test]
fn pages_back_to_the_start_and_forward_without_moving_the_live_cursor() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let path = root.join("app.log");
    let records = (0..427)
        .map(|id| format!("message {id} 🐕\r\n"))
        .collect::<String>();
    fs::write(&path, format!("{records}pending")).unwrap();
    let mut tail = Tail::default();
    let (_, mut lines) = tail.poll(&root);
    assert_eq!(lines.len(), 100);
    while lines[0].position.start > 0 {
        let mut page = read(&root, &[request(Some(lines[0].position.clone()))], false).unwrap();
        assert_eq!(page.last().unwrap().position.end, lines[0].position.start);
        page.append(&mut lines);
        lines = page;
    }
    assert_eq!(lines.len(), 427);
    for (index, line) in lines.iter().enumerate() {
        assert_eq!(line.text, format!("message {index} 🐕"));
    }
    let forward = read(&root, &[request(Some(lines[398].position.clone()))], true).unwrap();
    assert_eq!(forward.len(), 28);
    assert_eq!(forward[0].text, "message 399 🐕");
    let mut file = fs::OpenOptions::new().append(true).open(path).unwrap();
    writeln!(file, " done").unwrap();
    let (_, live) = tail.poll(&root);
    assert_eq!(live.len(), 1);
    assert_eq!(live[0].text, "pending done");
    assert_eq!(live[0].position.start, records.len() as u64);
}

#[test]
fn reenabled_files_can_page_through_a_large_gap_back_to_the_first_record() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let path = root.join("app.log");
    fs::write(&path, "entry 0\n").unwrap();
    let mut tail = Tail::default();
    assert_eq!(tail.poll(&root).1.len(), 1);
    tail.set_files(Some(Default::default()));
    let mut writer = fs::OpenOptions::new().append(true).open(&path).unwrap();
    for id in 1..=7200 {
        writeln!(writer, "entry {id}").unwrap();
    }
    assert!(tail.poll(&root).1.is_empty());
    tail.set_files(None);
    let (_, mut page) = tail.poll(&root);
    let mut expected = 7200;
    loop {
        let first = page[0].position.clone();
        for line in page.iter().rev() {
            assert_eq!(line.text, format!("entry {expected}"));
            expected -= 1;
        }
        if first.start == 0 {
            break;
        }
        page = read(&root, &[request(Some(first))], false).unwrap();
    }
    assert_eq!(expected, -1);
    writeln!(writer, "entry 7201").unwrap();
    let (_, next) = tail.poll(&root);
    assert_eq!(next.len(), 1);
    assert_eq!(next[0].text, "entry 7201");
}

#[test]
fn handles_long_records_and_does_not_merge_rotations_or_rewrites() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let path = root.join("app.log");
    fs::write(
        &path,
        format!("first\n{}\n\nlast\nunfinished", "x".repeat(150_000)),
    )
    .unwrap();
    let page = read(&root, &[request(None)], false).unwrap();
    assert_eq!(page.len(), 4);
    assert!(page[1].text.ends_with(" … [line truncated]"));
    assert_eq!(page[2].text, "");
    let mut query = request(Some(page[3].position.clone()));
    query.inclusive = true;
    let queries = [query];
    assert_eq!(read(&root, &queries, true).unwrap()[0].text, "last");
    fs::rename(&path, root.join("old")).unwrap();
    fs::copy(root.join("old"), &path).unwrap();
    assert!(read(&root, &queries, false).unwrap().is_empty());
    let latest = read(&root, &[request(None)], false).unwrap();
    fs::write(&path, "a".repeat(160_000)).unwrap();
    assert!(
        read(&root, &[request(Some(latest[3].position.clone()))], false)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn only_reads_real_log_files_inside_the_scan_depth() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    fs::write(root.join("other"), "secret\n").unwrap();
    symlink(root.join("other"), root.join("app.log")).unwrap();
    assert!(read(&root, &[request(None)], false).unwrap().is_empty());
    for source in ["../other.log", "/tmp/file.log", "other", "a/b/c/file.log"] {
        let mut query = request(None);
        query.source = source.into();
        assert!(read(&root, &[query], false).is_err());
    }
}
