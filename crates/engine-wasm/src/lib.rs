//! Thin browser wrapper around `engine`. No image logic belongs here.
use engine::{EngineError, Limits, Pixels};
use serde::Serialize;
use wasm_bindgen::prelude::*;

#[derive(Serialize)]
struct ErrorObject {
    code: &'static str,
    message: String,
}

fn to_js(value: &impl Serialize) -> JsValue {
    // Plain structs of strings and numbers always serialise.
    serde_wasm_bindgen::to_value(value).unwrap_or(JsValue::NULL)
}

fn js_error(error: EngineError) -> JsValue {
    to_js(&ErrorObject { code: error.code(), message: error.to_string() })
}

#[derive(Serialize)]
struct Info {
    width: u32,
    height: u32,
    format: &'static str,
    warnings: Vec<&'static str>,
}

#[wasm_bindgen]
pub struct Editor {
    source: Pixels,
    format: &'static str,
    warnings: Vec<&'static str>,
}

#[wasm_bindgen]
impl Editor {
    pub fn load(bytes: &[u8]) -> Result<Editor, JsValue> {
        let decoded = engine::decode(bytes, &Limits::default()).map_err(js_error)?;
        Ok(Editor {
            source: decoded.pixels,
            format: decoded.format.name(),
            warnings: decoded.warnings.iter().map(|w| w.code()).collect(),
        })
    }

    pub fn info(&self) -> JsValue {
        to_js(&Info {
            width: self.source.width,
            height: self.source.height,
            format: self.format,
            warnings: self.warnings.clone(),
        })
    }
}
