use crate::composite::{Output, Shape, blank, render_shape, shape, stack};
use crate::decode::{Decoded, Format, Limits, Warning, decode};
use crate::document::DocumentState;
use crate::error::{EngineError, Result};
use crate::pixels::Pixels;
use crate::render::{PreviewSource, fit, longest, render_full, render_preview};
use crate::state::{EditState, Rect};

/// All opened images together. WebAssembly memory is limited, and every image stays decoded.
pub const MAX_TOTAL_PIXELS: u64 = 100_000_000;

const WHOLE: Rect = Rect { x: 0.0, y: 0.0, w: 1.0, h: 1.0 };

struct Source {
    id: u32,
    original: Pixels,
    preview: Option<PreviewSource>,
}

/// What the interface needs to know about an image it opened.
#[derive(Debug, Clone)]
pub struct SourceInfo {
    pub width: u32,
    pub height: u32,
    pub format: Format,
    pub warnings: Vec<Warning>,
}

/// The opened images, and previews of the layers made from them.
#[derive(Default)]
pub struct Workspace {
    sources: Vec<Source>,
    /// Layers of the last preview, so that moving one doesn't render it again.
    rendered: Vec<(Shape, Pixels)>,
    rendered_edge: u32,
}

fn pixel_count(p: &Pixels) -> u64 {
    u64::from(p.width) * u64::from(p.height)
}

impl Workspace {
    /// Decodes an image and keeps it under `id`. A failure changes nothing.
    pub fn add(&mut self, id: u32, bytes: &[u8], limits: &Limits) -> Result<SourceInfo> {
        if self.sources.iter().any(|s| s.id == id) {
            return Err(EngineError::InvalidState("this image is already open".into()));
        }
        let used: u64 = self.sources.iter().map(|s| pixel_count(&s.original)).sum();
        let left = MAX_TOTAL_PIXELS.saturating_sub(used);
        let tight = Limits { max_pixels: limits.max_pixels.min(left), ..*limits };
        let decoded = decode(bytes, &tight).map_err(|error| match error {
            EngineError::TooLarge(_) if tight.max_pixels < limits.max_pixels => {
                EngineError::TooLarge(format!(
                    "All images together may have {} megapixels; {} are left",
                    MAX_TOTAL_PIXELS / 1_000_000,
                    left / 1_000_000
                ))
            }
            other => other,
        })?;
        let Decoded { pixels, format, warnings } = decoded;
        let info = SourceInfo { width: pixels.width, height: pixels.height, format, warnings };
        self.sources.push(Source { id, original: pixels, preview: None });
        Ok(info)
    }

    /// Frees every image that isn't listed.
    pub fn retain(&mut self, ids: &[u32]) {
        self.sources.retain(|s| ids.contains(&s.id));
        self.rendered.retain(|(shape, _)| ids.contains(&shape.source()));
    }

    fn source(&self, id: u32) -> Result<&Source> {
        self.sources
            .iter()
            .find(|s| s.id == id)
            .ok_or_else(|| EngineError::InvalidState("a layer's image is not open".into()))
    }

    /// If the picture is just one untouched-in-place image, its edits can run in a single pass.
    /// That gives the same bytes as before layers existed, and scales only once.
    fn as_single(&self, state: &DocumentState) -> Result<Option<(u32, EditState)>> {
        let mut visible = state.layers.iter().filter(|l| l.visible && l.opacity > 0.0);
        let (Some(layer), None) = (visible.next(), visible.next()) else { return Ok(None) };
        let original = &self.source(layer.source)?.original;
        let size = if layer.edit.quarter_turns % 2 == 1 {
            (original.height, original.width)
        } else {
            (original.width, original.height)
        };
        let fills = layer.frame == WHOLE
            && layer.opacity == 100.0
            && layer.edit.crop.is_none()
            && size == (state.canvas.width, state.canvas.height);
        Ok(fills.then(|| {
            let edit = EditState { crop: state.crop, resize: state.resize, ..layer.edit.clone() };
            (layer.source, edit)
        }))
    }

    /// Checks that every layer, hidden ones too, has an image.
    fn check(&self, state: &DocumentState) -> Result<()> {
        state.validate(&Limits::default())?;
        state.layers.iter().try_for_each(|l| self.source(l.source).map(|_| ()))
    }

    /// Renders at full size.
    pub fn render(&self, state: &DocumentState) -> Result<Pixels> {
        self.check(state)?;
        if let Some((id, edit)) = self.as_single(state)? {
            return render_full(&self.source(id)?.original, &edit);
        }
        let canvas = (state.canvas.width, state.canvas.height);
        let out = Output::new(canvas, state, state.resize.map(|s| (s.width, s.height)), 1.0);
        let mut picture = blank(out.size)?;
        for layer in &state.layers {
            if let Some((shape, at)) = shape(layer, &out, 0) {
                let pixels = render_shape(&self.source(layer.source)?.original, &shape, 0)?;
                stack(&mut picture, &pixels, at, layer.opacity);
            }
        }
        Ok(picture)
    }

    /// Renders the same picture from reduced copies, at most `max_edge` pixels long.
    pub fn preview(&mut self, state: &DocumentState, max_edge: u32) -> Result<Pixels> {
        self.check(state)?;
        let max_edge = max_edge.max(1);
        if self.rendered_edge != max_edge {
            self.rendered.clear();
            self.rendered_edge = max_edge;
        }
        for source in &mut self.sources {
            let used = state.layers.iter().any(|l| l.source == source.id && l.visible);
            if used && source.preview.as_ref().is_none_or(|p| p.max_edge() != max_edge) {
                source.preview = None;
                source.preview = Some(PreviewSource::new(&source.original, max_edge)?);
            }
        }
        if let Some((id, edit)) = self.as_single(state)? {
            self.rendered.clear();
            return render_preview(self.reduced(id)?, &edit);
        }

        let full = (state.canvas.width, state.canvas.height);
        let canvas = fit(full, max_edge);
        let (size, radius_scale) = match state.resize {
            Some(s) => {
                let size = fit((s.width, s.height), max_edge);
                (Some(size), longest(size) / longest((s.width, s.height)))
            }
            None => (None, longest(canvas) / longest(full)),
        };
        let out = Output::new(canvas, state, size, radius_scale);
        let mut picture = blank(out.size)?;
        let mut old = std::mem::take(&mut self.rendered);
        // Drop what isn't needed any more before making anything new.
        let shapes: Vec<_> = state.layers.iter().map(|l| shape(l, &out, max_edge)).collect();
        old.retain(|(known, _)| shapes.iter().flatten().any(|(wanted, _)| wanted == known));
        for (layer, wanted) in state.layers.iter().zip(shapes) {
            let Some((shape, at)) = wanted else { continue };
            let index = match old.iter().position(|(known, _)| *known == shape) {
                Some(index) => index,
                None => {
                    let source = self.reduced(layer.source)?;
                    let grow = u32::from(source.is_reduced());
                    let pixels = render_shape(source.pixels(), &shape, grow)?;
                    old.push((shape, pixels));
                    old.len() - 1
                }
            };
            stack(&mut picture, &old[index].1, at, layer.opacity);
        }
        self.rendered = old;
        Ok(picture)
    }

    fn reduced(&self, id: u32) -> Result<&PreviewSource> {
        let Some(preview) = &self.source(id)?.preview else { unreachable!("made by preview()") };
        Ok(preview)
    }
}
