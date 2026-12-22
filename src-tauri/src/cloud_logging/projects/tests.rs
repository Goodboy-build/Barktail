use super::*;
use tempfile::tempdir;

const PROJECT: &str = "sample-project";
const ENTRY: &str = r#"{
  "logName": "projects/sample-project/logs/stdout",
  "severity": "ERROR",
  "jsonPayload": {"message": "Request failed", "number": 18446744073709551616}
}"#;

fn fake_gcloud(folder: &Path, script: &str) -> PathBuf {
    let path = folder.join("gcloud");
    fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
    path
}

fn read_fixture(cli: &Path, project_id: &str) -> Result<Vec<CloudProjectLog>, CloudProjectError> {
    parse_logs(
        &read_output(
            logging_command(
                cli,
                project_id,
                None,
                RECENT_LIMIT,
                "json",
                PageDirection::Older,
            ),
            false,
            Duration::from_secs(2),
            MAX_LOG_OUTPUT,
        )?,
        RECENT_LIMIT,
    )
}

#[test]
fn validates_project_ids_before_running_the_cli() {
    let fixture = tempdir().unwrap();
    let settings = SettingsStore::new(fixture.path().to_owned());
    for candidate in [
        "",
        "abcde",
        "1valid",
        "demo--",
        "ABcdEF",
        "scan/one",
        "--project=another",
        "domain:project",
        "ábcdef",
        &"a".repeat(31),
    ] {
        assert!(connect(&settings, candidate, |_| panic!(
            "invalid project ran the CLI"
        ))
        .is_err());
    }
    for candidate in ["abcde1", PROJECT, &"a".repeat(30)] {
        assert!(validate_project_id(candidate).is_ok());
    }
    assert!(settings.workspace().unwrap().cloud_projects.is_empty());
}

#[test]
fn sends_a_multiline_filter_as_one_positional_argument() {
    let filter = "-- first line\n-logName=\"projects/other-project/logs/noise\"\ntimestamp >= \"2026-10-10T00:00:00Z\"";
    let command = logging_command(
        Path::new("/fixture/gcloud"),
        PROJECT,
        Some(filter),
        50,
        "json",
        PageDirection::Newer,
    );
    assert_eq!(
        command.get_args().collect::<Vec<_>>(),
        [
            "logging",
            "read",
            "--quiet",
            "--order=asc",
            "--project=sample-project",
            "--limit=50",
            "--format=json",
            "--",
            filter
        ],
    );
}

#[test]
fn keeps_cli_output_available_without_writing_cli_logs() {
    let command = logging_command(
        Path::new("/fixture/gcloud"),
        PROJECT,
        None,
        1,
        "none",
        PageDirection::Older,
    );
    let environment = command
        .get_envs()
        .collect::<std::collections::BTreeMap<_, _>>();
    for (name, value) in [
        ("CLOUDSDK_CORE_USER_OUTPUT_ENABLED", "true"),
        ("CLOUDSDK_CORE_DISABLE_FILE_LOGGING", "true"),
        ("CLOUDSDK_CORE_MAX_LOG_DAYS", "0"),
        ("CLOUDSDK_CORE_LOG_HTTP", "false"),
    ] {
        assert_eq!(environment[OsStr::new(name)], Some(OsStr::new(value)));
    }
}

#[test]
fn saves_an_empty_success_and_rejects_an_error_with_empty_stdout() {
    let fixture = tempdir().unwrap();
    let settings = SettingsStore::new(fixture.path().join("settings"));
    let cli = fake_gcloud(
        fixture.path(),
        "printf '[]\\n'\nprintf 'UNAUTHENTICATED fixture-secret\\n' >&2\nexit 1",
    );
    let error = connect(&settings, PROJECT, |id| read_fixture(&cli, id).map(drop)).unwrap_err();
    assert!(matches!(error, CloudProjectError::Connection { message } if message == AUTH_REQUIRED));
    assert!(settings.workspace().unwrap().cloud_projects.is_empty());

    let cli = fake_gcloud(fixture.path(), "printf '[]\\n'");
    connect(&settings, PROJECT, |id| read_fixture(&cli, id).map(drop)).unwrap();
    let cli = fake_gcloud(fixture.path(), "exit 0");
    connect(&settings, PROJECT, |id| read_fixture(&cli, id).map(drop)).unwrap();
    assert_eq!(
        settings.workspace().unwrap().cloud_projects[0].project_id,
        PROJECT
    );
    assert_eq!(settings.workspace().unwrap().cloud_projects.len(), 1);
}

#[test]
fn keeps_an_entry_as_returned_by_the_cli_for_copy_and_inspection() {
    let fixture = tempdir().unwrap();
    let cli = fake_gcloud(fixture.path(), &format!("cat <<'EOF'\n[{ENTRY}]\nEOF"));
    let logs = read_fixture(&cli, PROJECT).unwrap();
    assert_eq!(logs.len(), 1);
    assert_eq!(logs[0].source, "stdout");
    assert_eq!(logs[0].text, ENTRY);
    assert_eq!(logs[0].cloud_entry.message, "Request failed");
    assert_eq!(logs[0].cloud_entry.severity, Some("ERROR"));
}

#[test]
fn classifies_filter_errors_separately_and_withholds_raw_diagnostics() {
    for (diagnostic, hint) in [
        ("No active account selected", "gcloud auth login"),
        (
            "PERMISSION_DENIED: logging.logEntries.list",
            "roles/logging.viewer",
        ),
        (
            "PERMISSION_DENIED: SERVICE_DISABLED",
            "Enable the Cloud Logging API",
        ),
        ("NOT_FOUND", "Verify the project ID"),
        (
            "gcloud failed to load. Set CLOUDSDK_PYTHON.",
            "compatible Python",
        ),
        ("RESOURCE_EXHAUSTED", "quota"),
        ("Unfamiliar message", "Check your network"),
    ] {
        let output = format!("{diagnostic} fixture-secret");
        assert!(
            matches!(failure(output.as_bytes(), true), CloudProjectError::Connection { message }
            if message.contains(hint) && !message.contains("fixture-secret"))
        );
    }
    let invalid = b"INVALID_ARGUMENT: Unparseable filter: syntax error near \"permission denied fixture-secret\"";
    assert!(
        matches!(failure(invalid, true), CloudProjectError::Filter { message }
        if message.contains("Edit view") && !message.contains("fixture-secret"))
    );
    assert!(matches!(
        failure(invalid, false),
        CloudProjectError::Connection { .. }
    ));
}

#[test]
fn adds_standard_sdk_paths_and_skips_relative_or_nonexecutables() {
    let fixture = tempdir().unwrap();
    let first = fixture.path().join("first");
    fs::create_dir(&first).unwrap();
    fs::write(first.join("gcloud"), "").unwrap();
    let path = env::join_paths([Path::new("relative"), &first, fixture.path()]).unwrap();
    let directories = cli_directories(Some(&path), Some(fixture.path()));
    assert!(directories.iter().all(|directory| directory.is_absolute()));
    assert!(directories.contains(&PathBuf::from("/opt/homebrew/bin")));
    assert!(directories.contains(&fixture.path().join("google-cloud-sdk/bin")));
    let cli = fake_gcloud(fixture.path(), "exit 0");
    assert_eq!(find_gcloud(&directories), Some(cli));
}

#[cfg(target_os = "macos")]
#[test]
fn finds_a_custom_sdk_from_the_interactive_shell_path_despite_startup_output() {
    let fixture = tempdir().unwrap();
    let cli = fake_gcloud(fixture.path(), "exit 0");
    let shell = fixture.path().join("shell");
    fs::write(
        fixture.path().join(".zshrc"),
        "export PATH=\"${ZDOTDIR}:relative:$PATH\"\nprintf 'Welcome\\n'\n",
    )
    .unwrap();
    fs::write(
        &shell,
        "#!/bin/sh\nZDOTDIR=\"${0%/*}\" PATH=/usr/bin:/bin:/usr/sbin:/sbin exec /bin/zsh \"$@\"\n",
    )
    .unwrap();
    fs::set_permissions(&shell, fs::Permissions::from_mode(0o700)).unwrap();

    let directories = read_shell_directories(&shell);
    assert!(directories.iter().all(|directory| directory.is_absolute()));
    assert_eq!(find_gcloud(&directories), Some(cli));
}
