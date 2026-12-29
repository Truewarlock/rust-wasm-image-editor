//! Native speed at 12 megapixels. Run with: cargo bench -p engine
use std::hint::black_box;
use std::time::Duration;

use criterion::{Criterion, criterion_group, criterion_main};
use engine::{
    EditState, Limits, Pixels, PreviewSource, decode, encode_jpeg, render_full, render_preview,
};

fn photo(w: u32, h: u32) -> Pixels {
    let mut data = Vec::new();
    for y in 0..h {
        for x in 0..w {
            let v = (x / 9 + y / 7) as u8;
            data.extend([v, v.wrapping_mul(3), (x * y / 5000) as u8, 255]);
        }
    }
    Pixels::new(w, h, data)
}

fn benches(c: &mut Criterion) {
    let image = photo(4000, 3000);
    let jpeg = encode_jpeg(&image, 90, [255; 3]).unwrap();
    let source = PreviewSource::new(&image, 1600).unwrap();
    let mut group = c.benchmark_group("12mp");
    group
        .sample_size(10)
        .warm_up_time(Duration::from_millis(500))
        .measurement_time(Duration::from_secs(3));
    group.bench_function("decode jpeg", |b| {
        b.iter(|| decode(black_box(&jpeg), &Limits::default()).unwrap())
    });
    group.bench_function("reduce to 1600", |b| {
        b.iter(|| PreviewSource::new(black_box(&image), 1600).unwrap())
    });
    group.bench_function("encode jpeg", |b| {
        b.iter(|| encode_jpeg(black_box(&image), 90, [255; 3]).unwrap())
    });
    let colour =
        EditState { exposure: 0.5, contrast: 20.0, saturation: 30.0, ..EditState::default() };
    group.bench_function("colour preview", |b| {
        b.iter(|| render_preview(&source, black_box(&colour)).unwrap())
    });
    for blur in [2.0, 40.0] {
        let state = EditState { blur, ..EditState::default() };
        group.bench_function(format!("blur {blur}"), |b| {
            b.iter(|| render_full(&image, black_box(&state)).unwrap())
        });
    }
    group.finish();
}

criterion_group!(all, benches);
criterion_main!(all);
