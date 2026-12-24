use super::{
    api::{timeline_timeout, TimestampClient, TimestampPage},
    history::{history_filter, timestamp, CloudLogInterval, CloudLogRange},
    CloudLogTarget, CloudProjectError, READ_TIMEOUT,
};
use crate::settings::SettingsStore;
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};
use time::OffsetDateTime;

mod cache;
pub(crate) use cache::{cached, purge_project};

const PAGE_SIZE: usize = 1_000;
const MAX_TIMESTAMPS: usize = 5_000;
const MAX_PAGES: usize = 6;
const SAMPLE_RATES: [f64; 6] = [1.0, 0.1, 0.01, 0.001, 0.0001, 0.00001];

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CloudLogTimeline {
    pub interval: CloudLogInterval,
    timestamps: Vec<i64>,
    sample_rate: f64,
}

impl CloudLogTimeline {
    fn usable(&self, saved_filter: Option<&str>) -> bool {
        self.interval.times().is_ok()
            && SAMPLE_RATES.contains(&self.sample_rate)
            && (self.sample_rate == 1.0 || !saved_filter.is_some_and(samples_insert_id))
            && self.timestamps.len() <= MAX_TIMESTAMPS
            && self
                .timestamps
                .iter()
                .all(|time| *time >= self.interval.start && *time < self.interval.end)
    }
}

fn millis(time: OffsetDateTime) -> i64 {
    time.unix_timestamp_nanos().div_euclid(1_000_000) as i64
}

fn collect(
    interval: CloudLogInterval,
    filter: &str,
    list: &mut impl FnMut(&str, Option<&str>) -> Result<TimestampPage, CloudProjectError>,
) -> Result<Option<Vec<i64>>, CloudProjectError> {
    let mut timestamps = Vec::new();
    let mut token: Option<String> = None;
    for _ in 0..MAX_PAGES {
        let response = list(filter, token.as_deref())?;
        if response.entries.len() > MAX_TIMESTAMPS - timestamps.len() {
            return Ok(None);
        }
        for entry in response.entries {
            let time = timestamp(&entry.timestamp)
                .map(millis)
                .ok_or("Cloud Logging returned an unreadable timestamp.")
                .map_err(str::to_owned)?;
            if time >= interval.start && time < interval.end {
                timestamps.push(time);
            }
        }
        let next = response.next_page_token.filter(|value| !value.is_empty());
        if next.is_none() {
            timestamps.sort_unstable();
            return Ok(Some(timestamps));
        }
        if token == next {
            return Err(
                "Cloud Logging could not advance the timeline query. Try a shorter range."
                    .to_owned()
                    .into(),
            );
        }
        token = next;
    }
    Ok(None)
}

fn samples_insert_id(filter: &str) -> bool {
    let identifier = |ch: char| ch.is_alphanumeric() || ch == '_';
    let mut chars = filter.char_indices().peekable();
    let mut previous = ["", "", ""];
    while let Some((start, ch)) = chars.next() {
        match ch {
            '-' if chars.next_if(|&(_, next)| next == '-').is_some() => {
                chars.find(|&(_, next)| matches!(next, '\n' | '\r'));
                continue;
            }
            '"' => {
                while let Some((_, next)) = chars.next() {
                    match next {
                        '\\' => {
                            chars.next();
                        }
                        '"' => break,
                        _ => {}
                    }
                }
            }
            ch if ch.is_whitespace() => continue,
            ch if identifier(ch) => while chars.next_if(|&(_, next)| identifier(next)).is_some() {},
            _ => {}
        }
        let end = chars.peek().map_or(filter.len(), |&(index, _)| index);
        let token = &filter[start..end];
        let [function, open_paren, field] = previous;
        if token == ","
            && function.eq_ignore_ascii_case("sample")
            && open_paren == "("
            && (field.eq_ignore_ascii_case("insertId")
                || field.eq_ignore_ascii_case("\"insertId\""))
        {
            return true;
        }
        previous.rotate_left(1);
        previous[2] = token;
    }
    false
}

fn summarize(
    interval: CloudLogInterval,
    saved_filter: Option<&str>,
    mut list: impl FnMut(&str, Option<&str>) -> Result<TimestampPage, CloudProjectError>,
) -> Result<CloudLogTimeline, CloudProjectError> {
    let (start, end) = interval.times()?;
    let filter = history_filter(saved_filter, start, Some(end), None);
    // Samples on insertId use the same hash, so a second sample cannot
    // provide an independent estimate of the saved query's matches.
    let rates = if saved_filter.is_some_and(samples_insert_id) {
        &SAMPLE_RATES[..1]
    } else {
        &SAMPLE_RATES[..]
    };
    for &rate in rates {
        let query = if rate == 1.0 {
            filter.clone()
        } else {
            format!("{filter}\nAND sample(insertId, {rate})")
        };
        if let Some(timestamps) = collect(interval, &query, &mut list)? {
            return Ok(CloudLogTimeline {
                interval,
                timestamps,
                sample_rate: rate,
            });
        }
        // A capped scan only covers the newest portion of the range. Start
        // over with a smaller fraction and only chart a complete sample.
    }
    Err(
        "Too many entries to chart this range. Choose a shorter time range or narrow the filter."
            .to_owned()
            .into(),
    )
}

pub(crate) fn read(
    settings: &SettingsStore,
    target: &CloudLogTarget,
    range: CloudLogRange,
) -> Result<CloudLogTimeline, CloudProjectError> {
    let client = TimestampClient::from_gcloud(target.account.as_deref())?;
    let end = OffsetDateTime::now_utc();
    let interval = CloudLogInterval {
        start: millis(end - range.duration()),
        end: millis(end),
    };
    let started = Instant::now();
    let timeline = summarize(interval, target.filter.as_deref(), |filter, token| {
        let remaining = READ_TIMEOUT.saturating_sub(started.elapsed());
        if remaining.is_zero() {
            return Err(timeline_timeout());
        }
        client.list(
            &target.project_id,
            filter,
            PAGE_SIZE,
            token,
            remaining.min(Duration::from_secs(12)),
        )
    })?;
    cache::remember(settings, target, range, &timeline);
    Ok(timeline)
}

#[cfg(test)]
mod tests;
