use serde::Serialize;
use serde_json::Value;
use std::borrow::Cow;

const SEVERITY_LEVELS: [&str; 9] = [
    "DEFAULT",
    "DEBUG",
    "INFO",
    "NOTICE",
    "WARNING",
    "ERROR",
    "CRITICAL",
    "ALERT",
    "EMERGENCY",
];

#[derive(Debug, Serialize)]
pub struct CloudLogSummary {
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    severity: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    timestamp: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudLogDetails {
    message: String,
    timestamp: Option<String>,
    log_name: Option<String>,
    resource: Option<String>,
    trace: Option<String>,
    json: CloudLogValue,
}

#[derive(Serialize)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
enum CloudLogValue {
    Null,
    Boolean(bool),
    Number(String),
    String(String),
    Array(Vec<CloudLogValue>),
    Object(Vec<(String, CloudLogValue)>),
}

impl From<Value> for CloudLogValue {
    fn from(value: Value) -> Self {
        match value {
            Value::Null => Self::Null,
            Value::Bool(value) => Self::Boolean(value),
            Value::Number(value) => Self::Number(value.to_string()),
            Value::String(value) => Self::String(value),
            Value::Array(values) => Self::Array(values.into_iter().map(Self::from).collect()),
            Value::Object(fields) => Self::Object(
                fields
                    .into_iter()
                    .map(|(key, value)| (key, Self::from(value)))
                    .collect(),
            ),
        }
    }
}

struct CloudLog {
    record: Value,
    severity: Option<&'static str>,
}

impl CloudLog {
    fn parse(line: &str) -> Option<Self> {
        let input = line
            .trim_matches(|character: char| character.is_whitespace() || character == '\u{feff}');
        if !input.starts_with('{') || !input.ends_with('}') {
            return None;
        }

        let record: Value = serde_json::from_str(input).ok()?;
        let fields = record.as_object()?;
        let severity = severity_level(&record["severity"])
            .or_else(|| severity_level(&record["logging.googleapis.com/severity"]));
        let is_export = text(&record["logName"]).is_some_and(is_cloud_log_name);
        let is_structured_output = severity.is_some() && record["message"].is_string();
        if !is_export
            && !is_structured_output
            && !fields
                .keys()
                .any(|key| key.starts_with("logging.googleapis.com/"))
        {
            return None;
        }

        Some(Self { record, severity })
    }

    fn message(&self) -> Cow<'_, str> {
        let record = &self.record;
        let payload = &record["jsonPayload"];
        let message = text(&record["textPayload"])
            .or_else(|| text(&payload["message"]))
            .or_else(|| text(&record["message"]))
            .or_else(|| text(&payload["msg"]))
            .or_else(|| text(&record["protoPayload"]["methodName"]));
        if let Some(message) = message {
            return Cow::Borrowed(message);
        }

        let request = &record["httpRequest"];
        match (
            text(&request["requestMethod"]),
            text(&request["requestUrl"]),
        ) {
            (Some(method), Some(url)) => Cow::Owned(format!("{method} {url}")),
            (Some(part), None) | (None, Some(part)) => Cow::Borrowed(part),
            (None, None) => Cow::Borrowed("Cloud Logging entry"),
        }
    }

    fn timestamp(&self) -> Option<&str> {
        text(&self.record["timestamp"])
            .or_else(|| text(&self.record["time"]))
            .or_else(|| text(&self.record["receiveTimestamp"]))
    }
}

pub fn summarize(line: &str) -> Option<CloudLogSummary> {
    let entry = CloudLog::parse(line)?;
    let message = entry.message();
    let preview = message.trim().lines().next().unwrap_or_default();
    Some(CloudLogSummary {
        message: preview.to_owned(),
        severity: entry.severity,
        timestamp: entry.timestamp().map(str::to_owned),
    })
}

pub fn inspect(line: &str) -> Result<CloudLogDetails, String> {
    let entry = CloudLog::parse(line).ok_or("Could not recognize the Cloud Logging entry.")?;
    let record = &entry.record;
    Ok(CloudLogDetails {
        message: entry.message().into_owned(),
        timestamp: entry.timestamp().map(str::to_owned),
        log_name: text(&record["logName"]).map(str::to_owned),
        resource: text(&record["resource"]["type"]).map(str::to_owned),
        trace: text(&record["trace"])
            .or_else(|| text(&record["logging.googleapis.com/trace"]))
            .map(str::to_owned),
        json: entry.record.into(),
    })
}

fn text(value: &Value) -> Option<&str> {
    value.as_str().filter(|value| !value.trim().is_empty())
}

fn is_cloud_log_name(name: &str) -> bool {
    let mut parts = name.splitn(4, '/');
    matches!(
        parts.next(),
        Some("projects" | "organizations" | "folders" | "billingAccounts")
    ) && parts.next().is_some_and(|parent| !parent.is_empty())
        && parts.next() == Some("logs")
        && parts.next().is_some_and(|log| !log.is_empty())
}

fn severity_level(value: &Value) -> Option<&'static str> {
    if let Some(code) = value.as_f64() {
        return SEVERITY_LEVELS
            .iter()
            .copied()
            .enumerate()
            .find_map(|(index, level)| (code == (index * 100) as f64).then_some(level));
    }

    let name = value.as_str()?.trim();
    if name.eq_ignore_ascii_case("WARN") {
        return Some("WARNING");
    }
    SEVERITY_LEVELS
        .iter()
        .copied()
        .find(|level| level.eq_ignore_ascii_case(name))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn summarizes_and_inspects_a_cloud_logging_export() {
        let line = r#"{"logName":"projects/demo/logs/stdout","severity":500,
            "timestamp":"2026-01-01T10:00:00.123456789Z","receiveTimestamp":"2026-01-01T10:00:01Z",
            "resource":{"type":"cloud_run_revision"},
            "jsonPayload":{"message":"Request failed\nRetrying","requestId":18446744073709551616}}"#;

        let summary = summarize(line).unwrap();
        assert_eq!(summary.severity, Some("ERROR"));
        assert_eq!(summary.message, "Request failed");
        assert_eq!(
            summary.timestamp.as_deref(),
            Some("2026-01-01T10:00:00.123456789Z")
        );

        let details = inspect(line).unwrap();
        assert_eq!(details.message, "Request failed\nRetrying");
        assert_eq!(details.timestamp, summary.timestamp);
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
            inspect(stdout).unwrap().trace.as_deref(),
            Some("projects/demo/traces/fixture")
        );
        let untimed = summarize(r#"{"severity":"info","message":"Listening"}"#).unwrap();
        assert!(untimed.timestamp.is_none());

        let request = r#"{"logName":"folders/123/logs/requests",
            "receiveTimestamp":"2026-01-01T10:00:01Z",
            "httpRequest":{"requestMethod":"GET","requestUrl":"/health"}}"#;
        let summary = summarize(request).unwrap();
        assert_eq!(summary.message, "GET /health");
        assert_eq!(summary.timestamp.as_deref(), Some("2026-01-01T10:00:01Z"));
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
}
