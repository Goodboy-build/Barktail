use semver::Version;
use serde::Deserialize;
use std::{
    cmp::Ordering,
    fs::{self, File},
    io,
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

const REPOSITORY: &str = "TriPSs/Barktail";
const CHECK_FOR_UPDATES_ID: &str = "check-for-updates";

#[derive(Deserialize)]
struct GitHubRelease {
    tag_name: String,
    assets: Vec<ReleaseAsset>,
}

#[derive(Deserialize)]
struct ReleaseAsset {
    name: String,
    state: String,
}

struct ReleaseUpdate {
    version: Version,
    url: String,
}

impl GitHubRelease {
    fn update_for(&self, installed: &Version) -> Option<ReleaseUpdate> {
        let version = Version::parse(self.tag_name.strip_prefix('v')?).ok()?;
        if !version.pre.is_empty() || version.cmp_precedence(installed) != Ordering::Greater {
            return None;
        }
        if !self
            .assets
            .iter()
            .any(|asset| asset.state == "uploaded" && asset.name.ends_with(".dmg"))
        {
            return None;
        }

        Some(ReleaseUpdate {
            version,
            url: format!(
                "https://github.com/{REPOSITORY}/releases/tag/{}",
                self.tag_name
            ),
        })
    }
}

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

fn claim_notice(directory: &Path, version: &Version) -> io::Result<bool> {
    fs::create_dir_all(directory)?;
    match File::create_new(directory.join(format!("v{version}"))) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(false),
        Err(error) => Err(error),
    }
}

fn dialog(app: &AppHandle, message: impl Into<String>) -> MessageDialogBuilder<Wry> {
    let dialog = app.dialog().message(message).title("Barktail Updates");
    match app.get_webview_window("main") {
        Some(window) => dialog.parent(&window),
        None => dialog,
    }
}

fn check(app: &AppHandle, notice_directory: &Path, manual: bool) -> Result<(), String> {
    let installed = &app.package_info().version;
    let Some(update) = latest_release()?.update_for(installed) else {
        if manual {
            dialog(app, format!("Barktail v{installed} is up to date.")).blocking_show();
        }
        return Ok(());
    };

    let first_notice = claim_notice(notice_directory, &update.version)
        .map_err(|error| format!("Could not save the update notice ({error})."))?;
    let view_release = if first_notice {
        dialog(
            app,
            format!(
                "Barktail v{} is available. You’re running v{installed}.",
                update.version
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

pub fn start(app: &AppHandle, notice_directory: PathBuf) -> Result<(), Box<dyn std::error::Error>> {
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

#[cfg(test)]
mod tests {
    use super::*;

    fn release(tag: &str, asset: &str, asset_state: &str) -> GitHubRelease {
        serde_json::from_value(serde_json::json!({
            "tag_name": tag,
            "assets": [{ "name": asset, "state": asset_state }],
        }))
        .unwrap()
    }

    #[test]
    fn shows_newer_stable_versions_with_an_installer() {
        let installed = Version::parse("0.9.9").unwrap();
        let release = release("v0.10.0", "Barktail-macos-universal.dmg", "uploaded");
        let update = release.update_for(&installed).unwrap();

        assert_eq!(update.version, Version::parse("0.10.0").unwrap());
        assert_eq!(
            update.url,
            "https://github.com/TriPSs/Barktail/releases/tag/v0.10.0"
        );
    }

    #[test]
    fn skips_invalid_incomplete_or_unneeded_releases() {
        let installed = Version::parse("0.10.0").unwrap();
        for (tag, asset, state) in [
            ("v0.10.0", "Barktail.dmg", "uploaded"),
            ("v0.10.0+build", "Barktail.dmg", "uploaded"),
            ("v0.9.9", "Barktail.dmg", "uploaded"),
            ("v0.11.0-beta.1", "Barktail.dmg", "uploaded"),
            ("vlatest", "Barktail.dmg", "uploaded"),
            ("v0.11.0", "source.zip", "uploaded"),
            ("v0.11.0", "Barktail.dmg", "starter"),
        ] {
            assert!(release(tag, asset, state).update_for(&installed).is_none());
        }
    }

    #[test]
    fn claims_each_version_once_even_when_instances_check_concurrently() {
        let directory = tempfile::tempdir().unwrap();
        let first = Version::parse("0.10.0").unwrap();
        let next = Version::parse("0.10.1").unwrap();

        thread::scope(|scope| {
            let claim = || claim_notice(directory.path(), &first).unwrap();
            let other = scope.spawn(claim);
            assert_ne!(claim(), other.join().unwrap());
        });

        assert!(claim_notice(directory.path(), &next).unwrap());
        assert!(!claim_notice(directory.path(), &first).unwrap());
        assert!(!claim_notice(directory.path(), &next).unwrap());
    }
}
