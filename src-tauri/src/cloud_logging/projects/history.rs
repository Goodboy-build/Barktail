use super::{
    cache, gcloud_command, logging_command, parse_logs, read_output, CloudLogTarget,
    CloudProjectError, CloudProjectLog, MAX_LOG_OUTPUT, READ_TIMEOUT, RECENT_LIMIT,
};
use crate::settings::SettingsStore;
use serde::{Deserialize, Serialize};
use time::{format_description::well_known::Rfc3339, Duration, OffsetDateTime};

const MAX_SAME_TIMESTAMP: usize = 3_000;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Copy, Default, Deserialize, Eq, PartialEq, Serialize)]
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
        OffsetDateTime::now_utc()
            - Duration::days(match self {
                Self::Day => 1,
                Self::Week => 7,
                Self::Fortnight => 14,
                Self::Month => 30,
            })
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

fn timestamp(value: &str) -> Option<OffsetDateTime> {
    OffsetDateTime::parse(value, &Rfc3339).ok()
}

fn log_time(log: &CloudProjectLog) -> Option<OffsetDateTime> {
    log.cloud_entry.timestamp.as_deref().and_then(timestamp)
}

fn history_filter(
    filter: Option<&str>,
    cutoff: OffsetDateTime,
    before: Option<OffsetDateTime>,
) -> String {
    let mut clauses = vec![format!(
        "timestamp >= \"{}\"",
        cutoff.format(&Rfc3339).expect("UTC timestamp")
    )];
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

fn page(entries: Vec<CloudProjectLog>, boundary: Option<(OffsetDateTime, usize)>) -> CloudLogPage {
    let mut descending = entries.into_iter().rev().collect::<Vec<_>>();
    let skipped = boundary.map_or(0, |(time, count)| {
        descending
            .iter()
            .take(count)
            .take_while(|log| log_time(log) == Some(time))
            .count()
    });
    descending.drain(..skipped);
    let has_more = descending.len() > RECENT_LIMIT;
    descending.truncate(RECENT_LIMIT);
    let older = if has_more {
        descending.last().and_then(|last| {
            let time = log_time(last)?;
            let matched = descending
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
    descending.reverse();
    CloudLogPage {
        entries: descending,
        older,
    }
}

pub(crate) fn read(
    settings: &SettingsStore,
    target: &CloudLogTarget,
    range: CloudLogRange,
    before: Option<&CloudLogCursor>,
) -> Result<CloudLogPage, CloudProjectError> {
    let cutoff = range.cutoff();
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
    let page = page(parse_logs(&stdout, limit)?, boundary);
    cache::remember(settings, target, &page.entries);
    Ok(page)
}

pub(crate) fn cached(
    settings: &SettingsStore,
    target: &CloudLogTarget,
    range: CloudLogRange,
) -> Vec<CloudProjectLog> {
    let cutoff = range.cutoff();
    cache::load(settings, target)
        .into_iter()
        .filter(|log| log_time(log).is_none_or(|time| time >= cutoff))
        .collect()
}

#[cfg(test)]
mod tests;
