//! Stacked layers: blending, placement, and what must never reach an export.
mod common;
#[path = "common/strategies.rs"]
mod strategies;
use common::{Rng, fixture};
use engine::{
    DocumentState, EditState, Layer, Limits, MAX_LAYERS, Pixels, PreviewSource, Rect, Size,
    Workspace, encode_jpeg, encode_png, render_full, render_preview,
};
use proptest::prelude::*;
use strategies::{any_state, image, rect};

const WHOLE: Rect = Rect { x: 0.0, y: 0.0, w: 1.0, h: 1.0 };

fn layer(source: u32, frame: Rect) -> Layer {
    Layer { source, visible: true, opacity: 100.0, frame, edit: EditState::default() }
}

fn document(width: u32, height: u32, layers: Vec<Layer>) -> DocumentState {
    DocumentState { canvas: Size { width, height }, layers, crop: None, resize: None }
}

/// Opens each image under its index. PNG keeps the pixels exactly.
fn workspace(images: &[&Pixels]) -> Workspace {
    let mut workspace = Workspace::default();
    for (id, image) in images.iter().enumerate() {
        workspace.add(id as u32, &encode_png(image).unwrap(), &Limits::default()).unwrap();
    }
    workspace
}

fn random_image(seed: u64, w: u32, h: u32, opaque: bool) -> Pixels {
    let mut rng = Rng(seed);
    let mut data: Vec<u8> = (0..w * h * 4).map(|_| rng.next() as u8).collect();
    if opaque {
        data.iter_mut().skip(3).step_by(4).for_each(|a| *a = 255);
    }
    Pixels::new(w, h, data)
}

fn smooth(w: u32, h: u32, phase: f64) -> Pixels {
    let mut data = Vec::new();
    for y in 0..h {
        for x in 0..w {
            let (fx, fy) = (f64::from(x) / f64::from(w), f64::from(y) / f64::from(h));
            for c in 0..3 {
                let v = 128.0 + 90.0 * (fx * 8.0 + phase + f64::from(c)).sin() * (fy * 6.0).cos();
                data.push(v as u8);
            }
            data.push(255);
        }
    }
    Pixels::new(w, h, data)
}

fn at(p: &Pixels, x: u32, y: u32) -> [u8; 4] {
    let i = ((y * p.width + x) * 4) as usize;
    p.data[i..i + 4].try_into().unwrap()
}

fn mean_difference(a: &Pixels, b: &Pixels) -> f64 {
    assert_eq!((a.width, a.height), (b.width, b.height));
    let sum: u64 = a.data.iter().zip(&b.data).map(|(a, b)| u64::from(a.abs_diff(*b))).sum();
    sum as f64 / a.data.len() as f64
}

#[test]
fn blending_matches_reference() {
    for (seed, opaque) in [(1, true), (2, false)] {
        let (below, above) = (random_image(seed, 70, 50, opaque), random_image(9, 70, 50, false));
        let workspace = workspace(&[&below, &above]);
        for opacity in [100.0, 99.0, 50.0, 12.5, 1.0] {
            let top = Layer { opacity, ..layer(1, WHOLE) };
            let got = workspace.render(&document(70, 50, vec![layer(0, WHOLE), top])).unwrap();
            for (i, got) in got.data.chunks(4).enumerate() {
                let (b, t) = (&below.data[i * 4..][..4], &above.data[i * 4..][..4]);
                let ta = f64::from(t[3]) / 255.0 * opacity / 100.0;
                let ba = f64::from(b[3]) / 255.0 * (1.0 - ta);
                let alpha = ta + ba;
                assert!((f64::from(got[3]) - (alpha * 255.0).round()).abs() <= 1.0);
                if alpha == 0.0 {
                    continue;
                }
                for c in 0..3 {
                    let e = (f64::from(t[c]) * ta + f64::from(b[c]) * ba) / alpha;
                    let d = (f64::from(got[c]) - e.round()).abs();
                    assert!(d <= 1.0, "opacity {opacity}, pixel {i}: {} for {e}", got[c]);
                }
            }
        }
    }
}

#[test]
fn an_unscaled_layer_lands_exactly_and_touches_nothing_else() {
    let (below, above) = (random_image(1, 40, 30, false), random_image(2, 10, 6, true));
    let workspace = workspace(&[&below, &above]);
    // Also partly outside, on every side.
    for (left, top) in [(5i32, 7i32), (-4, -3), (35, 28), (0, 0), (40, 0), (-10, 5)] {
        let frame = Rect {
            x: f64::from(left) / 40.0,
            y: f64::from(top) / 30.0,
            w: 10.0 / 40.0,
            h: 6.0 / 30.0,
        };
        let out =
            workspace.render(&document(40, 30, vec![layer(0, WHOLE), layer(1, frame)])).unwrap();
        for y in 0..30i32 {
            for x in 0..40i32 {
                let inside = (left..left + 10).contains(&x) && (top..top + 6).contains(&y);
                let (px, py) = (x as u32, y as u32);
                let expected = if inside {
                    at(&above, (x - left) as u32, (y - top) as u32)
                } else {
                    at(&below, px, py)
                };
                // The colour of a fully transparent pixel can't be seen, and isn't kept.
                let expected = if expected[3] == 0 { [0; 4] } else { expected };
                assert_eq!(at(&out, px, py), expected, "layer at {left},{top}, pixel {x},{y}");
            }
        }
    }
}

#[test]
fn order_visibility_and_parts_are_respected() {
    let colours = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]];
    let images = colours.map(|c| Pixels::new(8, 8, c.repeat(64)));
    let workspace = workspace(&[&images[0], &images[1], &images[2]]);
    let mut state = document(8, 8, vec![layer(0, WHOLE), layer(1, WHOLE), layer(2, WHOLE)]);
    assert_eq!(at(&workspace.render(&state).unwrap(), 3, 3), colours[2]);
    state.layers.swap(1, 2);
    assert_eq!(at(&workspace.render(&state).unwrap(), 3, 3), colours[1]);
    state.layers[2].visible = false;
    assert_eq!(at(&workspace.render(&state).unwrap(), 3, 3), colours[2]);
    state.layers.iter_mut().for_each(|l| l.visible = false);
    assert_eq!(at(&workspace.render(&state).unwrap(), 3, 3), [0; 4]);

    // A copied area shows that part of the image, unscaled.
    let source = random_image(4, 16, 16, true);
    let workspace = self::workspace(&[&source]);
    let mut copy = layer(0, Rect { x: 0.5, y: 0.5, w: 0.25, h: 0.25 });
    copy.edit.crop = Some(Rect { x: 0.25, y: 0.0, w: 0.25, h: 0.25 });
    let out = workspace.render(&document(16, 16, vec![layer(0, WHOLE), copy])).unwrap();
    assert_eq!(at(&out, 8, 8), at(&source, 4, 0));
    assert_eq!(at(&out, 11, 11), at(&source, 7, 3));
    assert_eq!(at(&out, 12, 12), at(&source, 12, 12));
}

/// Only the visible part of an enlarged layer is made. That must not show.
#[test]
fn cutting_a_layer_to_the_visible_part_changes_nothing() {
    let (below, above) = (smooth(200, 160, 0.0), smooth(150, 110, 2.0));
    let workspace = workspace(&[&below, &above]);
    for (blur, sharpen) in [(0.0, 0.0), (2.0, 0.0), (9.0, 40.0)] {
        let mut top = layer(1, Rect { x: -0.5, y: -0.7, w: 2.4, h: 2.6 });
        (top.edit.blur, top.edit.sharpen) = (blur, sharpen);
        let cut =
            workspace.render(&document(200, 160, vec![layer(0, WHOLE), top.clone()])).unwrap();
        // The same layer on its own terms, at the same size, without anything cut off.
        let edit = EditState { resize: Some(Size { width: 480, height: 416 }), ..top.edit };
        let all = render_full(&above, &edit).unwrap();
        for y in 0..160 {
            for x in 0..200 {
                let (a, b) = (at(&cut, x, y), at(&all, x + 100, y + 112));
                assert!(a.iter().zip(b).all(|(a, b)| a.abs_diff(b) <= 1), "{x},{y}: {a:?} {b:?}");
            }
        }
    }
}

#[test]
fn preview_looks_like_a_reduced_export() {
    let (below, above) = (smooth(900, 600, 0.0), smooth(700, 700, 2.0));
    let mut workspace = workspace(&[&below, &above]);
    let mut top = layer(1, Rect { x: 0.3, y: -0.2, w: 0.5, h: 0.75 });
    top.opacity = 70.0;
    (top.edit.blur, top.edit.exposure) = (6.0, 0.5);
    let plain = document(900, 600, vec![layer(0, WHOLE), top]);
    let cropped =
        DocumentState { crop: Some(Rect { x: 0.2, y: 0.1, w: 0.6, h: 0.6 }), ..plain.clone() };
    let resized =
        DocumentState { resize: Some(Size { width: 1200, height: 900 }), ..cropped.clone() };
    for state in [plain, cropped, resized] {
        let preview = workspace.preview(&state, 300).unwrap();
        assert!(preview.width.max(preview.height) <= 300);
        let size = Size { width: preview.width, height: preview.height };
        let reduce = EditState { resize: Some(size), ..EditState::default() };
        let reduced = render_full(&workspace.render(&state).unwrap(), &reduce).unwrap();
        let mean = mean_difference(&preview, &reduced);
        assert!(mean < 2.5, "mean difference {mean}");
    }
}

#[test]
fn images_share_one_limit_and_a_failed_add_changes_nothing() {
    let big = encode_png(&Pixels::new(7000, 7000, vec![255; 7000 * 7000 * 4])).unwrap();
    let mut workspace = Workspace::default();
    let limits = Limits::default();
    workspace.add(1, &big, &limits).unwrap();
    workspace.add(2, &big, &limits).unwrap();
    let error = workspace.add(3, &big, &limits).unwrap_err();
    assert_eq!(error.code(), "too_large");
    assert!(error.to_string().contains("together"), "{error}");
    assert_eq!(workspace.add(4, b"nonsense", &limits).unwrap_err().code(), "unsupported_format");
    assert_eq!(
        workspace.add(1, &fixture("plain.png"), &limits).unwrap_err().code(),
        "invalid_state"
    );
    let both = document(64, 48, vec![layer(1, WHOLE), layer(2, WHOLE)]);
    workspace.render(&both).unwrap();

    workspace.retain(&[1]);
    assert_eq!(workspace.render(&both).unwrap_err().code(), "invalid_state");
    workspace.add(3, &big, &limits).unwrap();
}

#[test]
fn invalid_documents_are_rejected() {
    let good = document(8, 8, vec![layer(0, WHOLE)]);
    good.validate(&Limits::default()).unwrap();
    let mut bad: Vec<DocumentState> = Vec::new();
    let mut add = |change: &dyn Fn(&mut DocumentState)| {
        let mut state = good.clone();
        change(&mut state);
        bad.push(state);
    };
    add(&|s| s.layers.clear());
    add(&|s| s.layers = vec![layer(0, WHOLE); MAX_LAYERS + 1]);
    add(&|s| s.canvas.width = 0);
    add(&|s| s.canvas = Size { width: 16_000, height: 16_000 });
    add(&|s| s.resize = Some(Size { width: 20_000, height: 1 }));
    add(&|s| s.crop = Some(Rect { w: 0.0, ..WHOLE }));
    add(&|s| s.layers[0].edit.resize = Some(Size { width: 5, height: 5 }));
    add(&|s| s.layers[0].edit.exposure = 3.0);
    add(&|s| {
        s.layers[0].opacity = 99.0;
        s.layers[0].edit.redactions = vec![WHOLE];
    });
    for v in [f64::NAN, f64::INFINITY, -1.0, 101.0] {
        add(&|s| s.layers[0].opacity = v);
        add(&|s| s.layers[0].frame.w = v);
        add(&|s| s.layers[0].frame.h = v);
    }
    for v in [f64::NAN, f64::NEG_INFINITY, -101.0, 101.0] {
        add(&|s| s.layers[0].frame.x = v);
        add(&|s| s.layers[0].frame.y = v);
    }
    add(&|s| s.layers[0].frame.w = 0.0);
    for state in bad {
        let error = state.validate(&Limits::default()).unwrap_err();
        assert_eq!(error.code(), "invalid_state", "{state:?}");
    }
}

/// A layer anywhere, with any edits.
fn any_layer(sources: u32) -> impl Strategy<Value = Layer> {
    let place = || prop_oneof![Just(0.0), Just(-0.5), -1.5..1.5f64, -100.0..100.0f64];
    let length = || prop_oneof![Just(1.0), Just(1e-9), 0.01..3.0f64, Just(100.0)];
    let opacity = prop_oneof![Just(100.0), Just(0.0), 0.0..100.0f64];
    (0..sources, any::<bool>(), opacity, (place(), place(), length(), length()), any_state())
        .prop_map(|(source, visible, opacity, (x, y, w, h), edit)| Layer {
            source,
            visible,
            opacity: if edit.redactions.is_empty() { opacity } else { 100.0 },
            frame: Rect { x, y, w, h },
            edit: EditState { resize: None, ..edit },
        })
}

fn any_document(sources: u32) -> impl Strategy<Value = DocumentState> {
    let size = || (1u32..150, 1u32..150).prop_map(|(width, height)| Size { width, height });
    let layers = prop::collection::vec(any_layer(sources), 1..5);
    (size(), layers, prop::option::of(rect()), prop::option::of(size()))
        .prop_map(|(canvas, layers, crop, resize)| DocumentState { canvas, layers, crop, resize })
}

fn same_exports(a: &Pixels, b: &Pixels) -> bool {
    encode_png(a).unwrap() == encode_png(b).unwrap()
        && encode_jpeg(a, 90, [255; 3]).unwrap() == encode_jpeg(b, 90, [255; 3]).unwrap()
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(1000))]

    #[test]
    fn one_layer_gives_the_same_bytes_as_a_single_image(image in image(), edit in any_state(), max_edge in 1u32..120) {
        let turned = edit.quarter_turns % 2 == 1;
        let (w, h) = if turned { (image.height, image.width) } else { (image.width, image.height) };
        let mut only = layer(0, WHOLE);
        only.edit = EditState { crop: None, resize: None, ..edit.clone() };
        let state = DocumentState { crop: edit.crop, resize: edit.resize, ..document(w, h, vec![only]) };
        let mut workspace = workspace(&[&image]);
        prop_assert!(workspace.render(&state).unwrap() == render_full(&image, &edit).unwrap());
        let source = PreviewSource::new(&image, max_edge).unwrap();
        prop_assert!(workspace.preview(&state, max_edge).unwrap() == render_preview(&source, &edit).unwrap());
    }

    /// Previews reuse layers from the one before. The result must not depend on that.
    #[test]
    fn valid_documents_never_panic_and_previews_do_not_depend_on_history(
        a in image(), b in image(), first in any_document(2), x in -1.0..1.0f64, max_edge in 1u32..120,
    ) {
        let mut reused = workspace(&[&a, &b]);
        let mut second = first.clone();
        second.layers[0].frame.x = x;
        for state in [&first, &second, &first] {
            let out = reused.render(state).unwrap();
            if let Some(size) = state.resize {
                prop_assert_eq!((out.width, out.height), (size.width, size.height));
            }
            let preview = reused.preview(state, max_edge).unwrap();
            prop_assert!(preview.width.max(preview.height) <= max_edge);
            prop_assert!(preview == workspace(&[&a, &b]).preview(state, max_edge).unwrap());
        }
    }

    /// Neither hidden layers nor pixels under a box may influence a single exported byte.
    #[test]
    fn hidden_and_redacted_pixels_never_reach_the_export(
        a in image(), b in image(), state in any_document(2), boxes in prop::collection::vec(rect(), 1..4), seed in any::<u64>(),
    ) {
        // Image 0 is only used by hidden layers, image 1 always has boxes.
        let mut state = state;
        for l in &mut state.layers {
            if l.source == 0 {
                l.visible = false;
            } else {
                (l.opacity, l.edit.redactions) = (100.0, boxes.clone());
                (l.edit.quarter_turns, l.edit.flip_h, l.edit.flip_v) = (0, false, false);
            }
        }
        let white = Pixels::new(b.width, b.height, vec![255; b.data.len()]);
        let covered = render_full(&white, &EditState { redactions: boxes, ..EditState::default() }).unwrap();
        let mut rng = Rng(seed);
        let mut changed = b.clone();
        for (p, c) in changed.data.chunks_mut(4).zip(covered.data.chunks(4)) {
            if c == [0, 0, 0, 255] {
                p.fill_with(|| rng.next() as u8);
            }
        }
        let other = random_image(seed, a.width, a.height, false);
        let before = workspace(&[&a, &b]).render(&state).unwrap();
        let after = workspace(&[&other, &changed]).render(&state).unwrap();
        prop_assert!(same_exports(&before, &after));
    }
}
