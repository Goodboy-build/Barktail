use super::{
    cache, failure, gcloud_command, logging_cli, project_log, CloudLog, CloudLogTarget,
    CloudProjectError, CloudProjectLog, AUTH_REQUIRED, MAX_CHECK_OUTPUT, MAX_LOG_OUTPUT,
};
use crate::settings::SettingsStore;
use barktail_reader::command::{stream_command, CommandOutput};
use serde::Serialize;
use serde_json::{value::RawValue, Value};
use std::{
    collections::HashMap,
    io,
    process::Command,
    sync::{
        mpsc::{self, Receiver, Sender},
        Mutex,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use tauri::ipc::Channel;

const BATCH_INTERVAL: Duration = Duration::from_millis(100);
const CACHE_INTERVAL: Duration = Duration::from_secs(2);
const CACHE_BUFFER_BYTES: usize = 2 * 1024 * 1024;
const TAIL_INITIALIZING: &[u8] = b"Initializing tail session.";

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum CloudTailUpdate {
    Streaming,
    Entries { entries: Vec<CloudProjectLog> },
    Finished { error: CloudProjectError },
}

#[derive(Default)]
pub(crate) struct CloudTails(Mutex<HashMap<String, CloudTail>>);

struct CloudTail {
    id: String,
    stop: Sender<()>,
    worker: JoinHandle<()>,
}

impl CloudTails {
    pub fn start(
        &self,
        pane: String,
        id: String,
        target: CloudLogTarget,
        settings: SettingsStore,
        updates: Channel<CloudTailUpdate>,
    ) -> Result<(), String> {
        let mut active = self.0.lock().map_err(|error| error.to_string())?;
        let (stop, cancelled) = mpsc::channel();
        let worker = thread::Builder::new()
            .name("barktail-cloud-tail".into())
            .spawn(move || tail(&target, &settings, &cancelled, &updates))
            .map_err(|error| format!("Could not start the Cloud Logging stream ({error})."))?;
        active.insert(pane, CloudTail { id, stop, worker });
        Ok(())
    }

    pub fn stop(&self, pane: &str, id: &str) -> Result<(), String> {
        let mut active = self.0.lock().map_err(|error| error.to_string())?;
        if active.get(pane).is_some_and(|tail| tail.id == id) {
            active.remove(pane);
        }
        Ok(())
    }

    pub fn shutdown(&self) {
        if let Ok(mut active) = self.0.lock() {
            let workers = std::mem::take(&mut *active)
                .into_values()
                .map(|tail| {
                    drop(tail.stop);
                    tail.worker
                })
                .collect::<Vec<_>>();
            for worker in workers {
                let _ = worker.join();
            }
        }
    }
}

fn tail_command(target: &CloudLogTarget) -> Result<Command, CloudProjectError> {
    gcloud_command(|exe| {
        let mut command = logging_cli(exe);
        command
            .args(["beta", "logging", "tail", "--quiet", "--format=json"])
            .arg(format!("--project={}", target.project_id))
            .env("CLOUDSDK_PYTHON_SITEPACKAGES", "1")
            .env("PYTHONUNBUFFERED", "1");
        if let Some(filter) = &target.filter {
            command.arg("--").arg(filter);
        }
        command
    })
}

#[derive(Default)]
struct JsonEntries(Vec<u8>);

impl JsonEntries {
    fn push(&mut self, chunk: &[u8], entries: &mut Vec<CloudProjectLog>) -> io::Result<()> {
        self.0.extend_from_slice(chunk);
        let mut used = 0;
        while used < self.0.len() {
            // gcloud prints an open array and flushes each complete object.
            if matches!(self.0[used], b'[' | b']' | b',') || self.0[used].is_ascii_whitespace() {
                used += 1;
                continue;
            }
            let mut reader =
                serde_json::Deserializer::from_slice(&self.0[used..]).into_iter::<&RawValue>();
            match reader.next() {
                Some(Ok(entry)) => {
                    if let Some(log) = stream_entry(entry.get()) {
                        entries.push(log);
                    }
                    used += reader.byte_offset();
                }
                Some(Err(error)) if error.is_eof() => break,
                Some(Err(error)) => return Err(io::Error::new(io::ErrorKind::InvalidData, error)),
                None => break,
            }
        }
        self.0.drain(..used);
        if self.0.len() > MAX_LOG_OUTPUT {
            return Err(io::Error::new(
                io::ErrorKind::FileTooLarge,
                "Cloud Logging entry is too large.",
            ));
        }
        Ok(())
    }
}

fn camel_case_fields(value: &mut Value) {
    if let Some(fields) = value.as_object_mut() {
        *fields = std::mem::take(fields)
            .into_iter()
            .map(|(key, value)| {
                let mut parts = key.split('_');
                let mut normalized = parts.next().unwrap_or_default().to_owned();
                for part in parts {
                    let mut chars = part.chars();
                    if let Some(first) = chars.next() {
                        normalized.push(first.to_ascii_uppercase());
                        normalized.push_str(chars.as_str());
                    }
                }
                (normalized, value)
            })
            .collect();
    }
}

fn stream_entry(line: &str) -> Option<CloudProjectLog> {
    let mut record: Value = serde_json::from_str(line).ok()?;
    let line = if record.get("log_name").is_some() {
        // The gRPC formatter uses proto field names, while logging read uses API names.
        // Leave application payloads and labels alone.
        camel_case_fields(&mut record);
        for field in ["httpRequest", "sourceLocation", "split", "operation"] {
            if let Some(value) = record.get_mut(field) {
                camel_case_fields(value);
            }
        }
        record.to_string()
    } else {
        line.to_owned()
    };
    Some(project_log(CloudLog::from_record(record)?, line))
}

fn diagnostics(stderr: &[u8], filtered: bool) -> CloudProjectError {
    if matches!(failure(stderr, filtered), CloudProjectError::Connection { message } if message == AUTH_REQUIRED)
    {
        return CloudProjectError::connection(AUTH_REQUIRED);
    }

    let message = String::from_utf8_lossy(stderr).to_ascii_lowercase();
    if message.contains("grpcio") || message.contains("grpc module") || message.contains("invalid choice") {
        "Live tail requires the gcloud beta command and its gRPC dependency. Barktail will check for new entries periodically."
    } else {
        "The live tail ended. Barktail will check for new entries periodically."
    }.to_owned().into()
}

fn send(updates: &Channel<CloudTailUpdate>, update: CloudTailUpdate) -> io::Result<()> {
    updates
        .send(update)
        .map_err(|_| io::Error::new(io::ErrorKind::BrokenPipe, "Cloud log panel closed."))
}

fn tail(
    target: &CloudLogTarget,
    settings: &SettingsStore,
    cancelled: &Receiver<()>,
    updates: &Channel<CloudTailUpdate>,
) {
    let command = match tail_command(target) {
        Ok(command) => command,
        Err(error) => {
            let _ = send(updates, CloudTailUpdate::Finished { error });
            return;
        }
    };
    let mut parser = JsonEntries::default();
    let mut stderr = Vec::new();
    let mut entries = Vec::new();
    let mut to_cache = Vec::new();
    let mut cache_bytes = 0;
    let mut last_batch = Instant::now();
    let mut last_cache = Instant::now();
    let mut streaming = false;
    let result = stream_command(command, cancelled, |output| {
        match output {
            CommandOutput::Stdout(bytes) => parser.push(bytes, &mut entries)?,
            CommandOutput::Stderr(bytes) => {
                let remaining = MAX_CHECK_OUTPUT.saturating_sub(stderr.len());
                stderr.extend_from_slice(&bytes[..bytes.len().min(remaining)]);
            }
            CommandOutput::Tick => {}
        }
        if !streaming
            && (!entries.is_empty()
                || stderr
                    .windows(TAIL_INITIALIZING.len())
                    .any(|chunk| chunk == TAIL_INITIALIZING))
        {
            send(updates, CloudTailUpdate::Streaming)?;
            streaming = true;
        }
        if !streaming && last_batch.elapsed() >= super::CHECK_TIMEOUT {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "Live tail did not start.",
            ));
        }
        if !entries.is_empty() && (entries.len() >= 64 || last_batch.elapsed() >= BATCH_INTERVAL) {
            cache_bytes += entries.iter().map(|log| log.text.len()).sum::<usize>();
            to_cache.extend(entries.iter().cloned());
            send(
                updates,
                CloudTailUpdate::Entries {
                    entries: std::mem::take(&mut entries),
                },
            )?;
            last_batch = Instant::now();
        }
        if !to_cache.is_empty()
            && (cache_bytes >= CACHE_BUFFER_BYTES || last_cache.elapsed() >= CACHE_INTERVAL)
        {
            cache::remember(settings, target, &to_cache);
            to_cache.clear();
            cache_bytes = 0;
            last_cache = Instant::now();
        }
        Ok(())
    });
    cache::remember(settings, target, &to_cache);
    cache::remember(settings, target, &entries);
    if !matches!(result, Ok(None))
        && !matches!(&result, Err(error) if error.kind() == io::ErrorKind::BrokenPipe)
    {
        if !entries.is_empty() {
            let _ = send(updates, CloudTailUpdate::Entries { entries });
        }
        let error = diagnostics(&stderr, target.filter.is_some());
        let _ = send(updates, CloudTailUpdate::Finished { error });
    }
}

#[cfg(test)]
mod tests;
