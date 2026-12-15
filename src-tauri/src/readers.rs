use crate::tail::{Line, Status, Tail};
use serde::Serialize;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        mpsc::{self, Receiver, RecvTimeoutError, Sender},
        Mutex,
    },
    thread,
    time::Duration,
};
use tauri::ipc::Channel;

const POLL_INTERVAL: Duration = Duration::from_millis(300);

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
    let mut tail = Tail::default();
    let mut previous_status = None;
    let mut consecutive = 0;
    loop {
        let (status, lines) = tail.poll(directory);
        if previous_status.as_ref() != Some(&status) || !lines.is_empty() {
            previous_status = Some(status.clone());
            if updates.send(TailUpdate { status, lines }).is_err() {
                break;
            }
        }

        // Check cancellation between batches, even during sustained writes.
        let delay = if !tail.has_backlog() {
            consecutive = 0;
            POLL_INTERVAL
        } else if consecutive == 3 {
            // Give the webview time to paint during a continuous burst.
            consecutive = 0;
            Duration::from_millis(16)
        } else {
            consecutive += 1;
            Duration::ZERO
        };
        if cancelled.recv_timeout(delay) != Err(RecvTimeoutError::Timeout) {
            break;
        }
    }
}

#[cfg(test)]
mod tests;
