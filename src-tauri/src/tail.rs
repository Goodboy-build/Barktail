use crate::cloud_logging::{self, CloudLogSummary};
pub(crate) use barktail_reader::tail::{history::HistoryRequest, LogPosition, Status};
use serde::Serialize;

#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(rename = "StreamedLogLine"))]
#[cfg_attr(test, ts(optional_fields))]
#[derive(Debug, Serialize)]
pub(crate) struct Line {
    pub source: String,
    pub text: String,
    pub position: LogPosition,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub live: Option<bool>,
    #[serde(rename = "cloudEntry", skip_serializing_if = "Option::is_none")]
    pub cloud_entry: Option<CloudLogSummary>,
}

impl From<barktail_reader::tail::Line> for Line {
    fn from(line: barktail_reader::tail::Line) -> Self {
        Self {
            source: line.source,
            position: line.position,
            live: line.live,
            cloud_entry: cloud_logging::summarize(&line.text),
            text: line.text,
        }
    }
}

#[cfg(test)]
mod tests;
