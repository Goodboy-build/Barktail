use barktail_reader::protocol::{MAX_FRAME_BYTES, MAX_REQUEST_BYTES};
use barktail_reader::tail::FileSelection;
use rustix::event::{poll, PollFd, PollFlags, Timespec};
use serde::{de::DeserializeOwned, Serialize};
use std::{
    io::{self, Read, Write},
    os::{fd::OwnedFd, unix::net::UnixStream},
    process::{Child, Command, ExitStatus, Stdio},
    sync::mpsc::{Receiver, TryRecvError},
    time::{Duration, Instant},
};

mod bootstrap;

const STARTUP_TIMEOUT: Duration = Duration::from_secs(20);
const UPLOAD_TIMEOUT: Duration = Duration::from_secs(120);
const STREAM_IDLE_TIMEOUT: Duration = Duration::from_secs(15);
const POLL_INTERVAL: Duration = Duration::from_millis(25);
const MAX_DIAGNOSTIC_BYTES: usize = 4 * 1024;

pub(crate) fn validate_host(host: &str) -> Result<(), String> {
    let valid_part = |part: &str| {
        part.len() <= 255
            && part
                .bytes()
                .next()
                .is_some_and(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
            && part
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
    };
    let valid = match host.split_once('@') {
        Some((user, host)) => valid_part(user) && valid_part(host),
        None => valid_part(host),
    };
    if valid {
        Ok(())
    } else {
        Err(
            "Enter an SSH host or alias, optionally as user@host. Configure the port in OpenSSH."
                .into(),
        )
    }
}

fn ssh_command(host: &str, mode: bootstrap::Mode) -> Result<Command, String> {
    validate_host(host)?;
    let mut command = Command::new("/usr/bin/ssh");
    command.args(["-T", "-e", "none"]);
    for option in [
        "IgnoreUnknown=NoHostAuthenticationForProxyCommand,ForkAfterAuthentication,StdinNull,SessionType",
        "BatchMode=yes",
        "StrictHostKeyChecking=yes",
        "VerifyHostKeyDNS=no",
        "NoHostAuthenticationForLocalhost=no",
        "NoHostAuthenticationForProxyCommand=no",
        "UpdateHostKeys=no",
        "ClearAllForwardings=yes",
        "ForwardAgent=no",
        "ForwardX11=no",
        "Tunnel=no",
        "PermitLocalCommand=no",
        "ControlMaster=no",
        "ControlPath=none",
        "ForkAfterAuthentication=no",
        "StdinNull=no",
        "RemoteCommand=none",
        "SessionType=default",
        "ConnectTimeout=5",
        "ConnectionAttempts=1",
        "ServerAliveInterval=5",
        "ServerAliveCountMax=2",
    ] {
        command.args(["-o", option]);
    }
    command
        .args(["--", host])
        .arg(bootstrap::command(mode, bootstrap::packaged_digests()));
    Ok(command)
}

pub(crate) fn request<T: DeserializeOwned>(
    host: &str,
    input: &impl Serialize,
) -> Result<T, String> {
    receive_response(host, |on_frame| {
        ssh_exchange(Exchange::new(host, None), input, on_frame)
    })
}

fn receive_response<T: DeserializeOwned>(
    host: &str,
    run: impl FnOnce(&mut dyn FnMut(&[u8]) -> Result<(), String>) -> Result<(), String>,
) -> Result<T, String> {
    let mut response = None;
    run(&mut |frame| {
        if response.is_some() {
            return Err(format!(
                "SSH command on {host} returned multiple responses."
            ));
        }
        response = Some(serde_json::from_slice(frame));
        Ok(())
    })?;
    response
        .ok_or_else(|| format!("The Barktail agent on {host} returned no response."))?
        .map_err(|error| {
            format!(
                "SSH command on {host} returned an unexpected response at byte {}.",
                error.column()
            )
        })
}

pub(crate) fn stream(
    host: &str,
    input: &impl Serialize,
    cancelled: &Receiver<()>,
    changes: &Receiver<FileSelection>,
    on_frame: impl FnMut(&[u8]) -> Result<(), String>,
) -> Result<(), String> {
    ssh_exchange(
        Exchange {
            changes: Some(changes),
            ..Exchange::new(host, Some(cancelled))
        },
        input,
        on_frame,
    )
}

fn ssh_exchange(
    options: Exchange<'_>,
    input: &impl Serialize,
    on_frame: impl FnMut(&[u8]) -> Result<(), String>,
) -> Result<(), String> {
    if options.is_cancelled() {
        return Ok(());
    }
    let payload = encode_request(input)?;
    run_agent(
        options,
        &payload,
        |mode| ssh_command(options.host, mode),
        super::agents::binary,
        on_frame,
    )
}

pub(super) fn encode_request(input: &impl Serialize) -> Result<Vec<u8>, String> {
    let mut payload = serde_json::to_vec(input)
        .map_err(|error| format!("Could not encode the SSH request. {error}"))?;
    if payload.len() > MAX_REQUEST_BYTES {
        return Err(format!(
            "The SSH request exceeds {MAX_REQUEST_BYTES} bytes."
        ));
    }
    payload.push(b'\n');
    Ok(payload)
}

fn run_agent(
    options: Exchange<'_>,
    payload: &[u8],
    mut command_for: impl FnMut(bootstrap::Mode) -> Result<Command, String>,
    binary_for: impl FnOnce(&str, &str) -> Result<&'static [u8], String>,
    mut on_frame: impl FnMut(&[u8]) -> Result<(), String>,
) -> Result<(), String> {
    use bootstrap::Mode::{Install, Launch};

    let mut received_frame = false;
    let Some(launch) = exchange(
        || command_for(Launch),
        options,
        payload,
        |frame| {
            received_frame = true;
            on_frame(frame)
        },
    )?
    else {
        return Ok(());
    };
    let target = bootstrap::missing_target(launch.status.code(), &launch.diagnostic)
        .filter(|_| !received_frame);
    let Some((os, arch)) = target else {
        return launch.finish(options);
    };

    let binary = binary_for(os, arch)?;
    let upload = Exchange {
        timeout: UPLOAD_TIMEOUT,
        idle_timeout: None,
        ..options
    };
    let Some(installed) = exchange(
        || command_for(Install),
        upload,
        binary,
        |_| {
            Err(format!(
                "Unexpected response while installing the Barktail agent on {}.",
                options.host
            ))
        },
    )?
    else {
        return Ok(());
    };
    installed.finish(upload)?;
    run_command(|| command_for(Launch), options, payload, on_frame)
}

#[derive(Clone, Copy)]
struct Exchange<'a> {
    host: &'a str,
    timeout: Duration,
    cancelled: Option<&'a Receiver<()>>,
    changes: Option<&'a Receiver<FileSelection>>,
    idle_timeout: Option<Duration>,
}

impl<'a> Exchange<'a> {
    fn new(host: &'a str, cancelled: Option<&'a Receiver<()>>) -> Self {
        Self {
            host,
            timeout: STARTUP_TIMEOUT,
            cancelled,
            changes: None,
            idle_timeout: cancelled.map(|_| STREAM_IDLE_TIMEOUT),
        }
    }

    fn is_cancelled(&self) -> bool {
        self.cancelled
            .is_some_and(|stop| stop.try_recv() != Err(TryRecvError::Empty))
    }
}

struct Completed {
    status: ExitStatus,
    diagnostic: Vec<u8>,
}

impl Completed {
    fn finish(self, options: Exchange<'_>) -> Result<(), String> {
        let host = options.host;
        if !self.status.success() {
            let mut message = format!("SSH command on {host} failed ({}).", self.status);
            if let Some(hint) = failure_hint(self.status.code(), &self.diagnostic) {
                message.push(' ');
                message.push_str(hint);
            }
            return Err(with_diagnostic(message, &self.diagnostic));
        }
        if options.idle_timeout.is_some() {
            return Err(format!("SSH stream from {host} closed."));
        }
        Ok(())
    }
}

fn run_command(
    command: impl FnOnce() -> Result<Command, String>,
    options: Exchange<'_>,
    payload: &[u8],
    on_frame: impl FnMut(&[u8]) -> Result<(), String>,
) -> Result<(), String> {
    if let Some(completed) = exchange(command, options, payload, on_frame)? {
        completed.finish(options)?;
    }
    Ok(())
}

fn exchange(
    command: impl FnOnce() -> Result<Command, String>,
    options: Exchange<'_>,
    payload: &[u8],
    mut on_frame: impl FnMut(&[u8]) -> Result<(), String>,
) -> Result<Option<Completed>, String> {
    let Exchange {
        host,
        timeout,
        idle_timeout,
        ..
    } = options;
    if options.is_cancelled() {
        return Ok(None);
    }
    let mut deadline = Instant::now() + timeout;
    let mut connection = Connection::start(command()?)
        .map_err(|error| format!("Could not start SSH to {host}. {error}"))?;
    let mut request = payload;
    let mut selection;
    let mut streaming = false;
    let mut frame = Vec::new();
    let mut diagnostic = Vec::new();
    let mut buffer = [0; 16 * 1024];

    loop {
        if options.is_cancelled() {
            return Ok(None);
        }
        if Instant::now() >= deadline {
            return Err(with_diagnostic(
                format!("SSH to {host} timed out."),
                &diagnostic,
            ));
        }

        // Wait for the agent's first frame before consuming changes. An initial
        // launch may still need to install the agent and retry the request.
        if streaming && request.is_empty() {
            if let Some(files) = options
                .changes
                .and_then(|changes| changes.try_iter().last())
            {
                selection = encode_request(&files)?;
                request = &selection;
            }
        }

        let status = connection
            .child
            .try_wait()
            .map_err(|error| format!("Could not check the SSH session to {host}. {error}"))?;
        let written = if status.is_none() {
            connection
                .write(&mut request, idle_timeout.is_some())
                .map_err(|error| format!("Could not send the SSH request to {host}. {error}"))?
        } else {
            0
        };
        let stderr = read_available(&mut connection.stderr, &mut buffer)
            .map_err(|error| format!("Could not read SSH diagnostics from {host}. {error}"))?;
        let suffix = &buffer[stderr.saturating_sub(MAX_DIAGNOSTIC_BYTES)..stderr];
        let discard = (diagnostic.len() + suffix.len()).saturating_sub(MAX_DIAGNOSTIC_BYTES);
        diagnostic.drain(..discard);
        diagnostic.extend_from_slice(suffix);

        let stdout = read_available(&mut connection.stdout, &mut buffer)
            .map_err(|error| format!("Could not read the SSH response from {host}. {error}"))?;
        for fragment in buffer[..stdout].split_inclusive(|byte| *byte == b'\n') {
            let line = fragment.strip_suffix(b"\n");
            let bytes = line.unwrap_or(fragment);
            if frame.len() + bytes.len() > MAX_FRAME_BYTES {
                return Err(format!(
                    "SSH command on {host} returned an oversized response."
                ));
            }
            frame.extend_from_slice(bytes);
            if line.is_some() {
                on_frame(&frame)?;
                frame.clear();
                if let Some(timeout) = idle_timeout {
                    streaming = true;
                    deadline = Instant::now() + timeout;
                }
            }
        }

        if written > 0 || stderr > 0 || stdout > 0 {
            continue;
        }
        if let Some(status) = status {
            if status.success() && !(request.is_empty() && frame.is_empty()) {
                return Err(format!(
                    "SSH command on {host} closed before the response was complete."
                ));
            }
            return Ok(Some(Completed { status, diagnostic }));
        }

        let wait = POLL_INTERVAL.min(deadline.saturating_duration_since(Instant::now()));
        connection
            .wait_for_io(!request.is_empty(), wait)
            .map_err(|error| format!("Could not wait for SSH to {host}. {error}"))?;
    }
}

struct Connection {
    child: Child,
    stdin: Option<UnixStream>,
    stdout: Option<UnixStream>,
    stderr: Option<UnixStream>,
}

impl Connection {
    fn start(mut command: Command) -> io::Result<Self> {
        let (stdin, child_input) = socket_pair()?;
        let (stdout, child_output) = socket_pair()?;
        let (stderr, child_errors) = socket_pair()?;
        let child = command
            .stdin(child_input)
            .stdout(child_output)
            .stderr(child_errors)
            .spawn()?;
        Ok(Self {
            child,
            stdin: Some(stdin),
            stdout: Some(stdout),
            stderr: Some(stderr),
        })
    }

    fn wait_for_io(&self, writing: bool, wait: Duration) -> io::Result<()> {
        // Wake as soon as the next chunk can move. A fixed sleep after
        // every short read can exhaust the deadline on a large response.
        // Keep the timeout short to check pane cancellation while idle.
        let mut fds = Vec::with_capacity(3);
        for stream in [&self.stdout, &self.stderr].into_iter().flatten() {
            fds.push(PollFd::new(stream, PollFlags::IN));
        }
        if let Some(stdin) = self.stdin.as_ref().filter(|_| writing) {
            fds.push(PollFd::new(stdin, PollFlags::OUT));
        }
        let timeout = Timespec::try_from(wait).expect("a short SSH poll interval");
        match poll(&mut fds, Some(&timeout)) {
            Ok(_) | Err(rustix::io::Errno::INTR) => Ok(()),
            Err(error) => Err(error.into()),
        }
    }

    fn write(&mut self, request: &mut &[u8], keep_open: bool) -> io::Result<usize> {
        if request.is_empty() {
            if !keep_open {
                self.stdin.take();
            }
            return Ok(0);
        }
        let Some(stdin) = &mut self.stdin else {
            return Ok(0);
        };
        match stdin.write(request) {
            Ok(written) => {
                *request = &request[written..];
                if request.is_empty() && !keep_open {
                    self.stdin.take();
                }
                Ok(written)
            }
            // SSH may fail before it reads stdin. The exit status and stderr
            // explain why the connection closed.
            Err(error)
                if matches!(
                    error.kind(),
                    io::ErrorKind::BrokenPipe | io::ErrorKind::ConnectionReset
                ) =>
            {
                self.stdin.take();
                Ok(0)
            }
            Err(error) if would_block(&error) => Ok(0),
            Err(error) => Err(error),
        }
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        self.stdin.take();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn socket_pair() -> io::Result<(UnixStream, Stdio)> {
    // Nonblocking local ends let timeouts and cancellation cover all three
    // streams, including when a connection has yet to accept the request.
    let (local, child) = UnixStream::pair()?;
    local.set_nonblocking(true)?;
    Ok((local, Stdio::from(OwnedFd::from(child))))
}

fn read_available(stream: &mut Option<UnixStream>, buffer: &mut [u8]) -> io::Result<usize> {
    let Some(socket) = stream else {
        return Ok(0);
    };
    match socket.read(buffer) {
        Ok(0) => {
            // An EOF socket would make every subsequent poll wake immediately.
            *stream = None;
            Ok(0)
        }
        Err(error) if would_block(&error) => Ok(0),
        result => result,
    }
}

fn would_block(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
    )
}

fn failure_hint(code: Option<i32>, diagnostic: &[u8]) -> Option<&'static str> {
    if code != Some(255) {
        return None;
    }

    let diagnostic = String::from_utf8_lossy(diagnostic).to_ascii_lowercase();
    if [
        "no route to host",
        "network is unreachable",
        "host is unreachable",
        "host is down",
        "connection timed out",
        "operation timed out",
    ]
    .iter()
    .any(|reason| diagnostic.contains(reason))
    {
        Some(if cfg!(target_os = "macos") {
            "Check your network or VPN connection. For devices on your local network, allow Barktail in System Settings → Privacy & Security → Local Network."
        } else {
            "Check your network or VPN connection and confirm the device is reachable."
        })
    } else if diagnostic.contains("connection refused") {
        Some("Check that the device is accepting SSH connections on the configured port.")
    } else if diagnostic.contains("could not resolve hostname") {
        Some("Check the SSH hostname or alias and your network or VPN connection.")
    } else if diagnostic.contains("host key verification failed")
        || diagnostic.contains("remote host identification has changed")
    {
        Some("Verify the device's SSH host key in your terminal and try again.")
    } else if diagnostic.contains("permission denied (")
        || diagnostic.contains("too many authentication failures")
    {
        Some("Check the SSH username and configure a key that works without a prompt.")
    } else {
        None
    }
}

fn with_diagnostic(message: String, diagnostic: &[u8]) -> String {
    let diagnostic: String = String::from_utf8_lossy(diagnostic)
        .chars()
        .filter(|character| !character.is_control() || matches!(character, '\t' | '\n'))
        .collect();
    let diagnostic = diagnostic.trim();
    if diagnostic.is_empty() {
        message
    } else {
        format!("{message}\n{diagnostic}")
    }
}

#[cfg(test)]
mod tests;

#[cfg(test)]
pub(crate) use tests::{local_request, local_request_with_env, local_stream};
