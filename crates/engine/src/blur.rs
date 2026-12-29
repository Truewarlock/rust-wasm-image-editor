//! Gaussian blur and sharpening on premultiplied alpha, with clamped edges.
//!
//! The working buffer is 16-bit: colour times alpha (0 to 255 * 255) fits exactly, and it needs
//! half the memory of `f32`, which matters at 50 megapixels.

use crate::error::{Result, try_vec};
use crate::pixels::Pixels;

/// Below this a Gaussian doesn't move any 8-bit value.
const NEGLIGIBLE_SIGMA: f64 = 0.05;
/// From here on, three box passes replace the true kernel.
const MAX_KERNEL_SIGMA: f64 = 3.0;
/// Pixels handled side by side in vertical box passes.
const STRIP: usize = 16;

type Wide = [u16; 4];

pub fn blur(pixels: &mut Pixels, sigma: f64) -> Result<()> {
    if sigma < NEGLIGIBLE_SIGMA {
        return Ok(());
    }
    let mut wide = premultiply(pixels)?;
    let (w, h) = (pixels.width as usize, pixels.height as usize);
    if sigma <= MAX_KERNEL_SIGMA {
        gaussian(&mut wide, w, h, sigma, |y, row| {
            let out = pixels.data[y * w * 4..][..w * 4].as_chunks_mut::<4>().0;
            for (out, p) in out.iter_mut().zip(row) {
                *out = unpremultiply(*p);
            }
        });
    } else {
        box_blur(&mut wide, w, h, sigma);
        for (out, p) in pixels.data.as_chunks_mut::<4>().0.iter_mut().zip(&wide) {
            *out = unpremultiply(p.map(f32::from));
        }
    }
    Ok(())
}

/// Unsharp mask: `x + amount * (x - blur(x))`. Alpha is kept.
pub fn sharpen(pixels: &mut Pixels, sigma: f64, amount: f64) -> Result<()> {
    if sigma < NEGLIGIBLE_SIGMA || amount == 0.0 {
        return Ok(());
    }
    let mut wide = premultiply(pixels)?;
    let (w, h) = (pixels.width as usize, pixels.height as usize);
    let amount = amount as f32;
    gaussian(&mut wide, w, h, sigma, |y, row| {
        let out = pixels.data[y * w * 4..][..w * 4].as_chunks_mut::<4>().0;
        for (out, p) in out.iter_mut().zip(row) {
            let scale = if p[3] > 0.0 { 255.0 / p[3] } else { 0.0 };
            for i in 0..3 {
                let x = f32::from(out[i]);
                let blurred = (p[i] * scale).min(255.0);
                out[i] = (x + amount * (x - blurred) + 0.5) as u8;
            }
        }
    });
    Ok(())
}

fn premultiply(pixels: &Pixels) -> Result<Vec<Wide>> {
    let mut wide = try_vec([0u16; 4], pixels.data.len() / 4)?;
    for (out, &[r, g, b, a]) in wide.iter_mut().zip(pixels.data.as_chunks::<4>().0) {
        let a = u16::from(a);
        *out = [u16::from(r) * a, u16::from(g) * a, u16::from(b) * a, 255 * a];
    }
    Ok(wide)
}

fn unpremultiply(p: [f32; 4]) -> [u8; 4] {
    let alpha = (p[3] / 255.0 + 0.5) as u8;
    if alpha == 0 {
        return [0; 4];
    }
    let scale = 255.0 / p[3];
    [(p[0] * scale + 0.5) as u8, (p[1] * scale + 0.5) as u8, (p[2] * scale + 0.5) as u8, alpha]
}

/// Weights from the centre outwards, summing to 1 over the full symmetric kernel.
fn half_kernel(sigma: f64) -> Vec<f32> {
    let radius = (3.0 * sigma).ceil() as usize;
    let weights: Vec<f64> =
        (0..=radius).map(|i| (-((i * i) as f64) / (2.0 * sigma * sigma)).exp()).collect();
    let sum = weights[0] + 2.0 * weights[1..].iter().sum::<f64>();
    weights.iter().map(|v| (v / sum) as f32).collect()
}

/// Separable convolution. Finished rows go to `emit`; `buf` is left with the horizontal pass.
fn gaussian(
    buf: &mut [Wide],
    w: usize,
    h: usize,
    sigma: f64,
    mut emit: impl FnMut(usize, &[[f32; 4]]),
) {
    let kernel = half_kernel(sigma);
    let radius = kernel.len() - 1;

    let mut padded = vec![[0f32; 4]; w + 2 * radius];
    for row in buf.chunks_exact_mut(w) {
        for (i, out) in padded.iter_mut().enumerate() {
            *out = row[i.saturating_sub(radius).min(w - 1)].map(f32::from);
        }
        for (x, out) in row.iter_mut().enumerate() {
            let window = &padded[x..=x + 2 * radius];
            let mut acc = window[radius].map(|v| v * kernel[0]);
            for (i, &k) in kernel.iter().enumerate().skip(1) {
                let (a, b) = (window[radius - i], window[radius + i]);
                for c in 0..4 {
                    acc[c] += (a[c] + b[c]) * k;
                }
            }
            *out = acc.map(|v| (v + 0.5) as u16);
        }
    }

    let mut acc = vec![[0f32; 4]; w];
    for y in 0..h {
        let centre = &buf[y * w..][..w];
        for (acc, p) in acc.iter_mut().zip(centre) {
            *acc = p.map(|v| f32::from(v) * kernel[0]);
        }
        for (i, &k) in kernel.iter().enumerate().skip(1) {
            let above = &buf[y.saturating_sub(i) * w..][..w];
            let below = &buf[(y + i).min(h - 1) * w..][..w];
            for ((acc, a), b) in acc.iter_mut().zip(above).zip(below) {
                for c in 0..4 {
                    acc[c] += (f32::from(a[c]) + f32::from(b[c])) * k;
                }
            }
        }
        emit(y, &acc);
    }
}

/// Radii of three box filters whose combined variance is closest to the Gaussian's.
fn box_radii(sigma: f64) -> [usize; 3] {
    let n = 3.0;
    let ideal = (12.0 * sigma * sigma / n + 1.0).sqrt();
    let mut lower = ideal.floor();
    if lower % 2.0 == 0.0 {
        lower -= 1.0;
    }
    let small = (12.0 * sigma * sigma - n * lower * lower - 4.0 * n * lower - 3.0 * n)
        / (-4.0 * lower - 4.0);
    let small = small.round() as usize;
    let radius = (lower as usize - 1) / 2;
    std::array::from_fn(|i| if i < small { radius } else { radius + 1 })
}

fn box_blur(buf: &mut [Wide], w: usize, h: usize, sigma: f64) {
    let radii = box_radii(sigma);

    let mut from = vec![[[0u16; 4]; 1]; w];
    let mut to = from.clone();
    for row in buf.chunks_exact_mut(w) {
        for (line, p) in from.iter_mut().zip(row.iter()) {
            line[0] = *p;
        }
        for radius in radii {
            box_pass(&from, &mut to, radius);
            std::mem::swap(&mut from, &mut to);
        }
        for (p, line) in row.iter_mut().zip(&from) {
            *p = line[0];
        }
    }

    let mut from = vec![[[0u16; 4]; STRIP]; h];
    let mut to = from.clone();
    for x in (0..w).step_by(STRIP) {
        let width = STRIP.min(w - x);
        for (y, line) in from.iter_mut().enumerate() {
            line[..width].copy_from_slice(&buf[y * w + x..][..width]);
        }
        for radius in radii {
            box_pass(&from, &mut to, radius);
            std::mem::swap(&mut from, &mut to);
        }
        for (y, line) in from.iter().enumerate() {
            buf[y * w + x..][..width].copy_from_slice(&line[..width]);
        }
    }
}

/// One running-sum pass over `N` independent lines. Sums are integers, so errors never build up.
fn box_pass<const N: usize>(from: &[[Wide; N]], to: &mut [[Wide; N]], radius: usize) {
    let last = from.len() - 1;
    let scale = 1.0 / (2 * radius + 1) as f32;
    let mut sum = [[0u32; 4]; N];
    for i in 0..=2 * radius {
        let line = &from[i.saturating_sub(radius).min(last)];
        for (sum, p) in sum.iter_mut().zip(line) {
            for c in 0..4 {
                sum[c] += u32::from(p[c]);
            }
        }
    }
    for (i, out) in to.iter_mut().enumerate() {
        let enter = &from[(i + radius + 1).min(last)];
        let leave = &from[i.saturating_sub(radius)];
        for n in 0..N {
            for c in 0..4 {
                out[n][c] = (sum[n][c] as f32 * scale + 0.5) as u16;
                sum[n][c] = sum[n][c] + u32::from(enter[n][c]) - u32::from(leave[n][c]);
            }
        }
    }
}
