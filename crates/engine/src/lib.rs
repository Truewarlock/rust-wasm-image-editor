//! Image decoding, editing and encoding. Knows nothing about the web.
#![forbid(unsafe_code)]

mod decode;
mod encode;
mod error;
mod pixels;

pub use decode::{Decoded, Format, Limits, Warning, decode};
pub use encode::{encode_jpeg, encode_png};
pub use error::{EngineError, Result};
pub use pixels::Pixels;
