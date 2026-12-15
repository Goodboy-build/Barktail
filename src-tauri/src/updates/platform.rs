use super::release::{claim_notice, GitHubRelease, REPOSITORY};
use std::{
    path::{Path, PathBuf},
    process::Command,
    sync::mpsc,
    thread,
};
use tauri::{
    menu::{MenuItem, MenuItemKind},
    AppHandle, Manager, Wry,
};
use tauri_plugin_dialog::{
    DialogExt, MessageDialogBuilder, MessageDialogButtons, MessageDialogKind,
};
use time::OffsetDateTime;

const CHECK_FOR_UPDATES_ID: &str = "check-for-updates";

fn latest_release() -> Result<GitHubRelease, String> {
    let output = Command::new("/usr/bin/curl")
        .args([
            "--disable",
            "--silent",
            "--show-error",
            "--fail",
            "--location",
            "--proto-redir",
            "=https",
            "--max-time",
            "10",
            "--user-agent",
            "Barktail",
            "--header",
            "Accept: application/vnd.github+json",
        ])
        .arg(format!(
            "https://api.github.com/repos/{REPOSITORY}/releases/latest"
        ))
        .output()
        .map_err(|error| format!("Could not start the GitHub request ({error})."))?;
    if !output.status.success() {
        return Err(format!(
            "Could not fetch the latest GitHub release ({}).",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    serde_json::from_slice(&output.stdout)
        .map_err(|error| format!("Could not read the GitHub release ({error})."))
}

fn dialog(app: &AppHandle, message: impl Into<String>) -> MessageDialogBuilder<Wry> {
    let dialog = app.dialog().message(message).title("Barktail Updates");
    match app.get_webview_window("main") {
        Some(window) => dialog.parent(&window),
        None => dialog,
    }
}

fn timestamp_label(timestamp: OffsetDateTime) -> String {
    let utc = timestamp.to_offset(time::UtcOffset::UTC);
    let (hour, minute, second) = utc.to_hms();
    format!("{} {hour:02}:{minute:02}:{second:02} UTC", utc.date())
}

fn check(app: &AppHandle, notice_directory: &Path, manual: bool) -> Result<(), String> {
    let built_at = OffsetDateTime::from_unix_timestamp(
        env!("BARKTAIL_BUILD_TIMESTAMP")
            .parse()
            .expect("Barktail's build timestamp must be an integer"),
    )
    .expect("Barktail's build timestamp must be a valid date");
    let release = latest_release()?;
    let Some(update) = release.update_for(built_at) else {
        if manual {
            dialog(app, "This Barktail build is up to date.").blocking_show();
        }
        return Ok(());
    };

    let first_notice = claim_notice(notice_directory, &update.version)
        .map_err(|error| format!("Could not save the update notice ({error})."))?;
    let view_release = if first_notice {
        dialog(
            app,
            format!(
                "Barktail v{} was published on {}.\n\nThis copy was built on {}.",
                update.version,
                timestamp_label(release.published_at),
                timestamp_label(built_at),
            ),
        )
        .title("Update Available")
        .buttons(MessageDialogButtons::OkCancelCustom(
            "View Release".into(),
            "Later".into(),
        ))
        .blocking_show()
    } else {
        manual
    };

    if view_release && crate::open_in_browser(&update.url).is_err() {
        dialog(app, "Could not open GitHub in your browser.")
            .kind(MessageDialogKind::Error)
            .blocking_show();
    }
    Ok(())
}

pub(crate) fn start(
    app: &AppHandle,
    notice_directory: PathBuf,
) -> Result<(), Box<dyn std::error::Error>> {
    let menu = app.menu().ok_or("The Barktail menu is unavailable.")?;
    let Some(MenuItemKind::Submenu(app_menu)) = menu.items()?.into_iter().next() else {
        return Err("The Barktail application submenu is unavailable.".into());
    };
    let item = MenuItem::with_id(
        app,
        CHECK_FOR_UPDATES_ID,
        "Check for Updates…",
        true,
        None::<&str>,
    )?;
    app_menu.insert(&item, 1)?;

    let (request, requests) = mpsc::sync_channel(1);
    app.on_menu_event(move |_, event| {
        if event.id().as_ref() == CHECK_FOR_UPDATES_ID {
            let _ = request.try_send(());
        }
    });

    let app = app.clone();
    thread::Builder::new()
        .name("barktail-update-check".into())
        .spawn(move || {
            let run_check = |manual| {
                let _ = item.set_enabled(false);
                if let Err(error) = check(&app, &notice_directory, manual) {
                    eprintln!("{error}");
                    if manual {
                        dialog(&app, "Could not check for updates. Try again.")
                            .kind(MessageDialogKind::Error)
                            .blocking_show();
                    }
                }
                let _ = item.set_enabled(true);
            };

            run_check(false);
            for () in requests {
                run_check(true);
            }
        })?;
    Ok(())
}
