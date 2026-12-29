mod common;
use common::Rng;
use engine::{
    EditState, Limits, Pixels, PreviewSource, Rect, Size, encode_jpeg, encode_png, render_full,
    render_preview,
};
use proptest::prelude::*;

fn image() -> impl Strategy<Value = Pixels> {
    (1u32..90, 1u32..90, any::<u64>(), any::<bool>()).prop_map(|(w, h, seed, opaque)| {
        let mut rng = Rng(seed);
        let mut data: Vec<u8> = (0..w * h * 4).map(|_| rng.next() as u8).collect();
        if opaque {
            data.iter_mut().skip(3).step_by(4).for_each(|a| *a = 255);
        }
        Pixels::new(w, h, data)
    })
}

fn rect() -> impl Strategy<Value = Rect> {
    let span = || {
        prop_oneof![
            Just((0.0, 1.0)),
            Just((1.0 - 1e-12, 1e-12)),
            (0.0..0.999f64, 0.0001..1.0f64).prop_map(|(a, l)| (a, l * (1.0 - a))),
        ]
    };
    (span(), span()).prop_map(|((x, w), (y, h))| Rect { x, y, w, h })
}

/// Any valid state, with the ends of every range much more likely than chance.
fn any_state() -> impl Strategy<Value = EditState> {
    let range =
        |lo: f64, hi: f64| prop_oneof![Just(lo), Just(hi), Just(0.0), Just(1e-300), lo..=hi];
    (
        (0u8..4, any::<bool>(), any::<bool>()),
        prop::collection::vec(rect(), 0..4),
        prop::option::of(rect()),
        prop::option::of((1u32..200, 1u32..200).prop_map(|(width, height)| Size { width, height })),
        (
            range(-2.0, 2.0),
            range(-100.0, 100.0),
            range(-100.0, 100.0),
            range(0.0, 50.0),
            range(0.0, 100.0),
        ),
    )
        .prop_map(
            |(
                (quarter_turns, flip_h, flip_v),
                redactions,
                crop,
                resize,
                (exposure, contrast, saturation, blur, sharpen),
            )| {
                EditState {
                    quarter_turns,
                    flip_h,
                    flip_v,
                    redactions,
                    crop,
                    resize,
                    exposure,
                    contrast,
                    saturation,
                    blur,
                    sharpen,
                }
            },
        )
}

fn render(image: &Pixels, change: impl FnOnce(&mut EditState)) -> Pixels {
    let mut state = EditState::default();
    change(&mut state);
    render_full(image, &state).unwrap()
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(1000))]

    #[test]
    fn neutral_state_changes_nothing(image in image()) {
        let same = render(&image, |_| ()) == image;
        prop_assert!(same);
    }

    #[test]
    fn turns_and_flips_undo_themselves(image in image()) {
        let mut turned = image.clone();
        for _ in 0..4 {
            turned = render(&turned, |s| s.quarter_turns = 1);
        }
        prop_assert!(turned == image);
        let twice = render(&render(&image, |s| s.flip_h = true), |s| s.flip_h = true);
        prop_assert!(twice == image);
        let twice = render(&render(&image, |s| s.flip_v = true), |s| s.flip_v = true);
        prop_assert!(twice == image);
        let half = render(&render(&image, |s| s.quarter_turns = 1), |s| s.quarter_turns = 1);
        prop_assert!(half == render(&image, |s| s.quarter_turns = 2));
    }

    #[test]
    fn colour_keeps_alpha(image in image(), e in -2.0..=2.0f64, c in -100.0..=100.0f64, s in -100.0..=100.0f64) {
        let out = render(&image, |x| (x.exposure, x.contrast, x.saturation) = (e, c, s));
        prop_assert!(out.data.iter().skip(3).step_by(4).eq(image.data.iter().skip(3).step_by(4)));
    }

    #[test]
    fn valid_states_never_panic(image in image(), state in any_state(), max_edge in 1u32..120) {
        state.validate(&Limits::default()).unwrap();
        let out = render_full(&image, &state).unwrap();
        if let Some(size) = state.resize {
            prop_assert_eq!((out.width, out.height), (size.width, size.height));
        }
        let source = PreviewSource::new(&image, max_edge).unwrap();
        let preview = render_preview(&source, &state).unwrap();
        prop_assert!(preview.width.max(preview.height) <= max_edge);
    }

    /// The pixels under a box must not influence a single exported byte.
    #[test]
    fn redacted_pixels_never_reach_the_export(image in image(), state in any_state(), boxes in prop::collection::vec(rect(), 1..4), seed in any::<u64>()) {
        let state = EditState { redactions: boxes, ..state };
        // Find the covered source pixels by turning only the boxes on over a white image.
        let white = Pixels::new(image.width, image.height, vec![255; image.data.len()]);
        let covered = render_full(&white, &EditState {
            quarter_turns: state.quarter_turns, flip_h: state.flip_h, flip_v: state.flip_v,
            redactions: state.redactions.clone(), ..EditState::default()
        }).unwrap();
        // Undo the flips, then the turns, to get back to source coordinates.
        let covered = render(&covered, |s| (s.flip_h, s.flip_v) = (state.flip_h, state.flip_v));
        let covered = render(&covered, |s| s.quarter_turns = (4 - state.quarter_turns) % 4);

        let mut rng = Rng(seed);
        let mut changed = image.clone();
        let mut count = 0;
        for (p, c) in changed.data.chunks_mut(4).zip(covered.data.chunks(4)) {
            if c == [0, 0, 0, 255] {
                p.fill_with(|| rng.next() as u8);
                count += 1;
            }
        }
        prop_assert!(count > 0);
        let (a, b) = (render_full(&image, &state).unwrap(), render_full(&changed, &state).unwrap());
        prop_assert!(encode_png(&a).unwrap() == encode_png(&b).unwrap());
        prop_assert!(encode_jpeg(&a, 90, [255; 3]).unwrap() == encode_jpeg(&b, 90, [255; 3]).unwrap());
    }
}

#[test]
fn invalid_states_are_rejected() {
    let good = Rect { x: 0.1, y: 0.1, w: 0.5, h: 0.5 };
    let mut bad: Vec<EditState> = Vec::new();
    let mut add = |change: &dyn Fn(&mut EditState)| {
        let mut s = EditState::default();
        change(&mut s);
        bad.push(s);
    };
    add(&|s| s.quarter_turns = 4);
    for v in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 1e9, -1e9] {
        add(&|s| s.exposure = v);
        add(&|s| s.contrast = v);
        add(&|s| s.saturation = v);
        add(&|s| s.blur = v);
        add(&|s| s.sharpen = v);
        add(&|s| s.crop = Some(Rect { x: v, ..good }));
        add(&|s| s.crop = Some(Rect { h: v, ..good }));
        add(&|s| s.redactions = vec![good, Rect { w: v, ..good }]);
    }
    add(&|s| s.blur = -0.1);
    add(&|s| s.crop = Some(Rect { w: 0.0, ..good }));
    add(&|s| s.crop = Some(Rect { w: 0.95, ..good }));
    add(&|s| s.redactions = vec![good; 101]);
    for (width, height) in [(0, 5), (5, 0), (20_000, 1), (16_000, 16_000)] {
        add(&|s| s.resize = Some(Size { width, height }));
    }
    for s in bad {
        assert_eq!(s.validate(&Limits::default()).unwrap_err().code(), "invalid_state", "{s:?}");
    }
}
