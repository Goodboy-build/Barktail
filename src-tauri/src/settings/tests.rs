use super::*;
use super::{
    layout::{PaneLayout, SplitLayout},
    viewer::{LogSourceDisplay, ViewerDefaults},
};
use crate::cloud_logging::projects::history::CloudLogRange;
use std::collections::BTreeSet;
use tempfile::tempdir;

#[test]
fn remembers_the_last_resolved_account_per_alias_across_restarts() {
    let temp = tempdir().unwrap();
    let store = SettingsStore::new(temp.path().to_owned());
    let dev = Path::new("ssh://dev/src/demo/.git");
    let build = Path::new("ssh://build/src/demo/.git");
    // A project saved before SSH login metadata was persisted.
    let config = serde_json::json!({ "projects": [{"common_dir": dev, "name": "demo"}] });
    fs::write(temp.path().join(CONFIG_NAME), config.to_string()).unwrap();
    assert!(store.workspace().unwrap().projects[0].ssh_user.is_none());

    let login = |user: &str| WorktreeList {
        ssh_user: Some(user.into()),
        ..WorktreeList::default()
    };
    store.cache_ssh_listing(dev, &login("alice")).unwrap();
    store
        .add_project(build, "demo", Some("builder"), None)
        .unwrap();
    let reopened = SettingsStore::new(temp.path().to_owned());
    let projects = reopened.workspace().unwrap().projects;
    assert_eq!(projects[0].common_dir, dev);
    assert_eq!(projects[0].ssh_user.as_deref(), Some("alice"));
    assert_eq!(projects[1].common_dir, build);
    assert_eq!(projects[1].ssh_user.as_deref(), Some("builder"));

    reopened.cache_ssh_listing(dev, &login("bob")).unwrap();
    reopened.add_project(dev, "demo", None, None).unwrap();
    reopened.remove_project(build).unwrap();
    reopened.cache_ssh_listing(build, &login("late")).unwrap();
    let mut projects = store.workspace().unwrap().projects;
    assert_eq!(projects.len(), 1);
    let offline = crate::repository::restore(projects.remove(0));
    assert_eq!(offline.common_dir, dev);
    assert_eq!(offline.ssh_user.as_deref(), Some("bob"));
}

#[test]
fn restores_cached_ssh_worktrees_and_replaces_them_with_each_successful_listing() {
    let temp = tempdir().unwrap();
    let store = SettingsStore::new(temp.path().to_owned());
    let repository = Path::new("ssh://dev/src/demo/.git");
    let worktree = |root: &str, branch: &str| -> WorktreeEntry {
        serde_json::from_value(serde_json::json!({
            "root": root,
            "branch": branch,
            "detached": false,
            "bare": false,
            "locked": false,
            "missing": false,
            "prunable": false
        }))
        .unwrap()
    };
    let main = worktree("ssh://dev/src/demo", "main");
    let linked = worktree("ssh://dev/src/linked checkout", "feature/linked");
    let original = [main.clone(), linked];
    store
        .add_project(repository, "demo", Some("builder"), Some(&original))
        .unwrap();

    let restore = || {
        let reopened = SettingsStore::new(temp.path().to_owned());
        crate::repository::restore(reopened.workspace().unwrap().projects.remove(0))
    };
    let offline = restore();
    assert_eq!(offline.worktrees, original);
    // Cached rows must not become the startup pane's fallback before SSH answers.
    assert!(offline.initial_root.is_none());

    let listing = WorktreeList {
        worktrees: vec![main],
        ssh_user: None,
    };
    store.cache_ssh_listing(repository, &listing).unwrap();
    let offline = restore();
    assert_eq!(offline.worktrees, listing.worktrees);
    assert_eq!(offline.ssh_user.as_deref(), Some("builder"));

    store.remove_project(repository).unwrap();
    store.cache_ssh_listing(repository, &listing).unwrap();
    assert!(store.workspace().unwrap().projects.is_empty());
}

#[test]
fn isolates_identical_checkouts_and_absolute_log_overrides_by_device() {
    let temp = tempdir().unwrap();
    let store = SettingsStore::new(temp.path().to_owned());
    let local = Path::new("/src/app");
    let primary = remote::qualify("dev@build", local).unwrap();
    let other = remote::qualify("other", local).unwrap();
    for root in [local, &primary, &other] {
        store
            .add_project(&root.join(".git"), "app", None, None)
            .unwrap();
    }

    let repo = primary.join(".git");
    let saved = store
        .save(
            &repo,
            Some(&primary),
            SettingsChanges {
                default_directory: Some("output".into()),
                worktree_override: Some(OverrideChange {
                    directory: Some("/var/log/app".into()),
                }),
            },
        )
        .unwrap();
    let logs = PathBuf::from("ssh://dev@build/var/log/app");
    assert_eq!(saved.effective_directory.as_ref(), Some(&logs));
    store
        .update_viewer(
            primary.clone(),
            logs.clone(),
            ViewerChange::Follow { enabled: false },
        )
        .unwrap();

    let reopened = SettingsStore::new(temp.path().to_owned());
    assert_eq!(reopened.workspace().unwrap().projects.len(), 3);
    let (directory, viewer) = reopened.worktree_settings(&repo, &primary).unwrap();
    assert_eq!(directory, logs);
    assert!(!viewer.follow);
    let linked = Path::new("ssh://dev@build/src/linked");
    assert_eq!(
        reopened
            .get(&repo, Some(linked))
            .unwrap()
            .effective_directory,
        Some(linked.join("output"))
    );
    // A foreign root under the same settings key must never be sent to this host.
    reopened
        .save(
            &repo,
            Some(&other.join("linked")),
            SettingsChanges {
                default_directory: None,
                worktree_override: Some(OverrideChange {
                    directory: Some("/var/log/other".into()),
                }),
            },
        )
        .unwrap();
    let (default, overrides) = reopened.remote_directories(&repo).unwrap();
    assert_eq!(default, Path::new("output"));
    assert_eq!(overrides.len(), 1);
    assert_eq!(overrides[local], Path::new("/var/log/app"));
    reopened.remove_project(&repo).unwrap();
    assert!(reopened.remote_directories(&repo).is_err());
    for root in [local, &other] {
        let (directory, viewer) = reopened
            .worktree_settings(&root.join(".git"), root)
            .unwrap();
        assert_eq!(directory, root.join(DEFAULT_DIRECTORY));
        assert!(viewer.follow);
    }
}

#[test]
fn persists_defaults_and_overrides_and_resumes_inheriting_after_reset() {
    let temp = tempdir().unwrap();
    let config = temp.path().join("config");
    let store = SettingsStore::new(config.clone());
    let main = temp.path().join("main");
    let linked = temp.path().join("linked checkout");
    let other_repo = temp.path().join("other/.git");
    let repo = main.join(".git");
    let absolute = temp.path().join("other logs");

    assert_eq!(
        store.get(&repo, Some(&main)).unwrap().effective_directory,
        Some(main.join(DEFAULT_DIRECTORY))
    );

    store
        .save(
            &repo,
            Some(&main),
            SettingsChanges {
                default_directory: Some("var/log".into()),
                worktree_override: Some(OverrideChange {
                    directory: Some(absolute.clone()),
                }),
            },
        )
        .unwrap();
    store
        .save(
            &repo,
            Some(&linked),
            SettingsChanges {
                default_directory: None,
                worktree_override: Some(OverrideChange {
                    directory: Some("logs with spaces".into()),
                }),
            },
        )
        .unwrap();

    let reopened = SettingsStore::new(config);
    assert_eq!(
        reopened
            .get(&repo, Some(&main))
            .unwrap()
            .effective_directory,
        Some(absolute)
    );
    assert_eq!(
        reopened
            .get(&repo, Some(&linked))
            .unwrap()
            .effective_directory,
        Some(linked.join("logs with spaces"))
    );
    assert_eq!(
        reopened.get(&other_repo, None).unwrap().default_directory,
        Path::new(DEFAULT_DIRECTORY)
    );

    let saved = reopened
        .save(
            &repo,
            Some(&linked),
            SettingsChanges {
                default_directory: Some("output/logs".into()),
                worktree_override: Some(OverrideChange { directory: None }),
            },
        )
        .unwrap();
    assert_eq!(saved.effective_directory, Some(linked.join("output/logs")));
    assert!(saved.override_directory.is_none());
    assert!(reopened
        .get(&repo, Some(&main))
        .unwrap()
        .override_directory
        .is_some());
}

#[test]
fn rejects_invalid_changes_and_does_not_replace_malformed_settings() {
    let temp = tempdir().unwrap();
    let store = SettingsStore::new(temp.path().to_owned());
    let repository = temp.path().join(".git");

    for invalid in [
        temp.path().join("logs"),
        PathBuf::from("../logs"),
        PathBuf::new(),
    ] {
        assert!(store
            .save(
                &repository,
                None,
                SettingsChanges {
                    default_directory: Some(invalid),
                    worktree_override: None,
                }
            )
            .is_err());
    }
    assert!(!temp.path().join(CONFIG_NAME).exists());

    let file = temp.path().join("log-directories.json");
    fs::write(&file, "{malformed").unwrap();
    assert!(store
        .save(
            &repository,
            None,
            SettingsChanges {
                default_directory: Some("logs".into()),
                worktree_override: None,
            }
        )
        .is_err());
    assert_eq!(fs::read_to_string(file).unwrap(), "{malformed");
    assert!(!temp.path().join(CONFIG_NAME).exists());
}

#[test]
fn migrates_log_settings_and_restores_projects_and_viewer_preferences() {
    let temp = tempdir().unwrap();
    let store = SettingsStore::new(temp.path().to_owned());
    let main = temp.path().join("main");
    let repo = main.join(".git");
    let other_repo = temp.path().join("other/.git");
    let logs = main.join("server/logs");
    let legacy = serde_json::json!({
        "repositories": {
            repo.to_str().unwrap(): { "default_directory": "server/logs", "overrides": {} }
        },
        "selection": { "commonDir": repo, "root": main }
    });
    fs::write(
        temp.path().join("log-directories.json"),
        serde_json::to_vec(&legacy).unwrap(),
    )
    .unwrap();

    let workspace = store.workspace().unwrap();
    assert_eq!(workspace.projects[0].common_dir, repo);
    assert!(workspace.worktree_preferences.is_empty());
    store.add_project(&other_repo, "Other", None, None).unwrap();
    store.add_project(&repo, "Main", None, None).unwrap();
    let (directory, viewer) = store.worktree_settings(&repo, &main).unwrap();
    assert_eq!(directory, logs);
    assert!(viewer.follow);
    assert!(viewer.wrap_lines);

    store
        .update_viewer(
            main.clone(),
            logs.clone(),
            ViewerChange::Follow { enabled: false },
        )
        .unwrap();
    store
        .update_viewer(
            main.clone(),
            logs.clone(),
            ViewerChange::WrapLines { enabled: false },
        )
        .unwrap();
    store
        .update_viewer(
            main.clone(),
            logs.clone(),
            ViewerChange::SourceDisplay {
                display: LogSourceDisplay::Icon,
            },
        )
        .unwrap();
    store
        .update_viewer(
            main.clone(),
            logs.clone(),
            ViewerChange::Files {
                changed: None,
                available: BTreeSet::new(),
                selected: Some(BTreeSet::new()),
            },
        )
        .unwrap();
    store
        .update_viewer(
            main.clone(),
            logs.clone(),
            ViewerChange::Files {
                changed: None,
                available: BTreeSet::new(),
                selected: Some(BTreeSet::from([
                    "worker.log".into(),
                    "worker-errors.log".into(),
                ])),
            },
        )
        .unwrap();
    fs::write(temp.path().join("log-directories.json"), "{old").unwrap();

    let reopened = SettingsStore::new(temp.path().to_owned());
    let SavedWorkspace {
        projects,
        selection,
        ..
    } = reopened.workspace().unwrap();
    assert_eq!(projects.len(), 2);
    assert_eq!(projects[0].name, "Main");
    assert_eq!(projects[1].common_dir, other_repo);
    assert_eq!(selection.unwrap().root, main);
    let (directory, viewer) = reopened.worktree_settings(&repo, &main).unwrap();
    assert_eq!(directory, logs);
    assert!(!viewer.follow);
    assert!(!viewer.wrap_lines);
    assert_eq!(viewer.source_display, LogSourceDisplay::Icon);
    assert_eq!(
        viewer.selected_files,
        Some(BTreeSet::from([
            "worker.log".into(),
            "worker-errors.log".into()
        ]))
    );
}

#[test]
fn existing_viewer_settings_default_to_wrapping_and_text_sources() {
    let viewer: ViewerSettings =
        serde_json::from_str(r#"{"follow":false,"disabledFiles":["api.log"]}"#).unwrap();
    assert!(viewer.wrap_lines);
    assert_eq!(viewer.source_display, LogSourceDisplay::Text);
    assert!(!viewer.follow);
    assert!(viewer.disabled_files.contains("api.log"));
    assert!(viewer.selected_files.is_none());
}

#[test]
fn file_edits_merge_with_other_panes_without_overwriting_their_defaults() {
    let temp = tempdir().unwrap();
    let store = SettingsStore::new(temp.path().to_owned());
    let root = temp.path().join("project");
    let logs = root.join(DEFAULT_DIRECTORY);
    let edit = |name: &str, selected: Option<&str>| {
        store
            .update_viewer(
                root.clone(),
                logs.clone(),
                ViewerChange::Files {
                    selected: selected.map(|file| BTreeSet::from([file.to_owned()])),
                    changed: Some(BTreeSet::from([name.to_owned()])),
                    available: BTreeSet::from(["api.log".to_owned(), "worker.log".to_owned()]),
                },
            )
            .unwrap()
            .selected_files
    };

    // Both panes had all files checked when they made independent edits.
    edit("api.log", Some("worker.log"));
    assert_eq!(edit("worker.log", Some("api.log")), Some(BTreeSet::new()));
    assert_eq!(
        edit("api.log", None),
        Some(BTreeSet::from(["api.log".to_owned()]))
    );
    assert_eq!(edit("worker.log", None), None);
}

#[test]
fn oversized_merged_ssh_selection_is_not_persisted() {
    let temp = tempdir().unwrap();
    let store = SettingsStore::new(temp.path().to_owned());
    let repo = Path::new("ssh://devbox/project/.git");
    let root = Path::new("ssh://devbox/project");
    store
        .add_project(repo, "project", Some("dev"), None)
        .unwrap();
    let (logs, _) = store.worktree_settings(repo, root).unwrap();
    let save = |name: &str| {
        let files = BTreeSet::from([name.repeat(barktail_reader::protocol::MAX_REQUEST_BYTES / 2)]);
        store.update_viewer(
            root.to_owned(),
            logs.clone(),
            ViewerChange::Files {
                selected: Some(files.clone()),
                changed: Some(files),
                available: BTreeSet::new(),
            },
        )
    };
    let first = save("a").unwrap();
    assert!(save("b").is_err());
    let (_, saved) = store.worktree_settings(repo, root).unwrap();
    assert_eq!(saved.selected_files, first.selected_files);
}

#[test]
fn selecting_none_and_selecting_all_replace_legacy_file_filters() {
    let temp = tempdir().unwrap();
    let store = SettingsStore::new(temp.path().to_owned());
    let root = temp.path().join("project");
    let repo = root.join(".git");
    let logs = root.join(DEFAULT_DIRECTORY);
    let saved = serde_json::json!({
        "projects": [{"common_dir": repo, "name": "Project"}],
        "viewers": {root.to_str().unwrap(): {logs.to_str().unwrap(): {"disabledFiles": ["api.log"]}}}
    });
    fs::write(temp.path().join(CONFIG_NAME), saved.to_string()).unwrap();

    for selected in [Some(BTreeSet::new()), None] {
        let change = serde_json::from_value(serde_json::json!({
            "kind": "files", "selected": selected
        }))
        .unwrap();
        store
            .update_viewer(root.clone(), logs.clone(), change)
            .unwrap();
        let (_, viewer) = store.worktree_settings(&repo, &root).unwrap();
        assert_eq!(viewer.selected_files, selected);
        assert!(viewer.disabled_files.is_empty());
    }
}

#[test]
fn viewer_defaults_persist_before_adding_a_project_and_apply_to_new_directories() {
    let temp = tempdir().unwrap();
    let store = SettingsStore::new(temp.path().to_owned());
    assert_eq!(
        serde_json::to_value(store.viewer_defaults().unwrap()).unwrap(),
        serde_json::json!({
            "follow": true, "wrapLines": true, "showTimeline": false, "sourceDisplay": "text",
            "cloudRange": "day"
        })
    );

    let defaults = TerminalDefaults {
        viewer: ViewerDefaults {
            follow: false,
            wrap_lines: false,
            show_timeline: true,
            source_display: LogSourceDisplay::Hidden,
        },
        cloud_range: CloudLogRange::Week,
    };
    store.save_viewer_defaults(defaults).unwrap();
    let reopened = SettingsStore::new(temp.path().to_owned());
    assert_eq!(reopened.viewer_defaults().unwrap(), defaults);
    assert_eq!(reopened.workspace().unwrap().viewer_defaults, defaults);

    let root = temp.path().join("project");
    let repo = root.join(".git");
    reopened.add_project(&repo, "Project", None, None).unwrap();
    let (logs, viewer) = reopened.worktree_settings(&repo, &root).unwrap();
    assert!(!viewer.follow);
    assert!(!viewer.wrap_lines);
    assert!(viewer.show_timeline);
    assert_eq!(viewer.source_display, LogSourceDisplay::Hidden);
    assert!(viewer.disabled_files.is_empty());

    reopened
        .update_viewer(
            root.clone(),
            logs.clone(),
            ViewerChange::Files {
                changed: None,
                available: BTreeSet::new(),
                selected: Some(BTreeSet::from(["worker.log".into()])),
            },
        )
        .unwrap();
    reopened
        .update_viewer(
            root.clone(),
            logs.clone(),
            ViewerChange::Follow { enabled: false },
        )
        .unwrap();
    reopened
        .update_viewer(
            root.clone(),
            logs,
            ViewerChange::ShowTimeline { enabled: true },
        )
        .unwrap();
    reopened
        .save_viewer_defaults(TerminalDefaults::default())
        .unwrap();

    let (_, viewer) = store.worktree_settings(&repo, &root).unwrap();
    assert!(!viewer.follow);
    assert!(viewer.wrap_lines);
    assert!(viewer.show_timeline);
    assert_eq!(viewer.source_display, LogSourceDisplay::Text);
    assert_eq!(
        viewer.selected_files,
        Some(BTreeSet::from(["worker.log".into()]))
    );
    let (_, other) = store
        .worktree_settings(&repo, &temp.path().join("linked"))
        .unwrap();
    assert!(other.follow);
    assert!(!other.show_timeline);
    assert!(other.selected_files.is_none());
    assert!(other.disabled_files.is_empty());
}

#[test]
fn changing_defaults_keeps_existing_directory_preferences_and_pane_snapshots() {
    let temp = tempdir().unwrap();
    let store = SettingsStore::new(temp.path().to_owned());
    let root = temp.path().join("project");
    let repo = root.join(".git");
    let logs = root.join(DEFAULT_DIRECTORY);
    let saved = serde_json::json!({
        "projects": [{"common_dir": repo, "name": "Project"}],
        "viewers": {root.to_str().unwrap(): {logs.to_str().unwrap(): {
            "follow": true, "wrapLines": false, "sourceDisplay": "icon", "disabledFiles": ["api.log"]
        }}},
        "view": {
            "layout": {"kind": "pane", "id": "first"},
            "activePane": "first",
            "summaryFields": {"first": [["jsonPayload", "request.id"], ["items", 0, "status"]]},
            "panes": {"first": {
                "commonDir": repo, "root": root, "logDirectory": logs,
                "viewer": {"follow": true, "wrapLines": true, "sourceDisplay": "text"}
            }}
        }
    });
    fs::write(temp.path().join(CONFIG_NAME), saved.to_string()).unwrap();
    store
        .save_viewer_defaults(TerminalDefaults {
            viewer: ViewerDefaults {
                follow: false,
                wrap_lines: true,
                show_timeline: true,
                source_display: LogSourceDisplay::Hidden,
            },
            cloud_range: CloudLogRange::default(),
        })
        .unwrap();

    let (_, viewer) = store.worktree_settings(&repo, &root).unwrap();
    assert!(viewer.follow);
    assert!(!viewer.wrap_lines);
    assert!(viewer.show_timeline);
    assert_eq!(viewer.source_display, LogSourceDisplay::Icon);
    assert!(viewer.disabled_files.contains("api.log"));
    let view = store.workspace().unwrap().view.unwrap();
    let pane = view.panes["first"]
        .as_ref()
        .unwrap()
        .viewer
        .as_ref()
        .unwrap();
    assert!(pane.follow);
    assert!(pane.wrap_lines);
    assert!(!pane.show_timeline);
    assert_eq!(pane.source_display, LogSourceDisplay::Text);

    store.save_workspace_view(view).unwrap();
    let restored = SettingsStore::new(temp.path().to_owned())
        .workspace()
        .unwrap()
        .view
        .unwrap();
    assert_eq!(
        serde_json::to_value(restored).unwrap()["summaryFields"],
        saved["view"]["summaryFields"]
    );
}

#[test]
fn removes_saved_projects_and_only_clears_their_own_selection() {
    let temp = tempdir().unwrap();
    let config = temp.path().join("config");
    let store = SettingsStore::new(config.clone());
    let root = temp.path().join("project");
    let common_dir = root.join(".git");
    let other = temp.path().join("other/.git");
    fs::create_dir_all(&common_dir).unwrap();
    let log = root.join("api.log");
    fs::write(&log, "keep this log\n").unwrap();

    store
        .add_project(&common_dir, "Project", None, None)
        .unwrap();
    store.add_project(&other, "Other", None, None).unwrap();
    store
        .save(
            &common_dir,
            None,
            SettingsChanges {
                default_directory: Some("logs".into()),
                worktree_override: None,
            },
        )
        .unwrap();
    let file = config.join(CONFIG_NAME);
    let mut settings: serde_json::Value =
        serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    settings["view"] = serde_json::json!({
        "layout": "stacked",
        "leadingPane": "second",
        "activePane": "first",
        "splitPercent": 67,
        "first": { "commonDir": common_dir, "root": root, "logDirectory": root.join("logs"), "viewer": { "follow": false } },
        "second": { "commonDir": other, "root": other.parent().unwrap() },
    });
    fs::write(file, serde_json::to_vec(&settings).unwrap()).unwrap();

    let mut restored = SettingsStore::new(config.clone())
        .workspace()
        .unwrap()
        .view
        .unwrap();
    assert_eq!(restored.active_pane, "first");
    assert!(
        !restored.panes["first"]
            .as_ref()
            .unwrap()
            .viewer
            .as_ref()
            .unwrap()
            .follow
    );
    assert!(matches!(
        &restored.layout,
        PaneLayout::Split { direction: SplitLayout::Stacked, percent: 67, first, .. }
            if matches!(first.as_ref(), PaneLayout::Pane { id } if id == "second")
    ));

    let third = PaneLayout::Pane { id: "third".into() };
    restored.layout = PaneLayout::Split {
        id: "new-split".into(),
        direction: SplitLayout::SideBySide,
        percent: 99,
        first: Box::new(restored.layout),
        second: Box::new(third),
    };
    restored.panes.insert(
        "third".into(),
        Some(Selection {
            common_dir: common_dir.clone(),
            root: root.clone(),
            log_directory: None,
            viewer: None,
        }),
    );
    store.save_workspace_view(restored).unwrap();

    store.remove_project(&other).unwrap();
    let view = store.workspace().unwrap().view.unwrap();
    assert_eq!(view.panes["first"].as_ref().unwrap().root, root);
    assert!(view.panes["second"].is_none());
    assert_eq!(view.panes["third"].as_ref().unwrap().root, root);
    assert!(matches!(view.layout, PaneLayout::Split { percent: 75, .. }));
    store.remove_project(&common_dir).unwrap();
    let reopened = SettingsStore::new(config);
    let SavedWorkspace { projects, view, .. } = reopened.workspace().unwrap();
    assert!(projects.is_empty());
    assert!(view.unwrap().panes.values().all(Option::is_none));
    assert!(reopened.worktree_settings(&common_dir, &root).is_err());
    assert!(common_dir.is_dir());
    assert_eq!(fs::read_to_string(&log).unwrap(), "keep this log\n");

    reopened
        .add_project(&common_dir, "Project", None, None)
        .unwrap();
    let (directory, _) = reopened.worktree_settings(&common_dir, &root).unwrap();
    assert_eq!(directory, root.join("logs"));
}

#[test]
fn saves_names_and_pins_independently_for_each_worktree() {
    let temp = tempdir().unwrap();
    let store = SettingsStore::new(temp.path().to_owned());
    let root = temp.path().join("project");
    let linked = temp.path().join("linked");
    let common_dir = root.join(".git");
    store
        .add_project(&common_dir, "Project", None, None)
        .unwrap();

    store
        .save_worktree_preferences(
            &common_dir,
            &linked,
            WorktreePreferenceChange::Rename {
                name: Some("  API logs  ".into()),
            },
        )
        .unwrap();
    let saved = store
        .save_worktree_preferences(
            &common_dir,
            &linked,
            WorktreePreferenceChange::Pin { pinned: true },
        )
        .unwrap();
    assert_eq!(saved.name.as_deref(), Some("API logs"));
    assert!(saved.pinned);

    let reopened = SettingsStore::new(temp.path().to_owned());
    let workspace = reopened.workspace().unwrap();
    let worktrees = &workspace.worktree_preferences[&common_dir];
    assert!(!worktrees.contains_key(&root));
    assert!(worktrees[&linked].pinned);
    assert_eq!(worktrees[&linked].name.as_deref(), Some("API logs"));

    let saved = reopened
        .save_worktree_preferences(
            &common_dir,
            &linked,
            WorktreePreferenceChange::Rename { name: None },
        )
        .unwrap();
    assert!(saved.name.is_none());
    assert!(saved.pinned);
    reopened
        .save_worktree_preferences(
            &common_dir,
            &linked,
            WorktreePreferenceChange::Pin { pinned: false },
        )
        .unwrap();
    assert!(reopened
        .workspace()
        .unwrap()
        .worktree_preferences
        .is_empty());
}

#[test]
fn migrates_the_previous_config_only_when_the_new_file_is_missing() {
    let temp = tempdir().unwrap();
    let previous = temp.path().join("Application Support");
    let directory = temp.path().join(".barktail");
    fs::create_dir(&previous).unwrap();
    let source = previous.join(CONFIG_NAME);
    let target = directory.join(CONFIG_NAME);
    let original = br#"{ "projects": [{"common_dir": "/project/.git", "name": "Project"}] }"#;
    fs::write(&source, original).unwrap();

    let store = SettingsStore::new(directory).with_previous_directory(previous.clone());
    assert_eq!(store.workspace().unwrap().projects[0].name, "Project");
    assert_eq!(fs::read(&target).unwrap(), original);
    assert_eq!(fs::read(&source).unwrap(), original);

    fs::write(source, "{}").unwrap();
    store.migrate(&previous).unwrap();
    assert_eq!(store.workspace().unwrap().projects[0].name, "Project");
    assert_eq!(fs::read(target).unwrap(), original);
}

#[test]
fn imports_log_directory_settings_from_the_previous_location() {
    let temp = tempdir().unwrap();
    let previous = temp.path().join("old");
    let directory = temp.path().join(".barktail");
    fs::create_dir(&previous).unwrap();
    fs::write(
        previous.join("log-directories.json"),
        r#"{"repositories":{"/project/.git":{"default_directory":"var/log","overrides":{}}}}"#,
    )
    .unwrap();

    let store = SettingsStore::new(directory.clone()).with_previous_directory(previous);
    let root = Path::new("/project");
    let project = store.workspace().unwrap().projects.remove(0);
    assert_eq!(project.name, "project");
    let (log_directory, _) = store.worktree_settings(&project.common_dir, root).unwrap();
    assert_eq!(log_directory, root.join("var/log"));
    assert!(directory.join(CONFIG_NAME).is_file());
}
