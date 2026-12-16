use crate::{
    remote,
    tail::{HistoryRequest, Line, Status},
};
use barktail_reader::tail::{poll_delay, FileSelection, Tail};
use serde::Serialize;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        mpsc::{self, Receiver, RecvTimeoutError, Sender, TryRecvError},
        Mutex,
    },
    thread,
};
use tauri::ipc::Channel;

#[derive(Default)]
pub struct ActiveTails(Mutex<HashMap<String, Reader>>);

struct Reader {
    directory: PathBuf,
    selected: FileSelection,
    _stop: Sender<()>,
    files: Sender<FileSelection>,
}

impl ActiveTails {
    pub fn start(
        &self,
        pane: String,
        directory: PathBuf,
        updates: Channel<TailUpdate>,
        selected: FileSelection,
    ) -> Result<(), String> {
        remote::tail::validate_selection(&directory, &selected)?;
        let (stop, cancelled) = mpsc::channel();
        let (files, changes) = mpsc::channel();
        let mut active = self.0.lock().map_err(|error| error.to_string())?;
        let reader = Reader {
            directory: directory.clone(),
            selected: selected.clone(),
            _stop: stop,
            files,
        };
        thread::Builder::new()
            .name("barktail-log-reader".into())
            .spawn(move || stream_logs(&directory, updates, cancelled, selected, changes))
            .map_err(|error| format!("Could not start the log reader: {error}"))?;

        // Disconnect only the reader previously assigned to this pane.
        active.insert(pane, reader);
        Ok(())
    }

    pub fn history_directory(
        &self,
        pane: &str,
        requests: &[HistoryRequest],
    ) -> Result<PathBuf, String> {
        let active = self.0.lock().map_err(|error| error.to_string())?;
        let reader = active.get(pane).ok_or("The log pane was closed.")?;
        if let Some(selected) = &reader.selected {
            if requests
                .iter()
                .any(|request| !selected.contains(&request.source))
            {
                return Err("The file selection changed.".into());
            }
        }
        Ok(reader.directory.clone())
    }

    pub fn set_files(&self, pane: &str, selected: FileSelection) -> Result<(), String> {
        let mut active = self.0.lock().map_err(|error| error.to_string())?;
        if let Some(reader) = active.get_mut(pane) {
            remote::tail::validate_selection(&reader.directory, &selected)?;
            reader.selected = selected.clone();
            // A disconnected SSH pane can still filter its retained history.
            let _ = reader.files.send(selected);
        }
        Ok(())
    }

    pub fn stop(&self, pane: &str) -> Result<(), String> {
        self.0
            .lock()
            .map_err(|error| error.to_string())?
            .remove(pane);
        Ok(())
    }
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
pub(crate) struct TailUpdate {
    status: Status,
    lines: Vec<Line>,
}

fn stream_logs(
    directory: &Path,
    updates: Channel<TailUpdate>,
    cancelled: Receiver<()>,
    selected: FileSelection,
    changes: Receiver<FileSelection>,
) {
    match remote::split(directory) {
        Ok(Some((host, path))) => {
            stream_remote_logs(host, path, updates, cancelled, selected, changes)
        }
        Ok(None) => stream_local_logs(directory, updates, selected, changes),
        Err(message) => {
            let _ = updates.send(TailUpdate {
                status: Status::Unavailable { message },
                lines: Vec::new(),
            });
        }
    }
}

fn stream_remote_logs(
    host: &str,
    directory: &Path,
    updates: Channel<TailUpdate>,
    cancelled: Receiver<()>,
    selected: FileSelection,
    changes: Receiver<FileSelection>,
) {
    let mut closed = false;
    let result = remote::tail::stream(
        host,
        directory,
        &cancelled,
        selected,
        &changes,
        |status, lines| {
            updates.send(TailUpdate { status, lines }).map_err(|error| {
                closed = true;
                error.to_string()
            })
        },
    );
    if let Err(message) = result {
        if !closed && cancelled.try_recv() == Err(TryRecvError::Empty) {
            let _ = updates.send(TailUpdate {
                status: Status::Unavailable {
                    message: format!("{message}\nSelect the worktree again to reconnect."),
                },
                lines: Vec::new(),
            });
        }
    }
}

fn stream_local_logs(
    directory: &Path,
    updates: Channel<TailUpdate>,
    selected: FileSelection,
    changes: Receiver<FileSelection>,
) {
    let mut tail = Tail::default();
    tail.set_files(selected);
    let mut previous_status = None;
    let mut consecutive = 0;
    loop {
        let (status, lines) = tail.poll(directory);
        if previous_status.as_ref() != Some(&status) || !lines.is_empty() {
            previous_status = Some(status.clone());
            let lines = lines.into_iter().map(Line::from).collect();
            if updates.send(TailUpdate { status, lines }).is_err() {
                break;
            }
        }

        let delay = poll_delay(tail.has_backlog(), &mut consecutive);
        match changes.recv_timeout(delay) {
            Ok(files) => tail.set_files(changes.try_iter().last().unwrap_or(files)),
            Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) => {}
        }
    }
}

#[cfg(test)]
mod tests;
