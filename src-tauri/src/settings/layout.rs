use super::{SettingsStore, ViewerSettings};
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
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceView {
    pub(super) layout: PaneLayout,
    pub(super) active_pane: String,
    pub(super) panes: BTreeMap<String, Option<Selection>>,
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

pub(super) fn deserialize_workspace_view<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<WorkspaceView>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum SavedView {
        Current(WorkspaceView),
        Legacy(Box<LegacyWorkspaceView>),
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
            view.layout.clamp_dividers();
            settings.view = Some(view);
            settings.selection = None;
            Ok(())
        })
    }
}
