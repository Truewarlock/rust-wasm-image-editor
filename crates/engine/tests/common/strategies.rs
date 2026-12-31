//! Random images and edits for property tests.
use crate::common::Rng;
use engine::{EditState, Pixels, Rect, Size};
use proptest::prelude::*;

pub fn image() -> impl Strategy<Value = Pixels> {
    (1u32..90, 1u32..90, any::<u64>(), any::<bool>()).prop_map(|(w, h, seed, opaque)| {
        let mut rng = Rng(seed);
        let mut data: Vec<u8> = (0..w * h * 4).map(|_| rng.next() as u8).collect();
        if opaque {
            data.iter_mut().skip(3).step_by(4).for_each(|a| *a = 255);
        }
        Pixels::new(w, h, data)
    })
}

pub fn rect() -> impl Strategy<Value = Rect> {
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
pub fn any_state() -> impl Strategy<Value = EditState> {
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
