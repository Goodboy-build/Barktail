use super::*;

#[test]
fn emits_complete_objects_without_waiting_for_the_end_of_the_array() {
    let mut parser = JsonEntries::default();
    let mut entries = Vec::new();
    parser
        .push(
            b"[\n  {\"logName\":\"projects/sample-project/logs/stdout\",",
            &mut entries,
        )
        .unwrap();
    assert!(entries.is_empty());
    parser
        .push(
            b"\n   \"textPayload\":\"a }\\\"{ b\",\"jsonPayload\":{\"id\":18446744073709551616}}",
            &mut entries,
        )
        .unwrap();
    assert_eq!(entries.len(), 1);
    assert!(entries[0].text.contains("18446744073709551616"));

    parser.push(b",\n {\"logName\":\"projects/sample-project/logs/stdout\",\"textPayload\":\"ready\"}\n]", &mut entries).unwrap();
    assert_eq!(entries.len(), 2);
    assert!(parser.0.is_empty());
}

#[test]
fn distinguishes_expired_login_from_unavailable_live_tailing() {
    assert!(matches!(
        diagnostics(b"gcloud auth login", false),
        CloudProjectError::Connection { .. }
    ));
    assert!(matches!(
        diagnostics(b"Please install grpcio", false),
        CloudProjectError::Request { .. }
    ));
}

#[test]
fn stream_and_snapshot_entries_use_the_same_field_paths_and_identity() {
    let tail = stream_entry(r#"{"log_name":"projects/sample-project/logs/stdout","insert_id":"log-1","timestamp":"2026-01-01T10:00:00Z","json_payload":{"request_id":18446744073709551616},"http_request":{"request_method":"GET","status":403,"user_agent":"Probe/1.0","request_url":"/admin"}}"#).unwrap();
    let read = super::super::parse_log(r#"{"logName":"projects/sample-project/logs/stdout","insertId":"log-1","timestamp":"2026-01-01T10:00:00.000Z","httpRequest":{"requestMethod":"GET","status":403,"userAgent":"Probe/1.0","requestUrl":"/admin"}}"#).unwrap();
    assert_eq!(tail.key, read.key);
    assert!(tail
        .text
        .contains(r#""jsonPayload":{"request_id":18446744073709551616}"#));
    assert!(tail.text.contains(r#""userAgent":"Probe/1.0""#));
    assert_eq!(
        serde_json::to_value(tail.cloud_entry.http_request).unwrap(),
        serde_json::to_value(read.cloud_entry.http_request).unwrap()
    );
}
