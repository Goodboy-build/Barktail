#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod activity;
mod cloud_logging;
mod repository;
mod settings;
mod tail;
mod updates;

use serde::Serialize;
use settings::{
    LogSettings, SavedWorkspace, Selection, SettingsChanges, SettingsStore, ViewerChange,
    ViewerDefaults, ViewerSettings, WorkspaceView, WorktreePreferenceChange, WorktreePreferences,
    WorktreePreferencesByProject,
};
use std::{
    collections::HashMap,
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
struct ActiveTails(Mutex<HashMap<String, Sender<()>>>);

impl ActiveTails {
    fn start(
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

    fn stop(&self, pane: &str) -> Result<(), String> {
        self.0
            .lock()
            .map_err(|error| error.to_string())?
            .remove(pane);
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Worktree {
    common_dir: PathBuf,
    root: PathBuf,
    log_directory: PathBuf,
    viewer: ViewerSettings,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Workspace {
    repositories: Vec<repository::Repository>,
    selection: Option<Selection>,
    view: Option<WorkspaceView>,
    worktree_preferences: WorktreePreferencesByProject,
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
    let (log_directory, viewer) = settings.worktree_settings(&common_dir, &root)?;
    Ok(Worktree {
        common_dir,
        log_directory,
        root,
        viewer,
    })
}

#[tauri::command]
async fn load_workspace(settings: State<'_, SettingsStore>) -> Result<Workspace, String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let SavedWorkspace {
            projects,
            selection,
            view,
            worktree_preferences,
        } = store.workspace()?;
        let repositories = projects
            .into_iter()
            .map(|project| repository::restore(project.common_dir, project.name))
            .collect();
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
async fn get_viewer_defaults(settings: State<'_, SettingsStore>) -> Result<ViewerDefaults, String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.viewer_defaults())
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn save_viewer_defaults(
    defaults: ViewerDefaults,
    settings: State<'_, SettingsStore>,
) -> Result<(), String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.save_viewer_defaults(defaults))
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
async fn worktree_activity(
    common_dir: PathBuf,
    settings: State<'_, SettingsStore>,
) -> Result<Vec<activity::WorktreeActivity>, String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || activity::collect(&common_dir, &store))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn save_worktree_preferences(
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
        Err("Only HTTP and HTTPS links can be opened.".into())
    }
}

fn open_in_browser(url: &str) -> Result<(), String> {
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
async fn open_web_url(url: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || open_in_browser(&url))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
fn stop_tail(pane: String, active: State<'_, ActiveTails>) -> Result<(), String> {
    active.stop(&pane)
}

#[tauri::command]
async fn save_workspace_view(
    view: WorkspaceView,
    settings: State<'_, SettingsStore>,
) -> Result<(), String> {
    let store = settings.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.save_workspace_view(view))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn start_tail(
    pane: String,
    folder: PathBuf,
    on_update: Channel<TailUpdate>,
    active: State<'_, ActiveTails>,
    settings: State<'_, SettingsStore>,
) -> Result<Worktree, String> {
    let store = settings.inner().clone();
    let worktree = tauri::async_runtime::spawn_blocking(move || find_worktree(&folder, &store))
        .await
        .map_err(|error| error.to_string())??;

    active.start(pane, worktree.log_directory.clone(), on_update)?;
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

#[cfg(target_os = "macos")]
fn application_menu(
    app: &tauri::AppHandle,
) -> Result<tauri::menu::Submenu<tauri::Wry>, Box<dyn std::error::Error>> {
    let menu = app.menu().ok_or("The Barktail menu is unavailable.")?;
    let Some(tauri::menu::MenuItemKind::Submenu(app_menu)) = menu.items()?.into_iter().next()
    else {
        return Err("The Barktail application submenu is unavailable.".into());
    };
    Ok(app_menu)
}

#[cfg(target_os = "macos")]
fn setup_settings_menu(app: &tauri::AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    use tauri::{
        menu::{MenuItem, PredefinedMenuItem},
        Emitter,
    };

    let menu = application_menu(app)?;
    let item = MenuItem::with_id(app, "settings", "Settings…", true, Some("Cmd+Comma"))?;
    menu.insert(&item, 2)?;
    menu.insert(&PredefinedMenuItem::separator(app)?, 3)?;
    app.on_menu_event(move |app, event| {
        if event.id() == item.id() {
            if let Err(error) = app.emit("open-settings", ()) {
                eprintln!("Could not open Barktail settings ({error}).");
            }
        }
    });
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(ActiveTails::default())
        .setup(|app| {
            #[cfg(target_os = "macos")]
            app.set_theme(Some(tauri::Theme::Dark));

            let directory = app.path().home_dir()?.join(".barktail");
            let previous_directory = app.path().app_config_dir()?;
            app.manage(
                SettingsStore::new(directory.clone()).with_previous_directory(previous_directory),
            );
            #[cfg(target_os = "macos")]
            if let Err(error) = setup_settings_menu(app.handle()) {
                eprintln!("Could not set up the Settings menu ({error}).");
            }
            if let Err(error) = updates::start(app.handle(), directory.join("update-notices")) {
                eprintln!("Could not start Barktail update checks ({error}).");
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            load_workspace,
            open_repository,
            remove_repository,
            get_viewer_defaults,
            save_viewer_defaults,
            update_viewer_settings,
            list_worktrees,
            worktree_activity,
            save_worktree_preferences,
            get_log_settings,
            save_log_settings,
            inspect_cloud_log,
            open_web_url,
            save_workspace_view,
            start_tail,
            stop_tail
        ])
        .run(tauri::generate_context!())
        .expect("Barktail could not start");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tauri::ipc::InvokeResponseBody;
    use tempfile::tempdir;

    #[test]
    fn accepts_only_web_urls() {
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

    fn updates() -> (Channel<TailUpdate>, Receiver<InvokeResponseBody>) {
        let (sender, receiver) = mpsc::channel();
        let channel = Channel::new(move |update| {
            let _ = sender.send(update);
            Ok(())
        });
        (channel, receiver)
    }

    #[test]
    fn stopping_and_replacing_a_pane_leaves_the_other_reader_running() {
        let timeout = Duration::from_secs(5);
        let temp = tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let left = root.join("left");
        let right = root.join("right");
        fs::create_dir(&left).unwrap();
        fs::create_dir(&right).unwrap();

        let active = ActiveTails::default();
        let (first, original) = updates();
        let (second, survivor) = updates();
        active.start("first".into(), left.clone(), first).unwrap();
        active
            .start("second".into(), right.clone(), second)
            .unwrap();
        let (third, third_updates) = updates();
        active.start("third".into(), right.clone(), third).unwrap();
        original.recv_timeout(timeout).unwrap();
        survivor.recv_timeout(timeout).unwrap();
        third_updates.recv_timeout(timeout).unwrap();

        let (first, replacement) = updates();
        active.start("first".into(), left, first).unwrap();
        replacement.recv_timeout(timeout).unwrap();
        assert!(matches!(
            original.recv_timeout(timeout),
            Err(RecvTimeoutError::Disconnected)
        ));
        active.stop("first").unwrap();
        assert!(matches!(
            replacement.recv_timeout(timeout),
            Err(RecvTimeoutError::Disconnected)
        ));

        fs::write(right.join("app.log"), "still streaming\n").unwrap();
        let InvokeResponseBody::Json(update) = survivor.recv_timeout(timeout).unwrap() else {
            panic!("expected a JSON update");
        };
        assert!(update.contains("still streaming"));
        let InvokeResponseBody::Json(third_update) = third_updates.recv_timeout(timeout).unwrap()
        else {
            panic!("expected a JSON update");
        };
        assert!(third_update.contains("still streaming"));
        active.stop("second").unwrap();
        assert!(matches!(
            survivor.recv_timeout(timeout),
            Err(RecvTimeoutError::Disconnected)
        ));
    }
}
