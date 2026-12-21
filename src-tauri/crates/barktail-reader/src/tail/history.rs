use super::{
    file_identity, file_key, line_check, line_text, open_log, open_log_directory, Line,
    LogPosition, CHECKPOINT_BYTES, MAX_LINE_BYTES, MAX_SUBDIRECTORY_DEPTH,
};
use rustix::fs::{self, AtFlags, FileType};
use serde::{Deserialize, Serialize};
use std::{
    fs::File,
    io,
    os::unix::fs::FileExt,
    path::{Component, Path},
};

const MAX_SOURCES: usize = 16;
// A history page is shared by all sources and is independent of the larger
// startup preview. Scan a small block first for short, common log records.
const PAGE_LINES: usize = 32;
const SCAN_BYTES: u64 = 8 * 1024;

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Deserialize, Serialize)]
pub struct HistoryRequest {
    pub source: String,
    pub anchor: Option<LogPosition>,
    // Include the anchor when reloading a row evicted from the opposite edge.
    pub inclusive: bool,
}

// Each request gets fresh descriptors, independent of the live reader's cursors.
pub fn read(
    directory: &Path,
    requests: &[HistoryRequest],
    newer: bool,
) -> Result<Vec<Line>, String> {
    if requests.is_empty() || requests.len() > MAX_SOURCES {
        return Err("Invalid history page size.".into());
    }
    let mut lines = Vec::new();
    let limit = PAGE_LINES / requests.len();
    for request in requests {
        let relative = Path::new(&request.source);
        if relative.extension().is_none_or(|ext| ext != "log")
            || relative.components().count() > MAX_SUBDIRECTORY_DEPTH + 1
            || !relative
                .components()
                .all(|part| matches!(part, Component::Normal(_)))
        {
            return Err("Expected a relative log file path.".into());
        }
        let path = directory.join(relative);
        if let Err(error) = read_source(&path, request, newer, limit, &mut lines) {
            if error.kind() != io::ErrorKind::NotFound {
                return Err(format!(
                    "Could not load history for {}. {error}",
                    request.source
                ));
            }
        }
    }
    Ok(lines)
}

fn read_source(
    path: &Path,
    request: &HistoryRequest,
    newer: bool,
    limit: usize,
    lines: &mut Vec<Line>,
) -> io::Result<()> {
    let parent = open_log_directory(path.parent().expect("log path has a parent"))?;
    let name = path.file_name().expect("log path has a name");
    let stat = fs::statat(&parent, name, AtFlags::SYMLINK_NOFOLLOW)?;
    if FileType::from_raw_mode(stat.st_mode) != FileType::RegularFile {
        return Ok(());
    }
    let Some((file, _)) = open_log(&parent, name, file_identity(&stat))? else {
        return Ok(());
    };
    let metadata = file.metadata()?;
    let key = file_key(&metadata);
    let size = metadata.len();
    let boundary = if let Some(anchor) = &request.anchor {
        // Never join an old page to an unrelated rotation or a rewritten line.
        if anchor.file != key || anchor.start >= anchor.end || anchor.end > size {
            return Ok(());
        }
        let mut terminator = [0];
        file.read_exact_at(&mut terminator, anchor.end - 1)?;
        if terminator[0] != b'\n' {
            return Ok(());
        }
        if anchor.start > 0 {
            file.read_exact_at(&mut terminator, anchor.start - 1)?;
            if terminator[0] != b'\n' {
                return Ok(());
            }
        }
        let mut sample = [0; CHECKPOINT_BYTES];
        let len = (anchor.end - anchor.start - 1).min(CHECKPOINT_BYTES as u64) as usize;
        file.read_exact_at(&mut sample[..len], anchor.start)?;
        if line_check(&sample[..len]) != anchor.check {
            return Ok(());
        }
        if newer == request.inclusive {
            anchor.start
        } else {
            anchor.end
        }
    } else {
        size
    };

    let ranges = line_ranges(&file, boundary, size, newer, limit)?;
    for (start, end) in ranges {
        let len = end - start - 1;
        let mut bytes = vec![0; len.min(MAX_LINE_BYTES as u64) as usize];
        file.read_exact_at(&mut bytes, start)?;
        lines.push(Line {
            source: request.source.clone(),
            text: line_text(&bytes, len > MAX_LINE_BYTES as u64),
            position: LogPosition {
                file: key.clone(),
                start,
                end,
                check: line_check(&bytes),
            },
            live: None,
        });
    }
    Ok(())
}

// Locate complete records in fixed-size chunks, even when a single record is
// larger than the preview. Only read the displayable prefix of each record.
fn line_ranges(
    file: &File,
    mut offset: u64,
    size: u64,
    newer: bool,
    limit: usize,
) -> io::Result<Vec<(u64, u64)>> {
    let mut chunk = vec![0; SCAN_BYTES as usize];
    let mut ranges = Vec::new();
    let mut edge = newer.then_some(offset);
    while ranges.len() < limit {
        let start = if newer {
            offset
        } else {
            offset.saturating_sub(SCAN_BYTES)
        };
        let len = if newer {
            (size - offset).min(SCAN_BYTES)
        } else {
            offset - start
        };
        if len == 0 {
            break;
        }
        let bytes = &mut chunk[..len as usize];
        file.read_exact_at(bytes, start)?;
        for index in 0..bytes.len() {
            let index = if newer {
                index
            } else {
                bytes.len() - 1 - index
            };
            if bytes[index] != b'\n' {
                continue;
            }
            let next = start + index as u64 + 1;
            if let Some(previous) = edge.replace(next) {
                ranges.push(if newer {
                    (previous, next)
                } else {
                    (next, previous)
                });
                if ranges.len() == limit {
                    break;
                }
            }
        }
        offset = if newer { start + len } else { start };
    }
    if !newer {
        if let Some(end) = edge.filter(|_| offset == 0 && ranges.len() < limit) {
            ranges.push((0, end));
        }
        ranges.reverse();
    }
    Ok(ranges)
}

#[cfg(test)]
mod tests;
