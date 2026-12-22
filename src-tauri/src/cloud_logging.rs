pub(super) mod projects;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::borrow::Cow;

pub(super) const SEVERITY_LEVELS: [&str; 9] = [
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

#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(optional_fields))]
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CloudLogSummary {
    message: String,
    // Distinguish payload messages from generated request summaries.
    #[serde(skip_serializing_if = "Option::is_none")]
    has_payload_message: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional, type = "CloudLogSeverity"))]
    severity: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    timestamp: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    trace: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    http_request: Option<CloudHttpRequest>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(optional_fields))]
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CloudHttpRequest {
    #[serde(skip_serializing_if = "Option::is_none")]
    method: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    user_agent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
}

impl CloudHttpRequest {
    fn parse(value: &Value) -> Option<Self> {
        let method = text(&value["requestMethod"]);
        let status_value = &value["status"];
        let status = status_value
            .as_u64()
            .and_then(|code| u16::try_from(code).ok())
            .or_else(|| text(status_value)?.trim().parse().ok());
        let user_agent = text(&value["userAgent"]);
        let url = text(&value["requestUrl"]);
        if method.is_none() && status.is_none() && user_agent.is_none() && url.is_none() {
            return None;
        }

        Some(Self {
            method: method.map(str::to_owned),
            status,
            user_agent: user_agent.map(str::to_owned),
            url: url.map(str::to_owned),
        })
    }
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(rename = "CloudLogDetail"))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CloudLogDetails {
    message: String,
    timestamp: Option<String>,
    log_name: Option<String>,
    resource: Option<String>,
    trace: Option<String>,
    json: CloudLogValue,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub(crate) enum CloudLogValue {
    Null,
    Boolean(bool),
    Number(String),
    String(String),
    Array(Vec<CloudLogValue>),
    Object(Vec<(String, CloudLogValue)>),
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(untagged)]
pub(crate) enum CloudLogPathSegment {
    Key(String),
    Index(u32),
}

pub(crate) type CloudLogFieldPath = Vec<CloudLogPathSegment>;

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

        Self::from_record(serde_json::from_str(input).ok()?)
    }

    fn from_record(record: Value) -> Option<Self> {
        let fields = record.as_object()?;
        let severity = severity_level(&record["severity"])
            .or_else(|| severity_level(&record["logging.googleapis.com/severity"]));
        let is_export = text(&record["logName"]).is_some_and(is_cloud_log_name);
        let is_structured_output = severity.is_some()
            && (record["message"].is_string() || record["httpRequest"].is_object());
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

    fn message(&self) -> (Cow<'_, str>, bool) {
        let record = &self.record;
        let payload = &record["jsonPayload"];
        let message = text(&record["textPayload"])
            .or_else(|| text(&payload["message"]))
            .or_else(|| text(&record["message"]))
            .or_else(|| text(&payload["msg"]));
        if let Some(message) = message {
            return (Cow::Borrowed(message), true);
        }

        if let Some(method_name) = text(&record["protoPayload"]["methodName"]) {
            return (Cow::Borrowed(method_name), false);
        }

        let request = &record["httpRequest"];
        let fallback = match (
            text(&request["requestMethod"]),
            text(&request["requestUrl"]),
        ) {
            (Some(method), Some(url)) => Cow::Owned(format!("{method} {url}")),
            (Some(part), None) | (None, Some(part)) => Cow::Borrowed(part),
            (None, None) => Cow::Borrowed("Cloud Logging entry"),
        };
        (fallback, false)
    }

    fn timestamp(&self) -> Option<&str> {
        text(&self.record["timestamp"])
            .or_else(|| text(&self.record["time"]))
            .or_else(|| text(&self.record["receiveTimestamp"]))
    }

    fn trace(&self) -> Option<&str> {
        text(&self.record["trace"]).or_else(|| text(&self.record["logging.googleapis.com/trace"]))
    }

    fn summary(&self) -> CloudLogSummary {
        let (message, has_payload_message) = self.message();
        let preview = message.trim().lines().next().unwrap_or_default();
        let http_request = CloudHttpRequest::parse(&self.record["httpRequest"]);
        CloudLogSummary {
            message: preview.to_owned(),
            has_payload_message: (has_payload_message && http_request.is_some()).then_some(true),
            severity: self.severity,
            timestamp: self.timestamp().map(str::to_owned),
            trace: self.trace().map(str::to_owned),
            http_request,
        }
    }
}

pub fn summarize(line: &str) -> Option<CloudLogSummary> {
    CloudLog::parse(line).map(|entry| entry.summary())
}

pub fn inspect(line: &str) -> Result<CloudLogDetails, String> {
    let entry = CloudLog::parse(line).ok_or("Could not recognize the Cloud Logging entry.")?;
    let record = &entry.record;
    let (message, _) = entry.message();
    Ok(CloudLogDetails {
        message: message.into_owned(),
        timestamp: entry.timestamp().map(str::to_owned),
        log_name: text(&record["logName"]).map(str::to_owned),
        resource: text(&record["resource"]["type"]).map(str::to_owned),
        trace: entry.trace().map(str::to_owned),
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
mod tests;
