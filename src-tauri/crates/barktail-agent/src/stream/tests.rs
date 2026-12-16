use super::*;

fn file_names(count: usize) -> Vec<String> {
    let folder = "\u{1}".repeat(250);
    (0..count)
        .map(|index| format!("{folder}/{index:05}.log"))
        .collect()
}

fn responses(bytes: &[u8]) -> impl Iterator<Item = (usize, Frame)> + '_ {
    bytes
        .strip_suffix(b"\n")
        .unwrap()
        .split(|byte| *byte == b'\n')
        .map(|frame| {
            assert!(frame.len() <= MAX_FRAME_BYTES);
            (frame.len(), serde_json::from_slice(frame).unwrap())
        })
}

#[test]
fn counts_status_and_escaped_lines_against_the_update_target() {
    let files = file_names(640);
    let line = Line {
        position: Default::default(),
        source: files[0].clone(),
        text: format!("{}\\\"\n🐕", "\u{1}".repeat(16 * 1024 - 10)),
    };
    let status = Status::Watching {
        files,
        warning: None,
    };
    let mut output = Vec::new();
    write_update(
        &mut output,
        Some(&status),
        vec![Line {
            position: Default::default(),
            source: line.source.clone(),
            text: line.text.clone(),
        }],
    )
    .unwrap();

    let mut frames = responses(&output);
    let (
        size,
        Frame::Update {
            status: actual,
            lines,
        },
    ) = frames.next().unwrap()
    else {
        panic!("expected an initial update");
    };
    assert!(size <= UPDATE_TARGET_BYTES);
    assert_eq!(actual, Some(status));
    assert!(lines.is_empty());

    let (size, Frame::Update { status, lines }) = frames.next().unwrap() else {
        panic!("expected a continuation update");
    };
    assert!(size <= UPDATE_TARGET_BYTES);
    assert!(status.is_none());
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0].source, line.source);
    assert_eq!(lines[0].text, line.text);
    assert!(frames.next().is_none());
}

#[test]
fn shortens_oversized_file_lists_and_keeps_streaming_omitted_files() {
    let status = Status::Watching {
        files: file_names(12_000),
        warning: Some("One directory could not be opened.".into()),
    };
    let Status::Watching { files, warning } = &status else {
        unreachable!();
    };
    let source = files.last().unwrap();
    let mut output = Vec::new();
    write_update(
        &mut output,
        Some(&status),
        vec![Line {
            position: Default::default(),
            source: source.clone(),
            text: "an initial line".into(),
        }],
    )
    .unwrap();
    write_update(
        &mut output,
        None,
        vec![Line {
            position: Default::default(),
            source: source.clone(),
            text: "an appended line".into(),
        }],
    )
    .unwrap();

    let mut frames = responses(&output);
    let (
        size,
        Frame::Update {
            status:
                Some(Status::Watching {
                    files: kept,
                    warning: displayed_warning,
                }),
            lines,
        },
    ) = frames.next().unwrap()
    else {
        panic!("expected an initial watching status");
    };
    assert!(lines.is_empty());
    assert!(!kept.is_empty());
    assert!(kept.len() < files.len());
    assert_eq!(kept, files[..kept.len()]);
    let next_file_size = serde_json::to_vec(&files[kept.len()]).unwrap().len() + 1;
    assert!(size + next_file_size > MAX_FRAME_BYTES);
    let displayed_warning = displayed_warning.unwrap();
    assert!(displayed_warning.contains(warning.as_deref().unwrap()));
    assert!(displayed_warning.contains(FILE_LIST_WARNING));

    for text in ["an initial line", "an appended line"] {
        let (_, Frame::Update { status, lines }) = frames.next().unwrap() else {
            panic!("expected a continuation update");
        };
        assert!(status.is_none());
        assert_eq!(lines.len(), 1);
        assert_eq!(&lines[0].source, source);
        assert_eq!(lines[0].text, text);
    }
    assert!(frames.next().is_none());
}
