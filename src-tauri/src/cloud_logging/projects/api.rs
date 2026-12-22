use super::{
    failure, gcloud_command, logging_cli, read_output, CloudProjectError, AUTH_REQUIRED,
    CHECK_TIMEOUT,
};
use barktail_reader::command::run_with_input;
use serde::{Deserialize, Serialize};
use std::{
    io,
    process::{Command, Output},
    time::Duration,
};

const MAX_TIMESTAMP_RESPONSE: usize = 512 * 1024;
const CURL_TIMED_OUT: i32 = 28;
const TIMESTAMP_ENDPOINT: &str =
    "https://logging.googleapis.com/v2/entries:list?fields=entries(timestamp),nextPageToken";
const INVALID_RESPONSE: &str = "Cloud Logging returned an unreadable timestamp response.";

pub(super) struct TimestampClient {
    token: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TimestampRequest<'a> {
    resource_names: [String; 1],
    filter: &'a str,
    page_size: usize,
    order_by: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    page_token: Option<&'a str>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct TimestampPage {
    #[serde(default)]
    pub entries: Vec<LogTimestamp>,
    pub next_page_token: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct LogTimestamp {
    pub timestamp: String,
}

impl TimestampClient {
    pub fn from_gcloud() -> Result<Self, CloudProjectError> {
        let command = gcloud_command(|exe| {
            let mut command = logging_cli(exe);
            command.args(["auth", "print-access-token", "--quiet"]);
            command
        })?;
        let output = read_output(command, false, CHECK_TIMEOUT, 8 * 1024)?;
        let token = std::str::from_utf8(&output).unwrap_or_default().trim();
        if token.is_empty()
            || !token
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"-._~+/=".contains(&byte))
        {
            return Err(CloudProjectError::connection(AUTH_REQUIRED));
        }
        Ok(Self {
            token: token.to_owned(),
        })
    }

    pub fn list(
        &self,
        project_id: &str,
        filter: &str,
        page_size: usize,
        page_token: Option<&str>,
        timeout: Duration,
    ) -> Result<TimestampPage, CloudProjectError> {
        let request = TimestampRequest {
            resource_names: [format!("projects/{project_id}")],
            filter,
            page_size,
            order_by: "timestamp desc",
            page_token,
        };
        let body = serde_json::to_string(&request).map_err(|error| error.to_string())?;
        let mut command = Command::new("/usr/bin/curl");
        command
            .args([
                "--disable",
                "--silent",
                "--show-error",
                "--proto",
                "=https",
                "--connect-timeout",
                "5",
                "--max-time",
            ])
            .arg(timeout.as_secs_f64().to_string())
            .args([
                "--config",
                "-",
                "--header",
                "Content-Type: application/json",
                "--write-out",
                "\n%{http_code}",
                TIMESTAMP_ENDPOINT,
            ]);
        // Pass both the token and the filter on stdin. The request body is one
        // quoted curl config value, with its backslashes and quotes escaped.
        let body = serde_json::to_string(&body).map_err(|error| error.to_string())?;
        let input = format!(
            "header = \"Authorization: Bearer {}\"\ndata-binary = {body}\n",
            self.token
        );
        timestamp_response(run_with_input(
            command,
            input.as_bytes(),
            timeout,
            MAX_TIMESTAMP_RESPONSE,
        ))
    }
}

pub(super) fn timeline_timeout() -> CloudProjectError {
    "Counting Cloud logs took too long. Choose a shorter time range or try again."
        .to_owned()
        .into()
}

fn timestamp_response(output: io::Result<Output>) -> Result<TimestampPage, CloudProjectError> {
    let output = match output {
        Ok(output) if output.status.success() => output,
        Ok(output) if output.status.code() == Some(CURL_TIMED_OUT) => {
            return Err(timeline_timeout())
        }
        Err(error) if error.kind() == io::ErrorKind::TimedOut => return Err(timeline_timeout()),
        _ => {
            return Err(
                "Could not load the Cloud timeline. Check your connection and retry."
                    .to_owned()
                    .into(),
            );
        }
    };
    let boundary = output
        .stdout
        .iter()
        .rposition(|byte| *byte == b'\n')
        .ok_or(INVALID_RESPONSE.to_owned())?;
    let (body, status) = output.stdout.split_at(boundary);
    match &status[1..] {
        b"200" => serde_json::from_slice(body).map_err(|_| INVALID_RESPONSE.to_owned().into()),
        b"401" => Err(CloudProjectError::connection(AUTH_REQUIRED)),
        b"429" => Err(
            "Cloud Logging returned a rate limit error. Wait a moment and retry."
                .to_owned()
                .into(),
        ),
        _ => Err(failure(body, true)),
    }
}

#[cfg(test)]
mod tests;
