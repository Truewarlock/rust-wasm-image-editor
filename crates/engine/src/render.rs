use std::borrow::Cow;

use crate::error::Result;
use crate::pixels::Pixels;
use crate::state::{EditState, Rect};
use crate::{blur, color, resize};

/// Colour of redaction boxes.
const REDACTION: [u8; 4] = [0, 0, 0, 255];

/// A reduced copy of the original, from which previews are made.
pub struct PreviewSource {
    pixels: Pixels,
    max_edge: u32,
    full: (u32, u32),
}

impl PreviewSource {
    pub fn new(original: &Pixels, max_edge: u32) -> Result<Self> {
        let full = (original.width, original.height);
        let (width, height) = fit(full, max_edge.max(1));
        Ok(Self { pixels: resize::resize(original, width, height)?, max_edge, full })
    }

    pub fn max_edge(&self) -> u32 {
        self.max_edge
    }

    pub(crate) fn pixels(&self) -> &Pixels {
        &self.pixels
    }

    /// True if neighbouring pixels of the original were mixed.
    pub(crate) fn is_reduced(&self) -> bool {
        (self.pixels.width, self.pixels.height) != self.full
    }
}

/// Renders at full size. `state` must have been validated.
pub fn render_full(original: &Pixels, state: &EditState) -> Result<Pixels> {
    render(original, state, 1.0, state.resize.map(|s| (s.width, s.height)), 0)
}

/// Renders the same edits from the reduced copy, at most `max_edge` pixels long.
pub fn render_preview(source: &PreviewSource, state: &EditState) -> Result<Pixels> {
    let reduced = &source.pixels;
    if (reduced.width, reduced.height) == source.full && state.resize.is_none() {
        return render_full(reduced, state);
    }
    let (scale, size) = match state.resize {
        Some(s) => {
            let size = fit((s.width, s.height), source.max_edge);
            (longest(size) / longest((s.width, s.height)), Some(size))
        }
        None => (longest((reduced.width, reduced.height)) / longest(source.full), None),
    };
    render(reduced, state, scale, size, u32::from(source.is_reduced()))
}

pub(crate) fn longest(size: (u32, u32)) -> f64 {
    f64::from(size.0.max(size.1))
}

pub(crate) fn fit((width, height): (u32, u32), max_edge: u32) -> (u32, u32) {
    let long = width.max(height);
    if long <= max_edge {
        return (width, height);
    }
    let scale = f64::from(max_edge) / f64::from(long);
    let side = |v: u32| ((f64::from(v) * scale).round() as u32).max(1);
    (side(width), side(height))
}

/// `radius_scale` is preview size divided by output size; `grow` widens redactions, in pixels.
fn render(
    source: &Pixels,
    state: &EditState,
    radius_scale: f64,
    size: Option<(u32, u32)>,
    grow: u32,
) -> Result<Pixels> {
    let mut image = prepare(source, state, grow)?;

    // 4. Resize.
    if let Some((w, h)) = size
        && (w, h) != (image.width, image.height)
    {
        image = Cow::Owned(resize::resize(&image, w, h)?);
    }

    let mut image = match image {
        Cow::Owned(p) => p,
        Cow::Borrowed(p) => p.try_clone()?,
    };
    adjust(&mut image, state, radius_scale)?;
    Ok(image)
}

/// Steps 1 to 3: everything before the size changes.
pub(crate) fn prepare<'a>(
    source: &'a Pixels,
    state: &EditState,
    grow: u32,
) -> Result<Cow<'a, Pixels>> {
    let mut image = Cow::Borrowed(source);

    // 1. Rotate, then flip. Flipping both ways is a half turn, so one mirror is always enough.
    let turns = (state.quarter_turns + if state.flip_v { 2 } else { 0 }) % 4;
    let mirror = state.flip_h != state.flip_v;
    if turns != 0 || mirror {
        image = Cow::Owned(image.oriented(turns, mirror)?);
    }

    // 2. Redact.
    if !state.redactions.is_empty() {
        let mut owned = match image {
            Cow::Owned(p) => p,
            Cow::Borrowed(p) => p.try_clone()?,
        };
        for rect in &state.redactions {
            redact(&mut owned, rect, grow);
        }
        image = Cow::Owned(owned);
    }

    // 3. Crop.
    if let Some(rect) = &state.crop {
        let (x, w) = crop_span(rect.x, rect.w, image.width);
        let (y, h) = crop_span(rect.y, rect.h, image.height);
        if (w, h) != (image.width, image.height) {
            image = Cow::Owned(crop(&image, x, y, w, h)?);
        }
    }

    Ok(image)
}

/// Steps 5 to 7: colour, blur, sharpen.
pub(crate) fn adjust(image: &mut Pixels, state: &EditState, radius_scale: f64) -> Result<()> {
    color::adjust(image, state.exposure, state.contrast, state.saturation);
    if state.blur > 0.0 {
        blur::blur(image, state.blur * radius_scale)?;
    }
    if state.sharpen > 0.0 {
        blur::sharpen(image, radius_scale, 1.5 * state.sharpen / 100.0)?;
    }
    Ok(())
}

fn redact(image: &mut Pixels, rect: &Rect, grow: u32) {
    // Outwards to whole pixels: never leave part of the content showing.
    let span = |start: f64, len: f64, size: u32| {
        let from = (start * f64::from(size)).floor().max(0.0) as u32;
        let to = ((start + len) * f64::from(size)).ceil().max(0.0) as u32;
        let from = from.min(size - 1);
        (from.saturating_sub(grow), to.max(from + 1).saturating_add(grow).min(size))
    };
    let (x0, x1) = span(rect.x, rect.w, image.width);
    let (y0, y1) = span(rect.y, rect.h, image.height);
    let width = image.width as usize;
    let data = image.data.as_chunks_mut::<4>().0;
    for row in data.chunks_exact_mut(width).take(y1 as usize).skip(y0 as usize) {
        row[x0 as usize..x1 as usize].fill(REDACTION);
    }
}

/// First pixel and length, rounded to the nearest pixel and at least one pixel long.
pub(crate) fn crop_span(start: f64, len: f64, size: u32) -> (u32, u32) {
    let max = f64::from(size);
    let from = ((start * max).round().max(0.0) as u32).min(size - 1);
    let to = ((start + len) * max).round().min(max) as u32;
    (from, to.max(from + 1) - from)
}

pub(crate) fn crop(image: &Pixels, x: u32, y: u32, w: u32, h: u32) -> Result<Pixels> {
    let stride = image.width as usize * 4;
    let mut data = crate::error::try_with_capacity(w as usize * h as usize * 4)?;
    for row in image.data.chunks_exact(stride).skip(y as usize).take(h as usize) {
        data.extend_from_slice(&row[x as usize * 4..][..w as usize * 4]);
    }
    Ok(Pixels::new(w, h, data))
}
