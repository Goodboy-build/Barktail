use super::*;
use tempfile::tempdir;

fn entry(second: u32) -> CloudProjectLog {
    parse_log(&format!(
        r#"{{"logName":"projects/sample-project/logs/app","timestamp":"2026-01-01T10:00:{second:02}Z","insertId":"{second}"}}"#
    )).unwrap()
}

#[test]
fn reopens_an_ordered_cache_without_repeating_entries_or_mixing_queries() {
    let fixture = tempdir().unwrap();
    let store = SettingsStore::new(fixture.path().to_owned());
    let project = "sample-project";
    store.add_cloud_project(project).unwrap();
    store
        .save_cloud_log_view(project, None, "Errors", "severity >= ERROR".into())
        .unwrap();
    let all = CloudLogTarget::resolve(&store, project.into(), None).unwrap();
    let errors = CloudLogTarget::resolve(&store, project.into(), Some("Errors".into())).unwrap();
    write(&store, &all, &[entry(3), entry(1)]).unwrap();
    write(&store, &all, &[entry(2), entry(3)]).unwrap();
    write(&store, &errors, &[entry(3)]).unwrap();

    let reopened = SettingsStore::new(fixture.path().to_owned());
    assert_eq!(
        load(&reopened, &all)
            .into_iter()
            .map(|log| log.key)
            .collect::<Vec<_>>(),
        [entry(1).key, entry(2).key, entry(3).key]
    );
    assert_eq!(load(&reopened, &errors).len(), 1);
    store
        .save_cloud_log_view(project, Some("Errors"), "Errors", "severity = ALERT".into())
        .unwrap();
    let changed = CloudLogTarget::resolve(&store, project.into(), Some("Errors".into())).unwrap();
    assert!(load(&store, &changed).is_empty());

    store.remove_cloud_project(project).unwrap();
    remove_project(&store, project).unwrap();
    write(&store, &all, &[entry(4)]).unwrap();
    assert!(load(&store, &all).is_empty());
}
