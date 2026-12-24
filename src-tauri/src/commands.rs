use crate::cloud_logging::projects::{
    self as cloud_projects,
    cache::{CachedCloudLogCursor, CachedCloudLogPage},
    history::{CloudLogCursor, CloudLogInterval, CloudLogPage, CloudLogRange, PageBoundary},
    stream::{CloudTailUpdate, CloudTails},
    timeline::CloudLogTimeline,
    CloudLogTarget, CloudProjectError,
};
use crate::settings::{
    cloud_projects::{CloudLogView, CloudProject, CloudSourcePreferences},
    LogSettings, SavedWorkspace, SettingsChanges, SettingsStore, TerminalDefaults, ViewerChange,
    ViewerSettings, WorkspaceView, WorktreePreferenceChange, WorktreePreferences,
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
    cloud_projects: Vec<CloudProject>,
    view: Option<WorkspaceView>,
    viewer_defaults: TerminalDefaults,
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
            cloud_projects,
            view,
            viewer_defaults,
            worktree_preferences,
        } = store.workspace()?;
        let repositories = repository::parallel_map(projects, repository::restore);
        Ok(Workspace {
            repositories,
            cloud_projects,
            view,
            viewer_defaults,
            worktree_preferences,
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn add_cloud_project(
    project_id: String,
    account: Option<String>,
    settings: State<'_, SettingsStore>,
) -> Result<CloudProject, CloudProjectError> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        cloud_projects::connect(&store, &project_id, account, cloud_projects::check_access)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn set_cloud_project_account(
    project_id: String,
    account: Option<String>,
    settings: State<'_, SettingsStore>,
) -> Result<Option<String>, CloudProjectError> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        cloud_projects::change_account(&store, &project_id, account, cloud_projects::check_access)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn read_cloud_project(
    project_id: String,
    view_name: Option<String>,
    range: CloudLogRange,
    interval: Option<CloudLogInterval>,
    before: Option<CloudLogCursor>,
    after: Option<CloudLogCursor>,
    settings: State<'_, SettingsStore>,
) -> Result<CloudLogPage, CloudProjectError> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let target = CloudLogTarget::resolve(&store, project_id, view_name)?;
        let paging = PageBoundary::from_cursors(before.as_ref(), after.as_ref())?;
        cloud_projects::history::read(&store, &target, range, interval, paging)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn read_cached_cloud_logs(
    project_id: String,
    view_name: Option<String>,
    range: CloudLogRange,
    interval: Option<CloudLogInterval>,
    before: Option<CachedCloudLogCursor>,
    after: Option<CachedCloudLogCursor>,
    settings: State<'_, SettingsStore>,
) -> Result<CachedCloudLogPage, CloudProjectError> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let target = CloudLogTarget::resolve(&store, project_id, view_name)?;
        let paging = PageBoundary::from_cursors(before.as_ref(), after.as_ref())?;
        cloud_projects::history::cached(&store, &target, range, interval, paging)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn read_cloud_timeline(
    project_id: String,
    view_name: Option<String>,
    range: CloudLogRange,
    cached: bool,
    settings: State<'_, SettingsStore>,
) -> Result<Option<CloudLogTimeline>, CloudProjectError> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let target = CloudLogTarget::resolve(&store, project_id, view_name)?;
        if cached {
            Ok(cloud_projects::timeline::cached(&store, &target, range))
        } else {
            cloud_projects::timeline::read(&store, &target, range).map(Some)
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn start_cloud_tail(
    pane: String,
    id: String,
    project_id: String,
    view_name: Option<String>,
    on_update: Channel<CloudTailUpdate>,
    settings: State<'_, SettingsStore>,
    tails: State<'_, CloudTails>,
) -> Result<(), CloudProjectError> {
    let target = CloudLogTarget::resolve(&settings, project_id, view_name)?;
    tails.start(pane, id, target, settings.inner().clone(), on_update)?;
    Ok(())
}

#[tauri::command]
pub fn stop_cloud_tail(
    pane: String,
    id: String,
    tails: State<'_, CloudTails>,
) -> Result<(), String> {
    tails.stop(&pane, &id)
}

#[tauri::command]
pub async fn check_cloud_project(
    project_id: String,
    settings: State<'_, SettingsStore>,
) -> Result<(), CloudProjectError> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        cloud_projects::validate_project_id(&project_id)?;
        let project = store.cloud_project(&project_id)?;
        cloud_projects::check_access(&project_id, project.account.as_deref())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn remove_cloud_project(
    project_id: String,
    settings: State<'_, SettingsStore>,
) -> Result<(), String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        cloud_projects::cache::remove_project(&store, &project_id)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn save_cloud_log_view(
    project_id: String,
    old_name: Option<String>,
    name: String,
    filter: String,
    settings: State<'_, SettingsStore>,
) -> Result<CloudLogView, String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        store.save_cloud_log_view(&project_id, old_name.as_deref(), &name, filter)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn remove_cloud_log_view(
    project_id: String,
    name: String,
    settings: State<'_, SettingsStore>,
) -> Result<(), String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.remove_cloud_log_view(&project_id, &name))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn set_cloud_summary_field(
    project_id: String,
    view_name: Option<String>,
    path: cloud_logging::CloudLogFieldPath,
    enabled: bool,
    settings: State<'_, SettingsStore>,
) -> Result<Vec<cloud_logging::CloudLogFieldPath>, String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        store.set_cloud_summary_field(&project_id, view_name.as_deref(), path, enabled)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn toggle_cloud_trace_grouping(
    project_id: String,
    view_name: String,
    settings: State<'_, SettingsStore>,
) -> Result<bool, String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        store.toggle_cloud_trace_grouping(&project_id, &view_name)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn set_cloud_viewer(
    project_id: String,
    view_name: Option<String>,
    change: ViewerChange,
    settings: State<'_, SettingsStore>,
) -> Result<CloudSourcePreferences, String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        store.set_cloud_viewer(&project_id, view_name.as_deref(), change)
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
) -> Result<TerminalDefaults, String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.viewer_defaults())
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn save_viewer_defaults(
    defaults: TerminalDefaults,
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
