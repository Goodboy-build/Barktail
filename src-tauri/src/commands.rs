use crate::settings::{
    LogSettings, SavedWorkspace, Selection, SettingsChanges, SettingsStore, ViewerChange,
    ViewerDefaults, ViewerSettings, WorkspaceView, WorktreePreferenceChange, WorktreePreferences,
    WorktreePreferencesByProject,
};
use crate::{
    activity, cloud_logging,
    readers::{ActiveTails, TailUpdate},
    remote, repository,
    tail::{HistoryRequest, Line},
};
use barktail_reader::tail::FileSelection;
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    process::Command,
};
use tauri::{ipc::Channel, State};

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Worktree {
    common_dir: PathBuf,
    root: PathBuf,
    log_directory: PathBuf,
    viewer: ViewerSettings,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(rename = "SavedWorkspace"))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Workspace {
    repositories: Vec<repository::Repository>,
    selection: Option<Selection>,
    view: Option<WorkspaceView>,
    worktree_preferences: WorktreePreferencesByProject,
}

fn find_worktree(folder: &Path, settings: &SettingsStore) -> Result<Worktree, String> {
    let (common_dir, root) = match remote::split(folder)? {
        Some((host, path)) => remote::git::resolve(host, path)?,
        None => repository::resolve(folder)?,
    };
    let (log_directory, viewer) = settings.worktree_settings(&common_dir, &root)?;
    Ok(Worktree {
        common_dir,
        log_directory,
        root,
        viewer,
    })
}

#[tauri::command]
pub async fn load_workspace(settings: State<'_, SettingsStore>) -> Result<Workspace, String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let SavedWorkspace {
            projects,
            selection,
            view,
            worktree_preferences,
        } = store.workspace()?;
        let repositories = repository::parallel_map(projects, repository::restore);
        Ok(Workspace {
            repositories,
            selection,
            view,
            worktree_preferences,
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn open_repository(
    folder: PathBuf,
    settings: State<'_, SettingsStore>,
) -> Result<repository::Repository, String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let project = repository::open(&folder)?;
        store.add_project(&project.common_dir, &project.name, None, None)?;
        Ok(project)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn browse_remote_directory(
    host: String,
    folder: PathBuf,
) -> Result<remote::git::RemoteDirectory, String> {
    tauri::async_runtime::spawn_blocking(move || remote::git::browse(&host, &folder))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn open_remote_repository(
    host: String,
    folder: PathBuf,
    settings: State<'_, SettingsStore>,
) -> Result<repository::Repository, String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let project = remote::git::open(&host, &folder)?;
        store.add_project(
            &project.common_dir,
            &project.name,
            project.ssh_user.as_deref(),
            Some(&project.worktrees),
        )?;
        Ok(project)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn remove_repository(
    common_dir: PathBuf,
    settings: State<'_, SettingsStore>,
) -> Result<(), String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.remove_project(&common_dir))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn get_viewer_defaults(
    settings: State<'_, SettingsStore>,
) -> Result<ViewerDefaults, String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.viewer_defaults())
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn save_viewer_defaults(
    defaults: ViewerDefaults,
    settings: State<'_, SettingsStore>,
) -> Result<(), String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.save_viewer_defaults(defaults))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn update_viewer_settings(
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
pub async fn list_worktrees(
    common_dir: PathBuf,
    settings: State<'_, SettingsStore>,
) -> Result<repository::WorktreeList, String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some((host, path)) = remote::split(&common_dir)? else {
            return repository::list(&common_dir);
        };
        let listing = remote::git::list(host, path)?;
        if let Err(error) = store.cache_ssh_listing(&common_dir, &listing) {
            eprintln!("Could not cache the SSH worktrees ({error}).");
        }
        Ok(listing)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn worktree_activity(
    common_dir: PathBuf,
    settings: State<'_, SettingsStore>,
) -> Result<Vec<activity::WorktreeActivity>, String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || match remote::split(&common_dir)? {
        Some((host, path)) => remote::git::collect(host, path, &store),
        None => activity::collect(&common_dir, &store),
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn save_worktree_preferences(
    common_dir: PathBuf,
    root: PathBuf,
    change: WorktreePreferenceChange,
    settings: State<'_, SettingsStore>,
) -> Result<WorktreePreferences, String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        store.save_worktree_preferences(&common_dir, &root, change)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn get_log_settings(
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
pub async fn save_log_settings(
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
pub fn inspect_cloud_log(text: &str) -> Result<cloud_logging::CloudLogDetails, String> {
    cloud_logging::inspect(text)
}

fn web_url(input: &str) -> Result<tauri::Url, String> {
    let url = tauri::Url::parse(input).map_err(|_| "This link is not a valid URL.")?;
    if matches!(url.scheme(), "http" | "https") && url.has_host() {
        Ok(url)
    } else {
        Err("Only HTTP and HTTPS links can be opened.".into())
    }
}

pub fn open_in_browser(url: &str) -> Result<(), String> {
    let url = web_url(url)?;
    let output = Command::new("/usr/bin/open")
        .arg(url.as_str())
        .output()
        .map_err(|error| format!("Could not open the link: {error}"))?;
    if output.status.success() {
        Ok(())
    } else {
        Err("Could not open the link in your browser.".into())
    }
}

#[tauri::command]
pub async fn open_web_url(url: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || open_in_browser(&url))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn read_log_history(
    pane: String,
    requests: Vec<HistoryRequest>,
    newer: bool,
    active: State<'_, ActiveTails>,
) -> Result<Vec<Line>, String> {
    let directory = active.history_directory(&pane, &requests)?;
    tauri::async_runtime::spawn_blocking(move || {
        let lines = match remote::split(&directory)? {
            Some((host, path)) => remote::ssh::request(
                host,
                &barktail_reader::protocol::Request::History {
                    directory: path.to_path_buf(),
                    requests,
                    newer,
                },
            )?,
            None => barktail_reader::tail::history::read(&directory, &requests, newer)?,
        };
        Ok(lines.into_iter().map(Line::from).collect())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn set_tail_files(
    pane: String,
    files: FileSelection,
    active: State<'_, ActiveTails>,
) -> Result<(), String> {
    active.set_files(&pane, files)
}

#[tauri::command]
pub fn stop_tail(pane: String, active: State<'_, ActiveTails>) -> Result<(), String> {
    active.stop(&pane)
}

#[tauri::command]
pub async fn save_workspace_view(
    view: WorkspaceView,
    settings: State<'_, SettingsStore>,
) -> Result<(), String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.save_workspace_view(view))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn start_tail(
    pane: String,
    folder: PathBuf,
    mut file_selections: std::collections::HashMap<PathBuf, FileSelection>,
    on_update: Channel<TailUpdate>,
    active: State<'_, ActiveTails>,
    settings: State<'_, SettingsStore>,
) -> Result<Worktree, String> {
    let store = settings.inner().clone();
    let worktree = tauri::async_runtime::spawn_blocking(move || find_worktree(&folder, &store))
        .await
        .map_err(|error| error.to_string())??;

    let selected = file_selections
        .remove(&worktree.log_directory)
        .unwrap_or_else(|| worktree.viewer.tail_files());
    active.start(pane, worktree.log_directory.clone(), on_update, selected)?;
    Ok(worktree)
}

#[cfg(test)]
mod tests;
