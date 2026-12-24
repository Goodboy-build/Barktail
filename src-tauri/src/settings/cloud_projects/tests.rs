use super::*;
use std::path::Path;
use tempfile::tempdir;

#[test]
fn saves_named_cloud_filters_alongside_existing_git_settings() {
    let fixture = tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    store
        .add_project(Path::new("/git/.git"), "Git", None, None)
        .unwrap();
    let view = serde_json::from_value(serde_json::json!({
        "layout": { "kind": "pane", "id": "first" },
        "activePane": "first",
        "panes": { "first": { "commonDir": "/git/.git", "root": "/git" } }
    }))
    .unwrap();
    store.save_workspace_view(view).unwrap();
    assert!(store.workspace().unwrap().cloud_projects.is_empty());

    let filter = "-- production\nseverity >= ERROR\nlabels.env = \"production\"\n";
    store.add_cloud_project("sample-project", None).unwrap();
    store.add_cloud_project("other-project", None).unwrap();
    store
        .save_cloud_log_view("sample-project", None, "  Errors  ", filter.into())
        .unwrap();
    store
        .save_cloud_log_view("other-project", None, "Errors", "severity = ALERT".into())
        .unwrap();
    store.add_cloud_project("sample-project", None).unwrap();

    let reopened = SettingsStore::new(fixture.path().to_owned());
    let workspace = reopened.workspace().unwrap();
    assert_eq!(workspace.projects[0].common_dir, Path::new("/git/.git"));
    let view = workspace.view.unwrap();
    assert_eq!(
        view.panes["first"].as_ref().unwrap().root,
        Path::new("/git")
    );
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
        .save_cloud_log_view("sample-project", None, "Errors", "duplicate".into(),)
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
fn restores_a_legacy_project_then_saves_its_account_without_changing_view_settings() {
    let fixture = tempdir().unwrap();
    std::fs::write(
        fixture.path().join("config.json"),
        r#"{
          "cloud_projects": [{
            "projectId": "sample-project",
            "range": "month",
            "views": [{
              "name": "Errors",
              "filter": "severity >= ERROR",
              "showTimeline": true,
              "groupByTrace": true
            }]
          }]
        }"#,
    )
    .unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    let project = "sample-project";
    assert!(store.cloud_project(project).unwrap().account.is_none());

    store
        .set_cloud_project_account(project, Some("fixture@example.com".into()))
        .unwrap();
    let reopened = SettingsStore::new(fixture.path().to_owned());
    let saved = reopened.cloud_project(project).unwrap();
    assert_eq!(saved.account.as_deref(), Some("fixture@example.com"));
    assert_eq!(saved.preferences.range, Some(CloudLogRange::Month));
    assert_eq!(saved.filter("Errors").unwrap(), "severity >= ERROR");
    assert_eq!(saved.views[0].preferences.show_timeline, Some(true));
    assert_eq!(saved.views[0].group_by_trace, Some(true));
}

#[test]
fn refuses_to_save_incomplete_or_stale_log_views() {
    let fixture = tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    assert!(store
        .save_cloud_log_view("sample-project", None, "View", "true".into(),)
        .is_err());
    store.add_cloud_project("sample-project", None).unwrap();
    for (name, filter) in [
        ("", "true"),
        ("New\nline", "true"),
        ("View", " "),
        ("View", "a\0b"),
    ] {
        assert!(store
            .save_cloud_log_view("sample-project", None, name, filter.into(),)
            .is_err());
    }
    assert!(store
        .save_cloud_log_view("sample-project", Some("gone"), "View", "true".into(),)
        .is_err());
    assert!(store
        .cloud_project("sample-project")
        .unwrap()
        .views
        .is_empty());
}

#[test]
fn persists_summary_fields_per_cloud_view_and_keeps_them_when_a_view_is_renamed() {
    use crate::cloud_logging::CloudLogPathSegment::{Index, Key};

    let fixture = tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    let project = "sample-project";
    store.add_cloud_project(project, None).unwrap();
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
    assert_eq!(view.preferences.viewer.unwrap().wrap_lines, Some(false));
    assert!(reopened
        .set_cloud_summary_field(project, Some("Recent errors"), attempt, false)
        .unwrap()
        .is_empty());
    let saved = reopened.cloud_project(project).unwrap();
    assert_eq!(saved.summary_fields, Some(vec![trace]));
    assert!(saved.preferences.viewer.is_none());
    assert!(saved.views[0].summary_fields.is_none());
}

#[test]
fn editing_a_view_preserves_its_saved_toolbar_preferences() {
    let fixture = tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    let project = "sample-project";
    store.add_cloud_project(project, None).unwrap();
    store
        .save_cloud_log_view(project, None, "Security", "severity >= WARNING".into())
        .unwrap();
    store
        .save_cloud_log_view(project, None, "Alerts", "severity = ALERT".into())
        .unwrap();
    store
        .set_cloud_viewer(project, None, ViewerChange::ShowTimeline { enabled: true })
        .unwrap();
    store
        .set_cloud_viewer(
            project,
            None,
            ViewerChange::Range {
                range: CloudLogRange::Month,
            },
        )
        .unwrap();
    store
        .set_cloud_viewer(
            project,
            Some("Security"),
            ViewerChange::Range {
                range: CloudLogRange::Fortnight,
            },
        )
        .unwrap();
    assert!(store
        .toggle_cloud_trace_grouping(project, "Security")
        .unwrap());
    let preferences = store
        .set_cloud_viewer(
            project,
            Some("Security"),
            ViewerChange::Follow { enabled: false },
        )
        .unwrap();
    assert_eq!(preferences.range, Some(CloudLogRange::Fortnight));
    assert!(preferences.viewer.unwrap().wrap_lines.is_none());
    store
        .set_cloud_viewer(
            project,
            Some("Security"),
            ViewerChange::ShowTimeline { enabled: false },
        )
        .unwrap();
    let renamed = store
        .save_cloud_log_view(
            project,
            Some("Security"),
            "Warnings",
            "severity = WARNING".into(),
        )
        .unwrap();
    assert_eq!(renamed.preferences.show_timeline, Some(false));
    assert_eq!(renamed.group_by_trace, Some(true));

    let reopened = SettingsStore::new(fixture.path().to_owned());
    let saved = reopened.cloud_project(project).unwrap();
    assert_eq!(saved.preferences.show_timeline, Some(true));
    assert_eq!(saved.preferences.range, Some(CloudLogRange::Month));
    assert!(saved.preferences.viewer.is_none());
    assert_eq!(saved.views[0].name, "Warnings");
    assert_eq!(saved.views[0].preferences.show_timeline, Some(false));
    assert_eq!(
        saved.views[0].preferences.range,
        Some(CloudLogRange::Fortnight)
    );
    assert_eq!(
        saved.views[0].preferences.viewer.unwrap().follow,
        Some(false)
    );
    assert_eq!(saved.views[1].preferences.show_timeline, None);
    assert_eq!(saved.views[1].preferences.range, None);
}

#[test]
fn restores_cloud_panes_and_updates_their_sources_when_views_change() {
    let fixture = tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    let project = "sample-project";
    store.add_cloud_project(project, None).unwrap();
    store
        .save_cloud_log_view(project, None, "Errors", "severity >= ERROR".into())
        .unwrap();
    store
        .save_cloud_log_view(project, None, "Alerts", "severity = ALERT".into())
        .unwrap();
    assert!(store
        .toggle_cloud_trace_grouping(project, "Errors")
        .unwrap());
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
    let workspace = reopened.workspace().unwrap();
    assert_eq!(
        workspace.cloud_projects[0].views[0].group_by_trace,
        Some(true)
    );
    assert_eq!(workspace.cloud_projects[0].views[1].group_by_trace, None);
    let panes = workspace.view.unwrap().cloud_panes.unwrap();
    assert_eq!(panes["first"].range, Some(CloudLogRange::Week));
    assert_eq!(panes["second"].range, None);

    let renamed = reopened
        .save_cloud_log_view(
            project,
            Some("Errors"),
            "Failures",
            "severity >= ERROR".into(),
        )
        .unwrap();
    assert_eq!(renamed.group_by_trace, Some(true));
    let panes = reopened
        .workspace()
        .unwrap()
        .view
        .unwrap()
        .cloud_panes
        .unwrap();
    assert_eq!(panes["first"].view_name.as_deref(), Some("Failures"));
    assert!(panes["second"].view_name.is_none());

    assert!(!reopened
        .toggle_cloud_trace_grouping(project, "Failures")
        .unwrap());
    assert_eq!(
        store.cloud_project(project).unwrap().views[0].group_by_trace,
        Some(false)
    );

    reopened.remove_cloud_log_view(project, "Failures").unwrap();
    let panes = reopened
        .workspace()
        .unwrap()
        .view
        .unwrap()
        .cloud_panes
        .unwrap();
    assert!(panes["first"].view_name.is_none());
    assert_eq!(panes["first"].range, None);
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
