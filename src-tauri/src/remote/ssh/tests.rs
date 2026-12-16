use super::*;
use barktail_reader::protocol::{RemoteDirectory, Request};
use bootstrap::Mode;
use serde_json::{json, Value};
use std::{
    ffi::OsStr,
    fs,
    os::unix::fs::{symlink, PermissionsExt},
    path::{Path, PathBuf},
    sync::mpsc,
    thread,
};
use tempfile::{tempdir, TempDir};

const HOST: &str = "local test host";
const AGENT_V1: &[u8] = b"#!/bin/sh\nIFS= read -r input || exit 1\nprintf '{\"version\":1}\\n'\n";
const AGENT_V2: &[u8] = b"#!/bin/sh\nIFS= read -r input || exit 1\nprintf '{\"version\":2}\\n'\n";

fn local_agent() -> Result<(TempDir, Command), String> {
    // Run the same executable build.rs embedded. Writing a fresh executable
    // while other tests fork can leave an inherited writer and ETXTBSY on Linux.
    let platform = if cfg!(target_os = "macos") {
        "apple-darwin"
    } else {
        "unknown-linux-musl"
    };
    let target = format!("{}-{platform}", std::env::consts::ARCH);
    let path = Path::new(env!("BARKTAIL_AGENTS"))
        .join(target)
        .join("agent/barktail-agent");
    let home = tempdir().map_err(|error| error.to_string())?;
    let mut command = Command::new(path);
    command.env("HOME", home.path());
    Ok((home, command))
}

pub(crate) fn local_request<T: DeserializeOwned>(input: &impl Serialize) -> Result<T, String> {
    local_request_with_env(input, &[])
}

pub(crate) fn local_request_with_env<T: DeserializeOwned>(
    input: &impl Serialize,
    env: &[(&str, &OsStr)],
) -> Result<T, String> {
    let (_home, mut command) = local_agent()?;
    command.envs(env.iter().copied());
    command_request(command, input, STARTUP_TIMEOUT)
}

pub(crate) fn local_stream(
    input: &impl Serialize,
    cancelled: &Receiver<()>,
    changes: &Receiver<FileSelection>,
    on_frame: impl FnMut(&[u8]) -> Result<(), String>,
) -> Result<(), String> {
    let (_home, command) = local_agent()?;
    run_command(
        || Ok(command),
        Exchange {
            changes: Some(changes),
            ..Exchange::new(HOST, Some(cancelled))
        },
        &encode_request(input)?,
        on_frame,
    )
}

fn shell(script: &str) -> Command {
    let mut command = Command::new("/bin/sh");
    command.args(["-c", script]);
    command
}

fn command_request<T: DeserializeOwned>(
    command: Command,
    input: &impl Serialize,
    timeout: Duration,
) -> Result<T, String> {
    let options = Exchange {
        timeout,
        ..Exchange::new(HOST, None)
    };
    receive_response(HOST, |on_frame| {
        run_command(|| Ok(command), options, &encode_request(input)?, on_frame)
    })
}

fn local_bootstrap(home: &Path, mode: Mode, digests: &[String; 4]) -> Command {
    let mut command = shell(&bootstrap::command(mode, digests));
    command.env("HOME", home);
    command
}

fn agent_path(home: &Path, binary: &[u8]) -> PathBuf {
    home.join(".cache/barktail")
        .join(format!("barktail-agent-{}", bootstrap::digest(binary)))
}

fn deploy_fixture(
    home: &Path,
    expected: &[u8],
    uploaded: &'static [u8],
) -> (Result<Value, String>, usize) {
    let digests = std::array::from_fn(|_| bootstrap::digest(expected));
    let mut sessions = 0;
    let response = receive_response(HOST, |on_frame| {
        run_agent(
            Exchange::new(HOST, None),
            &encode_request(&())?,
            |mode| {
                sessions += 1;
                Ok(local_bootstrap(home, mode, &digests))
            },
            |_, _| Ok(uploaded),
            on_frame,
        )
    });
    (response, sessions)
}

#[test]
fn hosts_allow_aliases_and_users_without_shell_syntax() {
    for host in ["work-mac", "user.name@dev_box.example.org", "192.0.2.1"] {
        assert!(validate_host(host).is_ok(), "{host}");
    }
    for host in [
        "",
        "-F",
        "root@-host",
        "@host",
        "root@",
        "a@b@c",
        "mac:2222",
        "ssh://work-mac",
        "work mac",
        "dev\nother",
        "dev;echo",
        "$(id)",
        "someone%h@host",
    ] {
        assert!(validate_host(host).is_err(), "{host}");
    }
    assert!(validate_host(&"x".repeat(256)).is_err());
}

#[test]
fn ssh_uses_fixed_command_and_noninteractive_options() {
    let command = ssh_command("user@work-mac", Mode::Launch).unwrap();
    assert_eq!(command.get_program(), "/usr/bin/ssh");
    let args: Vec<_> = command.get_args().collect();
    assert_eq!(
        &args[args.len() - 3..],
        [
            "--",
            "user@work-mac",
            &bootstrap::command(Mode::Launch, bootstrap::packaged_digests()),
        ]
    );
    for option in [
        "-T",
        "BatchMode=yes",
        "StrictHostKeyChecking=yes",
        "ClearAllForwardings=yes",
        "ForwardAgent=no",
        "ForwardX11=no",
        "ControlPath=none",
        "ConnectTimeout=5",
        "ServerAliveInterval=5",
    ] {
        assert!(
            args.contains(&std::ffi::OsStr::new(option)),
            "missing {option}"
        );
    }
}

#[test]
fn request_preserves_paths_and_closes_input_after_upload() {
    let input = json!({"path": "/projects/it's $(literal) & café\nwith a newline"});
    let response: Value = command_request(
        shell(
            r#"
IFS= read -r line || exit 1
if IFS= read -r surplus; then exit 2; fi
printf '%s\n' "$line"
"#,
        ),
        &input,
        STARTUP_TIMEOUT,
    )
    .unwrap();
    assert_eq!(response, input);
}

#[test]
fn request_rejects_multiple_and_incomplete_responses() {
    let multiple =
        command_request::<Value>(shell("printf '{}\\n{}\\n'"), &(), STARTUP_TIMEOUT).unwrap_err();
    assert!(multiple.contains("multiple responses"), "{multiple}");
    let incomplete =
        command_request::<Value>(shell("printf '{}'"), &(), STARTUP_TIMEOUT).unwrap_err();
    assert!(
        incomplete.contains("before the response was complete"),
        "{incomplete}"
    );
}

#[test]
fn request_errors_preserve_bounded_stderr() {
    let error = command_request::<Value>(
        shell("printf '%020000d\\nCould not open the remote worktree.\\n' 0 >&2; exit 1"),
        &(),
        STARTUP_TIMEOUT,
    )
    .unwrap_err();
    assert!(error.contains("exit status: 1"), "{error}");
    assert!(
        error.ends_with("Could not open the remote worktree."),
        "{error}"
    );
    assert!(error.len() < MAX_DIAGNOSTIC_BYTES + 100);
}

#[test]
fn ssh_exit_errors_include_advice_for_the_reported_failure() {
    let get_error = |diagnostic| {
        let mut command = shell(r#"printf '%s' "$DIAGNOSTIC" >&2; exit 255"#);
        command.env("DIAGNOSTIC", diagnostic);
        command_request::<Value>(command, &(), STARTUP_TIMEOUT).unwrap_err()
    };
    for (diagnostic, hint) in [
        (
            "ssh: connect to host 192.0.2.1 port 22: No route to host",
            "Check your network or VPN connection",
        ),
        (
            "ssh: connect to host 192.0.2.1 port 22: Network is unreachable",
            "Check your network or VPN connection",
        ),
        (
            "ssh: connect to host 192.0.2.1 port 22: Connection refused",
            "accepting SSH connections on the configured port",
        ),
        (
            "ssh: Could not resolve hostname devbox: Name or service not known",
            "Check the SSH hostname or alias",
        ),
        (
            "Host key verification failed.",
            "Verify the device's SSH host key",
        ),
        (
            "user@devbox: Permission denied (publickey).",
            "Check the SSH username and configure a key",
        ),
    ] {
        let error = get_error(diagnostic);
        assert!(error.contains(hint), "{error}");
        assert!(error.ends_with(diagnostic), "{error}");
        if diagnostic.ends_with("No route to host") {
            assert!(!error.contains("SSH host key"), "{error}");
            assert_eq!(error.contains("Local Network"), cfg!(target_os = "macos"));
        }
    }

    let error = get_error("Connection closed by remote host");
    assert_eq!(
        error,
        "SSH command on local test host failed (exit status: 255).\nConnection closed by remote host"
    );
}

#[test]
fn request_times_out_when_the_child_fails_to_exit() {
    let started = Instant::now();
    let error = command_request::<Value>(
        shell("printf '{}\\n'; exec /bin/sleep 30"),
        &(),
        Duration::from_millis(250),
    )
    .unwrap_err();
    assert!(error.contains("timed out"), "{error}");
    assert!(started.elapsed() < Duration::from_secs(5));
}

#[test]
fn stream_reports_child_exit() {
    let (_stop, cancelled) = mpsc::channel();
    let mut frames = Vec::new();
    let error = run_command(
        || {
            Ok(shell(
                r#"IFS= read -r line || exit 1
printf '%s\n{"heartbeat":true}\n' "$line""#,
            ))
        },
        Exchange::new(HOST, Some(&cancelled)),
        &encode_request(&json!({"line": "streamed"})).unwrap(),
        |frame| {
            frames.push(serde_json::from_slice::<Value>(frame).unwrap());
            Ok(())
        },
    )
    .unwrap_err();
    assert_eq!(
        frames,
        [json!({"line": "streamed"}), json!({"heartbeat": true})]
    );
    assert!(
        error.contains("SSH stream from local test host closed."),
        "{error}"
    );
}

#[test]
fn stream_cancellation_kills_a_child_that_will_not_read_input() {
    let (stop, cancelled) = mpsc::channel();
    let mut stop = Some(stop);
    let started = Instant::now();
    run_command(
        || Ok(shell("printf 'ready\\n'; exec /bin/sleep 30")),
        Exchange {
            timeout: Duration::from_secs(5),
            idle_timeout: Some(Duration::from_secs(5)),
            ..Exchange::new(HOST, Some(&cancelled))
        },
        &encode_request(&"x".repeat(MAX_REQUEST_BYTES / 2)).unwrap(),
        |frame| {
            assert_eq!(frame, b"ready");
            stop.take();
            Ok(())
        },
    )
    .unwrap();
    assert!(stop.is_none());
    assert!(started.elapsed() < Duration::from_secs(5));
}

#[test]
fn stream_keeps_input_open_and_times_out_when_heartbeats_stop() {
    let (_stop, cancelled) = mpsc::channel();
    let mut frames = 0;
    let error = run_command(
        || {
            Ok(shell(
                r#"
IFS= read -r line || exit 1
printf '{"heartbeat": true}\n'
IFS= read -r surplus || exit 2
"#,
            ))
        },
        Exchange {
            idle_timeout: Some(Duration::from_millis(100)),
            ..Exchange::new(HOST, Some(&cancelled))
        },
        &encode_request(&()).unwrap(),
        |frame| {
            assert_eq!(frame, b"{\"heartbeat\": true}");
            frames += 1;
            Ok(())
        },
    )
    .unwrap_err();
    assert_eq!(frames, 1);
    assert!(error.contains("timed out"), "{error}");
}

#[test]
fn rejects_oversized_requests_and_responses() {
    let error = encode_request(&"x".repeat(MAX_REQUEST_BYTES)).unwrap_err();
    assert!(error.contains("SSH request exceeds"), "{error}");
    let mut command = Command::new("head");
    command.args(["-c", &(MAX_FRAME_BYTES + 1).to_string(), "/dev/zero"]);
    let error = command_request::<Value>(command, &(), STARTUP_TIMEOUT).unwrap_err();
    assert!(error.contains("oversized response"), "{error}");
}

#[test]
fn installs_and_reuses_the_matching_agent_then_upgrades_to_a_new_digest() {
    let home = tempdir().unwrap();
    let path = home.path();
    let first = deploy_fixture(path, AGENT_V1, AGENT_V1);
    assert_eq!(first, (Ok(json!({"version": 1})), 3));
    let installed = agent_path(path, AGENT_V1);
    assert_eq!(fs::read(&installed).unwrap(), AGENT_V1);
    assert_eq!(
        fs::metadata(installed).unwrap().permissions().mode() & 0o777,
        0o700
    );
    assert_eq!(
        fs::metadata(path.join(".cache/barktail"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o700
    );
    assert_eq!(
        deploy_fixture(path, AGENT_V1, b""),
        (Ok(json!({"version": 1})), 1)
    );
    assert_eq!(
        deploy_fixture(path, AGENT_V2, AGENT_V2),
        (Ok(json!({"version": 2})), 3)
    );
    assert_eq!(fs::read(agent_path(path, AGENT_V2)).unwrap(), AGENT_V2);
}

#[test]
fn repairs_corrupt_cache_without_running_the_wrong_contents() {
    let home = tempdir().unwrap();
    let path = home.path();
    assert!(deploy_fixture(path, AGENT_V1, AGENT_V1).0.is_ok());
    fs::write(agent_path(path, AGENT_V1), AGENT_V2).unwrap();

    assert_eq!(
        deploy_fixture(path, AGENT_V1, AGENT_V1),
        (Ok(json!({"version": 1})), 3)
    );
    assert_eq!(fs::read(agent_path(path, AGENT_V1)).unwrap(), AGENT_V1);
}

#[test]
fn failed_upload_does_not_publish_or_leave_staged_files() {
    let home = tempdir().unwrap();
    let path = home.path();
    let (result, sessions) = deploy_fixture(path, AGENT_V1, &AGENT_V1[..5]);
    assert_eq!(sessions, 2);
    let error = result.unwrap_err();
    assert!(error.contains("failed checksum verification"), "{error}");
    assert!(fs::read_dir(path.join(".cache/barktail"))
        .unwrap()
        .next()
        .is_none());
}

#[test]
fn rejects_a_symlink_in_the_cache_path() {
    let home = tempdir().unwrap();
    let elsewhere = tempdir().unwrap();
    symlink(elsewhere.path(), home.path().join(".cache")).unwrap();

    let (result, sessions) = deploy_fixture(home.path(), AGENT_V1, AGENT_V1);
    assert_eq!(sessions, 1);
    let error = result.unwrap_err();
    assert!(
        error.contains("$HOME/.cache must be a directory"),
        "{error}"
    );
    assert!(fs::read_dir(elsewhere.path()).unwrap().next().is_none());
}

#[test]
fn concurrent_installers_publish_complete_agents() {
    let home = tempdir().unwrap();
    let digests = std::array::from_fn(|_| bootstrap::digest(AGENT_V1));
    thread::scope(|scope| {
        let installers: Vec<_> = (0..4)
            .map(|_| {
                scope.spawn(|| {
                    run_command(
                        || Ok(local_bootstrap(home.path(), Mode::Install, &digests)),
                        Exchange::new(HOST, None),
                        AGENT_V1,
                        |_| panic!("install must not emit a response"),
                    )
                })
            })
            .collect();
        for installer in installers {
            installer.join().unwrap().unwrap();
        }
    });
    assert_eq!(
        deploy_fixture(home.path(), AGENT_V1, b""),
        (Ok(json!({"version": 1})), 1)
    );
    assert_eq!(
        fs::read_dir(home.path().join(".cache/barktail"))
            .unwrap()
            .count(),
        1
    );
}

#[test]
fn launches_the_packaged_native_agent_after_a_slow_upload() {
    let home = tempdir().unwrap();
    let test_home = home.path().join("it's $(literal) & café\nwith a newline");
    fs::create_dir(&test_home).unwrap();
    let path = test_home.canonicalize().unwrap();
    let folder = path.join("alpha");
    fs::create_dir(&folder).unwrap();
    let payload = encode_request(&Request::Browse { folder }).unwrap();
    let response: RemoteDirectory = receive_response(HOST, |on_frame| {
        run_agent(
            Exchange {
                timeout: Duration::from_secs(2),
                ..Exchange::new(HOST, None)
            },
            &payload,
            |mode| {
                let bootstrap = bootstrap::command(mode, bootstrap::packaged_digests());
                // Delay reading the executable past the launch timeout.
                let source = match mode {
                    Mode::Launch => bootstrap,
                    Mode::Install => format!("sleep 3\n{bootstrap}"),
                };
                let mut command = shell(&source);
                command.env("HOME", &test_home);
                Ok(command)
            },
            crate::remote::agents::binary,
            on_frame,
        )
    })
    .unwrap();
    assert_eq!(Path::new(&response.path), path.join("alpha"));
}

#[test]
fn stream_cancellation_interrupts_agent_upload() {
    let home = tempdir().unwrap();
    let digests = std::array::from_fn(|_| bootstrap::digest(AGENT_V1));
    let marker = home.path().join("upload-started");
    let (stop, cancelled) = mpsc::channel();
    let started = Instant::now();
    let waiter = thread::spawn({
        let marker = marker.clone();
        move || {
            while !marker.exists() && started.elapsed() < Duration::from_secs(5) {
                thread::sleep(Duration::from_millis(10));
            }
            let _ = stop.send(());
            marker.exists()
        }
    });

    let mut launches = 0;
    let result = run_agent(
        Exchange {
            timeout: Duration::from_secs(8),
            ..Exchange::new(HOST, Some(&cancelled))
        },
        &encode_request(&()).unwrap(),
        |mode| {
            let command = match mode {
                Mode::Launch => {
                    launches += 1;
                    local_bootstrap(home.path(), mode, &digests)
                }
                Mode::Install => {
                    let mut command = shell(r#": > "$MARKER"; exec /bin/sleep 30"#);
                    command.env("MARKER", &marker);
                    command
                }
            };
            Ok(command)
        },
        |_, _| Ok(&[0; 1024 * 1024]),
        |_| panic!("the agent must not run after an interrupted install"),
    );
    assert!(waiter.join().unwrap());
    result.unwrap();
    assert_eq!(launches, 1);
    assert!(started.elapsed() < Duration::from_secs(8));
}
