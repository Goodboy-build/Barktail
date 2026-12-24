use super::{text, CloudLog, CloudLogSummary};
use crate::settings::{cloud_projects::CloudProject, SettingsStore};
use barktail_reader::command::run_with_timeout;
use history::PageDirection;
use serde::Serialize;
use serde_json::value::RawValue;
use sha2::{Digest, Sha256};
use std::{
    env,
    ffi::OsStr,
    fs, io,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

mod api;
pub(crate) mod cache;
pub(crate) mod history;
pub(crate) mod stream;
pub(crate) mod timeline;

const RECENT_LIMIT: usize = 50;
const MAX_LOG_OUTPUT: usize = 16 * 1024 * 1024;
const MAX_CHECK_OUTPUT: usize = 64 * 1024;
const READ_TIMEOUT: Duration = Duration::from_secs(30);
const CHECK_TIMEOUT: Duration = Duration::from_secs(15);
const CLI_MISSING: &str = "Barktail could not find gcloud. Install the Google Cloud CLI, or launch Barktail from a Terminal where `gcloud version` works.";
const AUTH_REQUIRED: &str =
    "Sign in to the project's Google Cloud CLI account in Terminal with `gcloud auth login`, then retry.";
const INVALID_RESPONSE: &str =
    "The Google Cloud CLI returned an unreadable log response. Update the CLI and try again.";
const CLI_DIRECTORIES: &[&str] = &[
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/opt/homebrew/share/google-cloud-sdk/bin",
    "/usr/local/share/google-cloud-sdk/bin",
    "/usr/local/google-cloud-sdk/bin",
    "/usr/bin",
    "/bin",
    "/usr/sbin",
    "/sbin",
];

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum CloudProjectError {
    Connection { message: String },
    Filter { message: String },
    Request { message: String },
}

impl CloudProjectError {
    fn connection(message: &str) -> Self {
        Self::Connection {
            message: message.into(),
        }
    }
}

impl From<String> for CloudProjectError {
    fn from(message: String) -> Self {
        Self::Request { message }
    }
}

#[cfg_attr(test, derive(ts_rs::TS))]
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CloudProjectLog {
    key: String,
    source: String,
    text: String,
    cloud_entry: CloudLogSummary,
}

pub(crate) struct CloudLogTarget {
    project_id: String,
    account: Option<String>,
    view_name: Option<String>,
    filter: Option<String>,
}

impl CloudLogTarget {
    pub fn resolve(
        settings: &SettingsStore,
        project_id: String,
        view_name: Option<String>,
    ) -> Result<Self, CloudProjectError> {
        validate_project_id(&project_id)?;
        let project = settings.cloud_project(&project_id)?;
        let filter = view_name
            .as_deref()
            .map(|name| project.filter(name).map(str::to_owned))
            .transpose()?;
        Ok(Self {
            project_id,
            account: project.account,
            view_name,
            filter,
        })
    }

    fn is_saved(&self, settings: &SettingsStore) -> bool {
        let Ok(project) = settings.cloud_project(&self.project_id) else {
            return false;
        };
        project.account == self.account
            && self
                .view_name
                .as_deref()
                .is_none_or(|name| project.filter(name).ok() == self.filter.as_deref())
    }

    fn cache_key(&self, query: &str) -> String {
        match &self.account {
            Some(account) => digest_hex(&format!("{account}\0{query}")),
            // Keep the existing cache for projects that use the active CLI account.
            None => digest_hex(query),
        }
    }
}

pub fn validate_project_id(project_id: &str) -> Result<(), CloudProjectError> {
    let bytes = project_id.as_bytes();
    if !(6..=30).contains(&bytes.len())
        || !bytes[0].is_ascii_lowercase()
        || bytes[bytes.len() - 1] == b'-'
        || bytes
            .iter()
            .any(|byte| !(byte.is_ascii_lowercase() || byte.is_ascii_digit() || *byte == b'-'))
    {
        return Err("Enter a Google Cloud project ID with 6–30 lowercase letters, digits or hyphens. It must start with a letter and end with a letter or digit.".to_owned().into());
    }
    Ok(())
}

pub fn connect(
    settings: &SettingsStore,
    project_id: &str,
    account: Option<String>,
    check: impl FnOnce(&str, Option<&str>) -> Result<(), CloudProjectError>,
) -> Result<CloudProject, CloudProjectError> {
    let account = checked_account(project_id, account, check)?;
    Ok(settings.add_cloud_project(project_id, account)?)
}

pub fn change_account(
    settings: &SettingsStore,
    project_id: &str,
    account: Option<String>,
    check: impl FnOnce(&str, Option<&str>) -> Result<(), CloudProjectError>,
) -> Result<Option<String>, CloudProjectError> {
    let account = checked_account(project_id, account, check)?;
    Ok(settings.set_cloud_project_account(project_id, account)?)
}

fn checked_account(
    project_id: &str,
    account: Option<String>,
    check: impl FnOnce(&str, Option<&str>) -> Result<(), CloudProjectError>,
) -> Result<Option<String>, CloudProjectError> {
    validate_project_id(project_id)?;
    let account = account
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty());
    if account
        .as_deref()
        .is_some_and(|value| value.chars().any(char::is_control))
    {
        return Err("Enter the account shown by gcloud auth list."
            .to_owned()
            .into());
    }
    check(project_id, account.as_deref())?;
    Ok(account)
}

pub fn check_access(project_id: &str, account: Option<&str>) -> Result<(), CloudProjectError> {
    let mut command = gcloud_command(account)?;
    configure_read(
        &mut command,
        project_id,
        None,
        1,
        "none",
        PageDirection::Older,
    );
    read_output(command, false, CHECK_TIMEOUT, MAX_CHECK_OUTPUT)?;
    Ok(())
}

fn cli_directories(path: Option<&OsStr>, home: Option<&Path>) -> Vec<PathBuf> {
    path.into_iter()
        .flat_map(env::split_paths)
        .filter(|directory| directory.is_absolute())
        .chain(CLI_DIRECTORIES.iter().map(PathBuf::from))
        .chain(
            home.filter(|directory| directory.is_absolute())
                .map(|directory| directory.join("google-cloud-sdk/bin")),
        )
        .collect()
}

fn find_gcloud(directories: &[PathBuf]) -> Option<PathBuf> {
    directories
        .iter()
        .map(|directory| directory.join("gcloud"))
        .find(|path| {
            fs::metadata(path)
                .is_ok_and(|info| info.is_file() && info.permissions().mode() & 0o111 != 0)
        })
}

#[cfg(target_os = "macos")]
fn shell_directories() -> &'static [PathBuf] {
    use std::sync::LazyLock;

    static DIRECTORIES: LazyLock<Vec<PathBuf>> = LazyLock::new(|| {
        let shell = env::var_os("SHELL")
            .filter(|shell| Path::new(shell).is_absolute())
            .unwrap_or_else(|| "/bin/zsh".into());
        read_shell_directories(Path::new(&shell))
    });
    &DIRECTORIES
}

#[cfg(target_os = "macos")]
fn read_shell_directories(shell: &Path) -> Vec<PathBuf> {
    use std::os::unix::ffi::OsStrExt;

    let mut command = Command::new(shell);
    // The interactive startup file may add the SDK. Bracket PATH to ignore banners.
    command.args(["-ilc", r#"/usr/bin/printf '\000%s\000' "$PATH""#]);
    let Ok(output) = run_with_timeout(command, Duration::from_secs(5), MAX_CHECK_OUTPUT) else {
        return Vec::new();
    };
    let mut fields = output.stdout.splitn(3, |&byte| byte == 0).skip(1);
    match (fields.next(), fields.next()) {
        (Some(path), Some(_)) if output.status.success() => {
            env::split_paths(OsStr::from_bytes(path))
                .filter(|path| path.is_absolute())
                .collect()
        }
        _ => Vec::new(),
    }
}

#[cfg(not(target_os = "macos"))]
fn shell_directories() -> &'static [PathBuf] {
    &[]
}

fn gcloud_command(account: Option<&str>) -> Result<Command, CloudProjectError> {
    let mut directories = cli_directories(
        env::var_os("PATH").as_deref(),
        env::var_os("HOME").as_deref().map(Path::new),
    );
    let executable = find_gcloud(&directories)
        .or_else(|| {
            let from_shell = shell_directories();
            let executable = find_gcloud(from_shell)?;
            directories = [from_shell, &directories].concat();
            Some(executable)
        })
        .ok_or_else(|| CloudProjectError::connection(CLI_MISSING))?;
    let path = env::join_paths(directories)
        .map_err(|_| CloudProjectError::connection("Barktail could not configure PATH for gcloud. Check your Google Cloud CLI installation."))?;
    let mut command = logging_cli(&executable, account);
    // The launcher needs Python even when Finder supplied only the system PATH.
    command.env("PATH", path);
    Ok(command)
}

fn configure_read(
    command: &mut Command,
    project_id: &str,
    filter: Option<&str>,
    limit: usize,
    format: &str,
    direction: PageDirection,
) {
    let order = match direction {
        PageDirection::Older => "--order=desc",
        PageDirection::Newer => "--order=asc",
    };
    command
        .args(["logging", "read", "--quiet", order])
        .arg(format!("--project={project_id}"))
        .arg(format!("--limit={limit}"))
        .arg(format!("--format={format}"));
    if let Some(filter) = filter {
        command.arg("--").arg(filter);
    }
}

fn logging_cli(executable: &Path, account: Option<&str>) -> Command {
    let mut command = Command::new(executable);
    if let Some(account) = account {
        // These overrides take precedence over --account. Empty environment
        // properties also mask values in the active gcloud configuration.
        command
            .arg(format!("--account={account}"))
            .env_remove("CLOUDSDK_AUTH_ACCESS_TOKEN")
            .env("CLOUDSDK_AUTH_ACCESS_TOKEN_FILE", "")
            .env("CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE", "")
            .env("CLOUDSDK_AUTH_IMPERSONATE_SERVICE_ACCOUNT", "");
    }
    command
        .env("CLOUDSDK_CORE_DISABLE_PROMPTS", "true")
        .env("CLOUDSDK_CORE_USER_OUTPUT_ENABLED", "true")
        .env("CLOUDSDK_CORE_DISABLE_FILE_LOGGING", "true")
        .env("CLOUDSDK_CORE_MAX_LOG_DAYS", "0")
        .env("CLOUDSDK_CORE_LOG_HTTP", "false")
        .env("CLOUDSDK_COMPONENT_MANAGER_DISABLE_UPDATE_CHECK", "true");
    command
}

fn read_output(
    command: Command,
    filtered: bool,
    timeout: Duration,
    max_bytes: usize,
) -> Result<Vec<u8>, CloudProjectError> {
    let output = run_with_timeout(command, timeout, max_bytes).map_err(|error| match error.kind() {
        io::ErrorKind::TimedOut => CloudProjectError::connection("The Google Cloud CLI took too long to respond. Check your network connection and retry."),
        io::ErrorKind::FileTooLarge => "The Google Cloud CLI response was too large. Narrow the filter or use Logs Explorer.".to_owned().into(),
        _ => CloudProjectError::connection("Barktail could not run the Google Cloud CLI. Check that `gcloud version` works in Terminal."),
    })?;
    if !output.status.success() {
        return Err(failure(&output.stderr, filtered));
    }
    Ok(output.stdout)
}

fn parse_logs(stdout: &[u8], limit: usize) -> Result<Vec<CloudProjectLog>, CloudProjectError> {
    if stdout.iter().all(u8::is_ascii_whitespace) {
        return Ok(Vec::new());
    }

    let entries: Vec<&RawValue> =
        serde_json::from_slice(stdout).map_err(|_| INVALID_RESPONSE.to_owned())?;
    if entries.len() > limit {
        return Err(INVALID_RESPONSE.to_owned().into());
    }
    entries
        .into_iter()
        .map(|entry| parse_log(entry.get()))
        .collect()
}

fn parse_log(line: &str) -> Result<CloudProjectLog, CloudProjectError> {
    let parsed = CloudLog::parse(line).ok_or_else(|| INVALID_RESPONSE.to_owned())?;
    Ok(project_log(parsed, line.to_owned()))
}

fn project_log(parsed: CloudLog, line: String) -> CloudProjectLog {
    let log_name = text(&parsed.record["logName"]);
    let source = log_name
        .and_then(|name| name.splitn(4, '/').nth(3))
        .unwrap_or("Cloud Logging");
    let key = if let Some(insert_id) = text(&parsed.record["insertId"]) {
        let timestamp = parsed.timestamp().map(|value| {
            OffsetDateTime::parse(value, &Rfc3339)
                .map(|date| date.unix_timestamp_nanos().to_string())
                .unwrap_or_else(|_| value.to_owned())
        });
        serde_json::json!([log_name, timestamp, insert_id]).to_string()
    } else {
        digest_hex(&parsed.record.to_string())
    };
    CloudProjectLog {
        key,
        source: source.to_owned(),
        text: line,
        cloud_entry: parsed.summary(),
    }
}

fn digest_hex(text: &str) -> String {
    use std::fmt::Write;

    let mut digest = String::with_capacity(64);
    for byte in Sha256::digest(text) {
        write!(&mut digest, "{byte:02x}").expect("writing to a String is infallible");
    }
    digest
}

fn json_cache_key(path: &Path) -> Option<(&str, &str)> {
    let (project, digest) = path.file_stem()?.to_str()?.rsplit_once('-')?;
    (path.extension()?.to_str()? == "json"
        && validate_project_id(project).is_ok()
        && digest.len() == 64
        && digest.bytes().all(|byte| byte.is_ascii_hexdigit()))
    .then_some((project, digest))
}

fn purge_project_json_cache(directory: &Path, project_id: &str) -> io::Result<()> {
    for file in fs::read_dir(directory)? {
        let file = file?;
        let path = file.path();
        if json_cache_key(&path).is_some_and(|(project, _)| project == project_id)
            && file.file_type()?.is_file()
        {
            fs::remove_file(path)?;
        }
    }
    Ok(())
}

fn failure(stderr: &[u8], filtered: bool) -> CloudProjectError {
    let stderr = String::from_utf8_lossy(stderr).to_ascii_lowercase();
    let contains = |search: &[&str]| search.iter().any(|part| stderr.contains(part));
    if filtered
        && contains(&[
            "invalid_argument: unparseable filter",
            "invalid_argument: invalid filter",
            "invalid_argument: syntax error",
        ])
    {
        return CloudProjectError::Filter {
            message: "Cloud Logging could not parse this filter. Open Edit view and check the query syntax.".into(),
        };
    }

    let message = if contains(&[
        "unauthenticated",
        "no active account",
        "active account selected",
        "invalid_grant",
        "refreshing your current auth tokens",
        "reauthentication",
        "gcloud auth login",
        "not authenticated",
        "unable to load credentials",
        "could not refresh credentials",
        "invalid authentication credentials",
        "does not have any valid credentials",
    ]) {
        AUTH_REQUIRED
    } else if contains(&[
        "service_disabled",
        "accessnotconfigured",
        "has not been used in project",
        "cloud logging api is disabled",
    ]) {
        "Enable the Cloud Logging API for this project in Google Cloud and retry."
    } else if contains(&[
        "permission_denied",
        "permission denied",
        "does not have permission",
        "logging.logentries.list",
        "access denied",
    ]) {
        "This project's Google Cloud CLI account cannot read its logs. Check the project ID and ask an administrator for Logs Viewer access (roles/logging.viewer)."
    } else if contains(&["not_found", "was not found", "project does not exist"]) {
        "Google Cloud could not find this project. Verify the project ID and the project's account."
    } else if contains(&[
        "cloudsdk_python",
        "gcloud failed to load",
        "unsupported python",
    ]) {
        "The Google Cloud CLI needs a compatible Python installation. Update the CLI and check `gcloud version` in Terminal."
    } else if contains(&["resource_exhausted", "rate limit", "quota exceeded"]) {
        "Google Cloud Logging returned a quota or rate limit error. Wait a moment and retry."
    } else if filtered && contains(&["invalid_argument", "unparseable filter", "invalid filter"]) {
        return CloudProjectError::Filter {
            message: "Cloud Logging could not parse this filter. Open Edit view and check the query syntax.".into(),
        };
    } else {
        "The Google Cloud CLI could not read logs. Check your network connection, the project's Google Cloud CLI account, and its access, then retry."
    };
    CloudProjectError::connection(message)
}

#[cfg(test)]
mod tests;
