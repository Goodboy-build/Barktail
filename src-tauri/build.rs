use std::{
    env,
    path::PathBuf,
    process::Command,
    time::{SystemTime, UNIX_EPOCH},
};

fn build_agents() {
    println!("cargo:rerun-if-changed=crates/barktail-agent");
    println!("cargo:rerun-if-changed=crates/barktail-reader");
    println!("cargo:rerun-if-changed=Cargo.toml");
    println!("cargo:rerun-if-changed=Cargo.lock");

    // Use a separate target directory so the nested build never competes
    // for the desktop build's Cargo lock. Only the desktop runs this script.
    let output = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("agents");
    let mut cargo = Command::new(env::var_os("CARGO").unwrap());
    cargo
        .args([
            "build",
            "--locked",
            "-p",
            "barktail-agent",
            "--profile",
            "agent",
        ])
        .arg("--target-dir")
        .arg(&output)
        .env_remove("RUSTC_WORKSPACE_WRAPPER")
        .env_remove("CARGO_ENCODED_RUSTFLAGS");

    // The Rust toolchain provides both musl and the cross-linker. Apple
    // targets also require the macOS SDK, which isn't present on Linux CI.
    let macos = env::var("CARGO_CFG_TARGET_OS").unwrap() == "macos";
    for arch in ["aarch64", "x86_64"] {
        let target = arch.to_ascii_uppercase();
        cargo
            .arg("--target")
            .arg(format!("{arch}-unknown-linux-musl"))
            .env(
                format!("CARGO_TARGET_{target}_UNKNOWN_LINUX_MUSL_LINKER"),
                "rust-lld",
            );
        if macos {
            // Sign both standalone agents, including Intel builds where the
            // linker doesn't generate an ad hoc signature by default.
            cargo
                .arg("--target")
                .arg(format!("{arch}-apple-darwin"))
                .env(
                    format!("CARGO_TARGET_{target}_APPLE_DARWIN_RUSTFLAGS"),
                    "-Clink-arg=-Wl,-adhoc_codesign",
                );
        }
    }

    let status = cargo
        .status()
        .expect("could not start Cargo for barktail-agent");
    assert!(
        status.success(),
        "could not build the bundled barktail-agent binaries"
    );
    println!("cargo:rustc-env=BARKTAIL_AGENTS={}", output.display());
}

fn main() {
    tauri_build::build();
    build_agents();

    println!("cargo:rerun-if-changed=src");
    // A Tauri release build regenerates the embedded frontend.
    println!("cargo:rerun-if-changed=../dist");
    let built_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("The system clock must be after the Unix epoch")
        .as_secs();
    println!("cargo:rustc-env=BARKTAIL_BUILD_TIMESTAMP={built_at}");
}
