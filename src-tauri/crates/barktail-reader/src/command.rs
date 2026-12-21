use rustix::{
    event::{poll, PollFd, PollFlags, Timespec},
    fs::{fcntl_getfl, fcntl_setfl, OFlags},
    io::Errno,
    process::{kill_process_group, Pid, Signal},
};
use std::{
    io::{self, PipeReader, PipeWriter, Read},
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
    let (mut child, stdout, stderr) = spawn_with_pipes(command)?;
    let result = read_output(&mut child, stdout, stderr, timeout, max_output_bytes);
    if let Err(error) = &result {
        stop_command(child).map_err(|cleanup| {
            io::Error::new(
                error.kind(),
                format!("{error}. Could not stop the command: {cleanup}"),
            )
        })?;
    }
    result
}

fn spawn_with_pipes(mut command: Command) -> io::Result<(Child, PipeReader, PipeReader)> {
    let (stdout, child_stdout) = nonblocking_pipe()?;
    let (stderr, child_stderr) = nonblocking_pipe()?;
    let child = command
        .process_group(0)
        .stdin(Stdio::null())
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
    emit: impl FnMut(CommandOutput<'_>) -> io::Result<()>,
) -> io::Result<Option<ExitStatus>> {
    if cancelled.try_recv() != Err(TryRecvError::Empty) {
        return Ok(None);
    }
    let (mut child, stdout, stderr) = spawn_with_pipes(command)?;
    let result = stream_output(&mut child, stdout, stderr, cancelled, emit);
    if !matches!(result, Ok(Some(_))) {
        stop_command(child)?;
    }
    result
}

fn stream_output(
    child: &mut Child,
    stdout: PipeReader,
    stderr: PipeReader,
    cancelled: &Receiver<()>,
    mut emit: impl FnMut(CommandOutput<'_>) -> io::Result<()>,
) -> io::Result<Option<ExitStatus>> {
    let mut readers = [Some(stdout), Some(stderr)];
    let mut chunk = [0; 16 * 1024];
    let wait = Timespec::try_from(Duration::from_millis(100)).unwrap();
    while cancelled.try_recv() == Err(TryRecvError::Empty) {
        let mut fds = readers
            .iter()
            .flatten()
            .map(|pipe| PollFd::new(pipe, PollFlags::IN))
            .collect::<Vec<_>>();
        if fds.is_empty() {
            if let Some(status) = child.try_wait()? {
                return Ok(Some(status));
            }
        }

        match poll(&mut fds, Some(&wait)) {
            Ok(_) | Err(Errno::INTR) => {}
            Err(error) => return Err(error.into()),
        }
        for (index, reader) in readers.iter_mut().enumerate() {
            let Some(pipe) = reader else { continue };
            match pipe.read(&mut chunk) {
                Ok(0) => *reader = None,
                Ok(len) if index == 0 => emit(CommandOutput::Stdout(&chunk[..len]))?,
                Ok(len) => emit(CommandOutput::Stderr(&chunk[..len]))?,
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
    Ok(None)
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

fn stop_command(mut child: Child) -> io::Result<()> {
    let group = kill_process_group(Pid::from_child(&child), Signal::KILL);
    if group.is_err() {
        child.kill()?;
    }
    child.wait()?;
    match group {
        Ok(()) | Err(Errno::SRCH) => Ok(()),
        Err(error) => Err(error.into()),
    }
}

#[cfg(test)]
mod tests;
