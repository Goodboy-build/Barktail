pub(super) mod cloud_projects;
pub(super) mod layout;
mod migration;
pub(super) mod viewer;
pub(super) mod window_placement;

use crate::remote;
use layout::deserialize_workspace_view;
pub(crate) use layout::{Selection, WorkspaceView};
use viewer::ViewerOverrides;
pub(crate) use viewer::{TerminalDefaults, ViewerChange, ViewerSettings};

use barktail_reader::repository::{WorktreeEntry, WorktreeList};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    io,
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
    #[serde(skip_serializing_if = "Vec::is_empty")]
    cloud_projects: Vec<cloud_projects::CloudProject>,
    cloud_summary_fields_migrated: bool,
    cloud_timelines_migrated: bool,
    cloud_viewer_preferences_migrated: bool,
    selection: Option<Selection>,
    #[serde(deserialize_with = "deserialize_workspace_view")]
    view: Option<WorkspaceView>,
    viewer_defaults: TerminalDefaults,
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

        let directory = self
            .repositories
            .get(common_dir)
            .map(|saved| saved.directory_for(Some(root)))
            .unwrap_or_else(|| Path::new(DEFAULT_DIRECTORY));
        let log_directory = remote::log_directory(root, directory)?;
        let viewer = self
            .viewers
            .get(root)
            .and_then(|directories| directories.get(&log_directory))
            .cloned()
            .unwrap_or_default();
        Ok((log_directory, viewer.resolve(self.viewer_defaults.viewer)))
    }
}

pub struct SavedWorkspace {
    pub projects: Vec<SavedProject>,
    pub cloud_projects: Vec<cloud_projects::CloudProject>,
    pub selection: Option<Selection>,
    pub view: Option<WorkspaceView>,
    pub viewer_defaults: TerminalDefaults,
    pub worktree_preferences: WorktreePreferencesByProject,
}

#[derive(Deserialize, Serialize)]
pub struct SavedProject {
    pub common_dir: PathBuf,
    pub name: String,
    // Display metadata only. The destination in common_dir remains the SSH identity.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ssh_user: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cached_worktrees: Vec<WorktreeEntry>,
}

pub type WorktreePreferencesByProject = BTreeMap<PathBuf, BTreeMap<PathBuf, WorktreePreferences>>;

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct WorktreePreferences {
    name: Option<String>,
    pinned: bool,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum WorktreePreferenceChange {
    Rename { name: Option<String> },
    Pin { pinned: bool },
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

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LogSettings {
    default_directory: PathBuf,
    override_directory: Option<PathBuf>,
    pub effective_directory: Option<PathBuf>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(optional_fields))]
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SettingsChanges {
    default_directory: Option<PathBuf>,
    worktree_override: Option<OverrideChange>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize)]
pub(crate) struct OverrideChange {
    directory: Option<PathBuf>,
}

impl SettingsStore {
    pub(crate) fn cloud_log_cache(&self) -> PathBuf {
        self.directory.join("cloud-logs")
    }

    pub(crate) fn cloud_timeline_cache(&self) -> PathBuf {
        self.directory.join("cloud-timelines")
    }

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
        let mut saved = self.read_config(CONFIG_NAME)?;
        if let (None, Some(previous_directory)) = (&saved, &self.previous_directory) {
            self.migrate(previous_directory)?;
            saved = self.read_config(CONFIG_NAME)?;
        }

        let mut settings = match saved {
            Some(settings) => settings,
            None => self.load_legacy_config()?.unwrap_or_default(),
        };
        settings.migrate_cloud_summary_fields();
        settings.migrate_cloud_trace_grouping();
        settings.migrate_cloud_timelines();
        settings.migrate_cloud_viewer_preferences();
        Ok(settings)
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
            cloud_projects: settings.cloud_projects,
            selection: settings.selection,
            view: settings.view,
            viewer_defaults: settings.viewer_defaults,
            worktree_preferences: settings.worktree_preferences,
        })
    }

    pub fn add_project(
        &self,
        common_dir: &Path,
        name: &str,
        ssh_user: Option<&str>,
        cached_worktrees: Option<&[WorktreeEntry]>,
    ) -> Result<(), String> {
        self.update(|settings| {
            if let Some(project) = settings
                .projects
                .iter_mut()
                .find(|project| project.common_dir == common_dir)
            {
                project.name = name.to_owned();
                if let Some(user) = ssh_user {
                    project.ssh_user = Some(user.to_owned());
                }
                if let Some(worktrees) = cached_worktrees {
                    project.cached_worktrees = worktrees.to_vec();
                }
            } else {
                settings.projects.push(SavedProject {
                    common_dir: common_dir.to_owned(),
                    name: name.to_owned(),
                    ssh_user: ssh_user.map(str::to_owned),
                    cached_worktrees: cached_worktrees.unwrap_or_default().to_vec(),
                });
            }
            Ok(())
        })
    }

    pub fn cache_ssh_listing(
        &self,
        common_dir: &Path,
        listing: &WorktreeList,
    ) -> Result<(), String> {
        // Avoid rewriting the configuration on every focus refresh.
        if !self.load()?.projects.iter().any(|project| {
            project.common_dir == common_dir
                && (project.cached_worktrees != listing.worktrees
                    || listing
                        .ssh_user
                        .as_ref()
                        .is_some_and(|user| project.ssh_user.as_ref() != Some(user)))
        }) {
            return Ok(());
        }

        self.update(|settings| {
            // A listing may arrive after the project was removed.
            if let Some(project) = settings
                .projects
                .iter_mut()
                .find(|project| project.common_dir == common_dir)
            {
                project.cached_worktrees.clone_from(&listing.worktrees);
                if let Some(user) = &listing.ssh_user {
                    project.ssh_user = Some(user.clone());
                }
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

    // Send only this project's directory choices so the remote can check
    // activity for all of its current worktrees in a single SSH session.
    pub fn remote_directories(
        &self,
        common_dir: &Path,
    ) -> Result<(PathBuf, BTreeMap<PathBuf, PathBuf>), String> {
        let (host, _) = remote::split(common_dir)?.ok_or("Expected a remote project.")?;
        let mut settings = self.load()?;
        if !settings.has_project(common_dir) {
            return Err("Add this repository to Barktail before checking activity.".into());
        }
        let saved = settings.repositories.remove(common_dir).unwrap_or_default();
        let mut overrides = BTreeMap::new();
        for (root, directory) in saved.overrides {
            if let Some((device, path)) = remote::split(&root)? {
                if device == host {
                    overrides.insert(path.to_owned(), directory);
                }
            }
        }
        Ok((saved.default_directory, overrides))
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

    pub fn get(&self, repository: &Path, worktree: Option<&Path>) -> Result<LogSettings, String> {
        let saved = self
            .load()?
            .repositories
            .remove(repository)
            .unwrap_or_default();
        saved.for_worktree(worktree)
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
            saved.for_worktree(worktree)
        })
    }
}

impl RepositorySettings {
    fn directory_for(&self, root: Option<&Path>) -> &Path {
        root.and_then(|root| self.overrides.get(root))
            .unwrap_or(&self.default_directory)
    }

    fn for_worktree(&self, worktree: Option<&Path>) -> Result<LogSettings, String> {
        let override_directory = worktree.and_then(|root| self.overrides.get(root)).cloned();
        let directory = self.directory_for(worktree);

        Ok(LogSettings {
            default_directory: self.default_directory.clone(),
            effective_directory: worktree
                .map(|root| remote::log_directory(root, directory))
                .transpose()?,
            override_directory,
        })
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
mod tests;
