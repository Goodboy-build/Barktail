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

impl CloudLogCursor {
    fn replay_count(&self) -> Result<usize, &'static str> {
        let count = self.count as usize;
        if count > MAX_SAME_TIMESTAMP {
            return Err("Many entries share this timestamp. Narrow the view filter to load more.");
        }
        Ok(count)
    }
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CloudLogPage {
    entries: Vec<CloudProjectLog>,
    older: Option<CloudLogCursor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    newer: Option<CloudLogCursor>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum PageDirection {
    Older,
    Newer,
}

pub(crate) enum PageBoundary<'a, Cursor> {
    Before(Option<&'a Cursor>),
    After(&'a Cursor),
}

impl<'a, Cursor> PageBoundary<'a, Cursor> {
    pub fn from_cursors(
        before: Option<&'a Cursor>,
        after: Option<&'a Cursor>,
    ) -> Result<Self, CloudProjectError> {
        match (before, after) {
            (Some(_), Some(_)) => Err("Choose one Cloud log paging direction.".to_owned().into()),
            (_, Some(cursor)) => Ok(Self::After(cursor)),
            _ => Ok(Self::Before(before)),
        }
    }

    fn cursor(self) -> (PageDirection, Option<&'a Cursor>) {
        match self {
            Self::Before(cursor) => (PageDirection::Older, cursor),
            Self::After(cursor) => (PageDirection::Newer, Some(cursor)),
        }
    }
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
    boundary: Option<(OffsetDateTime, PageDirection)>,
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
    if let Some((time, direction)) = boundary {
        let comparison = match direction {
            PageDirection::Older => "<=",
            PageDirection::Newer => ">=",
        };
        clauses.push(format!(
            "timestamp {comparison} \"{}\"",
            time.format(&Rfc3339).expect("RFC3339 timestamp")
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
    direction: PageDirection,
) -> Result<CloudLogPage, CloudProjectError> {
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
    let next = if has_more {
        entries.last().and_then(|last| {
            let time = log_time(last)?;
            let matched = entries
                .iter()
                .rev()
                .take_while(|log| log_time(log) == Some(time))
                .count();
            let previous = boundary
                .filter(|(previous, _)| *previous == time)
                .map_or(0, |_| skipped);
            Some(CloudLogCursor {
                timestamp: time.format(&Rfc3339).ok()?,
                count: (previous + matched) as u32,
            })
        })
    } else {
        None
    };
    if let Some(cursor) = &next {
        cursor.replay_count().map_err(str::to_owned)?;
    }
    let (older, newer) = match direction {
        PageDirection::Older => {
            entries.reverse();
            (next, None)
        }
        PageDirection::Newer => (None, next),
    };
    Ok(CloudLogPage {
        entries,
        older,
        newer,
    })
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
    paging: PageBoundary<'_, CloudLogCursor>,
) -> Result<CloudLogPage, CloudProjectError> {
    let (cutoff, until) = history_bounds(range, interval)?;
    let (direction, cursor) = paging.cursor();
    let boundary = cursor
        .map(|cursor| {
            let time = timestamp(&cursor.timestamp).ok_or("The history cursor is invalid.")?;
            Ok((time, cursor.replay_count()?))
        })
        .transpose()
        .map_err(str::to_owned)?;
    if boundary.is_some_and(|(time, _)| match direction {
        PageDirection::Older => time < cutoff,
        PageDirection::Newer => until.is_some_and(|end| time >= end),
    }) {
        return Ok(CloudLogPage {
            entries: Vec::new(),
            older: None,
            newer: None,
        });
    }
    let limit = RECENT_LIMIT + 1 + boundary.map_or(0, |(_, count)| count);
    let filter = history_filter(
        target.filter.as_deref(),
        cutoff,
        until,
        boundary.map(|(time, _)| (time, direction)),
    );
    let command = gcloud_command(|exe| {
        logging_command(
            exe,
            &target.project_id,
            Some(&filter),
            limit,
            "json",
            direction,
        )
    })?;
    let stdout = read_output(
        command,
        target.filter.is_some(),
        READ_TIMEOUT,
        MAX_LOG_OUTPUT,
    )?;
    let page = page(parse_logs(&stdout, limit)?, boundary, direction)?;
    cache::remember(settings, target, &page.entries);
    Ok(page)
}

pub(crate) fn cached(
    settings: &SettingsStore,
    target: &CloudLogTarget,
    range: CloudLogRange,
    interval: Option<CloudLogInterval>,
    paging: PageBoundary<'_, cache::CachedCloudLogCursor>,
) -> Result<cache::CachedCloudLogPage, CloudProjectError> {
    let (start, end) = history_bounds(range, interval)?;
    cache::read(settings, target, start, end, paging).map_err(|error| {
        eprintln!("Could not read cached Google Cloud logs ({error}).");
        "Could not read cached Google Cloud logs. Try again."
            .to_owned()
            .into()
    })
}

#[cfg(test)]
mod tests;
