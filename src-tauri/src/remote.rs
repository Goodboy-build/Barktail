mod agents;
pub(crate) mod git;
pub(crate) mod ssh;
pub(crate) mod tail;

use std::path::{Path, PathBuf};

// Local identities are absolute paths. Prefix remote ones with the exact SSH
// destination so aliases and accounts stay distinct, even for identical paths.
// The path is literal, not URL-encoded (Git names can contain #, % or ?).
const PREFIX: &str = "ssh://";

pub fn qualify(host: &str, path: &Path) -> Result<PathBuf, String> {
    ssh::validate_host(host)?;
    let path = path
        .to_str()
        .filter(|value| value.starts_with('/') && !value.contains('\0'))
        .ok_or("Expected an absolute path on the remote device.")?;
    Ok(format!("{PREFIX}{host}{path}").into())
}

pub fn split(location: &Path) -> Result<Option<(&str, &Path)>, String> {
    let Some(value) = location.to_str().and_then(|path| path.strip_prefix(PREFIX)) else {
        return Ok(None);
    };
    let start = value
        .find('/')
        .ok_or("Missing path on the remote device.")?;
    let (host, path) = value.split_at(start);
    ssh::validate_host(host)?;
    Ok(Some((host, Path::new(path))))
}

pub fn log_directory(root: &Path, directory: &Path) -> Result<PathBuf, String> {
    match split(root)? {
        // Join only the path component. An absolute override must still be
        // opened on the same host as the worktree.
        Some((host, path)) => qualify(host, &path.join(directory)),
        None => Ok(root.join(directory)),
    }
}

#[cfg(test)]
mod tests;
