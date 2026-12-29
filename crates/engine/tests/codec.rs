mod common;
use common::{fixture, open};
use engine::{EngineError, Format, Limits, Pixels, Warning, decode, encode_jpeg, encode_png};

fn mean_difference(a: &Pixels, b: &Pixels) -> f64 {
    assert_eq!((a.width, a.height), (b.width, b.height));
    let sum: u64 = a.data.iter().zip(&b.data).map(|(x, y)| u64::from(x.abs_diff(*y))).sum();
    sum as f64 / a.data.len() as f64
}

fn pixel(p: &Pixels, x: u32, y: u32) -> [u8; 4] {
    let i = ((y * p.width + x) * 4) as usize;
    p.data[i..i + 4].try_into().unwrap()
}

#[test]
fn png_round_trip_is_exact() {
    for name in
        ["plain.png", "transparent.png", "grey-alpha.png", "sixteen-bit.png", "lossless.webp"]
    {
        let first = open(name).pixels;
        let again = decode(&encode_png(&first).unwrap(), &Limits::default()).unwrap();
        assert!(first == again.pixels, "{name} changed");
    }
}

#[test]
fn all_orientations_are_upright() {
    let upright = open("plain.png").pixels;
    for tag in 1..=8 {
        let png = open(&format!("orientation-{tag}.png")).pixels;
        assert!(png == upright, "png orientation {tag}");
        let jpeg = open(&format!("orientation-{tag}.jpg")).pixels;
        let diff = mean_difference(&jpeg, &upright);
        assert!(diff < 1.5, "jpeg orientation {tag}: {diff}");
    }
}

#[test]
fn every_format_opens() {
    for (name, format) in [
        ("plain.jpg", Format::Jpeg),
        ("progressive.jpg", Format::Jpeg),
        ("lossy.webp", Format::WebP),
        ("lossless.webp", Format::WebP),
        ("palette.png", Format::Png),
        ("grey.png", Format::Png),
        ("grey.jpg", Format::Jpeg),
    ] {
        let image = open(name);
        assert_eq!(image.format, format, "{name}");
        assert_eq!((image.pixels.width, image.pixels.height), (64, 48), "{name}");
        assert!(image.warnings.is_empty(), "{name}");
    }
    let plain = open("plain.png").pixels;
    assert!(mean_difference(&open("lossy.webp").pixels, &plain) < 4.0);
}

#[test]
fn transparency_is_kept() {
    let p = open("transparent.png").pixels;
    assert_eq!(pixel(&p, 0, 0)[3], 2);
    assert!(pixel(&p, 0, 47)[3] > 240);
    // WebP lossless holds the same pixels.
    assert!(open("lossless.webp").pixels == p);
}

#[test]
fn sixteen_bit_is_rounded() {
    let p = open("sixteen-bit.png").pixels;
    let round = |v: u32| ((f64::from(v) / 65535.0) * 255.0).round() as u8;
    for (x, y) in [(0, 0), (1, 1), (31, 20), (63, 47)] {
        let expected = [round(x * 1024), round(y * 1365), round(65535 - x * 1024), 255];
        assert_eq!(pixel(&p, x, y), expected);
    }
}

/// Independent f64 version of the fixture profile: P3 primaries, gamma 2.2, to sRGB.
fn wide_gamut_reference(c: [u8; 4]) -> [f64; 3] {
    let lin = [0, 1, 2].map(|i| (f64::from(c[i]) / 255.0).powf(2.2));
    let m =
        [[0.51512, 0.29198, 0.15710], [0.24120, 0.69225, 0.06657], [-0.00105, 0.04189, 0.78407]];
    let xyz = m.map(|r| r[0] * lin[0] + r[1] * lin[1] + r[2] * lin[2]);
    // D50 XYZ to linear sRGB (Bradford).
    let inv = [
        [3.1338561, -1.6168667, -0.4906146],
        [-0.9787684, 1.9161415, 0.0334540],
        [0.0719453, -0.2289914, 1.4052427],
    ];
    inv.map(|r| {
        let v = (r[0] * xyz[0] + r[1] * xyz[1] + r[2] * xyz[2]).clamp(0.0, 1.0);
        let s = if v <= 0.0031308 { v * 12.92 } else { 1.055 * v.powf(1.0 / 2.4) - 0.055 };
        s * 255.0
    })
}

#[test]
fn colour_profile_is_converted() {
    let plain = open("plain.png").pixels;
    let wide = open("wide-gamut.png");
    assert!(wide.warnings.is_empty());
    for (x, y) in [(2, 2), (60, 2), (2, 45), (60, 45)] {
        let expected = wide_gamut_reference(pixel(&plain, x, y));
        let got = pixel(&wide.pixels, x, y);
        for i in 0..3 {
            let d = (f64::from(got[i]) - expected[i]).abs();
            assert!(d <= 2.5, "({x},{y}) {got:?} vs {expected:?}");
        }
    }
    let alpha = open("transparent-wide-gamut.png").pixels;
    let straight = open("transparent.png").pixels;
    assert!(alpha.data.iter().skip(3).step_by(4).eq(straight.data.iter().skip(3).step_by(4)));
    assert!(alpha.data != straight.data);
}

#[test]
fn grey_profile_is_converted() {
    let grey = open("grey.png").pixels;
    let converted = open("grey-profile.png");
    assert!(converted.warnings.is_empty());
    // The profile is linear light, so sRGB values must be brighter.
    let v = f64::from(pixel(&grey, 5, 5)[0]) / 255.0;
    let expected = 255.0 * (1.055 * v.powf(1.0 / 2.4) - 0.055);
    let got = pixel(&converted.pixels, 5, 5);
    assert!((f64::from(got[0]) - expected).abs() <= 1.5, "{got:?} vs {expected}");
    assert!(got[0] == got[1] && got[1] == got[2]);
}

#[test]
fn damaged_profile_gives_a_warning() {
    let image = open("damaged-profile.png");
    assert_eq!(image.warnings, [Warning::ColorProfileIgnored]);
    assert!(image.pixels == open("plain.png").pixels);
}

#[test]
fn cmyk_and_unknown_files_are_unsupported() {
    for bytes in [fixture("cmyk.jpg"), b"GIF89a...".to_vec(), Vec::new()] {
        let error = decode(&bytes, &Limits::default()).unwrap_err();
        assert_eq!(error.code(), "unsupported_format");
    }
}

#[test]
fn truncated_files_do_not_panic() {
    for name in ["plain.png", "plain.jpg", "progressive.jpg", "lossy.webp", "lossless.webp"] {
        let bytes = fixture(name);
        for len in 0..bytes.len() {
            let result = decode(&bytes[..len], &Limits::default());
            // The last 12 bytes are IEND, which the decoder doesn't need.
            if name == "plain.png" && len < bytes.len() - 16 {
                assert!(result.is_err(), "{len} bytes of a PNG opened");
            }
        }
    }
}

#[test]
fn oversized_file_is_rejected() {
    let limits = Limits { max_file_bytes: 100, ..Limits::default() };
    let error = decode(&fixture("plain.png"), &limits).unwrap_err();
    assert!(matches!(error, EngineError::TooLarge(_)));
}

// ---- metadata ----

/// Markers of a JPEG up to the image data, with their payloads.
fn jpeg_segments(bytes: &[u8]) -> Vec<(u8, Vec<u8>)> {
    assert_eq!(&bytes[..2], [0xFF, 0xD8]);
    let mut at = 2;
    let mut out = Vec::new();
    loop {
        assert_eq!(bytes[at], 0xFF);
        let marker = bytes[at + 1];
        let len = usize::from(u16::from_be_bytes([bytes[at + 2], bytes[at + 3]]));
        out.push((marker, bytes[at + 4..at + 2 + len].to_vec()));
        at += 2 + len;
        if marker == 0xDA {
            // Entropy-coded data must run to one end marker with nothing after it.
            let end = bytes[at..]
                .windows(2)
                .position(|w| w[0] == 0xFF && w[1] != 0 && !(0xD0..=0xD7).contains(&w[1]));
            assert_eq!(end, Some(bytes.len() - at - 2));
            assert!(bytes.ends_with(&[0xFF, 0xD9]));
            return out;
        }
    }
}

fn png_chunks(bytes: &[u8]) -> Vec<String> {
    let mut at = 8;
    let mut out = Vec::new();
    while at < bytes.len() {
        let len = u32::from_be_bytes(bytes[at..at + 4].try_into().unwrap()) as usize;
        out.push(String::from_utf8(bytes[at + 4..at + 8].to_vec()).unwrap());
        at += 12 + len;
    }
    assert_eq!(at, bytes.len());
    out
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.windows(needle.len()).any(|w| w == needle)
}

#[test]
fn exports_contain_no_source_metadata() {
    for name in ["gps.jpg", "metadata.png"] {
        let source = fixture(name);
        assert!(contains(&source, b"SECRET-SENTINEL"), "{name} lost its metadata");
        let pixels = open(name).pixels;

        let jpeg = encode_jpeg(&pixels, 90, [255; 3]).unwrap();
        for (marker, payload) in jpeg_segments(&jpeg) {
            match marker {
                // JFIF header with no embedded thumbnail.
                0xE0 => {
                    assert!(payload.starts_with(b"JFIF\0"));
                    assert_eq!(payload.len(), 14);
                    assert_eq!(payload[12..], [0, 0]);
                }
                0xC0 | 0xC4 | 0xDA | 0xDB => {}
                other => panic!("unexpected JPEG segment {other:#x}"),
            }
        }

        let png = encode_png(&pixels).unwrap();
        for chunk in png_chunks(&png) {
            assert!(["IHDR", "IDAT", "IEND", "sRGB"].contains(&chunk.as_str()), "{chunk}");
        }

        for out in [&jpeg, &png] {
            for needle in [&b"SECRET"[..], b"Exif", b"xmpmeta", b"Photoshop", b"2026:01"] {
                assert!(!contains(out, needle));
            }
        }
    }
}

#[test]
fn jpeg_blends_onto_background() {
    let clear = Pixels::new(16, 16, vec![0; 16 * 16 * 4]);
    let bytes = encode_jpeg(&clear, 100, [255, 0, 0]).unwrap();
    let back = decode(&bytes, &Limits::default()).unwrap().pixels;
    let [r, g, b, a] = pixel(&back, 8, 8);
    assert!(r >= 252 && g <= 3 && b <= 3 && a == 255);
    for quality in [0, 101] {
        assert_eq!(encode_jpeg(&clear, quality, [0; 3]).unwrap_err().code(), "invalid_state");
    }
}
