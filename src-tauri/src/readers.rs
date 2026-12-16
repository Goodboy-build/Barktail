use crate::{
    remote,
    tail::{Line, Status},
};
use barktail_reader::tail::{poll_delay, Tail};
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
pub struct ActiveTails(Mutex<HashMap<String, Sender<()>>>);

impl ActiveTails {
    pub fn start(
        &self,
        pane: String,
        directory: PathBuf,
        updates: Channel<TailUpdate>,
    ) -> Result<(), String> {
        let (stop, cancelled) = mpsc::channel();
        let mut active = self.0.lock().map_err(|error| error.to_string())?;
        thread::Builder::new()
            .name("barktail-log-reader".into())
            .spawn(move || stream_logs(&directory, updates, cancelled))
            .map_err(|error| format!("Could not start the log reader: {error}"))?;

        // Disconnect only the reader previously assigned to this pane.
        active.insert(pane, stop);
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

fn stream_logs(directory: &Path, updates: Channel<TailUpdate>, cancelled: Receiver<()>) {
    match remote::split(directory) {
        Ok(Some((host, path))) => stream_remote_logs(host, path, updates, cancelled),
        Ok(None) => stream_local_logs(directory, updates, cancelled),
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
) {
    let mut closed = false;
    let result = remote::tail::stream(host, directory, &cancelled, |status, lines| {
        updates.send(TailUpdate { status, lines }).map_err(|error| {
            closed = true;
            error.to_string()
        })
    });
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

fn stream_local_logs(directory: &Path, updates: Channel<TailUpdate>, cancelled: Receiver<()>) {
    let mut tail = Tail::default();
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

        // Check cancellation between batches, even during sustained writes.
        let delay = poll_delay(tail.has_backlog(), &mut consecutive);
        if cancelled.recv_timeout(delay) != Err(RecvTimeoutError::Timeout) {
            break;
        }
    }
}

#[cfg(test)]
mod tests;
