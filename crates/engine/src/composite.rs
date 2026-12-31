//! Stacks layers: normal blending on sRGB values, with straight alpha.
use std::borrow::Cow;

use crate::document::{DocumentState, Layer};
use crate::error::{Result, try_vec};
use crate::pixels::Pixels;
use crate::render::{adjust, crop, crop_span, prepare};
use crate::resize::resize_part;
use crate::state::EditState;

/// How canvas pixels become output pixels.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Output {
    /// Canvas size before cropping. Smaller than the real one for a preview.
    canvas: (u32, u32),
    /// First canvas pixel shown.
    origin: (u32, u32),
    scale: (f64, f64),
    pub size: (u32, u32),
    /// Preview size divided by output size.
    pub radius_scale: f64,
}

impl Output {
    pub fn new(
        canvas: (u32, u32),
        state: &DocumentState,
        size: Option<(u32, u32)>,
        radius_scale: f64,
    ) -> Self {
        let ((x, w), (y, h)) = match &state.crop {
            Some(rect) => {
                (crop_span(rect.x, rect.w, canvas.0), crop_span(rect.y, rect.h, canvas.1))
            }
            None => ((0, canvas.0), (0, canvas.1)),
        };
        let size = size.unwrap_or((w, h));
        let scale = (f64::from(size.0) / f64::from(w), f64::from(size.1) / f64::from(h));
        Self { canvas, origin: (x, y), scale, size, radius_scale }
    }
}

/// Which pixels of a scaled layer are needed, and where they go. In output pixels, along one axis.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Span {
    /// Length of the whole layer.
    full: i64,
    /// Part to render, counted from the layer's start.
    from: i64,
    to: i64,
}

/// What a layer looks like once rendered. Equal shapes give equal pixels.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Shape {
    source: u32,
    edit: EditState,
    x: Span,
    y: Span,
    radius_scale: f64,
}

impl Shape {
    pub fn source(&self) -> u32 {
        self.source
    }
}

/// Rounds to whole pixels. Tiny errors in fractions must not turn 1.5 into 1.
fn whole(v: f64) -> i64 {
    ((v * 1e6).round() / 1e6).round() as i64
}

/// The layer's shape and the output position of its first rendered pixel, or None if none of it
/// can be seen. Layers no longer than `keep_whole` are never cut, so that moving one doesn't
/// change its shape.
pub(crate) fn shape(layer: &Layer, out: &Output, keep_whole: u32) -> Option<(Shape, (i64, i64))> {
    if !layer.visible || layer.opacity == 0.0 {
        return None;
    }
    // Blur and sharpening read this far beyond the visible part; resizing needs a little too.
    let blur = layer.edit.blur * out.radius_scale;
    let margin = (3.0 * blur).ceil() as i64 + 8;
    let axis = |start: f64, len: f64, canvas: u32, origin: u32, scale: f64, size: u32| {
        let canvas = f64::from(canvas);
        let first = whole((start * canvas - f64::from(origin)) * scale);
        let full = whole(len * canvas * scale).max(1);
        let size = i64::from(size);
        if first >= size || first + full <= 0 {
            return None;
        }
        let span = if full <= i64::from(keep_whole) {
            Span { full, from: 0, to: full }
        } else {
            Span { full, from: (-first - margin).max(0), to: (size - first + margin).min(full) }
        };
        Some((span, first + span.from))
    };
    let f = &layer.frame;
    let (x, left) = axis(f.x, f.w, out.canvas.0, out.origin.0, out.scale.0, out.size.0)?;
    let (y, top) = axis(f.y, f.h, out.canvas.1, out.origin.1, out.scale.1, out.size.1)?;
    let edit = layer.edit.clone();
    let radius_scale = out.radius_scale;
    Some((Shape { source: layer.source, edit, x, y, radius_scale }, (left, top)))
}

/// Renders a layer from its image. `grow` widens redactions, in pixels.
pub(crate) fn render_shape(source: &Pixels, shape: &Shape, grow: u32) -> Result<Pixels> {
    let image = prepare(source, &shape.edit, grow)?;
    let (sx, sy) = (&shape.x, &shape.y);
    let (w, h) = ((sx.to - sx.from) as u32, (sy.to - sy.from) as u32);
    let same_size = (sx.full, sy.full) == (i64::from(image.width), i64::from(image.height));
    let mut out = if same_size {
        // No scaling, so the pixels stay exactly as they are.
        match image {
            Cow::Owned(p) if (w, h) == (p.width, p.height) => p,
            image => crop(&image, sx.from as u32, sy.from as u32, w, h)?,
        }
    } else {
        let part = |span: &Span, size: u32| {
            let size = f64::from(size);
            let at = |v: i64| v as f64 / span.full as f64 * size;
            let start = at(span.from);
            (start, (at(span.to) - start).min(size - start))
        };
        let ((x, part_w), (y, part_h)) = (part(sx, image.width), part(sy, image.height));
        resize_part(&image, [x, y, part_w, part_h], w, h)?
    };
    adjust(&mut out, &shape.edit, shape.radius_scale)?;
    Ok(out)
}

/// An empty, fully transparent picture.
pub(crate) fn blank((width, height): (u32, u32)) -> Result<Pixels> {
    Ok(Pixels::new(width, height, try_vec(0, width as usize * height as usize * 4)?))
}

/// Puts `top` over `base` with its first pixel at (`left`, `upper`), which may be outside.
pub(crate) fn stack(base: &mut Pixels, top: &Pixels, (left, upper): (i64, i64), opacity: f64) {
    let overlap = |start: i64, len: u32, size: u32| {
        let from = start.clamp(0, i64::from(size));
        let to = (start + i64::from(len)).clamp(from, i64::from(size));
        (from as usize, (from - start) as usize, (to - from) as usize)
    };
    let (x, top_x, w) = overlap(left, top.width, base.width);
    let (y, top_y, h) = overlap(upper, top.height, base.height);
    if w == 0 || h == 0 {
        return;
    }
    let factor = (opacity / 100.0 / 255.0) as f32;
    let (base_w, top_w) = (base.width as usize, top.width as usize);
    let below = base.data.as_chunks_mut::<4>().0.chunks_exact_mut(base_w).skip(y).take(h);
    let above = top.data.as_chunks::<4>().0.chunks_exact(top_w).skip(top_y);
    for (below, above) in below.zip(above) {
        for (b, t) in below[x..x + w].iter_mut().zip(&above[top_x..top_x + w]) {
            *b = over(*b, *t, factor);
        }
    }
}

fn over(below: [u8; 4], above: [u8; 4], factor: f32) -> [u8; 4] {
    if above[3] == 0 {
        return below;
    }
    let a = f32::from(above[3]) * factor;
    if a >= 1.0 {
        return above;
    }
    let b = f32::from(below[3]) / 255.0 * (1.0 - a);
    let alpha = a + b;
    if alpha <= 0.0 {
        return below;
    }
    let mix = |i: usize| ((f32::from(above[i]) * a + f32::from(below[i]) * b) / alpha + 0.5) as u8;
    [mix(0), mix(1), mix(2), (alpha * 255.0 + 0.5) as u8]
}
