use crate::tail::{history::HistoryRequest, FileSelection, Line, Status};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, path::PathBuf};

pub const MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_REQUEST_BYTES: usize = 1024 * 1024;

// Each SSH invocation handles one request. Paths here belong to the remote
// filesystem. Only the desktop app knows about the SSH destination.
#[derive(Deserialize, Serialize)]
#[serde(tag = "operation", rename_all = "snake_case")]
pub enum Request {
    Browse {
        folder: PathBuf,
    },
    Open {
        folder: PathBuf,
    },
    List {
        common_dir: PathBuf,
    },
    Resolve {
        folder: PathBuf,
    },
    Activity {
        common_dir: PathBuf,
        default_directory: PathBuf,
        overrides: BTreeMap<PathBuf, PathBuf>,
    },
    History {
        directory: PathBuf,
        requests: Vec<HistoryRequest>,
        newer: bool,
    },
    Tail {
        directory: PathBuf,
        // Further newline-delimited selections can follow on the same input.
        selected: FileSelection,
    },
}

#[cfg_attr(feature = "bindings", derive(ts_rs::TS))]
#[derive(Debug, Deserialize, Serialize)]
pub struct RemoteDirectory {
    pub path: String,
    pub parent: Option<String>,
    pub directories: Vec<String>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct ResolvedWorktree {
    pub common_dir: PathBuf,
    pub root: PathBuf,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Frame {
    Heartbeat,
    Update {
        status: Option<Status>,
        lines: Vec<Line>,
    },
}
