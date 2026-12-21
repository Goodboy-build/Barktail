use super::{SettingsFile, SettingsStore, ViewerChange, ViewerDefaults};
use crate::cloud_logging::CloudLogFieldPath;
use serde::{Deserialize, Serialize};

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
            let fields = match view_name {
                Some(name) => &mut project.view_mut(name)?.summary_fields,
                None => &mut project.summary_fields,
            };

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
