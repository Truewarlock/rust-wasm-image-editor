//! Image decoding, editing and encoding. Knows nothing about the web.
#![forbid(unsafe_code)]

mod blur;
mod color;
mod decode;
mod encode;
mod error;
mod pixels;
mod render;
mod resize;
mod state;

pub use decode::{Decoded, Format, Limits, Warning, decode};
pub use encode::{encode_jpeg, encode_png};
pub use error::{EngineError, Result};
pub use pixels::Pixels;
pub use render::{PreviewSource, render_full, render_preview};
pub use state::{EditState, MAX_REDACTIONS, Rect, Size};
