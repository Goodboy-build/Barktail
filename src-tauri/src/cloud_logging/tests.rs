use super::*;

#[test]
fn summarizes_and_inspects_a_cloud_logging_export() {
    let line = r#"{"logName":"projects/demo/logs/stdout","severity":500,
        "timestamp":"2026-01-01T10:00:00.123456789Z","receiveTimestamp":"2026-01-01T10:00:01Z",
        "trace":"projects/demo/traces/request","logging.googleapis.com/trace":"projects/demo/traces/other",
        "resource":{"type":"cloud_run_revision"},
        "jsonPayload":{"message":"Request failed\nRetrying","requestId":18446744073709551616}}"#;

    let summary = summarize(line).unwrap();
    assert_eq!(summary.severity, Some("ERROR"));
    assert_eq!(summary.message, "Request failed");
    assert_eq!(
        summary.timestamp.as_deref(),
        Some("2026-01-01T10:00:00.123456789Z")
    );
    assert_eq!(
        summary.trace.as_deref(),
        Some("projects/demo/traces/request")
    );

    let details = inspect(line).unwrap();
    assert_eq!(details.message, "Request failed\nRetrying");
    assert_eq!(details.timestamp, summary.timestamp);
    assert_eq!(details.trace, summary.trace);
    assert_eq!(details.resource.as_deref(), Some("cloud_run_revision"));
    let CloudLogValue::Object(fields) = details.json else {
        panic!("expected a structured log object");
    };
    let Some((_, CloudLogValue::Object(payload))) =
        fields.iter().find(|(key, _)| key == "jsonPayload")
    else {
        panic!("expected an object payload");
    };
    let (_, request_id) = payload.iter().find(|(key, _)| key == "requestId").unwrap();
    assert_eq!(
        serde_json::to_value(request_id).unwrap(),
        serde_json::json!({"kind": "number", "value": "18446744073709551616"})
    );
}

#[test]
fn recognizes_structured_stdout_and_http_requests() {
    let stdout = r#"{"severity":"warn","message":"Service ready",
        "time":"2026-01-01T11:00:00+01:00",
        "logging.googleapis.com/trace":"projects/demo/traces/fixture"}"#;
    let summary = summarize(stdout).unwrap();
    assert_eq!(summary.severity, Some("WARNING"));
    assert_eq!(summary.message, "Service ready");
    assert_eq!(
        summary.timestamp.as_deref(),
        Some("2026-01-01T11:00:00+01:00")
    );
    assert_eq!(
        summary.trace.as_deref(),
        Some("projects/demo/traces/fixture")
    );
    assert_eq!(inspect(stdout).unwrap().trace, summary.trace);
    let untimed = summarize(r#"{"severity":"info","message":"Listening"}"#).unwrap();
    assert!(untimed.timestamp.is_none());
    assert!(untimed.trace.is_none());

    let request = r#"{"logName":"folders/123/logs/requests",
        "receiveTimestamp":"2026-01-01T10:00:01Z",
        "httpRequest":{"requestMethod":"GET","status":200,"userAgent":"Probe/1.0","requestUrl":"/health"}}"#;
    let summary = summarize(request).unwrap();
    assert_eq!(summary.message, "GET /health");
    assert!(summary.has_payload_message.is_none());
    assert_eq!(summary.timestamp.as_deref(), Some("2026-01-01T10:00:01Z"));
    assert_eq!(
        serde_json::to_value(summary.http_request).unwrap(),
        serde_json::json!({ "method": "GET", "status": 200, "userAgent": "Probe/1.0", "url": "/health" })
    );
}

#[test]
fn identifies_payload_messages_in_http_log_entries() {
    let line = r#"{"logName":"projects/demo/logs/stdout","severity":"WARNING",
        "jsonPayload":{"message":"Request blocked\nRetrying"},
        "httpRequest":{"requestMethod":"POST","requestUrl":"https://example.test/requests"}}"#;
    let summary = serde_json::to_value(summarize(line).unwrap()).unwrap();

    assert_eq!(summary["message"], "Request blocked");
    assert_eq!(summary["hasPayloadMessage"], true);
    assert_eq!(
        summary["httpRequest"]["url"],
        "https://example.test/requests"
    );
    assert_eq!(inspect(line).unwrap().message, "Request blocked\nRetrying");

    let blank = r#"{"logName":"projects/demo/logs/stdout","severity":"WARNING",
        "jsonPayload":{"message":" \t\n"},
        "httpRequest":{"requestMethod":"POST","requestUrl":"https://example.test/requests"}}"#;
    let summary = summarize(blank).unwrap();
    assert_eq!(summary.message, "POST https://example.test/requests");
    assert!(summary.has_payload_message.is_none());
}

#[test]
fn summarizes_partial_http_requests_and_retains_payload_messages_for_inspection() {
    let request = r#"{"severity":"INFO","httpRequest":{"status":"204","userAgent":"Probe/1.0"}}"#;
    let summary = summarize(request).unwrap();
    assert_eq!(
        serde_json::to_value(summary.http_request).unwrap(),
        serde_json::json!({ "status": 204, "userAgent": "Probe/1.0" })
    );

    let request =
        r#"{"severity":"WARNING","message":"Rejected","httpRequest":{"requestMethod":"POST"}}"#;
    assert_eq!(inspect(request).unwrap().message, "Rejected");

    let request = r#"{"severity":"INFO","message":"Ready","httpRequest":{"status":null}}"#;
    assert!(summarize(request).unwrap().http_request.is_none());
}

#[test]
fn skips_plain_text_malformed_and_unrelated_json() {
    for line in [
        "INFO service ready",
        r#"{"severity":"INFO","message":broken}"#,
        r#"{"message":"ordinary object","logName":"projects/demo/logs/"}"#,
        r#"{"message":"unknown severity","severity":250}"#,
    ] {
        assert!(summarize(line).is_none());
        assert!(inspect(line).is_err());
    }
}
