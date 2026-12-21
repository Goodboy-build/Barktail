use super::{SettingsFile, SettingsStore, ViewerChange, ViewerDefaults};
use crate::cloud_logging::CloudLogFieldPath;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const PROJECT_NOT_SAVED: &str = "Add this Google Cloud project before opening its logs.";
const VIEW_NOT_SAVED: &str = "This log view is no longer saved.";

#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(optional_fields))]
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CloudProject {
    pub project_id: String,
    views: Vec<CloudLogView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    summary_fields: Option<Vec<CloudLogFieldPath>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    viewer: Option<ViewerDefaults>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(optional_fields))]
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CloudLogView {
    name: String,
    filter: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    summary_fields: Option<Vec<CloudLogFieldPath>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    group_by_trace: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    viewer: Option<ViewerDefaults>,
}

impl CloudProject {
    fn view_mut(&mut self, name: &str) -> Result<&mut CloudLogView, String> {
        self.views
            .iter_mut()
            .find(|view| view.name == name)
            .ok_or_else(|| VIEW_NOT_SAVED.into())
    }

    pub fn filter(&self, name: &str) -> Result<&str, String> {
        self.views
            .iter()
            .find(|view| view.name == name)
            .map(|view| view.filter.as_str())
            .ok_or_else(|| VIEW_NOT_SAVED.into())
    }

    fn summary_fields_mut(
        &mut self,
        view_name: Option<&str>,
    ) -> Result<&mut Option<Vec<CloudLogFieldPath>>, String> {
        Ok(match view_name {
            Some(name) => &mut self.view_mut(name)?.summary_fields,
            None => &mut self.summary_fields,
        })
    }
}

impl SettingsFile {
    fn cloud_project_mut(&mut self, project_id: &str) -> Result<&mut CloudProject, String> {
        self.cloud_projects
            .iter_mut()
            .find(|project| project.project_id == project_id)
            .ok_or_else(|| PROJECT_NOT_SAVED.into())
    }

    pub(super) fn migrate_cloud_summary_fields(&mut self) {
        if self.cloud_summary_fields_migrated {
            return;
        }
        self.cloud_summary_fields_migrated = true;

        let Some(view) = &mut self.view else {
            return;
        };
        let (Some(panes), Some(fields)) = (&view.cloud_panes, &mut view.summary_fields) else {
            return;
        };

        // The pane snapshot only records its current source. Move its fields to
        // that source and keep any fields already saved on the source itself.
        let mut by_source = BTreeMap::<_, Vec<CloudLogFieldPath>>::new();
        for (pane, source) in panes {
            if let Some(paths) = fields.remove(pane) {
                let target = by_source
                    .entry((source.project_id.clone(), source.view_name.clone()))
                    .or_default();
                for path in paths {
                    if !path.is_empty() && !target.contains(&path) {
                        target.push(path);
                    }
                }
            }
        }

        for ((project_id, view_name), paths) in by_source {
            if paths.is_empty() {
                continue;
            }
            if let Ok(fields) = self
                .cloud_project_mut(&project_id)
                .and_then(|project| project.summary_fields_mut(view_name.as_deref()))
            {
                fields.get_or_insert(paths);
            }
        }
    }

    pub(super) fn migrate_cloud_trace_grouping(&mut self) {
        let Some(view) = &mut self.view else {
            return;
        };
        let Some(panes) = &mut view.cloud_panes else {
            return;
        };

        let mut by_view = BTreeMap::new();
        for (pane, source) in panes {
            if let (Some(name), Some(enabled)) =
                (&source.view_name, source.legacy_group_by_trace.take())
            {
                let setting = by_view
                    .entry((source.project_id.clone(), name.clone()))
                    .or_insert(enabled);
                // Use the active pane's choice if two panes showed the same view.
                if *pane == view.active_pane {
                    *setting = enabled;
                }
            }
        }

        for ((project_id, name), enabled) in by_view {
            if let Ok(view) = self
                .cloud_project_mut(&project_id)
                .and_then(|project| project.view_mut(&name))
            {
                view.group_by_trace.get_or_insert(enabled);
            }
        }
    }
}

impl SettingsStore {
    pub fn add_cloud_project(&self, project_id: &str) -> Result<(), String> {
        self.update(|settings| {
            if settings
                .cloud_projects
                .iter()
                .all(|project| project.project_id != project_id)
            {
                settings.cloud_projects.push(CloudProject {
                    project_id: project_id.to_owned(),
                    views: Vec::new(),
                    summary_fields: None,
                    viewer: None,
                });
            }
            Ok(())
        })
    }

    pub fn cloud_project(&self, project_id: &str) -> Result<CloudProject, String> {
        self.load()?
            .cloud_projects
            .into_iter()
            .find(|project| project.project_id == project_id)
            .ok_or_else(|| PROJECT_NOT_SAVED.into())
    }

    pub fn remove_cloud_project(&self, project_id: &str) -> Result<(), String> {
        self.update(|settings| {
            settings
                .cloud_projects
                .retain(|project| project.project_id != project_id);
            if let Some(panes) = settings
                .view
                .as_mut()
                .and_then(|view| view.cloud_panes.as_mut())
            {
                panes.retain(|_, selection| selection.project_id != project_id);
            }
            Ok(())
        })
    }

    pub fn save_cloud_log_view(
        &self,
        project_id: &str,
        old_name: Option<&str>,
        name: &str,
        filter: String,
    ) -> Result<CloudLogView, String> {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 80 || name.chars().any(char::is_control) {
            return Err("Enter a view name with up to 80 characters.".into());
        }
        if filter.trim().is_empty() || filter.chars().count() > 20_000 || filter.contains('\0') {
            return Err("Enter a Cloud Logging filter with up to 20,000 characters.".into());
        }

        self.update(|settings| {
            let project = settings.cloud_project_mut(project_id)?;
            if project
                .views
                .iter()
                .any(|view| view.name == name && Some(view.name.as_str()) != old_name)
            {
                return Err("A view already uses this name.".into());
            }

            if let Some(old_name) = old_name {
                let saved = project.view_mut(old_name)?;
                saved.name = name.to_owned();
                saved.filter = filter;
                let saved = saved.clone();
                if let Some(panes) = settings
                    .view
                    .as_mut()
                    .and_then(|view| view.cloud_panes.as_mut())
                {
                    for selection in panes.values_mut().filter(|selection| {
                        selection.project_id == project_id
                            && selection.view_name.as_deref() == Some(old_name)
                    }) {
                        selection.view_name = Some(saved.name.clone());
                    }
                }
                Ok(saved)
            } else {
                let view = CloudLogView {
                    name: name.to_owned(),
                    filter,
                    summary_fields: None,
                    group_by_trace: None,
                    viewer: None,
                };
                project.views.push(view.clone());
                Ok(view)
            }
        })
    }

    pub fn remove_cloud_log_view(&self, project_id: &str, name: &str) -> Result<(), String> {
        self.update(|settings| {
            settings
                .cloud_project_mut(project_id)?
                .views
                .retain(|view| view.name != name);
            if let Some(panes) = settings
                .view
                .as_mut()
                .and_then(|view| view.cloud_panes.as_mut())
            {
                for selection in panes.values_mut().filter(|selection| {
                    selection.project_id == project_id
                        && selection.view_name.as_deref() == Some(name)
                }) {
                    selection.view_name = None;
                }
            }
            Ok(())
        })
    }

    pub fn set_cloud_summary_field(
        &self,
        project_id: &str,
        view_name: Option<&str>,
        path: CloudLogFieldPath,
        enabled: bool,
    ) -> Result<Vec<CloudLogFieldPath>, String> {
        if path.is_empty() {
            return Err("Choose a field within the log entry.".into());
        }

        self.update(|settings| {
            let project = settings.cloud_project_mut(project_id)?;
            let fields = project.summary_fields_mut(view_name)?;

            let mut paths = fields.take().unwrap_or_default();
            if enabled {
                if !paths.contains(&path) {
                    paths.push(path);
                }
            } else {
                paths.retain(|saved| saved != &path);
            }
            *fields = (!paths.is_empty()).then(|| paths.clone());
            Ok(paths)
        })
    }

    pub fn toggle_cloud_trace_grouping(
        &self,
        project_id: &str,
        view_name: &str,
    ) -> Result<bool, String> {
        self.update(|settings| {
            let view = settings
                .cloud_project_mut(project_id)?
                .view_mut(view_name)?;
            let enabled = !view.group_by_trace.unwrap_or_default();
            view.group_by_trace = Some(enabled);
            Ok(enabled)
        })
    }

    pub fn set_cloud_viewer(
        &self,
        project_id: &str,
        view_name: Option<&str>,
        change: ViewerChange,
    ) -> Result<ViewerDefaults, String> {
        self.update(|settings| {
            let project = settings.cloud_project_mut(project_id)?;
            let viewer = match view_name {
                Some(name) => &mut project.view_mut(name)?.viewer,
                None => &mut project.viewer,
            }
            .get_or_insert_with(ViewerDefaults::default);
            match change {
                ViewerChange::Follow { enabled } => viewer.follow = enabled,
                ViewerChange::WrapLines { enabled } => viewer.wrap_lines = enabled,
                ViewerChange::ShowTimeline { enabled } => viewer.show_timeline = enabled,
                ViewerChange::SourceDisplay { display } => viewer.source_display = display,
                ViewerChange::Files { .. } => {
                    return Err("Cloud Logging uses a query to filter log sources.".into())
                }
            }
            Ok(*viewer)
        })
    }
}

#[cfg(test)]
mod tests;
