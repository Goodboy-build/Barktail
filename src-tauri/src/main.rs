#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod activity;
mod cloud_logging;
mod commands;
mod readers;
mod remote;
mod repository;
mod settings;
mod tail;
mod updates;

use cloud_logging::projects::stream::CloudTails;
use readers::ActiveTails;
use settings::{window_placement::WindowPlacementStore, SettingsStore};
use tauri::Manager;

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

const MAIN_WINDOW: &str = "main";

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(ActiveTails::default())
        .manage(CloudTails::default())
        .setup(|app| {
            #[cfg(target_os = "macos")]
            app.set_theme(Some(tauri::Theme::Dark));

            let directory = app.path().home_dir()?.join(".barktail");
            let previous_directory = app.path().app_config_dir()?;
            app.manage(
                SettingsStore::new(directory.clone()).with_previous_directory(previous_directory),
            );
            app.manage(WindowPlacementStore::new(&directory));
            if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                app.state::<WindowPlacementStore>()
                    .restore(&window.as_ref().window());
            }
            #[cfg(target_os = "macos")]
            if let Err(error) = setup_settings_menu(app.handle()) {
                eprintln!("Could not set up the Settings menu ({error}).");
            }
            if let Err(error) = updates::start(app.handle(), directory.join("update-notices")) {
                eprintln!("Could not start Barktail update checks ({error}).");
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != MAIN_WINDOW {
                return;
            }
            let Some(store) = window.try_state::<WindowPlacementStore>() else {
                return;
            };
            match event {
                tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => {
                    store.remember(window)
                }
                tauri::WindowEvent::CloseRequested { .. } => store.save(window),
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::load_workspace,
            commands::add_cloud_project,
            commands::read_cloud_project,
            commands::read_cached_cloud_logs,
            commands::read_cloud_timeline,
            commands::start_cloud_tail,
            commands::stop_cloud_tail,
            commands::check_cloud_project,
            commands::remove_cloud_project,
            commands::save_cloud_log_view,
            commands::remove_cloud_log_view,
            commands::set_cloud_summary_field,
            commands::toggle_cloud_trace_grouping,
            commands::set_cloud_viewer,
            commands::open_repository,
            commands::browse_remote_directory,
            commands::open_remote_repository,
            commands::remove_repository,
            commands::get_viewer_defaults,
            commands::save_viewer_defaults,
            commands::update_viewer_settings,
            commands::list_worktrees,
            commands::worktree_activity,
            commands::save_worktree_preferences,
            commands::get_log_settings,
            commands::save_log_settings,
            commands::inspect_cloud_log,
            commands::open_web_url,
            commands::save_workspace_view,
            commands::start_tail,
            commands::read_log_history,
            commands::set_tail_files,
            commands::stop_tail
        ])
        .build(tauri::generate_context!())
        .expect("Barktail could not start")
        .run(|app, event| match event {
            tauri::RunEvent::ExitRequested { .. } => {
                if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                    app.state::<WindowPlacementStore>()
                        .save(&window.as_ref().window());
                }
            }
            tauri::RunEvent::Exit => {
                app.state::<CloudTails>().shutdown();
                app.state::<WindowPlacementStore>().save_last();
            }
            _ => {}
        });
}

#[cfg(test)]
mod bindings;
