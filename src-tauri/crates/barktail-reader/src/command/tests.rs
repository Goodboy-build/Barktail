use super::*;
use tempfile::tempdir;

#[cfg(unix)]
#[test]
fn kills_a_command_that_outlives_its_timeout() {
    let mut command = Command::new("sleep");
    command.arg("5");
    let started = Instant::now();
    let error = run_with_timeout(command, Duration::from_millis(200), usize::MAX).unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::TimedOut);
    assert!(started.elapsed() < Duration::from_secs(2));
}

#[cfg(unix)]
#[test]
fn kills_descendants_that_keep_output_open_after_the_command_exits() {
    let fixture = tempdir().unwrap();
    let exited = fixture.path().join("command-exited");
    let survived = fixture.path().join("descendant-survived");
    let mut command = Command::new("/bin/sh");
    command
        .args([
            "-c",
            r#"(sleep 2; touch "$2") & touch "$1"; exit 0"#,
            "barktail-test",
        ])
        .arg(&exited)
        .arg(&survived);

    let started = Instant::now();
    let error = run_with_timeout(command, Duration::from_millis(400), usize::MAX).unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::TimedOut);
    assert!(started.elapsed() < Duration::from_secs(2));
    assert!(exited.exists());

    // Closing the read ends alone would let the descendant finish and leave a marker.
    thread::sleep(Duration::from_secs(2));
    assert!(!survived.exists());
}

#[cfg(unix)]
#[test]
fn reads_output_larger_than_a_pipe_buffer() {
    let mut command = Command::new("/bin/sh");
    command.args([
        "-c",
        "head -c 300000 /dev/zero && head -c 300000 /dev/zero >&2",
    ]);
    let output = run_with_timeout(command, Duration::from_secs(10), 600_000).unwrap();
    assert!(output.status.success());
    assert_eq!(output.stdout.len(), 300_000);
    assert_eq!(output.stderr.len(), 300_000);
}

#[test]
fn sends_input_larger_than_a_pipe_buffer_while_reading_output() {
    let input = vec![b'x'; 200_000];
    let output = run_with_input(
        Command::new("/bin/cat"),
        &input,
        Duration::from_secs(2),
        input.len(),
    )
    .unwrap();
    assert!(output.status.success());
    assert_eq!(output.stdout, input);
}

#[test]
fn limits_stdout_and_stderr_together() {
    let mut command = Command::new("/bin/sh");
    command.args(["-c", "printf 12345 && printf 67890 >&2"]);
    let error = run_with_timeout(command, Duration::from_secs(2), 9).unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::FileTooLarge);
}

#[test]
fn delivers_stream_output_while_running_and_stops_on_cancellation() {
    let (stop, cancelled) = std::sync::mpsc::channel();
    let mut command = Command::new("/bin/sh");
    command.args(["-c", "printf 'ready'; sleep 5"]);
    let started = Instant::now();
    let status = stream_command(command, &cancelled, |output| {
        if let CommandOutput::Stdout(bytes) = output {
            assert_eq!(bytes, b"ready");
            stop.send(()).unwrap();
        }
        Ok(())
    })
    .unwrap();
    assert!(status.is_none());
    assert!(started.elapsed() < Duration::from_secs(2));
}

#[test]
fn finishes_streaming_when_a_descendant_inherits_the_pipes() {
    let fixture = tempdir().unwrap();
    let survived = fixture.path().join("descendant-survived");
    let (_stop, cancelled) = std::sync::mpsc::channel();
    let mut command = Command::new("/bin/sh");
    command
        .args([
            "-c",
            r#"(sleep 2; touch "$1") & head -c 100000 /dev/zero; printf 'diagnostic' >&2; exit 7"#,
            "barktail-test",
        ])
        .arg(&survived);

    let mut stdout = Vec::new();
    let mut stderr = Vec::new();
    let status = stream_command(command, &cancelled, |output| {
        match output {
            CommandOutput::Stdout(bytes) => stdout.extend_from_slice(bytes),
            CommandOutput::Stderr(bytes) => stderr.extend_from_slice(bytes),
            CommandOutput::Tick => {}
        }
        Ok(())
    })
    .unwrap();
    assert!(
        !survived.exists(),
        "stream waited for the descendant to exit"
    );
    assert_eq!(status.unwrap().code(), Some(7));
    assert_eq!(stdout, vec![0; 100_000]);
    assert_eq!(stderr, b"diagnostic");

    // The descendant must be stopped even though it never writes to the stream.
    thread::sleep(Duration::from_secs(2));
    assert!(!survived.exists());
}
