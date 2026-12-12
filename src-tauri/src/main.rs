#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod cloud_logging;
mod repository;
mod settings;
mod tail;

use serde::Serialize;
use settings::{
    LogSettings, Selection, SettingsChanges, SettingsStore, ViewerChange, ViewerSettings,
};
use std::{
    path::{Path, PathBuf},
    process::Command,
    sync::{
        mpsc::{self, Receiver, RecvTimeoutError, Sender},
        Mutex,
    },
    thread,
    time::Duration,
};
use tail::{Line, Status, Tail};
use tauri::{ipc::Channel, Manager, State};

const POLL_INTERVAL: Duration = Duration::from_millis(300);

#[derive(Default)]
struct ActiveTail(Mutex<Option<Sender<()>>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Worktree {
    root: PathBuf,
    log_directory: PathBuf,
    viewer: ViewerSettings,
}

#[derive(Serialize)]
struct Workspace {
    repositories: Vec<repository::Repository>,
    selection: Option<Selection>,
}

#[derive(Serialize)]
struct TailUpdate {
    status: Status,
    lines: Vec<Line>,
}

fn find_worktree(folder: &Path, settings: &SettingsStore) -> Result<Worktree, String> {
    let root = repository::git(folder, &["rev-parse".as_ref(), "--show-toplevel".as_ref()])?;
    let root = root.strip_suffix('\n').unwrap_or(&root);
    let root = PathBuf::from(root);

    let common_dir = repository::common_dir(&root)?;
    let (log_directory, viewer) = settings.select_worktree(&common_dir, &root)?;
    Ok(Worktree {
        log_directory,
        root,
        viewer,
    })
}

#[tauri::command]
async fn load_workspace(settings: State<'_, SettingsStore>) -> Result<Workspace, String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (projects, selection) = store.workspace()?;
        let repositories = projects
            .into_iter()
            .map(|project| repository::restore(project.common_dir, project.name))
            .collect();
        Ok(Workspace {
            repositories,
            selection,
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn open_repository(
    folder: PathBuf,
    settings: State<'_, SettingsStore>,
) -> Result<repository::Repository, String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let project = repository::open(&folder)?;
        store.add_project(&project.common_dir, &project.name)?;
        Ok(project)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn remove_repository(
    common_dir: PathBuf,
    settings: State<'_, SettingsStore>,
) -> Result<(), String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.remove_project(&common_dir))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn update_viewer_settings(
    root: PathBuf,
    log_directory: PathBuf,
    change: ViewerChange,
    settings: State<'_, SettingsStore>,
) -> Result<ViewerSettings, String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.update_viewer(root, log_directory, change))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn list_worktrees(common_dir: PathBuf) -> Result<Vec<repository::WorktreeEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || repository::list(&common_dir))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn get_log_settings(
    common_dir: PathBuf,
    worktree: Option<PathBuf>,
    settings: State<'_, SettingsStore>,
) -> Result<LogSettings, String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.get(&common_dir, worktree.as_deref()))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn save_log_settings(
    common_dir: PathBuf,
    worktree: Option<PathBuf>,
    changes: SettingsChanges,
    settings: State<'_, SettingsStore>,
) -> Result<LogSettings, String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        store.save(&common_dir, worktree.as_deref(), changes)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
fn inspect_cloud_log(text: &str) -> Result<cloud_logging::CloudLogDetails, String> {
    cloud_logging::inspect(text)
}

fn web_url(input: &str) -> Result<tauri::Url, String> {
    let url = tauri::Url::parse(input).map_err(|_| "This link is not a valid URL.")?;
    if matches!(url.scheme(), "http" | "https") && url.has_host() {
        Ok(url)
    } else {
        Err("Only HTTP and HTTPS links can be opened from logs.".into())
    }
}

#[tauri::command]
async fn open_log_url(url: String) -> Result<(), String> {
    let url = web_url(&url)?;
    tauri::async_runtime::spawn_blocking(move || {
        let output = Command::new("/usr/bin/open")
            .arg(url.as_str())
            .output()
            .map_err(|error| format!("Could not open the link: {error}"))?;
        if output.status.success() {
            Ok(())
        } else {
            Err("Could not open the link in your browser.".into())
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
fn stop_tail(active: State<'_, ActiveTail>) -> Result<(), String> {
    *active.0.lock().map_err(|error| error.to_string())? = None;
    Ok(())
}

#[tauri::command]
async fn start_tail(
    folder: PathBuf,
    on_update: Channel<TailUpdate>,
    active: State<'_, ActiveTail>,
    settings: State<'_, SettingsStore>,
) -> Result<Worktree, String> {
    let store = settings.inner().clone();
    let worktree = tauri::async_runtime::spawn_blocking(move || find_worktree(&folder, &store))
        .await
        .map_err(|error| error.to_string())??;

    let directory = worktree.log_directory.clone();
    let (stop, cancelled) = mpsc::channel();
    let mut active = active.0.lock().map_err(|error| error.to_string())?;

    thread::Builder::new()
        .name("barktail-log-reader".into())
        .spawn(move || stream_logs(&directory, on_update, cancelled))
        .map_err(|error| format!("Could not start the log reader: {error}"))?;

    // Replacing the sender disconnects the previous reader's stop channel.
    *active = Some(stop);
    Ok(worktree)
}

fn stream_logs(directory: &Path, updates: Channel<TailUpdate>, cancelled: Receiver<()>) {
    let mut tail = Tail::default();
    let mut previous_status = None;
    loop {
        let (status, lines) = tail.poll(directory);
        if previous_status.as_ref() != Some(&status) || !lines.is_empty() {
            previous_status = Some(status.clone());
            if updates.send(TailUpdate { status, lines }).is_err() {
                break;
            }
        }

        if cancelled.recv_timeout(POLL_INTERVAL) != Err(RecvTimeoutError::Timeout) {
            break;
        }
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(ActiveTail::default())
        .setup(|app| {
            app.manage(SettingsStore::new(app.path().app_config_dir()?));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            load_workspace,
            open_repository,
            remove_repository,
            update_viewer_settings,
            list_worktrees,
            get_log_settings,
            save_log_settings,
            inspect_cloud_log,
            open_log_url,
            start_tail,
            stop_tail
        ])
        .run(tauri::generate_context!())
        .expect("Barktail could not start");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_web_urls_from_logs() {
        for address in ["http://localhost:3000", "https://[::1]:8080/path?q=1#top"] {
            assert!(web_url(address).is_ok(), "{address}");
        }
        for address in [
            "http://",
            "file:///etc/hosts",
            "javascript:alert(1)",
            "--help",
        ] {
            assert!(web_url(address).is_err(), "{address}");
        }
    }
}
