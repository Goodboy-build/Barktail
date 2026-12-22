use super::{viewer::ViewerPreferences, SettingsStore, ViewerSettings};
use crate::cloud_logging::{projects::history::CloudLogRange, CloudLogFieldPath};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, path::PathBuf};

#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(optional_fields))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Selection {
    pub common_dir: PathBuf,
    pub root: PathBuf,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) log_directory: Option<PathBuf>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) viewer: Option<ViewerSettings>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CloudPaneSelection {
    pub(super) project_id: String,
    pub(super) view_name: Option<String>,
    #[cfg_attr(test, ts(optional))]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) range: Option<CloudLogRange>,
    #[cfg_attr(test, ts(optional))]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) viewer: Option<ViewerPreferences>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum SplitLayout {
    SideBySide,
    Stacked,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum PaneLayout {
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

#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(optional_fields))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceView {
    pub(super) layout: PaneLayout,
    pub(super) active_pane: String,
    pub(super) panes: BTreeMap<String, Option<Selection>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) summary_fields: Option<BTreeMap<String, Vec<CloudLogFieldPath>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) cloud_panes: Option<BTreeMap<String, CloudPaneSelection>>,
}

impl SettingsStore {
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
            if let Some(cloud_panes) = &mut view.cloud_panes {
                cloud_panes.retain(|pane, selection| {
                    view.panes.contains_key(pane)
                        && settings.cloud_projects.iter().any(|project| {
                            project.project_id == selection.project_id
                                && selection
                                    .view_name
                                    .as_deref()
                                    .is_none_or(|name| project.filter(name).is_ok())
                        })
                });
                for pane in cloud_panes.keys() {
                    view.panes.insert(pane.clone(), None);
                }
            }
            view.layout.clamp_dividers();
            settings.view = Some(view);
            Ok(())
        })
    }
}
