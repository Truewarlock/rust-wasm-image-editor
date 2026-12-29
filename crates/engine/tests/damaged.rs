//! Opens 100,000 randomly damaged files. Nothing may panic.
mod common;
use std::panic::catch_unwind;

use common::{Rng, fixture};
use engine::{Limits, decode, encode_png};

const FILES: &[&str] = &[
    "plain.png",
    "transparent.png",
    "palette.png",
    "sixteen-bit.png",
    "grey-alpha.png",
    "wide-gamut.png",
    "grey-profile.png",
    "metadata.png",
    "orientation-6.png",
    "plain.jpg",
    "progressive.jpg",
    "grey.jpg",
    "gps.jpg",
    "wide-gamut.jpg",
    "cmyk.jpg",
    "orientation-5.jpg",
    "lossy.webp",
    "lossless.webp",
];

fn damage(rng: &mut Rng, bytes: &mut Vec<u8>) {
    for _ in 0..=rng.below(6) {
        if bytes.len() < 16 {
            return;
        }
        // Half of the damage goes into the headers, where the interesting parsing is.
        let range = if rng.below(2) == 0 { bytes.len().min(700) } else { bytes.len() };
        let at = rng.below(range);
        match rng.below(7) {
            0 => bytes[at] ^= 1 << rng.below(8),
            1 => bytes[at] = rng.next() as u8,
            2 => bytes[at] = [0, 0xFF, 0x7F, 0x80][rng.below(4)],
            3 => bytes.truncate(at.max(12)),
            4 => {
                let end = (at + 1 + rng.below(32)).min(bytes.len());
                bytes.drain(at..end);
            }
            5 => {
                let end = (at + 1 + rng.below(32)).min(bytes.len());
                let copy = bytes[at..end].to_vec();
                bytes.splice(at..at, copy);
            }
            _ => {
                let end = (at + 4).min(bytes.len());
                for b in &mut bytes[at..end] {
                    *b = rng.next() as u8;
                }
            }
        }
    }
}

/// PNG checksums would hide most damage from the code behind them.
fn repair_png_checksums(bytes: &mut [u8]) {
    let mut at = 8;
    while at + 12 <= bytes.len() {
        let len = u32::from_be_bytes(bytes[at..at + 4].try_into().unwrap()) as usize;
        let Some(end) = at.checked_add(8 + len).filter(|e| e + 4 <= bytes.len()) else {
            return;
        };
        let crc = crc32(&bytes[at + 4..end]);
        bytes[end..end + 4].copy_from_slice(&crc.to_be_bytes());
        at = end + 4;
    }
}

fn crc32(bytes: &[u8]) -> u32 {
    !bytes.iter().fold(!0u32, |mut crc, &b| {
        crc ^= u32::from(b);
        for _ in 0..8 {
            crc = (crc >> 1) ^ (0xEDB8_8320 & (crc & 1).wrapping_neg());
        }
        crc
    })
}

/// Returns how many of the damaged files still opened.
fn run(count: u64, limits: Limits, threads: u64, seed_base: u64) -> u64 {
    let sources: Vec<_> = FILES.iter().map(|n| (*n, fixture(n))).collect();
    std::thread::scope(|scope| {
        let workers: Vec<_> = (0..threads)
            .map(|t| {
                let sources = &sources;
                scope.spawn(move || {
                    let mut opened = 0;
                    for i in (t..count).step_by(threads as usize) {
                        let seed = seed_base + i;
                        let mut rng = Rng(seed);
                        let (name, source) = &sources[rng.below(sources.len())];
                        let mut bytes = source.clone();
                        damage(&mut rng, &mut bytes);
                        if name.ends_with(".png") && rng.below(4) != 0 {
                            repair_png_checksums(&mut bytes);
                        }
                        let result = catch_unwind(|| match decode(&bytes, &limits) {
                            Ok(image) => {
                                if image.pixels.data.len() < 100_000 {
                                    encode_png(&image.pixels).unwrap();
                                }
                                1
                            }
                            Err(_) => 0,
                        });
                        opened +=
                            result.unwrap_or_else(|_| panic!("seed {seed} on {name} panicked"));
                    }
                    opened
                })
            })
            .collect();
        workers.into_iter().map(|w| w.join().unwrap()).sum()
    })
}

/// The pixel limit is lower than in the product, so damaged sizes don't cost seconds each.
#[test]
fn hundred_thousand_damaged_files() {
    let limits = Limits { max_pixels: 1_000_000, ..Limits::default() };
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get() as u64);
    let opened = run(100_000, limits, threads, 0);
    println!("100000 damaged files, {opened} still opened, no panic");
    // Guards against a test that only ever exercises the first header check.
    assert!(opened > 10_000 && opened < 90_000, "{opened} opened");
}

/// The same with the real limits. Few threads, because each file may use hundreds of megabytes.
#[test]
fn damaged_files_with_product_limits() {
    let opened = run(3_000, Limits::default(), 2, 1 << 40);
    println!("3000 damaged files with product limits, {opened} still opened");
}
