use barktail_reader::{
    activity,
    protocol::{RemoteDirectory, Request, ResolvedWorktree},
    repository,
};
use serde::Serialize;
use std::{
    env, fs,
    io::{self, Write},
    path::{Path, PathBuf},
};

pub fn respond(request: Request, out: &mut impl Write) -> Result<(), String> {
    match request {
        Request::Browse { folder } => {
            let folder = folder_path(&folder)?;
            let directory = browse_folder(&folder).map_err(|error| {
                format!("Could not list folders in {}: {error}", folder.display())
            })?;
            reply(out, &directory)
        }
        Request::Open { folder } => {
            let mut project = repository::open(&folder_path(&folder)?)?;
            project.ssh_user = login_name();
            reply(out, &project)
        }
        Request::List { common_dir } => {
            let mut listing = repository::list(&folder_path(&common_dir)?)?;
            listing.ssh_user = login_name();
            reply(out, &listing)
        }
        Request::Resolve { folder } => {
            let (common_dir, root) = repository::resolve(&folder_path(&folder)?)?;
            reply(out, &ResolvedWorktree { common_dir, root })
        }
        Request::Activity {
            common_dir,
            default_directory,
            overrides,
        } => {
            let common_dir = folder_path(&common_dir)?;
            let activity = activity::collect(&common_dir, |roots| {
                Ok(roots
                    .iter()
                    .map(|root| root.join(overrides.get(root).unwrap_or(&default_directory)))
                    .collect())
            })?;
            reply(out, &activity)
        }
        Request::History {
            directory,
            requests,
            newer,
        } => {
            if !directory.is_absolute() {
                return Err("Expected an absolute path for the log directory.".into());
            }
            reply(
                out,
                &barktail_reader::tail::history::read(&directory, &requests, newer)?,
            )
        }
        Request::Tail { .. } => Err("Invalid Git request.".into()),
    }
}

fn folder_path(path: &Path) -> Result<PathBuf, String> {
    let path = if path.as_os_str().is_empty() {
        Path::new("~")
    } else {
        path
    };
    let path = match path.strip_prefix("~") {
        Ok(relative) => env::home_dir()
            .filter(|home| home.is_absolute())
            .ok_or("Could not find the remote home folder.")?
            .join(relative),
        Err(_) if path.is_absolute() => path.to_owned(),
        Err(_) => return Err("Enter an absolute folder path or a path starting with ~/.".into()),
    };
    let folder = fs::canonicalize(&path)
        .map_err(|error| format!("Could not open folder {}: {error}", path.display()))?;
    if !folder.is_dir() {
        return Err(format!("{} is not a folder.", folder.display()));
    }
    folder
        .to_str()
        .ok_or("The folder path contains invalid UTF-8.")?;
    Ok(folder)
}

fn browse_folder(folder: &Path) -> io::Result<RemoteDirectory> {
    let mut directories = Vec::new();
    for entry in fs::read_dir(folder)? {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            if let Ok(name) = entry.file_name().into_string() {
                directories.push(name);
            }
        }
    }
    directories.sort_unstable();
    Ok(RemoteDirectory {
        path: folder.display().to_string(),
        parent: folder.parent().map(|path| path.display().to_string()),
        directories,
    })
}

fn login_name() -> Option<String> {
    ["USER", "LOGNAME"]
        .into_iter()
        .find_map(|name| env::var(name).ok().filter(|value| !value.is_empty()))
}

fn reply(out: &mut impl Write, response: &impl Serialize) -> Result<(), String> {
    serde_json::to_writer(&mut *out, response)
        .map_err(|error| format!("Could not encode the Git response: {error}"))?;
    out.write_all(b"\n")
        .and_then(|()| out.flush())
        .map_err(|error| format!("Could not send the Git response: {error}"))
}
