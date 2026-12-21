use super::SettingsStore;
use crate::cloud_logging::projects::history::CloudLogRange;
use crate::remote::tail::validate_selection;
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, path::PathBuf};

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct ViewerDefaults {
    pub(super) follow: bool,
    pub(super) wrap_lines: bool,
    pub(super) show_timeline: bool,
    pub(super) source_display: LogSourceDisplay,
}

impl Default for ViewerDefaults {
    fn default() -> Self {
        Self {
            follow: true,
            wrap_lines: true,
            show_timeline: false,
            source_display: LogSourceDisplay::default(),
        }
    }
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct TerminalDefaults {
    #[serde(flatten)]
    pub(super) viewer: ViewerDefaults,
    pub(super) cloud_range: CloudLogRange,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(optional_fields))]
#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ViewerPreferences {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) follow: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) wrap_lines: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) show_timeline: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) source_display: Option<LogSourceDisplay>,
}

// Directory preferences only override controls the user changed. In particular,
// hiding a file shouldn't freeze the current defaults for the other controls.
#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct ViewerOverrides {
    #[serde(flatten)]
    display: ViewerPreferences,
    #[serde(skip_serializing_if = "Option::is_none")]
    selected_files: Option<BTreeSet<String>>,
    // Older configurations only recorded unchecked files.
    #[serde(skip_serializing_if = "BTreeSet::is_empty")]
    pub(super) disabled_files: BTreeSet<String>,
}

impl ViewerOverrides {
    pub(super) fn resolve(self, defaults: ViewerDefaults) -> ViewerSettings {
        ViewerSettings {
            follow: self.display.follow.unwrap_or(defaults.follow),
            wrap_lines: self.display.wrap_lines.unwrap_or(defaults.wrap_lines),
            show_timeline: self.display.show_timeline.unwrap_or(defaults.show_timeline),
            source_display: self
                .display
                .source_display
                .unwrap_or(defaults.source_display),
            selected_files: self.selected_files,
            disabled_files: self.disabled_files,
        }
    }
}

// Each open pane keeps a snapshot, even when two panes share a directory.
#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct ViewerSettings {
    pub(super) follow: bool,
    pub(super) wrap_lines: bool,
    pub(super) show_timeline: bool,
    pub(super) source_display: LogSourceDisplay,
    // None follows all files, including new ones. An empty set shows none.
    pub(super) selected_files: Option<BTreeSet<String>>,
    pub(super) disabled_files: BTreeSet<String>,
}

impl Default for ViewerSettings {
    fn default() -> Self {
        ViewerOverrides::default().resolve(ViewerDefaults::default())
    }
}

impl ViewerSettings {
    pub(crate) fn tail_files(&self) -> Option<BTreeSet<String>> {
        // The pane converts old hidden-file lists after the first directory scan.
        self.selected_files
            .clone()
            .or_else(|| (!self.disabled_files.is_empty()).then(BTreeSet::new))
    }
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum LogSourceDisplay {
    #[default]
    Text,
    Icon,
    Hidden,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum ViewerChange {
    Follow {
        enabled: bool,
    },
    WrapLines {
        enabled: bool,
    },
    ShowTimeline {
        enabled: bool,
    },
    SourceDisplay {
        display: LogSourceDisplay,
    },
    Range {
        range: CloudLogRange,
    },
    Files {
        selected: Option<BTreeSet<String>>,
        // A whole-list command replaces the default. Checkboxes and search
        // actions only change the named files in the latest saved selection.
        changed: Option<BTreeSet<String>>,
        #[serde(default)]
        available: BTreeSet<String>,
    },
}

impl SettingsStore {
    pub fn viewer_defaults(&self) -> Result<TerminalDefaults, String> {
        Ok(self.load()?.viewer_defaults)
    }

    pub fn save_viewer_defaults(&self, defaults: TerminalDefaults) -> Result<(), String> {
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
                .entry(log_directory.clone())
                .or_default();
            match change {
                ViewerChange::Follow { enabled } => viewer.display.follow = Some(enabled),
                ViewerChange::WrapLines { enabled } => viewer.display.wrap_lines = Some(enabled),
                ViewerChange::ShowTimeline { enabled } => {
                    viewer.display.show_timeline = Some(enabled)
                }
                ViewerChange::SourceDisplay { display } => {
                    viewer.display.source_display = Some(display)
                }
                ViewerChange::Range { .. } => {
                    return Err("Time ranges are available for Cloud logs.".into())
                }
                ViewerChange::Files {
                    selected,
                    changed,
                    available,
                } => {
                    // Reject the pane's snapshot before saving anything. The
                    // merged default can be larger and must also be restorable.
                    validate_selection(&log_directory, &selected)?;
                    viewer.selected_files = if let Some(changed) = changed {
                        let mut latest = viewer.selected_files.take().unwrap_or_else(|| {
                            available
                                .difference(&viewer.disabled_files)
                                .cloned()
                                .collect()
                        });
                        for file in changed {
                            if selected.as_ref().is_none_or(|names| names.contains(&file)) {
                                latest.insert(file);
                            } else {
                                latest.remove(&file);
                            }
                        }
                        // Checking the last file in one pane must not re-enable
                        // files that another pane hid in the meantime.
                        let merged =
                            (selected.is_some() || !available.is_subset(&latest)).then_some(latest);
                        if merged != selected {
                            validate_selection(&log_directory, &merged)?;
                        }
                        merged
                    } else {
                        selected
                    };
                    viewer.disabled_files.clear();
                }
            }
            Ok(viewer.clone().resolve(settings.viewer_defaults.viewer))
        })
    }
}
