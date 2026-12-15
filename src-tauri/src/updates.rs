#[cfg(any(target_os = "macos", test))]
mod release;

#[cfg(target_os = "macos")]
mod platform;

#[cfg(not(target_os = "macos"))]
mod platform {
    pub(crate) fn start(
        _: &tauri::AppHandle,
        _: std::path::PathBuf,
    ) -> Result<(), Box<dyn std::error::Error>> {
        Ok(())
    }
}

pub(crate) use platform::start;
