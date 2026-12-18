use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{self, BufReader},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{
    LogicalPosition, LogicalRect, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Window,
};
use tempfile::NamedTempFile;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
struct WindowPlacement {
    width: f64,
    height: f64,
    // Older window-size.json files only contain the dimensions.
    position: Option<LogicalPosition<f64>>,
}

impl WindowPlacement {
    fn is_valid(self) -> bool {
        self.width.is_finite()
            && self.height.is_finite()
            && self.width > 0.0
            && self.height > 0.0
            && self
                .position
                .is_none_or(|p| p.x.is_finite() && p.y.is_finite())
    }

    fn fit(mut self, minimum: LogicalSize<f64>, area: LogicalRect<f64, f64>) -> Self {
        self.width = self.width.min(area.size.width).max(minimum.width);
        self.height = self.height.min(area.size.height).max(minimum.height);
        if let Some(position) = &mut self.position {
            let origin = area.position;
            let right = origin.x + (area.size.width - self.width).max(0.0);
            let bottom = origin.y + (area.size.height - self.height).max(0.0);
            position.x = position.x.clamp(origin.x, right);
            position.y = position.y.clamp(origin.y, bottom);
        }
        self
    }

    fn current(window: &Window) -> Option<Self> {
        if window.is_fullscreen().ok()?
            || window.is_minimized().ok()?
            || window.is_maximized().ok()?
        {
            return None;
        }
        let scale = window.scale_factor().ok()?;
        let size = window.inner_size().ok()?.to_logical(scale);
        let placement = Self {
            width: size.width,
            height: size.height,
            position: window.outer_position().ok().map(|p| p.to_logical(scale)),
        };
        placement.is_valid().then_some(placement)
    }

    fn center_is_on_display(
        self,
        origin: PhysicalPosition<i32>,
        size: PhysicalSize<u32>,
        scale: f64,
    ) -> bool {
        let Some(position) = self.position else {
            return false;
        };
        // The saved window is in points. Each display has its own pixel scale.
        let origin = origin.to_logical::<f64>(scale);
        let size = size.to_logical::<f64>(scale);
        let x = position.x + self.width / 2.0;
        let y = position.y + self.height / 2.0;
        (origin.x..origin.x + size.width).contains(&x)
            && (origin.y..origin.y + size.height).contains(&y)
    }

    fn fit_on_display(self, window: &Window) -> Option<Self> {
        let monitor = window
            .available_monitors()
            .unwrap_or_default()
            .into_iter()
            .find(|monitor| {
                self.center_is_on_display(
                    *monitor.position(),
                    *monitor.size(),
                    monitor.scale_factor(),
                )
            })
            .or_else(|| window.current_monitor().ok().flatten())
            .or_else(|| window.primary_monitor().ok().flatten())?;
        let work_area = monitor.work_area();
        let mut area = LogicalRect {
            position: work_area.position.to_logical(monitor.scale_factor()),
            size: work_area.size.to_logical(monitor.scale_factor()),
        };
        let scale = window.scale_factor().ok()?;
        let outer = window.outer_size().ok()?.to_logical::<f64>(scale);
        let inner = window.inner_size().ok()?.to_logical::<f64>(scale);
        area.size.width -= (outer.width - inner.width).max(0.0);
        area.size.height -= (outer.height - inner.height).max(0.0);
        let config = window
            .config()
            .app
            .windows
            .iter()
            .find(|config| config.label == window.label())?;
        let minimum = LogicalSize::new(
            config.min_width.unwrap_or(1.0),
            config.min_height.unwrap_or(1.0),
        );
        Some(self.fit(minimum, area))
    }

    fn apply(self, window: &Window) -> tauri::Result<()> {
        window.set_size(LogicalSize::new(self.width, self.height))?;
        if let Some(position) = self.position {
            window.set_position(position)?;
        }
        Ok(())
    }
}

pub(crate) struct WindowPlacementStore {
    path: PathBuf,
    last_regular: Mutex<Option<WindowPlacement>>,
}

impl WindowPlacementStore {
    pub fn new(directory: &Path) -> Self {
        Self {
            path: directory.join("window-size.json"),
            last_regular: Mutex::default(),
        }
    }

    fn load(&self) -> Option<WindowPlacement> {
        let file = File::open(&self.path).ok()?;
        let placement: WindowPlacement = serde_json::from_reader(BufReader::new(file)).ok()?;
        placement.is_valid().then_some(placement)
    }

    fn write(&self, placement: WindowPlacement) -> io::Result<()> {
        let directory = self.path.parent().expect("window settings directory");
        fs::create_dir_all(directory)?;
        let mut file = NamedTempFile::new_in(directory)?;
        serde_json::to_writer(file.as_file_mut(), &placement)?;
        file.as_file().sync_all()?;
        file.persist(&self.path)?;
        Ok(())
    }

    pub fn restore(&self, window: &Window) {
        if let Some(saved) = self.load().and_then(|saved| saved.fit_on_display(window)) {
            if let Err(error) = saved.apply(window) {
                eprintln!("Could not restore the Barktail window placement ({error}).");
            }
        }
        self.remember(window);
    }

    pub fn remember(&self, window: &Window) {
        if let Some(placement) = WindowPlacement::current(window) {
            *self.last_regular.lock().unwrap() = Some(placement);
        }
    }

    pub fn save(&self, window: &Window) {
        self.remember(window);
        self.save_last();
    }

    pub fn save_last(&self) {
        let placement = *self.last_regular.lock().unwrap();
        let Some(placement) = placement.filter(|saved| self.load() != Some(*saved)) else {
            return;
        };
        if let Err(error) = self.write(placement) {
            eprintln!("Could not save the Barktail window placement ({error}).");
        }
    }
}

#[cfg(test)]
mod tests;
