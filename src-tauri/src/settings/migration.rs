use super::{SavedProject, SettingsFile, SettingsStore, CONFIG_NAME};
use std::{
    fs,
    io::{self, Write},
    path::Path,
};
use tempfile::NamedTempFile;

impl SettingsStore {
    pub(super) fn migrate(&self, previous_directory: &Path) -> Result<(), String> {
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

    pub(super) fn load_legacy_config(&self) -> Result<Option<SettingsFile>, String> {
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
                    ssh_user: None,
                    cached_worktrees: Vec::new(),
                }
            })
            .collect();
        Ok(Some(settings))
    }
}
