use super::{viewer::LogSourceDisplay, SettingsFile, SettingsStore, ViewerChange};
use crate::cloud_logging::{projects::history::CloudLogRange, CloudLogFieldPath};
use serde::{Deserialize, Serialize};

const PROJECT_NOT_SAVED: &str = "Add this Google Cloud project before opening its logs.";
const VIEW_NOT_SAVED: &str = "This log view is no longer saved.";

#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(optional_fields))]
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CloudProject {
    pub project_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    views: Vec<CloudLogView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    summary_fields: Option<Vec<CloudLogFieldPath>>,
    #[serde(flatten)]
    preferences: CloudSourcePreferences,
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
    #[serde(flatten)]
    preferences: CloudSourcePreferences,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(optional_fields))]
#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CloudSourcePreferences {
    #[serde(skip_serializing_if = "Option::is_none")]
    range: Option<CloudLogRange>,
    #[serde(skip_serializing_if = "Option::is_none")]
    viewer: Option<CloudViewerPreferences>,
    #[serde(skip_serializing_if = "Option::is_none")]
    show_timeline: Option<bool>,
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(optional_fields))]
#[derive(Clone, Copy, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CloudViewerPreferences {
    #[serde(skip_serializing_if = "Option::is_none")]
    follow: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    wrap_lines: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_display: Option<LogSourceDisplay>,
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

    fn preferences_mut(
        &mut self,
        view_name: Option<&str>,
    ) -> Result<&mut CloudSourcePreferences, String> {
        Ok(match view_name {
            Some(name) => &mut self.view_mut(name)?.preferences,
            None => &mut self.preferences,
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
}

impl SettingsStore {
    pub fn add_cloud_project(
        &self,
        project_id: &str,
        account: Option<String>,
    ) -> Result<CloudProject, String> {
        self.update(|settings| {
            if let Some(project) = settings
                .cloud_projects
                .iter()
                .find(|project| project.project_id == project_id)
            {
                if project.account != account {
                    return Err("This project is already saved. Choose Edit Cloud account from its sidebar menu to change the account.".into());
                }
                return Ok(project.clone());
            }

            let project = CloudProject {
                project_id: project_id.to_owned(),
                account,
                views: Vec::new(),
                summary_fields: None,
                preferences: CloudSourcePreferences::default(),
            };
            settings.cloud_projects.push(project.clone());
            Ok(project)
        })
    }

    pub fn set_cloud_project_account(
        &self,
        project_id: &str,
        account: Option<String>,
    ) -> Result<Option<String>, String> {
        self.update(|settings| {
            let project = settings.cloud_project_mut(project_id)?;
            project.account = account;
            Ok(project.account.clone())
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
                    preferences: CloudSourcePreferences::default(),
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
                    selection.range = None;
                    selection.viewer = None;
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
    ) -> Result<CloudSourcePreferences, String> {
        self.update(|settings| {
            let project = settings.cloud_project_mut(project_id)?;
            let preferences = project.preferences_mut(view_name)?;
            match change {
                ViewerChange::Follow { enabled } => {
                    preferences.viewer.get_or_insert_default().follow = Some(enabled)
                }
                ViewerChange::WrapLines { enabled } => {
                    preferences.viewer.get_or_insert_default().wrap_lines = Some(enabled)
                }
                ViewerChange::ShowTimeline { enabled } => preferences.show_timeline = Some(enabled),
                ViewerChange::SourceDisplay { display } => {
                    preferences.viewer.get_or_insert_default().source_display = Some(display)
                }
                ViewerChange::Range { range } => preferences.range = Some(range),
                ViewerChange::Files { .. } => {
                    return Err("Cloud Logging uses a query to filter log sources.".into())
                }
            }
            Ok(*preferences)
        })
    }
}

#[cfg(test)]
mod tests;
