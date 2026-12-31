use serde::{Deserialize, Serialize};

use crate::decode::Limits;
use crate::error::{EngineError, Result};
use crate::state::{EditState, Rect, Size};

pub const MAX_LAYERS: usize = 20;
/// How far outside the canvas a layer may reach, in canvas sizes.
const MAX_REACH: f64 = 100.0;

/// One image in the stack.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Layer {
    /// Which opened image it shows.
    pub source: u32,
    pub visible: bool,
    /// 0 to 100.
    pub opacity: f64,
    /// Place on the canvas, in fractions of the canvas. May reach outside it.
    pub frame: Rect,
    /// Edits to this layer only. `crop` picks the part shown; `resize` is unused, `frame` sets the size.
    pub edit: EditState,
}

/// The whole picture. Layers are listed from bottom to top.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DocumentState {
    pub canvas: Size,
    pub layers: Vec<Layer>,
    pub crop: Option<Rect>,
    /// Size of the exported picture.
    pub resize: Option<Size>,
}

impl Layer {
    fn validate(&self, limits: &Limits) -> Result<()> {
        let invalid = |message: &str| Err(EngineError::InvalidState(message.into()));
        self.edit.validate(limits)?;
        if self.edit.resize.is_some() {
            return invalid("a layer's size is set by its frame");
        }
        if !(0.0..=100.0).contains(&self.opacity) {
            return invalid("opacity must be from 0 to 100");
        }
        // A box that only looks solid would let the layers below be recovered.
        if self.opacity < 100.0 && !self.edit.redactions.is_empty() {
            return invalid("a layer with redactions must be fully opaque");
        }
        let Rect { x, y, w, h } = self.frame;
        let near = -MAX_REACH..=MAX_REACH;
        // Also false for NaN.
        if ![x, y, w, h].iter().all(|v| near.contains(v)) || w <= 0.0 || h <= 0.0 {
            return invalid("the layer's frame is empty or too far away");
        }
        Ok(())
    }
}

impl DocumentState {
    pub fn validate(&self, limits: &Limits) -> Result<()> {
        if self.layers.is_empty() || self.layers.len() > MAX_LAYERS {
            return Err(EngineError::InvalidState(format!(
                "a picture has 1 to {MAX_LAYERS} layers"
            )));
        }
        for layer in &self.layers {
            layer.validate(limits)?;
        }
        // The rules for crop and output size are the same as for a single image.
        let sizes = |resize| EditState { crop: self.crop, resize, ..EditState::default() };
        sizes(Some(self.canvas)).validate(limits)?;
        sizes(self.resize).validate(limits)
    }
}
