use super::{
    cache, gcloud_command, logging_command, parse_logs, read_output, CloudLogTarget,
    CloudProjectError, CloudProjectLog, MAX_LOG_OUTPUT, READ_TIMEOUT, RECENT_LIMIT,
};
use crate::settings::SettingsStore;
use serde::{Deserialize, Serialize};
use time::{format_description::well_known::Rfc3339, Duration, OffsetDateTime};

const MAX_SAME_TIMESTAMP: usize = 3_000;
const MAX_RANGE_DAYS: i64 = 30;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum CloudLogRange {
    #[default]
    Day,
    Week,
    Fortnight,
    Month,
}

impl CloudLogRange {
    pub fn cutoff(self) -> OffsetDateTime {
        OffsetDateTime::now_utc() - self.duration()
    }

    pub(super) fn duration(self) -> Duration {
        Duration::days(match self {
            Self::Day => 1,
            Self::Week => 7,
            Self::Fortnight => 14,
            Self::Month => MAX_RANGE_DAYS,
        })
    }
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Copy, Deserialize, Serialize)]
pub(crate) struct CloudLogInterval {
    pub start: i64,
    pub end: i64,
}

impl CloudLogInterval {
    pub(super) fn times(self) -> Result<(OffsetDateTime, OffsetDateTime), CloudProjectError> {
        let time =
            |millis| OffsetDateTime::from_unix_timestamp_nanos(i128::from(millis) * 1_000_000);
        match (time(self.start), time(self.end)) {
            (Ok(start), Ok(end))
                if self.start >= 0
                    && end > start
                    && end - start <= Duration::days(MAX_RANGE_DAYS) =>
            {
                Ok((start, end))
            }
            _ => Err("Choose a valid Cloud log interval.".to_owned().into()),
        }
    }
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CloudLogCursor {
    timestamp: String,
    // The CLI has no page-token argument. Replay the boundary timestamp and
    // skip its already returned entries in Logging's stable insertId order.
    count: u32,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CloudLogPage {
    entries: Vec<CloudProjectLog>,
    older: Option<CloudLogCursor>,
}

pub(super) fn timestamp(value: &str) -> Option<OffsetDateTime> {
    OffsetDateTime::parse(value, &Rfc3339).ok()
}

fn log_time(log: &CloudProjectLog) -> Option<OffsetDateTime> {
    log.cloud_entry.timestamp.as_deref().and_then(timestamp)
}

pub(super) fn history_filter(
    filter: Option<&str>,
    cutoff: OffsetDateTime,
    until: Option<OffsetDateTime>,
    before: Option<OffsetDateTime>,
) -> String {
    let mut clauses = vec![format!(
        "timestamp >= \"{}\"",
        cutoff.format(&Rfc3339).expect("UTC timestamp")
    )];
    if let Some(end) = until {
        clauses.push(format!(
            "timestamp < \"{}\"",
            end.format(&Rfc3339).expect("UTC timestamp")
        ));
    }
    if let Some(end) = before {
        clauses.push(format!(
            "timestamp <= \"{}\"",
            end.format(&Rfc3339).expect("RFC3339 timestamp")
        ));
    }
    if let Some(query) = filter {
        // A trailing query comment must not swallow the closing parenthesis.
        clauses.push(format!("(\n{query}\n)"));
    }
    clauses.join("\nAND ")
}

fn page(
    mut entries: Vec<CloudProjectLog>,
    boundary: Option<(OffsetDateTime, usize)>,
) -> Result<CloudLogPage, CloudProjectError> {
    entries.reverse();
    let skipped = boundary.map_or(0, |(time, count)| {
        entries
            .iter()
            .take(count)
            .take_while(|log| log_time(log) == Some(time))
            .count()
    });
    entries.drain(..skipped);
    // The cursor must advance only over entries that fit in the viewer.
    let mut bytes = 0;
    let count = entries
        .iter()
        .take(RECENT_LIMIT)
        .take_while(|log| {
            bytes += log.text.len();
            bytes <= cache::MAX_PAGE_BYTES
        })
        .count();
    if count == 0 && !entries.is_empty() {
        return Err(
            "A Cloud log entry exceeds the display limit. Narrow the filter or use Logs Explorer."
                .to_owned()
                .into(),
        );
    }
    let has_more = entries.len() > count;
    entries.truncate(count);
    let older = if has_more {
        entries.last().and_then(|last| {
            let time = log_time(last)?;
            let matched = entries
                .iter()
                .rev()
                .take_while(|log| log_time(log) == Some(time))
                .count();
            let earlier = boundary
                .filter(|(previous, _)| *previous == time)
                .map_or(0, |_| skipped);
            Some(CloudLogCursor {
                timestamp: time.format(&Rfc3339).ok()?,
                count: (earlier + matched) as u32,
            })
        })
    } else {
        None
    };
    entries.reverse();
    Ok(CloudLogPage { entries, older })
}

fn history_bounds(
    range: CloudLogRange,
    interval: Option<CloudLogInterval>,
) -> Result<(OffsetDateTime, Option<OffsetDateTime>), CloudProjectError> {
    match interval {
        Some(interval) => interval.times().map(|(start, end)| (start, Some(end))),
        None => Ok((range.cutoff(), None)),
    }
}

pub(crate) fn read(
    settings: &SettingsStore,
    target: &CloudLogTarget,
    range: CloudLogRange,
    interval: Option<CloudLogInterval>,
    before: Option<&CloudLogCursor>,
) -> Result<CloudLogPage, CloudProjectError> {
    let (cutoff, until) = history_bounds(range, interval)?;
    let boundary = before
        .map(|cursor| {
            let time = timestamp(&cursor.timestamp).ok_or("The history cursor is invalid.")?;
            if cursor.count as usize > MAX_SAME_TIMESTAMP {
                return Err(
                    "Many entries share this timestamp. Narrow the view filter to load more.",
                );
            }
            Ok((time, cursor.count as usize))
        })
        .transpose()
        .map_err(str::to_owned)?;
    if boundary.is_some_and(|(time, _)| time < cutoff) {
        return Ok(CloudLogPage {
            entries: Vec::new(),
            older: None,
        });
    }
    let limit = RECENT_LIMIT + 1 + boundary.map_or(0, |(_, count)| count);
    let filter = history_filter(
        target.filter.as_deref(),
        cutoff,
        until,
        boundary.map(|(time, _)| time),
    );
    let command = gcloud_command(|exe| {
        logging_command(exe, &target.project_id, Some(&filter), limit, "json")
    })?;
    let stdout = read_output(
        command,
        target.filter.is_some(),
        READ_TIMEOUT,
        MAX_LOG_OUTPUT,
    )?;
    let page = page(parse_logs(&stdout, limit)?, boundary)?;
    cache::remember(settings, target, &page.entries);
    Ok(page)
}

pub(crate) fn cached(
    settings: &SettingsStore,
    target: &CloudLogTarget,
    range: CloudLogRange,
    interval: Option<CloudLogInterval>,
    before: Option<&cache::CachedCloudLogCursor>,
) -> Result<cache::CachedCloudLogPage, CloudProjectError> {
    let (start, end) = history_bounds(range, interval)?;
    cache::read(settings, target, start, end, before).map_err(|error| {
        eprintln!("Could not read cached Google Cloud logs ({error}).");
        "Could not read cached Google Cloud logs. Try again."
            .to_owned()
            .into()
    })
}

#[cfg(test)]
mod tests;
