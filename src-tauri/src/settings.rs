use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::{Component, Path, PathBuf},
};
use tempfile::NamedTempFile;

const DEFAULT_DIRECTORY: &str = "tmp/logs";
const CONFIG_NAME: &str = "config.json";

#[derive(Clone)]
pub struct SettingsStore {
    directory: PathBuf,
    previous_directory: Option<PathBuf>,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
struct SettingsFile {
    repositories: BTreeMap<PathBuf, RepositorySettings>,
    projects: Vec<SavedProject>,
    selection: Option<Selection>,
    #[serde(deserialize_with = "deserialize_workspace_view")]
    view: Option<WorkspaceView>,
    viewer_defaults: ViewerDefaults,
    viewers: BTreeMap<PathBuf, BTreeMap<PathBuf, ViewerOverrides>>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    worktree_preferences: WorktreePreferencesByProject,
}

impl SettingsFile {
    fn has_project(&self, common_dir: &Path) -> bool {
        self.projects
            .iter()
            .any(|project| project.common_dir == common_dir)
    }

    fn worktree_settings(
        &self,
        common_dir: &Path,
        root: &Path,
    ) -> Result<(PathBuf, ViewerSettings), String> {
        if !self.has_project(common_dir) {
            return Err("Add this repository to Barktail before opening a worktree.".into());
        }

        let log_directory = self
            .repositories
            .get(common_dir)
            .map(|saved| root.join(saved.directory_for(Some(root))))
            .unwrap_or_else(|| root.join(DEFAULT_DIRECTORY));
        let viewer = self
            .viewers
            .get(root)
            .and_then(|directories| directories.get(&log_directory))
            .cloned()
            .unwrap_or_default();
        Ok((log_directory, viewer.resolve(self.viewer_defaults)))
    }
}

pub struct SavedWorkspace {
    pub projects: Vec<SavedProject>,
    pub selection: Option<Selection>,
    pub view: Option<WorkspaceView>,
    pub worktree_preferences: WorktreePreferencesByProject,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    log_directory: Option<PathBuf>,
    #[serde(skip_serializing_if = "Option::is_none")]
    viewer: Option<ViewerSettings>,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
enum SplitLayout {
    SideBySide,
    Stacked,
}

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum PaneLayout {
    Pane {
        id: String,
    },
    Split {
        id: String,
        direction: SplitLayout,
        percent: u8,
        first: Box<PaneLayout>,
        second: Box<PaneLayout>,
    },
}

impl PaneLayout {
    fn clamp_dividers(&mut self) {
        if let Self::Split {
            percent,
            first,
            second,
            ..
        } = self
        {
            *percent = (*percent).clamp(25, 75);
            first.clamp_dividers();
            second.clamp_dividers();
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceView {
    layout: PaneLayout,
    active_pane: String,
    panes: BTreeMap<String, Option<Selection>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
enum LegacyLogLayout {
    Single,
    SideBySide,
    Stacked,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyWorkspaceView {
    layout: LegacyLogLayout,
    leading_pane: String,
    active_pane: String,
    split_percent: u8,
    first: Option<Selection>,
    second: Option<Selection>,
}

fn deserialize_workspace_view<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<WorkspaceView>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum SavedView {
        Current(WorkspaceView),
        Legacy(LegacyWorkspaceView),
    }

    Ok(
        Option::<SavedView>::deserialize(deserializer)?.map(|view| match view {
            SavedView::Current(view) => view,
            SavedView::Legacy(view) => {
                let mut panes =
                    BTreeMap::from([("first".into(), view.first), ("second".into(), view.second)]);
                let leaf = |id: String| PaneLayout::Pane { id };
                let direction = match view.layout {
                    LegacyLogLayout::Single => None,
                    LegacyLogLayout::SideBySide => Some(SplitLayout::SideBySide),
                    LegacyLogLayout::Stacked => Some(SplitLayout::Stacked),
                };
                let layout = if let Some(direction) = direction {
                    let trailing = if view.leading_pane == "first" {
                        "second"
                    } else {
                        "first"
                    };
                    PaneLayout::Split {
                        id: "original-split".into(),
                        direction,
                        percent: view.split_percent.clamp(25, 75),
                        first: Box::new(leaf(view.leading_pane)),
                        second: Box::new(leaf(trailing.into())),
                    }
                } else {
                    panes.retain(|pane, _| pane == &view.active_pane);
                    leaf(view.active_pane.clone())
                };
                WorkspaceView {
                    layout,
                    active_pane: view.active_pane,
                    panes,
                }
            }
        }),
    )
}

pub type WorktreePreferencesByProject = BTreeMap<PathBuf, BTreeMap<PathBuf, WorktreePreferences>>;

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct WorktreePreferences {
    name: Option<String>,
    pinned: bool,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum WorktreePreferenceChange {
    Rename { name: Option<String> },
    Pin { pinned: bool },
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ViewerDefaults {
    follow: bool,
    wrap_lines: bool,
    source_display: LogSourceDisplay,
}

impl Default for ViewerDefaults {
    fn default() -> Self {
        Self {
            follow: true,
            wrap_lines: true,
            source_display: LogSourceDisplay::default(),
        }
    }
}

// Directory preferences only override controls the user changed. In particular,
// hiding a file shouldn't freeze the current defaults for the other controls.
#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct ViewerOverrides {
    #[serde(skip_serializing_if = "Option::is_none")]
    follow: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    wrap_lines: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_display: Option<LogSourceDisplay>,
    disabled_files: BTreeSet<String>,
}

impl ViewerOverrides {
    fn resolve(self, defaults: ViewerDefaults) -> ViewerSettings {
        ViewerSettings {
            follow: self.follow.unwrap_or(defaults.follow),
            wrap_lines: self.wrap_lines.unwrap_or(defaults.wrap_lines),
            source_display: self.source_display.unwrap_or(defaults.source_display),
            disabled_files: self.disabled_files,
        }
    }
}

// Each open pane keeps a snapshot, even when two panes share a directory.
#[derive(Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ViewerSettings {
    follow: bool,
    wrap_lines: bool,
    source_display: LogSourceDisplay,
    disabled_files: BTreeSet<String>,
}

impl Default for ViewerSettings {
    fn default() -> Self {
        ViewerOverrides::default().resolve(ViewerDefaults::default())
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LogSourceDisplay {
    #[default]
    Text,
    Icon,
    Hidden,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ViewerChange {
    Follow { enabled: bool },
    WrapLines { enabled: bool },
    SourceDisplay { display: LogSourceDisplay },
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
        Self {
            directory,
            previous_directory: None,
        }
    }

    pub fn with_previous_directory(mut self, previous_directory: PathBuf) -> Self {
        self.previous_directory = Some(previous_directory);
        self
    }

    fn load(&self) -> Result<SettingsFile, String> {
        if let Some(settings) = self.read_config(CONFIG_NAME)? {
            return Ok(settings);
        }

        if let Some(previous_directory) = &self.previous_directory {
            self.migrate(previous_directory)?;
            if let Some(settings) = self.read_config(CONFIG_NAME)? {
                return Ok(settings);
            }
        }

        Ok(self.load_legacy_config()?.unwrap_or_default())
    }

    fn migrate(&self, previous_directory: &Path) -> Result<(), String> {
        let path = previous_directory.join(CONFIG_NAME);
        let contents = match fs::read(&path) {
            Ok(contents) => contents,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let previous = Self::new(previous_directory.to_owned());
                let Some(settings) = previous.load_legacy_config()? else {
                    return Ok(());
                };
                serde_json::to_vec_pretty(&settings)
                    .map_err(|error| format!("Could not encode Barktail settings: {error}"))?
            }
            Err(error) => {
                return Err(format!(
                    "Could not read settings in {}: {error}",
                    path.display()
                ));
            }
        };

        let target = self.directory.join(CONFIG_NAME);
        let migration_error = |error| {
            format!(
                "Could not migrate Barktail settings to {}: {error}",
                target.display()
            )
        };
        fs::create_dir_all(&self.directory).map_err(migration_error)?;
        let mut file = NamedTempFile::new_in(&self.directory).map_err(migration_error)?;
        file.write_all(&contents).map_err(migration_error)?;
        file.as_file().sync_all().map_err(migration_error)?;
        // Another instance may have migrated or written the config while we read the old file.
        match file.persist_noclobber(&target) {
            Ok(_) => Ok(()),
            Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => Ok(()),
            Err(error) => Err(migration_error(error.error)),
        }
    }

    fn load_legacy_config(&self) -> Result<Option<SettingsFile>, String> {
        let Some(mut settings) = self.read_config("log-directories.json")? else {
            return Ok(None);
        };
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
        Ok(Some(settings))
    }

    fn read_config(&self, name: &str) -> Result<Option<SettingsFile>, String> {
        let path = self.directory.join(name);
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
        fs::create_dir_all(&self.directory).map_err(write_error)?;

        // Hold the lock across the read and replacement to preserve concurrent edits.
        let lock = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.directory.join("config.lock"))
            .map_err(write_error)?;
        lock.lock().map_err(write_error)?;

        let mut settings = self.load()?;
        let result = change(&mut settings)?;
        let mut file = NamedTempFile::new_in(&self.directory).map_err(write_error)?;
        serde_json::to_writer_pretty(file.as_file_mut(), &settings)
            .map_err(|error| format!("Could not encode Barktail settings: {error}"))?;
        file.as_file().sync_all().map_err(write_error)?;
        file.persist(self.directory.join(CONFIG_NAME))
            .map_err(|error| write_error(error.error))?;
        Ok(result)
    }

    pub fn workspace(&self) -> Result<SavedWorkspace, String> {
        let settings = self.load()?;
        Ok(SavedWorkspace {
            projects: settings.projects,
            selection: settings.selection,
            view: settings.view,
            worktree_preferences: settings.worktree_preferences,
        })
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
            if let Some(view) = &mut settings.view {
                for pane in view.panes.values_mut() {
                    if pane
                        .as_ref()
                        .is_some_and(|selection| selection.common_dir == common_dir)
                    {
                        *pane = None;
                    }
                }
            }
            Ok(())
        })
    }

    pub fn save_workspace_view(&self, mut view: WorkspaceView) -> Result<(), String> {
        self.update(|settings| {
            for pane in view.panes.values_mut() {
                if pane
                    .as_ref()
                    .is_some_and(|selection| !settings.has_project(&selection.common_dir))
                {
                    *pane = None;
                }
            }
            view.layout.clamp_dividers();
            settings.view = Some(view);
            settings.selection = None;
            Ok(())
        })
    }

    pub fn worktree_settings(
        &self,
        common_dir: &Path,
        root: &Path,
    ) -> Result<(PathBuf, ViewerSettings), String> {
        self.load()?.worktree_settings(common_dir, root)
    }

    pub fn log_directories(
        &self,
        common_dir: &Path,
        roots: &[PathBuf],
    ) -> Result<Vec<PathBuf>, String> {
        let settings = self.load()?;
        roots
            .iter()
            .map(|root| {
                settings
                    .worktree_settings(common_dir, root)
                    .map(|(directory, _)| directory)
            })
            .collect()
    }

    pub fn save_worktree_preferences(
        &self,
        common_dir: &Path,
        root: &Path,
        change: WorktreePreferenceChange,
    ) -> Result<WorktreePreferences, String> {
        self.update(|settings| {
            if !settings.has_project(common_dir) {
                return Err("Add this repository to Barktail before editing its worktrees.".into());
            }

            let worktrees = settings
                .worktree_preferences
                .entry(common_dir.to_owned())
                .or_default();
            let preferences = worktrees.entry(root.to_owned()).or_default();
            match change {
                WorktreePreferenceChange::Rename { name } => {
                    preferences.name = name
                        .as_deref()
                        .map(str::trim)
                        .filter(|name| !name.is_empty())
                        .map(str::to_owned);
                }
                WorktreePreferenceChange::Pin { pinned } => preferences.pinned = pinned,
            }
            let saved = preferences.clone();
            if saved.name.is_none() && !saved.pinned {
                worktrees.remove(root);
                if worktrees.is_empty() {
                    settings.worktree_preferences.remove(common_dir);
                }
            }
            Ok(saved)
        })
    }

    pub fn viewer_defaults(&self) -> Result<ViewerDefaults, String> {
        Ok(self.load()?.viewer_defaults)
    }

    pub fn save_viewer_defaults(&self, defaults: ViewerDefaults) -> Result<(), String> {
        self.update(|settings| {
            settings.viewer_defaults = defaults;
            Ok(())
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
                ViewerChange::Follow { enabled } => viewer.follow = Some(enabled),
                ViewerChange::WrapLines { enabled } => viewer.wrap_lines = Some(enabled),
                ViewerChange::SourceDisplay { display } => viewer.source_display = Some(display),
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
            Ok(viewer.clone().resolve(settings.viewer_defaults))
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
            },
            "selection": { "commonDir": repo, "root": main }
        });
        fs::write(
            temp.path().join("log-directories.json"),
            serde_json::to_vec(&legacy).unwrap(),
        )
        .unwrap();

        let workspace = store.workspace().unwrap();
        assert_eq!(workspace.projects[0].common_dir, repo);
        assert!(workspace.worktree_preferences.is_empty());
        store.add_project(&other_repo, "Other").unwrap();
        store.add_project(&repo, "Main").unwrap();
        let (directory, viewer) = store.worktree_settings(&repo, &main).unwrap();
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
                ViewerChange::SourceDisplay {
                    display: LogSourceDisplay::Icon,
                },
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
        let SavedWorkspace {
            projects,
            selection,
            ..
        } = reopened.workspace().unwrap();
        assert_eq!(projects.len(), 2);
        assert_eq!(projects[0].name, "Main");
        assert_eq!(projects[1].common_dir, other_repo);
        assert_eq!(selection.unwrap().root, main);
        let (directory, viewer) = reopened.worktree_settings(&repo, &main).unwrap();
        assert_eq!(directory, logs);
        assert!(!viewer.follow);
        assert!(!viewer.wrap_lines);
        assert_eq!(viewer.source_display, LogSourceDisplay::Icon);
        assert_eq!(viewer.disabled_files, BTreeSet::from(["api.log".into()]));
    }

    #[test]
    fn existing_viewer_settings_default_to_wrapping_and_text_sources() {
        let viewer: ViewerSettings =
            serde_json::from_str(r#"{"follow":false,"disabledFiles":["api.log"]}"#).unwrap();
        assert!(viewer.wrap_lines);
        assert_eq!(viewer.source_display, LogSourceDisplay::Text);
        assert!(!viewer.follow);
        assert!(viewer.disabled_files.contains("api.log"));
    }

    #[test]
    fn viewer_defaults_persist_before_adding_a_project_and_apply_to_new_directories() {
        let temp = tempdir().unwrap();
        let store = SettingsStore::new(temp.path().to_owned());
        assert_eq!(
            serde_json::to_value(store.viewer_defaults().unwrap()).unwrap(),
            serde_json::json!({"follow": true, "wrapLines": true, "sourceDisplay": "text"})
        );

        let defaults = ViewerDefaults {
            follow: false,
            wrap_lines: false,
            source_display: LogSourceDisplay::Hidden,
        };
        store.save_viewer_defaults(defaults).unwrap();
        let reopened = SettingsStore::new(temp.path().to_owned());
        assert_eq!(reopened.viewer_defaults().unwrap(), defaults);

        let root = temp.path().join("project");
        let repo = root.join(".git");
        reopened.add_project(&repo, "Project").unwrap();
        let (logs, viewer) = reopened.worktree_settings(&repo, &root).unwrap();
        assert!(!viewer.follow);
        assert!(!viewer.wrap_lines);
        assert_eq!(viewer.source_display, LogSourceDisplay::Hidden);
        assert!(viewer.disabled_files.is_empty());

        reopened
            .update_viewer(
                root.clone(),
                logs.clone(),
                ViewerChange::Files {
                    names: vec!["api.log".into()],
                    enabled: false,
                },
            )
            .unwrap();
        reopened
            .update_viewer(root.clone(), logs, ViewerChange::Follow { enabled: false })
            .unwrap();
        reopened
            .save_viewer_defaults(ViewerDefaults::default())
            .unwrap();

        let (_, viewer) = store.worktree_settings(&repo, &root).unwrap();
        assert!(!viewer.follow);
        assert!(viewer.wrap_lines);
        assert_eq!(viewer.source_display, LogSourceDisplay::Text);
        assert_eq!(viewer.disabled_files, BTreeSet::from(["api.log".into()]));
        let (_, other) = store
            .worktree_settings(&repo, &temp.path().join("linked"))
            .unwrap();
        assert!(other.follow);
        assert!(other.disabled_files.is_empty());
    }

    #[test]
    fn changing_defaults_keeps_existing_directory_preferences_and_pane_snapshots() {
        let temp = tempdir().unwrap();
        let store = SettingsStore::new(temp.path().to_owned());
        let root = temp.path().join("project");
        let repo = root.join(".git");
        let logs = root.join(DEFAULT_DIRECTORY);
        let saved = serde_json::json!({
            "projects": [{"common_dir": repo, "name": "Project"}],
            "viewers": {root.to_str().unwrap(): {logs.to_str().unwrap(): {
                "follow": true, "wrapLines": false, "sourceDisplay": "icon", "disabledFiles": ["api.log"]
            }}},
            "view": {
                "layout": {"kind": "pane", "id": "first"},
                "activePane": "first",
                "panes": {"first": {
                    "commonDir": repo, "root": root, "logDirectory": logs,
                    "viewer": {"follow": true, "wrapLines": true, "sourceDisplay": "text"}
                }}
            }
        });
        fs::write(temp.path().join(CONFIG_NAME), saved.to_string()).unwrap();
        store
            .save_viewer_defaults(ViewerDefaults {
                follow: false,
                wrap_lines: true,
                source_display: LogSourceDisplay::Hidden,
            })
            .unwrap();

        let (_, viewer) = store.worktree_settings(&repo, &root).unwrap();
        assert!(viewer.follow);
        assert!(!viewer.wrap_lines);
        assert_eq!(viewer.source_display, LogSourceDisplay::Icon);
        assert!(viewer.disabled_files.contains("api.log"));
        let view = store.workspace().unwrap().view.unwrap();
        let pane = view.panes["first"]
            .as_ref()
            .unwrap()
            .viewer
            .as_ref()
            .unwrap();
        assert!(pane.follow);
        assert!(pane.wrap_lines);
        assert_eq!(pane.source_display, LogSourceDisplay::Text);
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
        let file = config.join(CONFIG_NAME);
        let mut settings: serde_json::Value =
            serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        settings["view"] = serde_json::json!({
            "layout": "stacked",
            "leadingPane": "second",
            "activePane": "first",
            "splitPercent": 67,
            "first": { "commonDir": common_dir, "root": root, "logDirectory": root.join("logs"), "viewer": { "follow": false } },
            "second": { "commonDir": other, "root": other.parent().unwrap() },
        });
        fs::write(file, serde_json::to_vec(&settings).unwrap()).unwrap();

        let mut restored = SettingsStore::new(config.clone())
            .workspace()
            .unwrap()
            .view
            .unwrap();
        assert_eq!(restored.active_pane, "first");
        assert!(
            !restored.panes["first"]
                .as_ref()
                .unwrap()
                .viewer
                .as_ref()
                .unwrap()
                .follow
        );
        assert!(matches!(
            &restored.layout,
            PaneLayout::Split { direction: SplitLayout::Stacked, percent: 67, first, .. }
                if matches!(first.as_ref(), PaneLayout::Pane { id } if id == "second")
        ));

        let third = PaneLayout::Pane { id: "third".into() };
        restored.layout = PaneLayout::Split {
            id: "new-split".into(),
            direction: SplitLayout::SideBySide,
            percent: 99,
            first: Box::new(restored.layout),
            second: Box::new(third),
        };
        restored.panes.insert(
            "third".into(),
            Some(Selection {
                common_dir: common_dir.clone(),
                root: root.clone(),
                log_directory: None,
                viewer: None,
            }),
        );
        store.save_workspace_view(restored).unwrap();

        store.remove_project(&other).unwrap();
        let view = store.workspace().unwrap().view.unwrap();
        assert_eq!(view.panes["first"].as_ref().unwrap().root, root);
        assert!(view.panes["second"].is_none());
        assert_eq!(view.panes["third"].as_ref().unwrap().root, root);
        assert!(matches!(view.layout, PaneLayout::Split { percent: 75, .. }));
        store.remove_project(&common_dir).unwrap();
        let reopened = SettingsStore::new(config);
        let SavedWorkspace { projects, view, .. } = reopened.workspace().unwrap();
        assert!(projects.is_empty());
        assert!(view.unwrap().panes.values().all(Option::is_none));
        assert!(reopened.worktree_settings(&common_dir, &root).is_err());
        assert!(common_dir.is_dir());
        assert_eq!(fs::read_to_string(&log).unwrap(), "keep this log\n");

        reopened.add_project(&common_dir, "Project").unwrap();
        let (directory, _) = reopened.worktree_settings(&common_dir, &root).unwrap();
        assert_eq!(directory, root.join("logs"));
    }

    #[test]
    fn saves_names_and_pins_independently_for_each_worktree() {
        let temp = tempdir().unwrap();
        let store = SettingsStore::new(temp.path().to_owned());
        let root = temp.path().join("project");
        let linked = temp.path().join("linked");
        let common_dir = root.join(".git");
        store.add_project(&common_dir, "Project").unwrap();

        store
            .save_worktree_preferences(
                &common_dir,
                &linked,
                WorktreePreferenceChange::Rename {
                    name: Some("  API logs  ".into()),
                },
            )
            .unwrap();
        let saved = store
            .save_worktree_preferences(
                &common_dir,
                &linked,
                WorktreePreferenceChange::Pin { pinned: true },
            )
            .unwrap();
        assert_eq!(saved.name.as_deref(), Some("API logs"));
        assert!(saved.pinned);

        let reopened = SettingsStore::new(temp.path().to_owned());
        let workspace = reopened.workspace().unwrap();
        let worktrees = &workspace.worktree_preferences[&common_dir];
        assert!(!worktrees.contains_key(&root));
        assert!(worktrees[&linked].pinned);
        assert_eq!(worktrees[&linked].name.as_deref(), Some("API logs"));

        let saved = reopened
            .save_worktree_preferences(
                &common_dir,
                &linked,
                WorktreePreferenceChange::Rename { name: None },
            )
            .unwrap();
        assert!(saved.name.is_none());
        assert!(saved.pinned);
        reopened
            .save_worktree_preferences(
                &common_dir,
                &linked,
                WorktreePreferenceChange::Pin { pinned: false },
            )
            .unwrap();
        assert!(reopened
            .workspace()
            .unwrap()
            .worktree_preferences
            .is_empty());
    }

    #[test]
    fn migrates_the_previous_config_only_when_the_new_file_is_missing() {
        let temp = tempdir().unwrap();
        let previous = temp.path().join("Application Support");
        let directory = temp.path().join(".barktail");
        fs::create_dir(&previous).unwrap();
        let source = previous.join(CONFIG_NAME);
        let target = directory.join(CONFIG_NAME);
        let original = br#"{ "projects": [{"common_dir": "/project/.git", "name": "Project"}] }"#;
        fs::write(&source, original).unwrap();

        let store = SettingsStore::new(directory).with_previous_directory(previous.clone());
        assert_eq!(store.workspace().unwrap().projects[0].name, "Project");
        assert_eq!(fs::read(&target).unwrap(), original);
        assert_eq!(fs::read(&source).unwrap(), original);

        fs::write(source, "{}").unwrap();
        store.migrate(&previous).unwrap();
        assert_eq!(store.workspace().unwrap().projects[0].name, "Project");
        assert_eq!(fs::read(target).unwrap(), original);
    }

    #[test]
    fn imports_log_directory_settings_from_the_previous_location() {
        let temp = tempdir().unwrap();
        let previous = temp.path().join("old");
        let directory = temp.path().join(".barktail");
        fs::create_dir(&previous).unwrap();
        fs::write(
            previous.join("log-directories.json"),
            r#"{"repositories":{"/project/.git":{"default_directory":"var/log","overrides":{}}}}"#,
        )
        .unwrap();

        let store = SettingsStore::new(directory.clone()).with_previous_directory(previous);
        let root = Path::new("/project");
        let project = store.workspace().unwrap().projects.remove(0);
        assert_eq!(project.name, "project");
        let (log_directory, _) = store.worktree_settings(&project.common_dir, root).unwrap();
        assert_eq!(log_directory, root.join("var/log"));
        assert!(directory.join(CONFIG_NAME).is_file());
    }
}
