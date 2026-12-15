use semver::Version;
use serde::Deserialize;
use std::{
    fs::{self, File},
    io,
    path::Path,
};
use time::OffsetDateTime;

pub(super) const REPOSITORY: &str = "TriPSs/Barktail";

#[derive(Deserialize)]
pub(super) struct GitHubRelease {
    tag_name: String,
    #[serde(default, with = "time::serde::rfc3339::option")]
    published_at: Option<OffsetDateTime>,
}

pub(super) struct ReleaseUpdate {
    pub(super) version: Version,
    pub(super) url: String,
    pub(super) published_at: OffsetDateTime,
}

impl GitHubRelease {
    pub(super) fn update_for(&self, built_at: OffsetDateTime) -> Option<ReleaseUpdate> {
        let version = Version::parse(self.tag_name.strip_prefix('v')?).ok()?;
        let published_at = self.published_at?;
        if !version.pre.is_empty() || published_at <= built_at {
            return None;
        }
        Some(ReleaseUpdate {
            version,
            url: format!(
                "https://github.com/{REPOSITORY}/releases/tag/{}",
                self.tag_name
            ),
            published_at,
        })
    }
}

pub(super) fn claim_notice(directory: &Path, version: &Version) -> io::Result<bool> {
    fs::create_dir_all(directory)?;
    match File::create_new(directory.join(format!("v{version}"))) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(false),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;
    use time::format_description::well_known::Rfc3339;

    fn built_at() -> OffsetDateTime {
        OffsetDateTime::parse("2026-01-02T12:00:00Z", &Rfc3339).unwrap()
    }

    fn release(tag: &str, published_at: &str) -> GitHubRelease {
        serde_json::from_value(serde_json::json!({
            "tag_name": tag,
            "created_at": "2026-01-01T00:00:00Z",
            "published_at": published_at,
            "assets": [],
        }))
        .unwrap()
    }

    #[test]
    fn shows_releases_published_after_the_build_without_an_installer() {
        let release = release("v0.1.0", "2026-01-02T12:00:01Z");
        let update = release.update_for(built_at()).unwrap();

        assert_eq!(update.version, Version::parse("0.1.0").unwrap());
        assert_eq!(update.published_at, built_at() + time::Duration::seconds(1));
        assert_eq!(
            update.url,
            "https://github.com/TriPSs/Barktail/releases/tag/v0.1.0"
        );
    }

    #[test]
    fn skips_releases_published_at_or_before_the_build() {
        for published_at in ["2026-01-02T11:59:59Z", "2026-01-02T14:00:00+02:00"] {
            assert!(release("v99.0.0", published_at)
                .update_for(built_at())
                .is_none());
        }
    }

    #[test]
    fn skips_releases_without_a_publication_time() {
        for payload in [
            serde_json::json!({"tag_name": "v0.1.0"}),
            serde_json::json!({"tag_name": "v0.1.0", "published_at": null}),
        ] {
            let release: GitHubRelease = serde_json::from_value(payload).unwrap();
            assert!(release.update_for(built_at()).is_none());
        }
    }

    #[test]
    fn skips_invalid_and_prerelease_tags() {
        for tag in ["v0.11.0-beta.1", "vlatest"] {
            assert!(release(tag, "2026-01-02T12:00:01Z")
                .update_for(built_at())
                .is_none());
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
