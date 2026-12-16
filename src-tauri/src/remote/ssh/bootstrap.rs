use sha2::{Digest, Sha256};
use std::sync::OnceLock;

const SCRIPT: &str = include_str!("bootstrap.sh");
const TARGETS: [(&str, &str); 4] = [
    ("Darwin", "x86_64"),
    ("Darwin", "arm64"),
    ("Linux", "x86_64"),
    ("Linux", "aarch64"),
];

#[derive(Clone, Copy)]
pub(super) enum Mode {
    Launch,
    Install,
}

pub(super) fn command(mode: Mode, digests: &[String; TARGETS.len()]) -> String {
    let mode = match mode {
        Mode::Launch => "launch",
        Mode::Install => "install",
    };
    // The slot order matches the uname cases in bootstrap.sh. The command
    // contains only the static script, the operation, and bundled digests.
    format!(
        "exec /bin/sh -c '{}' barktail-bootstrap {mode} {}",
        SCRIPT.replace('\'', "'\"'\"'"),
        digests.join(" ")
    )
}

pub(super) fn packaged_digests() -> &'static [String; TARGETS.len()] {
    static DIGESTS: OnceLock<[String; TARGETS.len()]> = OnceLock::new();
    DIGESTS.get_or_init(|| {
        TARGETS.map(|(os, arch)| {
            super::super::agents::binary(os, arch)
                .map(digest)
                .unwrap_or_else(|_| "-".into())
        })
    })
}

pub(super) fn digest(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut hex = String::with_capacity(64);
    for byte in Sha256::digest(bytes) {
        write!(&mut hex, "{byte:02x}").unwrap();
    }
    hex
}

pub(super) fn missing_target(code: Option<i32>, diagnostic: &[u8]) -> Option<(&str, &str)> {
    if code != Some(76) {
        return None;
    }
    diagnostic.split(|&byte| byte == b'\n').find_map(|line| {
        let target = line.strip_prefix(b"barktail-agent-cache-miss ")?;
        std::str::from_utf8(target).ok()?.split_once(' ')
    })
}
