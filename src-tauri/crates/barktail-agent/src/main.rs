mod git;
mod stream;

use barktail_reader::protocol::{Request, MAX_REQUEST_BYTES};
use std::{
    io::{self, BufRead, BufWriter, Read, Write},
    process::ExitCode,
};

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            let _ = writeln!(io::stderr().lock(), "{error}");
            ExitCode::FAILURE
        }
    }
}

fn run() -> Result<(), String> {
    let input = io::stdin();
    let request = read_request(&mut input.lock())?;
    let mut output = BufWriter::new(io::stdout().lock());
    match request {
        Request::Tail {
            directory,
            selected,
        } => stream::run(&directory, selected, input, &mut output),
        request => git::respond(request, &mut output),
    }
}

fn read_request<T: serde::de::DeserializeOwned>(input: &mut impl BufRead) -> Result<T, String> {
    let mut bytes = Vec::new();
    input
        .take(MAX_REQUEST_BYTES as u64 + 1)
        .read_until(b'\n', &mut bytes)
        .map_err(|error| format!("Could not read the Barktail agent request. {error}"))?;
    if bytes.len() > MAX_REQUEST_BYTES && !bytes.ends_with(b"\n") {
        return Err("The Barktail agent request was too large.".into());
    }
    let frame = bytes
        .strip_suffix(b"\n")
        .ok_or("The Barktail agent request was incomplete.")?;
    serde_json::from_slice(frame)
        .map_err(|error| format!("Could not decode the Barktail agent request. {error}"))
}
