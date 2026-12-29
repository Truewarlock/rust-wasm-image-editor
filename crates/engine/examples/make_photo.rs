//! Writes a large photo-like JPEG for measurements and browser tests.
//! Usage: cargo run --release --example make_photo -- OUT.jpg WIDTH HEIGHT SEED
use engine::{Pixels, encode_jpeg};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let [_, out, width, height, seed] = args.as_slice() else {
        eprintln!("usage: make_photo OUT.jpg WIDTH HEIGHT SEED");
        std::process::exit(2);
    };
    let (w, h, seed): (u32, u32, u32) = (
        width.parse().expect("width"),
        height.parse().expect("height"),
        seed.parse().expect("seed"),
    );
    let mut noise = seed.wrapping_mul(2_654_435_769) | 1;
    // Waves per axis are looked up, so 50 megapixels take a moment, not a minute.
    let wave = |len: u32, cycles: f32, phase: f32| -> Vec<f32> {
        (0..len).map(|i| (i as f32 / len as f32 * cycles + phase).sin()).collect()
    };
    let phase = seed as f32 * 0.7;
    let columns = [wave(w, 9.0, phase), wave(w, 31.0, phase + 1.0), wave(w, 170.0, phase + 2.0)];
    let rows = [wave(h, 7.0, phase), wave(h, 23.0, phase + 1.0), wave(h, 140.0, phase + 2.0)];
    let mut data = Vec::with_capacity(w as usize * h as usize * 4);
    for y in 0..h as usize {
        for x in 0..w as usize {
            // Sensor-like noise, so the JPEG has a realistic size.
            noise ^= noise << 13;
            noise ^= noise >> 17;
            noise ^= noise << 5;
            let grain = (noise % 13) as f32 - 6.0;
            let fine = columns[2][x] * rows[2][y] * 14.0;
            for c in 0..3 {
                let v = 120.0
                    + 60.0 * columns[c % 2][x] * rows[(c + 1) % 2][y]
                    + 25.0 * rows[0][y] * (c as f32 - 1.0);
                data.push((v + fine + grain) as u8);
            }
            data.push(255);
        }
    }
    let bytes = encode_jpeg(&Pixels::new(w, h, data), 90, [255; 3]).expect("encode");
    std::fs::write(out, bytes).expect("write");
}
