use rustix::{
    event::{poll, PollFd, PollFlags, Timespec},
    fs::{fcntl_getfl, fcntl_setfl, OFlags},
    io::{ioctl_fionread, Errno},
    process::{kill_process, kill_process_group, waitid, Pid, Signal, WaitId, WaitIdOptions},
};
use std::{
    io::{self, PipeReader, PipeWriter, Read, Write},
    os::unix::process::CommandExt,
    process::{Child, Command, ExitStatus, Output, Stdio},
    sync::mpsc::{Receiver, TryRecvError},
    thread,
    time::{Duration, Instant},
};

pub fn run_with_timeout(
    command: Command,
    timeout: Duration,
    max_output_bytes: usize,
) -> io::Result<Output> {
    run(command, Stdio::null(), timeout, max_output_bytes)
}

pub fn run_with_input(
    command: Command,
    input: &[u8],
    timeout: Duration,
    max_output_bytes: usize,
) -> io::Result<Output> {
    let (stdin, mut writer) = io::pipe()?;
    thread::scope(|scope| {
        // Write concurrently so a large request cannot block the timeout or output reads.
        let written = scope.spawn(move || writer.write_all(input));
        let output = run(command, stdin.into(), timeout, max_output_bytes);
        let written = written.join().expect("command input writer panicked");
        let output = output?;
        if output.status.success() {
            written?;
        }
        Ok(output)
    })
}

fn run(
    command: Command,
    stdin: Stdio,
    timeout: Duration,
    max_output_bytes: usize,
) -> io::Result<Output> {
    let (mut child, stdout, stderr) = spawn_with_pipes(command, stdin)?;
    let result = read_output(&mut child, stdout, stderr, timeout, max_output_bytes);
    if let Err(error) = &result {
        stop_command(child).map_err(|cleanup| cleanup_error(error, &cleanup))?;
    }
    result
}

fn spawn_with_pipes(
    mut command: Command,
    stdin: Stdio,
) -> io::Result<(Child, PipeReader, PipeReader)> {
    let (stdout, child_stdout) = nonblocking_pipe()?;
    let (stderr, child_stderr) = nonblocking_pipe()?;
    let child = command
        .process_group(0)
        .stdin(stdin)
        .stdout(child_stdout)
        .stderr(child_stderr)
        .spawn()?;
    // The command retains its copies of the pipe writers for future spawns.
    drop(command);

    Ok((child, stdout, stderr))
}

fn nonblocking_pipe() -> io::Result<(PipeReader, PipeWriter)> {
    let (reader, writer) = io::pipe()?;
    fcntl_setfl(&reader, fcntl_getfl(&reader)? | OFlags::NONBLOCK)?;
    Ok((reader, writer))
}

pub enum CommandOutput<'a> {
    Stdout(&'a [u8]),
    Stderr(&'a [u8]),
    Tick,
}

pub fn stream_command(
    command: Command,
    cancelled: &Receiver<()>,
    mut emit: impl FnMut(CommandOutput<'_>) -> io::Result<()>,
) -> io::Result<Option<ExitStatus>> {
    if cancelled.try_recv() != Err(TryRecvError::Empty) {
        return Ok(None);
    }
    let (child, stdout, stderr) = spawn_with_pipes(command, Stdio::null())?;
    let mut readers = [Some(stdout), Some(stderr)];
    let result = stream_until_exit(&child, &mut readers, cancelled, &mut emit);
    let status = stop_command(child);
    let exited = result.map_err(|error| match &status {
        Ok(_) => error,
        Err(cleanup) => cleanup_error(&error, cleanup),
    })?;
    let status = status?;
    if exited && drain_stream_output(readers, cancelled, &mut emit)? {
        Ok(Some(status))
    } else {
        Ok(None)
    }
}

fn stream_until_exit(
    child: &Child,
    readers: &mut [Option<PipeReader>; 2],
    cancelled: &Receiver<()>,
    emit: &mut impl FnMut(CommandOutput<'_>) -> io::Result<()>,
) -> io::Result<bool> {
    let mut chunk = [0; 16 * 1024];
    let wait = Timespec::try_from(Duration::from_millis(100)).unwrap();
    let pid = Pid::from_child(child);
    while cancelled.try_recv() == Err(TryRecvError::Empty) {
        // A descendant can inherit the pipes. Leave the leader's PID reserved
        // until stop_command has signalled its process group.
        match waitid(
            WaitId::Pid(pid),
            WaitIdOptions::EXITED | WaitIdOptions::NOHANG | WaitIdOptions::NOWAIT,
        ) {
            Ok(Some(_)) => return Ok(true),
            Ok(None) | Err(Errno::INTR) => {}
            Err(error) => return Err(error.into()),
        }

        let mut fds = readers
            .iter()
            .flatten()
            .map(|pipe| PollFd::new(pipe, PollFlags::IN))
            .collect::<Vec<_>>();
        match poll(&mut fds, Some(&wait)) {
            Ok(_) | Err(Errno::INTR) => {}
            Err(error) => return Err(error.into()),
        }
        for (index, reader) in readers.iter_mut().enumerate() {
            let Some(pipe) = reader else { continue };
            match pipe.read(&mut chunk) {
                Ok(0) => *reader = None,
                Ok(len) => emit_stream_chunk(emit, index, &chunk[..len])?,
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
                    ) => {}
                Err(error) => return Err(error),
            }
        }
        emit(CommandOutput::Tick)?;
    }
    Ok(false)
}

fn drain_stream_output(
    readers: [Option<PipeReader>; 2],
    cancelled: &Receiver<()>,
    emit: &mut impl FnMut(CommandOutput<'_>) -> io::Result<()>,
) -> io::Result<bool> {
    let mut chunk = [0; 16 * 1024];
    for (index, reader) in readers.into_iter().enumerate() {
        let Some(pipe) = reader else { continue };
        // Snapshot the pending bytes so an escaped descendant cannot keep us draining.
        let pending = ioctl_fionread(&pipe)?;
        let mut buffered = pipe.take(pending);
        while buffered.limit() > 0 {
            if cancelled.try_recv() != Err(TryRecvError::Empty) {
                return Ok(false);
            }
            match buffered.read(&mut chunk) {
                Ok(0) => break,
                Ok(len) => emit_stream_chunk(emit, index, &chunk[..len])?,
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => break,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
                Err(error) => return Err(error),
            }
        }
    }
    Ok(cancelled.try_recv() == Err(TryRecvError::Empty))
}

fn emit_stream_chunk(
    emit: &mut impl FnMut(CommandOutput<'_>) -> io::Result<()>,
    index: usize,
    chunk: &[u8],
) -> io::Result<()> {
    emit(if index == 0 {
        CommandOutput::Stdout(chunk)
    } else {
        CommandOutput::Stderr(chunk)
    })
}

fn read_output(
    child: &mut Child,
    stdout: PipeReader,
    stderr: PipeReader,
    timeout: Duration,
    max_output_bytes: usize,
) -> io::Result<Output> {
    let started = Instant::now();
    let mut readers = [Some(stdout), Some(stderr)];
    let mut output = [Vec::new(), Vec::new()];
    let mut remaining_bytes = max_output_bytes;
    let mut chunk = [0; 16 * 1024];
    loop {
        let remaining = timeout.saturating_sub(started.elapsed());
        if remaining.is_zero() {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                format!("it took longer than {timeout:?}"),
            ));
        }

        let mut fds = readers
            .iter()
            .flatten()
            .map(|pipe| PollFd::new(pipe, PollFlags::IN))
            .collect::<Vec<_>>();
        if fds.is_empty() {
            // Until both pipes close, leave the child unreaped so its PID
            // still identifies the process group if it times out.
            if let Some(status) = child.try_wait()? {
                let [stdout, stderr] = output;
                return Ok(Output {
                    status,
                    stdout,
                    stderr,
                });
            }
            thread::sleep(remaining.min(Duration::from_millis(20)));
            continue;
        }

        let wait = Timespec::try_from(remaining).expect("command timeout fits in a timespec");
        match poll(&mut fds, Some(&wait)) {
            Ok(0) | Err(Errno::INTR) => continue,
            Ok(_) => {}
            Err(error) => return Err(error.into()),
        }

        // Read at most one chunk per pipe before checking the deadline again.
        for (reader, bytes) in readers.iter_mut().zip(&mut output) {
            let Some(pipe) = reader else { continue };
            match pipe.read(&mut chunk) {
                Ok(0) => *reader = None,
                Ok(len) => {
                    remaining_bytes = remaining_bytes.checked_sub(len).ok_or_else(|| {
                        io::Error::new(
                            io::ErrorKind::FileTooLarge,
                            "command output exceeded the byte limit",
                        )
                    })?;
                    bytes.extend_from_slice(&chunk[..len]);
                }
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted
                    ) => {}
                Err(error) => return Err(error),
            }
        }
    }
}

fn stop_command(mut child: Child) -> io::Result<ExitStatus> {
    let pid = Pid::from_child(&child);
    let group = kill_process_group(pid, Signal::KILL);
    if group.is_err() {
        match kill_process(pid, Signal::KILL) {
            Ok(()) | Err(Errno::SRCH) => {}
            Err(error) => return Err(error.into()),
        }
    }
    let status = child.wait()?;
    match group {
        Ok(()) | Err(Errno::SRCH) => Ok(status),
        Err(error) => Err(error.into()),
    }
}

fn cleanup_error(error: &io::Error, cleanup: &io::Error) -> io::Error {
    io::Error::new(
        error.kind(),
        format!("{error}. Could not stop the command: {cleanup}"),
    )
}

#[cfg(test)]
mod tests;
