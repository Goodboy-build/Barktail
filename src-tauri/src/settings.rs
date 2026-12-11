use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File, OpenOptions},
    io,
    path::{Component, Path, PathBuf},
};
use tempfile::NamedTempFile;

const DEFAULT_DIRECTORY: &str = "tmp/logs";
const CONFIG_NAME: &str = "config.json";

#[derive(Clone)]
pub struct SettingsStore(PathBuf);

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
struct SettingsFile {
    repositories: BTreeMap<PathBuf, RepositorySettings>,
    projects: Vec<SavedProject>,
    selection: Option<Selection>,
    viewers: BTreeMap<PathBuf, BTreeMap<PathBuf, ViewerSettings>>,
}

#[derive(Deserialize, Serialize)]
pub struct SavedProject {
    pub common_dir: PathBuf,
    pub name: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    pub common_dir: PathBuf,
    pub root: PathBuf,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ViewerSettings {
    follow: bool,
    wrap_lines: bool,
    disabled_files: BTreeSet<String>,
}

impl Default for ViewerSettings {
    fn default() -> Self {
        Self {
            follow: true,
            wrap_lines: true,
            disabled_files: BTreeSet::new(),
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ViewerChange {
    Follow { enabled: bool },
    WrapLines { enabled: bool },
    Files { names: Vec<String>, enabled: bool },
}

#[derive(Deserialize, Serialize)]
struct RepositorySettings {
    default_directory: PathBuf,
    overrides: BTreeMap<PathBuf, PathBuf>,
}

impl Default for RepositorySettings {
    fn default() -> Self {
        Self {
            default_directory: DEFAULT_DIRECTORY.into(),
            overrides: BTreeMap::new(),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogSettings {
    default_directory: PathBuf,
    override_directory: Option<PathBuf>,
    pub effective_directory: Option<PathBuf>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsChanges {
    default_directory: Option<PathBuf>,
    worktree_override: Option<OverrideChange>,
}

#[derive(Deserialize)]
struct OverrideChange {
    directory: Option<PathBuf>,
}

impl SettingsStore {
    pub fn new(directory: PathBuf) -> Self {
        Self(directory)
    }

    fn load(&self) -> Result<SettingsFile, String> {
        if let Some(settings) = self.read_config(CONFIG_NAME)? {
            return Ok(settings);
        }

        let mut settings = self
            .read_config("log-directories.json")?
            .unwrap_or_default();
        settings.projects = settings
            .repositories
            .keys()
            .map(|common_dir| {
                let name = common_dir
                    .parent()
                    .filter(|_| common_dir.ends_with(".git"))
                    .unwrap_or(common_dir)
                    .file_name()
                    .unwrap_or(common_dir.as_os_str())
                    .to_string_lossy()
                    .into_owned();
                SavedProject {
                    common_dir: common_dir.clone(),
                    name,
                }
            })
            .collect();
        Ok(settings)
    }

    fn read_config(&self, name: &str) -> Result<Option<SettingsFile>, String> {
        let path = self.0.join(name);
        match File::open(&path) {
            Ok(file) => serde_json::from_reader(io::BufReader::new(file))
                .map(Some)
                .map_err(|error| format!("Could not read settings in {}: {error}", path.display())),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(format!(
                "Could not open settings in {}: {error}",
                path.display()
            )),
        }
    }

    fn update<T>(
        &self,
        change: impl FnOnce(&mut SettingsFile) -> Result<T, String>,
    ) -> Result<T, String> {
        let write_error = |error| format!("Could not save Barktail settings: {error}");
        fs::create_dir_all(&self.0).map_err(write_error)?;

        // Hold the lock across the read and replacement to preserve concurrent edits.
        let lock = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.0.join("config.lock"))
            .map_err(write_error)?;
        lock.lock().map_err(write_error)?;

        let mut settings = self.load()?;
        let result = change(&mut settings)?;
        let mut file = NamedTempFile::new_in(&self.0).map_err(write_error)?;
        serde_json::to_writer_pretty(file.as_file_mut(), &settings)
            .map_err(|error| format!("Could not encode Barktail settings: {error}"))?;
        file.as_file().sync_all().map_err(write_error)?;
        file.persist(self.0.join(CONFIG_NAME))
            .map_err(|error| write_error(error.error))?;
        Ok(result)
    }

    pub fn workspace(&self) -> Result<(Vec<SavedProject>, Option<Selection>), String> {
        let settings = self.load()?;
        Ok((settings.projects, settings.selection))
    }

    pub fn add_project(&self, common_dir: &Path, name: &str) -> Result<(), String> {
        self.update(|settings| {
            if let Some(project) = settings
                .projects
                .iter_mut()
                .find(|project| project.common_dir == common_dir)
            {
                project.name = name.to_owned();
            } else {
                settings.projects.push(SavedProject {
                    common_dir: common_dir.to_owned(),
                    name: name.to_owned(),
                });
            }
            Ok(())
        })
    }

    pub fn remove_project(&self, common_dir: &Path) -> Result<(), String> {
        self.update(|settings| {
            settings
                .projects
                .retain(|project| project.common_dir != common_dir);
            if settings
                .selection
                .as_ref()
                .is_some_and(|selection| selection.common_dir == common_dir)
            {
                settings.selection = None;
            }
            Ok(())
        })
    }

    pub fn select_worktree(
        &self,
        common_dir: &Path,
        root: &Path,
    ) -> Result<(PathBuf, ViewerSettings), String> {
        self.update(|settings| {
            if !settings
                .projects
                .iter()
                .any(|project| project.common_dir == common_dir)
            {
                return Err("Add this repository to Barktail before opening a worktree.".into());
            }

            let log_directory = settings
                .repositories
                .get(common_dir)
                .map(|saved| root.join(saved.directory_for(Some(root))))
                .unwrap_or_else(|| root.join(DEFAULT_DIRECTORY));
            let viewer = settings
                .viewers
                .get(root)
                .and_then(|directories| directories.get(&log_directory))
                .cloned()
                .unwrap_or_default();
            settings.selection = Some(Selection {
                common_dir: common_dir.to_owned(),
                root: root.to_owned(),
            });
            Ok((log_directory, viewer))
        })
    }

    pub fn update_viewer(
        &self,
        root: PathBuf,
        log_directory: PathBuf,
        change: ViewerChange,
    ) -> Result<ViewerSettings, String> {
        self.update(|settings| {
            let viewer = settings
                .viewers
                .entry(root)
                .or_default()
                .entry(log_directory)
                .or_default();
            match change {
                ViewerChange::Follow { enabled } => viewer.follow = enabled,
                ViewerChange::WrapLines { enabled } => viewer.wrap_lines = enabled,
                ViewerChange::Files {
                    names,
                    enabled: true,
                } => {
                    for name in names {
                        viewer.disabled_files.remove(&name);
                    }
                }
                ViewerChange::Files {
                    names,
                    enabled: false,
                } => {
                    viewer.disabled_files.extend(names);
                }
            }
            Ok(viewer.clone())
        })
    }

    pub fn get(&self, repository: &Path, worktree: Option<&Path>) -> Result<LogSettings, String> {
        let saved = self
            .load()?
            .repositories
            .remove(repository)
            .unwrap_or_default();
        Ok(saved.for_worktree(worktree))
    }

    pub fn save(
        &self,
        repository: &Path,
        worktree: Option<&Path>,
        changes: SettingsChanges,
    ) -> Result<LogSettings, String> {
        self.update(|settings| {
            let saved = settings
                .repositories
                .entry(repository.to_owned())
                .or_default();
            if let Some(directory) = changes.default_directory {
                validate_directory(&directory, false)?;
                saved.default_directory = directory;
            }
            if let Some(change) = changes.worktree_override {
                let root = worktree.ok_or("Select a worktree to change its override.")?;
                if let Some(directory) = change.directory {
                    validate_directory(&directory, true)?;
                    saved.overrides.insert(root.to_owned(), directory);
                } else {
                    saved.overrides.remove(root);
                }
            }
            Ok(saved.for_worktree(worktree))
        })
    }
}

impl RepositorySettings {
    fn directory_for(&self, root: Option<&Path>) -> &Path {
        root.and_then(|root| self.overrides.get(root))
            .unwrap_or(&self.default_directory)
    }

    fn for_worktree(&self, worktree: Option<&Path>) -> LogSettings {
        let override_directory = worktree.and_then(|root| self.overrides.get(root)).cloned();
        let directory = self.directory_for(worktree);

        LogSettings {
            default_directory: self.default_directory.clone(),
            effective_directory: worktree.map(|root| root.join(directory)),
            override_directory,
        }
    }
}

fn validate_directory(directory: &Path, allow_absolute: bool) -> Result<(), String> {
    if directory.as_os_str().is_empty() {
        return Err("Enter a log directory.".into());
    }
    if allow_absolute && directory.is_absolute() {
        return Ok(());
    }
    if directory.components().any(|part| {
        matches!(
            part,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        )
    }) {
        let message = if allow_absolute {
            "Enter a path inside the worktree or an absolute folder path."
        } else {
            "Enter a repository-relative path, such as tmp/logs."
        };
        return Err(message.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn persists_defaults_and_overrides_and_resumes_inheriting_after_reset() {
        let temp = tempdir().unwrap();
        let config = temp.path().join("config");
        let store = SettingsStore::new(config.clone());
        let main = temp.path().join("main");
        let linked = temp.path().join("linked checkout");
        let other_repo = temp.path().join("other/.git");
        let repo = main.join(".git");
        let absolute = temp.path().join("other logs");

        assert_eq!(
            store.get(&repo, Some(&main)).unwrap().effective_directory,
            Some(main.join(DEFAULT_DIRECTORY))
        );

        store
            .save(
                &repo,
                Some(&main),
                SettingsChanges {
                    default_directory: Some("var/log".into()),
                    worktree_override: Some(OverrideChange {
                        directory: Some(absolute.clone()),
                    }),
                },
            )
            .unwrap();
        store
            .save(
                &repo,
                Some(&linked),
                SettingsChanges {
                    default_directory: None,
                    worktree_override: Some(OverrideChange {
                        directory: Some("logs with spaces".into()),
                    }),
                },
            )
            .unwrap();

        let reopened = SettingsStore::new(config);
        assert_eq!(
            reopened
                .get(&repo, Some(&main))
                .unwrap()
                .effective_directory,
            Some(absolute)
        );
        assert_eq!(
            reopened
                .get(&repo, Some(&linked))
                .unwrap()
                .effective_directory,
            Some(linked.join("logs with spaces"))
        );
        assert_eq!(
            reopened.get(&other_repo, None).unwrap().default_directory,
            Path::new(DEFAULT_DIRECTORY)
        );

        let saved = reopened
            .save(
                &repo,
                Some(&linked),
                SettingsChanges {
                    default_directory: Some("output/logs".into()),
                    worktree_override: Some(OverrideChange { directory: None }),
                },
            )
            .unwrap();
        assert_eq!(saved.effective_directory, Some(linked.join("output/logs")));
        assert!(saved.override_directory.is_none());
        assert!(reopened
            .get(&repo, Some(&main))
            .unwrap()
            .override_directory
            .is_some());
    }

    #[test]
    fn rejects_invalid_changes_and_does_not_replace_malformed_settings() {
        let temp = tempdir().unwrap();
        let store = SettingsStore::new(temp.path().to_owned());
        let repository = temp.path().join(".git");

        for invalid in [
            temp.path().join("logs"),
            PathBuf::from("../logs"),
            PathBuf::new(),
        ] {
            assert!(store
                .save(
                    &repository,
                    None,
                    SettingsChanges {
                        default_directory: Some(invalid),
                        worktree_override: None,
                    }
                )
                .is_err());
        }
        assert!(!temp.path().join(CONFIG_NAME).exists());

        let file = temp.path().join("log-directories.json");
        fs::write(&file, "{malformed").unwrap();
        assert!(store
            .save(
                &repository,
                None,
                SettingsChanges {
                    default_directory: Some("logs".into()),
                    worktree_override: None,
                }
            )
            .is_err());
        assert_eq!(fs::read_to_string(file).unwrap(), "{malformed");
        assert!(!temp.path().join(CONFIG_NAME).exists());
    }

    #[test]
    fn migrates_log_settings_and_restores_projects_and_viewer_preferences() {
        let temp = tempdir().unwrap();
        let store = SettingsStore::new(temp.path().to_owned());
        let main = temp.path().join("main");
        let repo = main.join(".git");
        let other_repo = temp.path().join("other/.git");
        let logs = main.join("server/logs");
        let legacy = serde_json::json!({
            "repositories": {
                repo.to_str().unwrap(): { "default_directory": "server/logs", "overrides": {} }
            }
        });
        fs::write(
            temp.path().join("log-directories.json"),
            serde_json::to_vec(&legacy).unwrap(),
        )
        .unwrap();

        assert_eq!(store.workspace().unwrap().0[0].common_dir, repo);
        store.add_project(&other_repo, "Other").unwrap();
        store.add_project(&repo, "Main").unwrap();
        let (directory, viewer) = store.select_worktree(&repo, &main).unwrap();
        assert_eq!(directory, logs);
        assert!(viewer.follow);
        assert!(viewer.wrap_lines);

        store
            .update_viewer(
                main.clone(),
                logs.clone(),
                ViewerChange::Follow { enabled: false },
            )
            .unwrap();
        store
            .update_viewer(
                main.clone(),
                logs.clone(),
                ViewerChange::WrapLines { enabled: false },
            )
            .unwrap();
        store
            .update_viewer(
                main.clone(),
                logs.clone(),
                ViewerChange::Files {
                    names: vec![
                        "api.log".into(),
                        "worker.log".into(),
                        "worker-errors.log".into(),
                    ],
                    enabled: false,
                },
            )
            .unwrap();
        store
            .update_viewer(
                main.clone(),
                logs.clone(),
                ViewerChange::Files {
                    names: vec!["worker.log".into(), "worker-errors.log".into()],
                    enabled: true,
                },
            )
            .unwrap();
        fs::write(temp.path().join("log-directories.json"), "{old").unwrap();

        let reopened = SettingsStore::new(temp.path().to_owned());
        let (projects, selection) = reopened.workspace().unwrap();
        assert_eq!(projects.len(), 2);
        assert_eq!(projects[0].name, "Main");
        assert_eq!(projects[1].common_dir, other_repo);
        assert_eq!(selection.unwrap().root, main);
        let (directory, viewer) = reopened.select_worktree(&repo, &main).unwrap();
        assert_eq!(directory, logs);
        assert!(!viewer.follow);
        assert!(!viewer.wrap_lines);
        assert_eq!(viewer.disabled_files, BTreeSet::from(["api.log".into()]));
    }

    #[test]
    fn existing_viewer_settings_default_to_wrapping() {
        let viewer: ViewerSettings =
            serde_json::from_str(r#"{"follow":false,"disabledFiles":["api.log"]}"#).unwrap();
        assert!(viewer.wrap_lines);
        assert!(!viewer.follow);
        assert!(viewer.disabled_files.contains("api.log"));
    }

    #[test]
    fn removes_saved_projects_and_only_clears_their_own_selection() {
        let temp = tempdir().unwrap();
        let config = temp.path().join("config");
        let store = SettingsStore::new(config.clone());
        let root = temp.path().join("project");
        let common_dir = root.join(".git");
        let other = temp.path().join("other/.git");
        fs::create_dir_all(&common_dir).unwrap();
        let log = root.join("api.log");
        fs::write(&log, "keep this log\n").unwrap();

        store.add_project(&common_dir, "Project").unwrap();
        store.add_project(&other, "Other").unwrap();
        store
            .save(
                &common_dir,
                None,
                SettingsChanges {
                    default_directory: Some("logs".into()),
                    worktree_override: None,
                },
            )
            .unwrap();
        store.select_worktree(&common_dir, &root).unwrap();

        store.remove_project(&other).unwrap();
        assert_eq!(store.workspace().unwrap().1.unwrap().root, root);
        store.remove_project(&common_dir).unwrap();
        let reopened = SettingsStore::new(config);
        let (projects, selection) = reopened.workspace().unwrap();
        assert!(projects.is_empty());
        assert!(selection.is_none());
        assert!(reopened.select_worktree(&common_dir, &root).is_err());
        assert!(common_dir.is_dir());
        assert_eq!(fs::read_to_string(&log).unwrap(), "keep this log\n");

        reopened.add_project(&common_dir, "Project").unwrap();
        let (directory, _) = reopened.select_worktree(&common_dir, &root).unwrap();
        assert_eq!(directory, root.join("logs"));
    }
}
