use super::*;
use std::{os::unix::process::ExitStatusExt, process::ExitStatus};

fn curl_output(code: i32, stdout: &str) -> Output {
    Output {
        status: ExitStatus::from_raw(code << 8),
        stdout: stdout.as_bytes().to_vec(),
        stderr: Vec::new(),
    }
}

#[test]
fn timeline_timeout_stays_local_to_the_chart() {
    for output in [
        Err(io::ErrorKind::TimedOut.into()),
        Ok(curl_output(28, "\n000")),
    ] {
        assert!(matches!(
            timestamp_response(output),
            Err(CloudProjectError::Request { message }) if message.contains("shorter time range")
        ));
    }
}

#[test]
fn timeline_transport_failure_keeps_cloud_access_errors_distinct() {
    for output in [
        Err(io::ErrorKind::NotFound.into()),
        Ok(curl_output(60, "\n000")),
    ] {
        assert!(matches!(
            timestamp_response(output),
            Err(CloudProjectError::Request { .. })
        ));
    }
    for response in ["{}\n401", "{\"status\":\"PERMISSION_DENIED\"}\n403"] {
        assert!(matches!(
            timestamp_response(Ok(curl_output(0, response))),
            Err(CloudProjectError::Connection { .. })
        ));
    }
}
