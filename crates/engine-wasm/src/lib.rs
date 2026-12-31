//! Thin browser wrapper around `engine`. No image logic belongs here.
use engine::{DocumentState, EngineError, Limits, Pixels, Workspace};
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

fn read_state(state: JsValue) -> Result<DocumentState, JsValue> {
    let state: DocumentState = serde_wasm_bindgen::from_value(state)
        .map_err(|e| js_error(EngineError::InvalidState(e.to_string())))?;
    // Lets tests see a real trap. The product is built without this feature.
    #[cfg(feature = "crash-test")]
    if state.layers.iter().any(|l| l.edit.exposure == 1.25) {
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

/// The opened images and everything made from them.
#[wasm_bindgen]
#[derive(Default)]
pub struct Editor {
    workspace: Workspace,
}

#[wasm_bindgen]
impl Editor {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Editor {
        Editor::default()
    }

    /// Decodes an image that layers can then use as `source`.
    pub fn add(&mut self, source: u32, bytes: &[u8]) -> Result<JsValue, JsValue> {
        let info = self.workspace.add(source, bytes, &Limits::default()).map_err(js_error)?;
        Ok(to_js(&Info {
            width: info.width,
            height: info.height,
            format: info.format.name(),
            warnings: info.warnings.iter().map(|w| w.code()).collect(),
        }))
    }

    /// Frees every image that isn't listed.
    pub fn retain(&mut self, sources: &[u32]) {
        self.workspace.retain(sources);
    }

    pub fn preview(&mut self, state: JsValue, max_edge: u32) -> Result<Frame, JsValue> {
        let state = read_state(state)?;
        let pixels = self.workspace.preview(&state, max_edge).map_err(js_error)?;
        Ok(Frame { pixels })
    }

    /// `background` is 0xRRGGBB.
    pub fn export_jpeg(
        &self,
        state: JsValue,
        quality: u8,
        background: u32,
    ) -> Result<Vec<u8>, JsValue> {
        let pixels = self.workspace.render(&read_state(state)?).map_err(js_error)?;
        let [_, r, g, b] = background.to_be_bytes();
        engine::encode_jpeg(&pixels, quality, [r, g, b]).map_err(js_error)
    }

    pub fn export_png(&self, state: JsValue) -> Result<Vec<u8>, JsValue> {
        let pixels = self.workspace.render(&read_state(state)?).map_err(js_error)?;
        engine::encode_png(&pixels).map_err(js_error)
    }
}
