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
        .save_cloud_log_view(
            "sample-project",
            None,
            "  Errors  ",
            filter.into(),
            Default::default(),
        )
        .unwrap();
    store
        .save_cloud_log_view(
            "other-project",
            None,
            "Errors",
            "severity = ALERT".into(),
            Default::default(),
        )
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
        .save_cloud_log_view(
            "sample-project",
            None,
            "Errors",
            "duplicate".into(),
            Default::default()
        )
        .is_err());
    reopened
        .save_cloud_log_view(
            "sample-project",
            Some("Errors"),
            "Recent errors",
            "severity = ERROR".into(),
            Default::default(),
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
        .save_cloud_log_view(
            "sample-project",
            None,
            "View",
            "true".into(),
            Default::default()
        )
        .is_err());
    store.add_cloud_project("sample-project").unwrap();
    for (name, filter) in [
        ("", "true"),
        ("New\nline", "true"),
        ("View", " "),
        ("View", "a\0b"),
    ] {
        assert!(store
            .save_cloud_log_view(
                "sample-project",
                None,
                name,
                filter.into(),
                Default::default()
            )
            .is_err());
    }
    assert!(store
        .save_cloud_log_view(
            "sample-project",
            Some("gone"),
            "View",
            "true".into(),
            Default::default()
        )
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
    store.add_cloud_project(project).unwrap();
    store
        .save_cloud_log_view(
            project,
            None,
            "Errors",
            "severity >= ERROR".into(),
            Default::default(),
        )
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
        .save_cloud_log_view(
            project,
            Some("Errors"),
            "Recent errors",
            "true".into(),
            Default::default(),
        )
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
fn migrates_legacy_cloud_summary_fields_without_overwriting_saved_view_fields() {
    use crate::cloud_logging::CloudLogPathSegment::Key;

    let fixture = tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    let project_id = "sample-project";
    let request = vec![Key("request".into()), Key("id".into())];
    let service = vec![Key("service".into())];
    let local = vec![Key("message".into())];
    let config = serde_json::json!({
        "cloud_projects": [{"projectId": project_id, "views": [
            {"name": "Errors", "filter": "severity >= ERROR"},
            {"name": "Alerts", "filter": "severity = ALERT", "summaryFields": [service]}
        ]}],
        "view": {
            "layout": {"kind": "split", "id": "split", "direction": "side-by-side", "percent": 50,
                "first": {"kind": "pane", "id": "errors"},
                "second": {"kind": "split", "id": "stack", "direction": "stacked", "percent": 50,
                    "first": {"kind": "pane", "id": "alerts"}, "second": {"kind": "pane", "id": "local"}}},
            "activePane": "errors",
            "panes": {"errors": null, "alerts": null, "local": null},
            "cloudPanes": {
                "errors": {"projectId": project_id, "viewName": "Errors"},
                "alerts": {"projectId": project_id, "viewName": "Alerts"}
            },
            "summaryFields": {"errors": [request], "alerts": [["legacy"]], "local": [local]}
        }
    });
    fs::write(fixture.path().join("config.json"), config.to_string()).unwrap();

    let saved = store.workspace().unwrap();
    let project = &saved.cloud_projects[0];
    assert!(project.summary_fields.is_none());
    assert_eq!(project.views[0].summary_fields, Some(vec![request.clone()]));
    assert_eq!(project.views[1].summary_fields, Some(vec![service]));
    let fields = saved.view.unwrap().summary_fields.unwrap();
    assert_eq!(fields, BTreeMap::from([("local".into(), vec![local])]));

    assert!(store
        .set_cloud_summary_field(project_id, Some("Errors"), request.clone(), false)
        .unwrap()
        .is_empty());
    let mut view = store.workspace().unwrap().view.unwrap();
    // Worktree fields remain with their pane when it opens a Cloud view later.
    view.summary_fields
        .as_mut()
        .unwrap()
        .insert("errors".into(), vec![request.clone()]);
    store.save_workspace_view(view).unwrap();

    let reopened = SettingsStore::new(fixture.path().to_owned())
        .workspace()
        .unwrap();
    assert!(reopened.cloud_projects[0].views[0].summary_fields.is_none());
    assert_eq!(
        reopened.view.unwrap().summary_fields.unwrap()["errors"],
        vec![request]
    );
}

#[test]
fn migrates_pane_preferences_to_their_cloud_source() {
    let fixture = tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    let project = "sample-project";
    let config = serde_json::json!({
        "cloud_projects": [{"projectId": project, "views": [
            {"name": "Security", "filter": "severity >= WARNING"},
            {"name": "Alerts", "filter": "severity = ALERT", "groupByTrace": false,
                "showTimeline": false, "range": "week", "viewer": {"follow": true}}
        ]}],
        "view": {
            "layout": {"kind": "split", "id": "split", "direction": "side-by-side", "percent": 50,
                "first": {"kind": "pane", "id": "first"},
                "second": {"kind": "split", "id": "stack", "direction": "stacked", "percent": 50,
                    "first": {"kind": "pane", "id": "second"}, "second": {"kind": "pane", "id": "alerts"}}},
            "activePane": "second",
            "panes": {"first": null, "second": null, "alerts": null},
            "cloudPanes": {
                "first": {"projectId": project, "viewName": "Security", "groupByTrace": false,
                    "range": "day", "viewer": {"showTimeline": false, "wrapLines": true}},
                "second": {"projectId": project, "viewName": "Security", "groupByTrace": true,
                    "range": "fortnight", "viewer": {"showTimeline": true, "wrapLines": false}},
                "alerts": {"projectId": project, "viewName": "Alerts", "groupByTrace": true,
                    "range": "month", "viewer": {"showTimeline": true, "follow": false}}
            }
        }
    });
    let path = fixture.path().join("config.json");
    fs::write(&path, config.to_string()).unwrap();

    let open = store.workspace().unwrap();
    assert_eq!(open.cloud_projects[0].views[0].group_by_trace, Some(true));
    assert_eq!(open.cloud_projects[0].views[1].group_by_trace, Some(false));
    let security = open.cloud_projects[0].views[0].preferences;
    let alerts = open.cloud_projects[0].views[1].preferences;
    assert_eq!(security.show_timeline, Some(true));
    assert_eq!(security.range, Some(CloudLogRange::Fortnight));
    assert_eq!(security.viewer.unwrap().wrap_lines, Some(false));
    assert_eq!(alerts.show_timeline, Some(false));
    assert_eq!(alerts.range, Some(CloudLogRange::Week));
    assert_eq!(alerts.viewer.unwrap().follow, Some(true));
    store.save_workspace_view(open.view.unwrap()).unwrap();

    let saved: serde_json::Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    assert_eq!(saved["cloud_projects"][0]["views"][0]["groupByTrace"], true);
    assert_eq!(saved["cloud_projects"][0]["views"][0]["showTimeline"], true);
    assert_eq!(saved["cloud_projects"][0]["views"][0]["range"], "fortnight");
    assert!(saved["view"]["cloudPanes"]["second"]
        .get("groupByTrace")
        .is_none());
}

#[test]
fn persists_cloud_toolbar_and_view_options_on_the_log_source() {
    let fixture = tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    let project = "sample-project";
    store.add_cloud_project(project).unwrap();
    store
        .save_cloud_log_view(
            project,
            None,
            "Security",
            "severity >= WARNING".into(),
            CloudLogViewOptions {
                range: Some(CloudLogRange::Week),
                show_timeline: Some(true),
                group_by_trace: Some(true),
            },
        )
        .unwrap();
    store
        .save_cloud_log_view(
            project,
            None,
            "Alerts",
            "severity = ALERT".into(),
            Default::default(),
        )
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
    let preferences = store
        .set_cloud_viewer(
            project,
            Some("Security"),
            ViewerChange::Follow { enabled: false },
        )
        .unwrap();
    assert_eq!(preferences.range, Some(CloudLogRange::Week));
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
            CloudLogViewOptions {
                range: Some(CloudLogRange::Fortnight),
                group_by_trace: Some(false),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(renamed.preferences.show_timeline, Some(false));
    assert_eq!(renamed.group_by_trace, Some(false));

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
fn migrates_the_active_panes_inherited_timeline_before_a_siblings_snapshot() {
    for (saved, default, expected) in [(Some(false), true, false), (None, true, true)] {
        let fixture = tempdir().unwrap();
        let store = SettingsStore::new(fixture.path().to_owned());
        let project = "sample-project";
        let config = serde_json::json!({
            "viewer_defaults": { "showTimeline": default },
            "cloud_projects": [{"projectId": project, "views": [{
                "name": "Security",
                "filter": "severity >= WARNING",
                "viewer": saved.map(|enabled| serde_json::json!({ "showTimeline": enabled }))
            }]}],
            "view": {
                "layout": {"kind": "split", "id": "split", "direction": "side-by-side", "percent": 50,
                    "first": {"kind": "pane", "id": "first"}, "second": {"kind": "pane", "id": "second"}},
                "activePane": "first",
                "panes": {"first": null, "second": null},
                "cloudPanes": {
                    "first": {"projectId": project, "viewName": "Security"},
                    "second": {"projectId": project, "viewName": "Security", "viewer": {"showTimeline": !expected}}
                }
            }
        });
        fs::write(fixture.path().join("config.json"), config.to_string()).unwrap();

        assert_eq!(
            store.cloud_project(project).unwrap().views[0]
                .preferences
                .show_timeline,
            Some(expected)
        );
    }
}

#[test]
fn restores_cloud_panes_and_updates_their_sources_when_views_change() {
    let fixture = tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    let project = "sample-project";
    store.add_cloud_project(project).unwrap();
    store
        .save_cloud_log_view(
            project,
            None,
            "Errors",
            "severity >= ERROR".into(),
            Default::default(),
        )
        .unwrap();
    store
        .save_cloud_log_view(
            project,
            None,
            "Alerts",
            "severity = ALERT".into(),
            Default::default(),
        )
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
            Default::default(),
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
