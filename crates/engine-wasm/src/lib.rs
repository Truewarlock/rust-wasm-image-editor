//! Thin browser wrapper around `engine`. No image logic belongs here.
use engine::{EditState, EngineError, Limits, Pixels, PreviewSource};
use serde::Serialize;
use wasm_bindgen::prelude::*;

#[derive(Serialize)]
struct ErrorObject {
    code: &'static str,
    message: String,
}

#[derive(Serialize)]
struct Info {
    width: u32,
    height: u32,
    format: &'static str,
    warnings: Vec<&'static str>,
}

fn to_js(value: &impl Serialize) -> JsValue {
    // Plain structs of strings and numbers always serialise.
    serde_wasm_bindgen::to_value(value).unwrap_or(JsValue::NULL)
}

fn js_error(error: EngineError) -> JsValue {
    to_js(&ErrorObject { code: error.code(), message: error.to_string() })
}

fn read_state(state: JsValue) -> Result<EditState, JsValue> {
    let state: EditState = serde_wasm_bindgen::from_value(state)
        .map_err(|e| js_error(EngineError::InvalidState(e.to_string())))?;
    state.validate(&Limits::default()).map_err(js_error)?;
    // Lets tests see a real trap. The product is built without this feature.
    #[cfg(feature = "crash-test")]
    if state.exposure == 1.25 {
        panic!("crash test");
    }
    Ok(state)
}

/// A rendered picture.
#[wasm_bindgen]
pub struct Frame {
    pixels: Pixels,
}

#[wasm_bindgen]
impl Frame {
    #[wasm_bindgen(getter)]
    pub fn width(&self) -> u32 {
        self.pixels.width
    }

    #[wasm_bindgen(getter)]
    pub fn height(&self) -> u32 {
        self.pixels.height
    }

    /// Hands over the RGBA bytes as a copy outside WebAssembly memory, and frees the frame.
    pub fn into_rgba(self) -> Vec<u8> {
        self.pixels.data
    }
}

#[wasm_bindgen]
pub struct Editor {
    original: Pixels,
    preview_source: Option<PreviewSource>,
    format: &'static str,
    warnings: Vec<&'static str>,
}

#[wasm_bindgen]
impl Editor {
    pub fn load(bytes: &[u8]) -> Result<Editor, JsValue> {
        let decoded = engine::decode(bytes, &Limits::default()).map_err(js_error)?;
        Ok(Editor {
            original: decoded.pixels,
            preview_source: None,
            format: decoded.format.name(),
            warnings: decoded.warnings.iter().map(|w| w.code()).collect(),
        })
    }

    pub fn info(&self) -> JsValue {
        to_js(&Info {
            width: self.original.width,
            height: self.original.height,
            format: self.format,
            warnings: self.warnings.clone(),
        })
    }

    pub fn preview(&mut self, state: JsValue, max_edge: u32) -> Result<Frame, JsValue> {
        let state = read_state(state)?;
        if self.preview_source.as_ref().is_none_or(|s| s.max_edge() != max_edge) {
            self.preview_source = None;
            self.preview_source =
                Some(PreviewSource::new(&self.original, max_edge).map_err(js_error)?);
        }
        let Some(source) = &self.preview_source else { unreachable!("just created") };
        let pixels = engine::render_preview(source, &state).map_err(js_error)?;
        Ok(Frame { pixels })
    }

    /// `background` is 0xRRGGBB.
    pub fn export_jpeg(
        &self,
        state: JsValue,
        quality: u8,
        background: u32,
    ) -> Result<Vec<u8>, JsValue> {
        let pixels = engine::render_full(&self.original, &read_state(state)?).map_err(js_error)?;
        let [_, r, g, b] = background.to_be_bytes();
        engine::encode_jpeg(&pixels, quality, [r, g, b]).map_err(js_error)
    }

    pub fn export_png(&self, state: JsValue) -> Result<Vec<u8>, JsValue> {
        let pixels = engine::render_full(&self.original, &read_state(state)?).map_err(js_error)?;
        engine::encode_png(&pixels).map_err(js_error)
    }
}
