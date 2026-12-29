use serde::{Deserialize, Serialize};

use crate::decode::Limits;
use crate::error::{EngineError, Result};

/// Fractions of the image, from 0 to 1.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Size {
    pub width: u32,
    pub height: u32,
}

/// Every edit the user has made. The default changes nothing.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EditState {
    pub quarter_turns: u8,
    pub flip_h: bool,
    pub flip_v: bool,
    pub redactions: Vec<Rect>,
    pub crop: Option<Rect>,
    pub resize: Option<Size>,
    pub exposure: f64,
    pub contrast: f64,
    pub saturation: f64,
    pub blur: f64,
    pub sharpen: f64,
}

pub const MAX_REDACTIONS: usize = 100;

/// Rotating rectangles in the interface can leave tiny rounding errors.
const SLACK: f64 = 1e-9;

impl Rect {
    fn validate(&self, name: &str) -> Result<()> {
        let Self { x, y, w, h } = *self;
        let finite = [x, y, w, h].iter().all(|v| v.is_finite());
        let inside =
            |start: f64, len: f64| start >= -SLACK && len > 0.0 && start + len <= 1.0 + SLACK;
        if finite && inside(x, w) && inside(y, h) {
            Ok(())
        } else {
            Err(EngineError::InvalidState(format!(
                "the {name} rectangle is empty or outside the image"
            )))
        }
    }
}

impl EditState {
    pub fn validate(&self, limits: &Limits) -> Result<()> {
        if self.quarter_turns > 3 {
            return Err(EngineError::InvalidState("quarterTurns must be 0 to 3".into()));
        }
        for (name, value, min, max) in [
            ("exposure", self.exposure, -2.0, 2.0),
            ("contrast", self.contrast, -100.0, 100.0),
            ("saturation", self.saturation, -100.0, 100.0),
            ("blur", self.blur, 0.0, 50.0),
            ("sharpen", self.sharpen, 0.0, 100.0),
        ] {
            // Also false for NaN.
            if !(min..=max).contains(&value) {
                return Err(EngineError::InvalidState(format!(
                    "{name} must be from {min} to {max}"
                )));
            }
        }
        if self.redactions.len() > MAX_REDACTIONS {
            return Err(EngineError::InvalidState(format!(
                "at most {MAX_REDACTIONS} redactions are allowed"
            )));
        }
        for rect in &self.redactions {
            rect.validate("redaction")?;
        }
        if let Some(rect) = &self.crop {
            rect.validate("crop")?;
        }
        if let Some(size) = self.resize {
            if size.width == 0 || size.height == 0 {
                return Err(EngineError::InvalidState(
                    "the new size must be at least 1 x 1".into(),
                ));
            }
            limits
                .check_size(size.width, size.height)
                .map_err(|_| EngineError::InvalidState("the new size is too large".into()))?;
        }
        Ok(())
    }
}
