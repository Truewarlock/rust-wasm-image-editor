//! Each formula against a plain f64 version, at most one level apart.
mod common;
use common::{Rng, open};
use engine::{EditState, Limits, Pixels, PreviewSource, Rect, Size, render_full, render_preview};

fn random_image(seed: u64, w: u32, h: u32, opaque: bool) -> Pixels {
    let mut rng = Rng(seed);
    let mut data: Vec<u8> = (0..w * h * 4).map(|_| rng.next() as u8).collect();
    if opaque {
        data.iter_mut().skip(3).step_by(4).for_each(|a| *a = 255);
    }
    Pixels::new(w, h, data)
}

/// Smooth shapes, edges and some noise, like a photo.
fn photo_like(w: u32, h: u32) -> Pixels {
    let mut rng = Rng(7);
    let mut data = Vec::new();
    for y in 0..h {
        for x in 0..w {
            let (fx, fy) = (f64::from(x) / f64::from(w), f64::from(y) / f64::from(h));
            let edge = if (fx * 5.0).sin() + fy * 2.0 > 1.2 { 70.0 } else { 0.0 };
            let noise = rng.below(17) as f64 - 8.0;
            for phase in [0.0, 1.3, 2.9] {
                let v = 100.0
                    + 55.0 * (fx * 9.0 + phase).sin() * (fy * 7.0 - phase).cos()
                    + edge
                    + noise;
                data.push(v.clamp(0.0, 255.0) as u8);
            }
            data.push(255);
        }
    }
    Pixels::new(w, h, data)
}

fn state(change: impl FnOnce(&mut EditState)) -> EditState {
    let mut s = EditState::default();
    change(&mut s);
    s.validate(&Limits::default()).unwrap();
    s
}

fn assert_close(got: &Pixels, expected: &[f64], what: &str) {
    assert_eq!(got.data.len(), expected.len());
    for (i, (g, e)) in got.data.iter().zip(expected).enumerate() {
        let d = (f64::from(*g) - e.clamp(0.0, 255.0).round()).abs();
        assert!(d <= 1.0, "{what}: byte {i} is {g}, expected {e}");
    }
}

fn colour_reference(p: &Pixels, exposure: f64, contrast: f64, saturation: f64) -> Vec<f64> {
    let f = if contrast <= 0.0 { 1.0 + contrast / 100.0 } else { 1.0 + 3.0 * contrast / 100.0 };
    let tone = |v: u8| {
        let x = f64::from(v) / 255.0;
        let lin = if x <= 0.04045 { x / 12.92 } else { ((x + 0.055) / 1.055).powf(2.4) };
        let lit = (lin * 2f64.powf(exposure)).clamp(0.0, 1.0);
        let x = if lit <= 0.0031308 { lit * 12.92 } else { 1.055 * lit.powf(1.0 / 2.4) - 0.055 };
        ((x - 0.5) * f + 0.5).clamp(0.0, 1.0)
    };
    p.data
        .chunks(4)
        .flat_map(|p| {
            let [r, g, b] = [tone(p[0]), tone(p[1]), tone(p[2])];
            let l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            let sat = |x: f64| (l + (x - l) * (1.0 + saturation / 100.0)) * 255.0;
            [sat(r), sat(g), sat(b), f64::from(p[3])]
        })
        .collect()
}

#[test]
fn colour_matches_reference() {
    let image = random_image(1, 61, 47, false);
    for (e, c, s) in [
        (2.0, 0.0, 0.0),
        (-2.0, 0.0, 0.0),
        (0.33, 0.0, 0.0),
        (0.0, 100.0, 0.0),
        (0.0, -100.0, 0.0),
        (0.0, 35.0, 0.0),
        (0.0, 0.0, 100.0),
        (0.0, 0.0, -100.0),
        (0.0, 0.0, 12.0),
        (0.7, 40.0, -30.0),
        (-1.2, -60.0, 80.0),
        (2.0, 100.0, 100.0),
    ] {
        let got =
            render_full(&image, &state(|x| (x.exposure, x.contrast, x.saturation) = (e, c, s)))
                .unwrap();
        assert_close(&got, &colour_reference(&image, e, c, s), &format!("colour {e} {c} {s}"));
    }
}

/// True Gaussian on premultiplied f64 values, returned as premultiplied RGBA from 0 to 255.
fn gaussian_reference(p: &Pixels, sigma: f64) -> Vec<[f64; 4]> {
    let (w, h) = (p.width as i64, p.height as i64);
    let radius = (3.0 * sigma).ceil() as i64;
    let kernel: Vec<f64> =
        (-radius..=radius).map(|i| (-(i * i) as f64 / (2.0 * sigma * sigma)).exp()).collect();
    let sum: f64 = kernel.iter().sum();
    let mut image: Vec<[f64; 4]> = p
        .data
        .chunks(4)
        .map(|p| {
            let a = f64::from(p[3]) / 255.0;
            [f64::from(p[0]) * a, f64::from(p[1]) * a, f64::from(p[2]) * a, f64::from(p[3])]
        })
        .collect();
    for (dx, dy) in [(1, 0), (0, 1)] {
        let from = image.clone();
        for y in 0..h {
            for x in 0..w {
                let mut acc = [0.0; 4];
                for (k, i) in kernel.iter().zip(-radius..) {
                    let sx = (x + i * dx).clamp(0, w - 1);
                    let sy = (y + i * dy).clamp(0, h - 1);
                    for (acc, v) in acc.iter_mut().zip(from[(sy * w + sx) as usize]) {
                        *acc += v * k / sum;
                    }
                }
                image[(y * w + x) as usize] = acc;
            }
        }
    }
    image
}

fn straight(p: [f64; 4]) -> [f64; 4] {
    if p[3] < 0.5 {
        return [0.0; 4];
    }
    let s = 255.0 / p[3];
    [p[0] * s, p[1] * s, p[2] * s, p[3]]
}

#[test]
fn blur_matches_reference() {
    for opaque in [true, false] {
        let image = random_image(2, 53, 41, opaque);
        for sigma in [0.3, 1.0, 2.2, 3.0] {
            let got = render_full(&image, &state(|s| s.blur = sigma)).unwrap();
            let expected: Vec<f64> =
                gaussian_reference(&image, sigma).into_iter().flat_map(straight).collect();
            assert_close(&got, &expected, &format!("blur {sigma}"));
        }
    }
}

#[test]
fn box_blur_is_close_to_a_gaussian() {
    let image = photo_like(480, 360);
    for sigma in [5.0, 20.0, 50.0] {
        let got = render_full(&image, &state(|s| s.blur = sigma)).unwrap();
        let expected = gaussian_reference(&image, sigma);
        let total: f64 = got
            .data
            .iter()
            .zip(expected.iter().flatten())
            .enumerate()
            .filter(|(i, _)| i % 4 != 3)
            .map(|(_, (g, e))| (f64::from(*g) - e).abs())
            .sum();
        let mean = total / (got.data.len() / 4 * 3) as f64;
        println!("sigma {sigma}: mean difference {mean:.3} levels");
        assert!(mean <= 2.0, "sigma {sigma}: {mean}");
    }
}

#[test]
fn sharpen_matches_reference() {
    for opaque in [true, false] {
        let image = random_image(3, 53, 41, opaque);
        let blurred = gaussian_reference(&image, 1.0);
        for amount in [1.0, 40.0, 100.0] {
            let got = render_full(&image, &state(|s| s.sharpen = amount)).unwrap();
            let a = 1.5 * amount / 100.0;
            let expected: Vec<f64> = image
                .data
                .chunks(4)
                .zip(&blurred)
                .flat_map(|(p, b)| {
                    let s = 255.0 / b[3];
                    let sharp = |i: usize| f64::from(p[i]) + a * (f64::from(p[i]) - b[i] * s);
                    [sharp(0), sharp(1), sharp(2), f64::from(p[3])]
                })
                .collect();
            assert_close(&got, &expected, &format!("sharpen {amount}"));
        }
    }
}

#[test]
fn transparent_areas_leave_no_fringe() {
    // White on transparent green: green must never show up next to the white.
    let mut data = Vec::new();
    for y in 0..40 {
        for x in 0..40 {
            let inside = (10..30).contains(&x) && (10..30).contains(&y);
            data.extend(if inside { [255, 255, 255, 255] } else { [0, 255, 0, 0] });
        }
    }
    let image = Pixels::new(40, 40, data);
    for s in [
        state(|s| s.resize = Some(Size { width: 27, height: 23 })),
        state(|s| s.resize = Some(Size { width: 77, height: 81 })),
        state(|s| s.blur = 2.0),
        state(|s| s.blur = 6.0),
    ] {
        for p in render_full(&image, &s).unwrap().data.chunks(4) {
            // Very faint pixels can't hold an exact colour in 8 bits.
            if p[3] > 16 {
                assert!(p[0] >= 235 && p[2] >= 235, "{s:?} left {p:?}");
            }
        }
    }
}

// ---- geometry ----

fn labelled(w: u32, h: u32) -> Pixels {
    let data = (0..h).flat_map(|y| (0..w).flat_map(move |x| [x as u8, y as u8, 9, 255])).collect();
    Pixels::new(w, h, data)
}

fn at(p: &Pixels, x: u32, y: u32) -> [u8; 4] {
    let i = ((y * p.width + x) * 4) as usize;
    p.data[i..i + 4].try_into().unwrap()
}

#[test]
fn turns_are_clockwise_and_come_before_flips() {
    let image = labelled(5, 3);
    let turned = render_full(&image, &state(|s| s.quarter_turns = 1)).unwrap();
    assert_eq!((turned.width, turned.height), (3, 5));
    assert_eq!(at(&turned, 2, 0), at(&image, 0, 0), "top left goes to top right");
    assert_eq!(at(&turned, 0, 0), at(&image, 0, 2));

    let both = render_full(&image, &state(|s| (s.quarter_turns, s.flip_h) = (1, true))).unwrap();
    assert_eq!(at(&both, 0, 0), at(&image, 0, 0), "turned to the right, then mirrored back left");
    let vertical = render_full(&image, &state(|s| s.flip_v = true)).unwrap();
    assert_eq!(at(&vertical, 1, 0), at(&image, 1, 2));
}

#[test]
fn crop_rounds_to_nearest_and_redaction_outwards() {
    let image = labelled(10, 10);
    let rect = Rect { x: 0.24, y: 0.26, w: 0.3, h: 0.3 };
    let cropped = render_full(&image, &state(|s| s.crop = Some(rect))).unwrap();
    assert_eq!((cropped.width, cropped.height), (3, 3));
    assert_eq!(at(&cropped, 0, 0), [2, 3, 9, 255]);

    let redacted = render_full(&image, &state(|s| s.redactions = vec![rect])).unwrap();
    for y in 0..10 {
        for x in 0..10 {
            let inside = (2..6).contains(&x) && (2..6).contains(&y);
            let expected = if inside { [0, 0, 0, 255] } else { at(&image, x, y) };
            assert_eq!(at(&redacted, x, y), expected, "({x},{y})");
        }
    }

    let sliver = Rect { x: 1.0 - 1e-6, y: 0.0, w: 1e-6, h: 1e-6 };
    let tiny = render_full(&image, &state(|s| s.crop = Some(sliver))).unwrap();
    assert_eq!((tiny.width, tiny.height), (1, 1));
}

#[test]
fn preview_equals_export_when_nothing_is_reduced() {
    let image = open("transparent.png").pixels;
    let source = PreviewSource::new(&image, 1600).unwrap();
    let s = state(|s| {
        s.quarter_turns = 3;
        s.redactions = vec![Rect { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }];
        s.crop = Some(Rect { x: 0.05, y: 0.0, w: 0.7, h: 0.8 });
        s.exposure = 0.4;
        s.blur = 1.5;
        s.sharpen = 50.0;
    });
    assert!(render_preview(&source, &s).unwrap() == render_full(&image, &s).unwrap());
    let resized = EditState { resize: Some(Size { width: 100, height: 90 }), ..s };
    assert!(render_preview(&source, &resized).unwrap() == render_full(&image, &resized).unwrap());
}

#[test]
fn preview_looks_like_a_reduced_export() {
    let image = photo_like(900, 600);
    let source = PreviewSource::new(&image, 300).unwrap();
    for s in [
        state(|_| {}),
        state(|s| (s.exposure, s.contrast, s.saturation) = (0.5, 20.0, 30.0)),
        state(|s| s.blur = 12.0),
        state(|s| (s.quarter_turns, s.crop) = (1, Some(Rect { x: 0.1, y: 0.2, w: 0.5, h: 0.5 }))),
        state(|s| (s.resize, s.blur) = (Some(Size { width: 600, height: 600 }), 10.0)),
    ] {
        let preview = render_preview(&source, &s).unwrap();
        assert!(preview.width.max(preview.height) <= 300);
        let export = render_full(&image, &s).unwrap();
        let reduced = render_full(
            &export,
            &state(|r| r.resize = Some(Size { width: preview.width, height: preview.height })),
        )
        .unwrap();
        let sum: u64 =
            preview.data.iter().zip(&reduced.data).map(|(a, b)| u64::from(a.abs_diff(*b))).sum();
        let mean = sum as f64 / preview.data.len() as f64;
        assert!(mean < 2.5, "{s:?}: mean difference {mean}");
    }
}

#[test]
fn preview_widens_redactions_by_one_pixel() {
    let image = Pixels::new(400, 400, vec![255; 400 * 400 * 4]);
    let source = PreviewSource::new(&image, 100).unwrap();
    let s = state(|s| s.redactions = vec![Rect { x: 0.25, y: 0.25, w: 0.25, h: 0.25 }]);
    let preview = render_preview(&source, &s).unwrap();
    assert_eq!(at(&preview, 24, 24), [0, 0, 0, 255]);
    assert_eq!(at(&preview, 50, 50), [0, 0, 0, 255]);
    assert_eq!(at(&preview, 23, 24), [255; 4]);
    assert_eq!(at(&preview, 51, 50), [255; 4]);
}
