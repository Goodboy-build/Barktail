// Embed the agents in the desktop executable so both development builds
// and signed app bundles deploy the exact binaries built from this checkout.
macro_rules! agent {
    ($target:literal) => {
        include_bytes!(concat!(
            env!("BARKTAIL_AGENTS"),
            "/",
            $target,
            "/agent/barktail-agent"
        ))
    };
}

pub(super) fn binary(os: &str, arch: &str) -> Result<&'static [u8], String> {
    match (os, arch) {
        ("Linux", "aarch64" | "arm64") => Ok(agent!("aarch64-unknown-linux-musl")),
        ("Linux", "x86_64") => Ok(agent!("x86_64-unknown-linux-musl")),
        #[cfg(target_os = "macos")]
        ("Darwin", "aarch64" | "arm64") => Ok(agent!("aarch64-apple-darwin")),
        #[cfg(target_os = "macos")]
        ("Darwin", "x86_64") => Ok(agent!("x86_64-apple-darwin")),
        _ => Err(format!(
            "This Barktail build has no SSH agent for {os} on {arch}."
        )),
    }
}

#[cfg(test)]
mod tests;
