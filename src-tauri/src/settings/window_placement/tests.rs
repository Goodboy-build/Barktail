use super::*;

const MINIMUM: LogicalSize<f64> = LogicalSize::new(520.0, 420.0);

#[test]
fn saves_moves_even_without_a_resize() {
    let directory = tempfile::tempdir().unwrap();
    let store = WindowPlacementStore::new(directory.path());

    for position in [
        LogicalPosition::new(80.0, 75.5),
        LogicalPosition::new(-1150.5, 120.0),
    ] {
        let placement = WindowPlacement {
            width: 900.5,
            height: 650.0,
            position: Some(position),
        };
        *store.last_regular.lock().unwrap() = Some(placement);
        store.save_last();
        assert_eq!(
            WindowPlacementStore::new(directory.path()).load(),
            Some(placement)
        );
    }
}

#[test]
fn loads_a_saved_size_without_changing_the_startup_position() {
    let directory = tempfile::tempdir().unwrap();
    let store = WindowPlacementStore::new(directory.path());
    fs::write(
        directory.path().join("window-size.json"),
        r#"{"width": 900.5, "height": 650.0}"#,
    )
    .unwrap();
    assert_eq!(
        store.load(),
        Some(WindowPlacement {
            width: 900.5,
            height: 650.0,
            position: None,
        })
    );
}

#[test]
fn ignores_missing_corrupt_and_invalid_sizes() {
    let directory = tempfile::tempdir().unwrap();
    let store = WindowPlacementStore::new(directory.path());
    assert_eq!(store.load(), None);

    for contents in [
        "{",
        r#"{"width": 900.0}"#,
        r#"{"width": 0.0, "height": 650.0}"#,
        r#"{"width": 900.0, "height": 650.0, "position": {"x": 20.0}}"#,
    ] {
        fs::write(&store.path, contents).unwrap();
        assert_eq!(store.load(), None);
    }
}

#[test]
fn selects_the_secondary_display_at_either_scale() {
    let placement = WindowPlacement {
        width: 800.0,
        height: 600.0,
        position: Some(LogicalPosition::new(1600.0, 100.0)),
    };

    // The primary display ends at 1440 points, even though it is 2880 pixels wide.
    assert!(!placement.center_is_on_display(
        PhysicalPosition::new(0, 0),
        PhysicalSize::new(2880, 1800),
        2.0,
    ));
    for scale in [1.0, 2.0] {
        assert!(placement.center_is_on_display(
            LogicalPosition::new(1440.0, 0.0).to_physical(scale),
            LogicalSize::new(1920.0, 1080.0).to_physical(scale),
            scale,
        ));
    }
}

#[test]
fn assigns_a_center_on_a_shared_edge_to_only_one_display() {
    let placement = WindowPlacement {
        width: 800.0,
        height: 600.0,
        position: Some(LogicalPosition::new(100.0, -300.0)),
    };

    assert!(!placement.center_is_on_display(
        PhysicalPosition::new(0, -1800),
        PhysicalSize::new(2880, 1800),
        2.0,
    ));
    assert!(placement.center_is_on_display(
        PhysicalPosition::new(0, 0),
        PhysicalSize::new(1920, 1080),
        1.0,
    ));
}

#[test]
fn fits_the_current_screen_and_window_minimum() {
    let placement = WindowPlacement {
        width: 1200.0,
        height: 300.0,
        position: Some(LogicalPosition::new(2000.0, -60.0)),
    };
    let area = LogicalRect {
        position: LogicalPosition::new(0.0, 25.0),
        size: PhysicalSize::new(1920, 1080).to_logical(2.0),
    };

    assert_eq!(
        placement.fit(MINIMUM, area),
        WindowPlacement {
            width: 960.0,
            height: 420.0,
            position: Some(LogicalPosition::new(0.0, 25.0)),
        }
    );
}

#[test]
fn preserves_positions_on_displays_left_of_the_main_screen() {
    let placement = WindowPlacement {
        width: 900.5,
        height: 650.0,
        position: Some(LogicalPosition::new(-1150.5, 120.0)),
    };
    let area = LogicalRect {
        position: LogicalPosition::new(-1440.0, 24.0),
        size: LogicalSize::new(1440.0, 850.0),
    };
    assert_eq!(placement.fit(MINIMUM, area), placement);
}

#[test]
fn moves_a_window_from_a_disconnected_display_back_onto_the_screen() {
    let placement = WindowPlacement {
        width: 800.0,
        height: 600.0,
        position: Some(LogicalPosition::new(-1150.0, 940.0)),
    };
    let area = LogicalRect {
        position: LogicalPosition::new(60.0, 25.0),
        size: LogicalSize::new(1380.0, 850.0),
    };
    assert_eq!(
        placement.fit(MINIMUM, area).position,
        Some(LogicalPosition::new(60.0, 275.0))
    );
}
