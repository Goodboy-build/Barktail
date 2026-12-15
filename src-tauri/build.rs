use semver::Version;
use std::{path::Path, process::Command};

fn git(args: &[&str]) -> Option<String> {
    let output = Command::new("git").args(args).output().ok()?;
    output.status.success().then(|| {
        String::from_utf8_lossy(&output.stdout)
            .trim_end()
            .to_owned()
    })
}

fn main() {
    tauri_build::build();

    if !Path::new("../.git").exists() {
        return;
    }

    let head_ref = git(&["symbolic-ref", "--quiet", "HEAD"]);
    for name in ["HEAD", "refs/tags", "packed-refs"]
        .into_iter()
        .chain(head_ref.as_deref())
    {
        if let Some(path) = git(&["rev-parse", "--git-path", name]) {
            if Path::new(&path).exists() {
                println!("cargo:rerun-if-changed={path}");
            }
        }
    }

    let Some(tags) = git(&["tag", "--merged", "HEAD", "--list", "v*"]) else {
        return;
    };
    if let Some(version) = tags
        .lines()
        .filter_map(|tag| Version::parse(tag.strip_prefix('v')?).ok())
        .filter(|version| version.pre.is_empty() && version.build.is_empty())
        .max()
    {
        println!("cargo:rustc-env=BARKTAIL_SOURCE_VERSION={version}");
    }
}
