use std::time::{SystemTime, UNIX_EPOCH};

fn main() {
    tauri_build::build();

    println!("cargo:rerun-if-changed=src");
    // A Tauri release build regenerates the embedded frontend.
    println!("cargo:rerun-if-changed=../dist");
    let built_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("The system clock must be after the Unix epoch")
        .as_secs();
    println!("cargo:rustc-env=BARKTAIL_BUILD_TIMESTAMP={built_at}");
}
