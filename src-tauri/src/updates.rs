use semver::Version;
use serde::{Deserialize, Serialize};
use std::{cmp::Ordering, process::Command};

const REPOSITORY: &str = "TriPSs/Barktail";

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

#[derive(Serialize)]
pub struct ReleaseUpdate {
    version: String,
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
            version: version.to_string(),
            url: format!(
                "https://github.com/{REPOSITORY}/releases/tag/{}",
                self.tag_name
            ),
        })
    }
}

fn latest_release() -> Option<GitHubRelease> {
    let output = Command::new("/usr/bin/curl")
        .args([
            "--disable",
            "--silent",
            "--fail",
            "--max-time",
            "5",
            "--user-agent",
            "Barktail",
            "--header",
            "Accept: application/vnd.github+json",
        ])
        .arg(format!(
            "https://api.github.com/repos/{REPOSITORY}/releases/latest"
        ))
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    serde_json::from_slice(&output.stdout).ok()
}

#[tauri::command]
pub async fn check_for_update(app: tauri::AppHandle) -> Option<ReleaseUpdate> {
    let installed = app.package_info().version.clone();
    tauri::async_runtime::spawn_blocking(move || latest_release()?.update_for(&installed))
        .await
        .ok()
        .flatten()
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

        assert_eq!(update.version, "0.10.0");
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
}
