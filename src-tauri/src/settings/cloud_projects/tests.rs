use super::*;
use std::{fs, path::Path};
use tempfile::tempdir;

#[test]
fn saves_named_cloud_filters_alongside_existing_git_settings() {
    let fixture = tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    fs::write(
        fixture.path().join("config.json"),
        r#"{"projects":[{"name":"Git","common_dir":"/git/.git"}],"selection":{"commonDir":"/git/.git","root":"/git"}}"#,
    )
    .unwrap();
    assert!(store.workspace().unwrap().cloud_projects.is_empty());

    let filter = "-- production\nseverity >= ERROR\nlabels.env = \"production\"\n";
    store.add_cloud_project("sample-project").unwrap();
    store.add_cloud_project("other-project").unwrap();
    store
        .save_cloud_log_view("sample-project", None, "  Errors  ", filter.into())
        .unwrap();
    store
        .save_cloud_log_view("other-project", None, "Errors", "severity = ALERT".into())
        .unwrap();
    store.add_cloud_project("sample-project").unwrap();

    let reopened = SettingsStore::new(fixture.path().to_owned());
    let workspace = reopened.workspace().unwrap();
    assert_eq!(workspace.projects[0].common_dir, Path::new("/git/.git"));
    assert_eq!(workspace.selection.unwrap().root, Path::new("/git"));
    assert_eq!(workspace.cloud_projects.len(), 2);
    assert_eq!(
        workspace.cloud_projects[0].filter("Errors").unwrap(),
        filter
    );
    assert_eq!(
        workspace.cloud_projects[1].filter("Errors").unwrap(),
        "severity = ALERT"
    );

    assert!(reopened
        .save_cloud_log_view("sample-project", None, "Errors", "duplicate".into())
        .is_err());
    reopened
        .save_cloud_log_view(
            "sample-project",
            Some("Errors"),
            "Recent errors",
            "severity = ERROR".into(),
        )
        .unwrap();
    let project = reopened.cloud_project("sample-project").unwrap();
    assert!(project.filter("Errors").is_err());
    assert_eq!(project.filter("Recent errors").unwrap(), "severity = ERROR");

    reopened
        .remove_cloud_log_view("sample-project", "Recent errors")
        .unwrap();
    assert!(reopened
        .cloud_project("sample-project")
        .unwrap()
        .views
        .is_empty());
    reopened.remove_cloud_project("sample-project").unwrap();
    assert!(reopened.cloud_project("sample-project").is_err());
    assert_eq!(reopened.workspace().unwrap().cloud_projects.len(), 1);
    assert_eq!(reopened.workspace().unwrap().projects.len(), 1);
}

#[test]
fn refuses_to_save_incomplete_or_stale_log_views() {
    let fixture = tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    assert!(store
        .save_cloud_log_view("sample-project", None, "View", "true".into())
        .is_err());
    store.add_cloud_project("sample-project").unwrap();
    for (name, filter) in [
        ("", "true"),
        ("New\nline", "true"),
        ("View", " "),
        ("View", "a\0b"),
    ] {
        assert!(store
            .save_cloud_log_view("sample-project", None, name, filter.into())
            .is_err());
    }
    assert!(store
        .save_cloud_log_view("sample-project", Some("gone"), "View", "true".into())
        .is_err());
    assert!(store
        .cloud_project("sample-project")
        .unwrap()
        .views
        .is_empty());
}

#[test]
fn persists_summary_fields_per_cloud_panel_and_keeps_them_when_a_view_is_renamed() {
    use crate::cloud_logging::CloudLogPathSegment::{Index, Key};

    let fixture = tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    let project = "sample-project";
    store.add_cloud_project(project).unwrap();
    store
        .save_cloud_log_view(project, None, "Errors", "severity >= ERROR".into())
        .unwrap();
    let trace = vec![Key("trace".into())];
    let attempt = vec![Key("attempts".into()), Index(0), Key("number".into())];
    store
        .set_cloud_summary_field(project, None, trace.clone(), true)
        .unwrap();
    store
        .set_cloud_viewer(
            project,
            Some("Errors"),
            ViewerChange::WrapLines { enabled: false },
        )
        .unwrap();
    for _ in 0..2 {
        assert_eq!(
            store
                .set_cloud_summary_field(project, Some("Errors"), attempt.clone(), true)
                .unwrap(),
            std::slice::from_ref(&attempt)
        );
    }

    let reopened = SettingsStore::new(fixture.path().to_owned());
    let view = reopened
        .save_cloud_log_view(project, Some("Errors"), "Recent errors", "true".into())
        .unwrap();
    assert_eq!(view.summary_fields, Some(vec![attempt.clone()]));
    assert!(!view.viewer.unwrap().wrap_lines);
    assert!(reopened
        .set_cloud_summary_field(project, Some("Recent errors"), attempt, false)
        .unwrap()
        .is_empty());
    let saved = reopened.cloud_project(project).unwrap();
    assert_eq!(saved.summary_fields, Some(vec![trace]));
    assert!(saved.viewer.is_none());
    assert!(saved.views[0].summary_fields.is_none());
}

#[test]
fn restores_cloud_panes_and_updates_their_sources_when_views_change() {
    use crate::cloud_logging::projects::history::CloudLogRange;

    let fixture = tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    let project = "sample-project";
    store.add_cloud_project(project).unwrap();
    store
        .save_cloud_log_view(project, None, "Errors", "severity >= ERROR".into())
        .unwrap();
    let view = serde_json::from_value(serde_json::json!({
        "layout": {
            "kind": "split",
            "id": "split",
            "direction": "side-by-side",
            "percent": 50,
            "first": { "kind": "pane", "id": "first" },
            "second": { "kind": "pane", "id": "second" }
        },
        "activePane": "first",
        "panes": { "first": null, "second": null },
        "cloudPanes": {
            "first": { "projectId": project, "viewName": "Errors", "range": "week" },
            "second": { "projectId": project, "viewName": null }
        }
    }))
    .unwrap();
    store.save_workspace_view(view).unwrap();
    let reopened = SettingsStore::new(fixture.path().to_owned());
    let panes = reopened
        .workspace()
        .unwrap()
        .view
        .unwrap()
        .cloud_panes
        .unwrap();
    assert!(matches!(panes["first"].range, CloudLogRange::Week));
    assert!(matches!(panes["second"].range, CloudLogRange::Day));

    reopened
        .save_cloud_log_view(
            project,
            Some("Errors"),
            "Failures",
            "severity >= ERROR".into(),
        )
        .unwrap();
    let panes = reopened
        .workspace()
        .unwrap()
        .view
        .unwrap()
        .cloud_panes
        .unwrap();
    assert_eq!(panes["first"].view_name.as_deref(), Some("Failures"));
    assert!(panes["second"].view_name.is_none());

    reopened.remove_cloud_log_view(project, "Failures").unwrap();
    let panes = reopened
        .workspace()
        .unwrap()
        .view
        .unwrap()
        .cloud_panes
        .unwrap();
    assert!(panes["first"].view_name.is_none());
    assert!(matches!(panes["first"].range, CloudLogRange::Week));
    reopened.remove_cloud_project(project).unwrap();
    assert!(reopened
        .workspace()
        .unwrap()
        .view
        .unwrap()
        .cloud_panes
        .unwrap()
        .is_empty());
}
