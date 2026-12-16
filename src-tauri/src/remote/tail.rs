use crate::tail::{Line, Status};
use barktail_reader::protocol::{Frame, Request};
use barktail_reader::tail::FileSelection;
use std::{path::Path, sync::mpsc::Receiver};

pub(crate) fn validate_selection(directory: &Path, selected: &FileSelection) -> Result<(), String> {
    let Some((_, path)) = super::split(directory)? else {
        return Ok(());
    };
    // The full startup request includes the directory and JSON escaping. If
    // it fits, so does a selection-only update on the running connection.
    let request = Request::Tail {
        directory: path.to_owned(),
        selected: selected.clone(),
    };
    super::ssh::encode_request(&request)
        .map(|_| ())
        .map_err(|error| format!("{error} Choose fewer log files or select all files."))
}

pub(crate) fn stream(
    host: &str,
    directory: &Path,
    cancelled: &Receiver<()>,
    selected: FileSelection,
    changes: &Receiver<FileSelection>,
    mut on_update: impl FnMut(Status, Vec<Line>) -> Result<(), String>,
) -> Result<(), String> {
    let mut previous_status = None;
    let request = Request::Tail {
        directory: directory.to_path_buf(),
        selected,
    };
    super::ssh::stream(host, &request, cancelled, changes, |bytes| {
        receive(bytes, &mut previous_status, &mut on_update)
    })
}

fn receive(
    bytes: &[u8],
    previous_status: &mut Option<Status>,
    on_update: &mut impl FnMut(Status, Vec<Line>) -> Result<(), String>,
) -> Result<(), String> {
    let frame = serde_json::from_slice(bytes).map_err(|error| {
        format!(
            "The remote log reader returned an unexpected response at byte {}.",
            error.column()
        )
    })?;
    if let Frame::Update { status, lines } = frame {
        if status.is_some() {
            *previous_status = status;
        }
        let status = previous_status
            .clone()
            .ok_or("The remote log reader sent lines before its initial status.")?;
        let lines = lines.into_iter().map(Line::from).collect();
        on_update(status, lines)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
