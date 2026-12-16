use crate::settings::SettingsStore;
pub(crate) use barktail_reader::activity::WorktreeActivity;
use std::path::Path;

pub fn collect(
    common_dir: &Path,
    settings: &SettingsStore,
) -> Result<Vec<WorktreeActivity>, String> {
    barktail_reader::activity::collect(common_dir, |roots| {
        settings.log_directories(common_dir, roots)
    })
}
