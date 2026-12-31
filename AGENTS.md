# AGENTS.md: rust-wasm-image-editor

Build an image editor that runs entirely in the browser. Rust compiled to WebAssembly decodes, edits and encodes images inside a Web Worker. A small TypeScript interface controls it. Image data never leaves the device.

This file is the specification. MUST and MUST NOT are hard requirements.

## 1. Working rules

1. Do the phases in section 11 in order. Start a phase only when the previous gate passes.
2. Run the gate commands yourself. Never report a gate as passed without running it.
3. MUST NOT weaken, skip or delete a test, or loosen a tolerance or budget, to pass a gate.
4. Commit once per phase: `phase N: <summary>`. Do not push, deploy or register a domain.
5. Keep `PROGRESS.md` updated: phase status, gate output summary, deviations and open questions.
6. If this file is silent on a detail, choose the simplest option and record it.
7. If two requirements conflict, or a gate still fails after three different approaches, stop and report what you tried.
8. If a required tool cannot be installed, stop and say which one. MUST NOT replace a browser test with a mock.

## 2. Scope

**Build:** open JPEG, PNG and WebP; crop, rotate, flip, resize; exposure, contrast, saturation, blur, sharpen; solid redaction boxes; movable image layers (section 13); undo and redo; export JPEG and PNG; offline use.

**Do not build:** blend modes, masks, free rotation, layer groups, project files, brushes, text, AI features, accounts, a backend, analytics, HEIC, RAW, animation, WebP export, multithreaded WebAssembly.

## 3. Privacy requirements

These are the point of the product.

1. After the page has loaded, opening, editing and exporting an image MUST cause no network request.
2. MUST NOT load anything from another origin: no CDN, web font, analytics or error reporting.
3. MUST NOT save images, file names or edits to storage. Only interface preferences may be saved.
4. Exported files MUST NOT contain metadata from the source, including EXIF, GPS, XMP, comments, thumbnails or file name.
5. Redaction MUST replace pixels with an opaque colour before any later step. MUST NOT offer blur or pixelation as redaction, because both can sometimes be reversed.
6. MUST NOT log image data or file names.

Send this as an HTTP **response header** on every file:

```
Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
```

- A `<meta>` tag is not enough. A worker loaded from a URL uses the policy from its own response, and `frame-ancestors` is ignored in a meta tag. Hosting therefore has to support custom headers.
- `connect-src 'self'` is needed to fetch the WebAssembly file and for offline support. It still allows requests to the site itself, so requirement 1 is checked by a test, not by the policy alone.

## 4. Setup

```
crates/engine/         pure Rust image code, no web dependency
crates/engine-wasm/    thin wasm-bindgen wrapper
web/src/               TypeScript interface
web/src/worker.ts      worker that owns the engine
web/tests/             Vitest unit tests
web/e2e/               Playwright browser tests
fixtures/              small test images and the script that makes them
scripts/build-wasm.sh
Makefile  README.md  PROGRESS.md
```

- Latest stable Rust, edition 2024, target `wasm32-unknown-unknown`.
- Current Node LTS. Vite and strict TypeScript, with no interface framework. Commit both lock files.
- Engine dependencies: `image` 0.25 with only the `png`, `jpeg` and `webp` features; `fast_image_resize`; `moxcms`; `serde`; `thiserror`. Development: `proptest`, `criterion`.
- `image` already depends on `moxcms`. Use the **same** minor version, or two copies are compiled in. Check with `cargo tree -d`.
- Wrapper dependencies: `wasm-bindgen` and `serde-wasm-bindgen`.
- The `wasm-bindgen` command-line tool MUST be exactly the crate's version. The build script reads it from `Cargo.lock` and fails with a clear message on a mismatch.
- Build with `RUSTFLAGS="-C target-feature=+simd128"`, `opt-level = 3`, `lto = true`, `codegen-units = 1` and `panic = "abort"`. Run `wasm-opt -O3` if available.
- `#![forbid(unsafe_code)]` in `crates/engine`.

`make verify` MUST run all of these and fail if any fails:

```bash
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --release
./scripts/build-wasm.sh
npm --prefix web run typecheck
npm --prefix web run test
npm --prefix web run build
```

From Phase 4 it also runs `npm --prefix web run e2e`.

## 5. Architecture

```
Main thread                          Web Worker
+------------------------+           +---------------------------+
| UI, canvas, undo stack |  state    | engine (WebAssembly)      |
|                        | --------> |  original pixels          |
|  EditState (small)     |           |  cached preview source    |
|                        | <-------- |  render(state)            |
+------------------------+  pixels   +---------------------------+
```

**Editing is non-destructive.** The worker keeps the original pixels. An edit only changes a small `EditState`, and the engine renders the result from the original each time. Undo is therefore a list of states, not of images.

**Preview and export use the same code.** Preview starts from a reduced copy of the original; export starts from the full one.

## 6. Edit state

```ts
type Rect = { x: number; y: number; w: number; h: number }; // fractions, 0 to 1

interface EditState {
  quarterTurns: 0 | 1 | 2 | 3;      // clockwise
  flipH: boolean;
  flipV: boolean;
  redactions: Rect[];               // at most 100
  crop: Rect | null;
  resize: { width: number; height: number } | null; // output pixels
  exposure: number;                 // -2 to 2 stops
  contrast: number;                 // -100 to 100
  saturation: number;               // -100 to 100
  blur: number;                     // sigma, 0 to 50 output pixels
  sharpen: number;                  // 0 to 100
}
```

Rust validates every field again: reject NaN, infinity, out-of-range values and empty rectangles.

**Render order is fixed:**

1. Rotate, then flip.
2. Redact. Rectangles are relative to the image after step 1.
3. Crop. The rectangle is also relative to the image after step 1.
4. Resize.
5. Exposure, contrast, saturation.
6. Blur.
7. Sharpen.

- When the user rotates or flips, the interface transforms existing crop and redaction rectangles so they stay on the same content.
- Round redaction edges **outward** to whole pixels. Round crop edges to the nearest pixel, at least 1 by 1.
- For the preview, scale blur and sharpen radii by preview size divided by output size.
- For the preview, also expand each redaction outward by one pixel, because the reduced copy has already mixed neighbouring pixels.

**Default state.** A default `EditState` MUST return the decoded pixels unchanged. Skip any step whose setting is neutral.

## 7. Image operations

Pixels are 8-bit RGBA in sRGB with straight alpha. Alpha never changes in the colour steps.

| Operation | Definition, on values from 0 to 1 |
|---|---|
| Exposure | Convert sRGB to linear, multiply by `2^exposure`, clamp, convert back |
| Contrast | `(x - 0.5) * f + 0.5`, where `f = 1 + c/100` for `c <= 0` and `1 + 3c/100` for `c > 0` |
| Saturation | `L + (x - L) * (1 + s/100)`, where `L = 0.2126 R + 0.7152 G + 0.0722 B` on sRGB values |
| Blur | Gaussian with clamped edges |
| Sharpen | `x + a * (x - blur(x))`, where the blur sigma is 1 output pixel and `a = 1.5 * sharpen/100` |

- Combine exposure and contrast into one 256-entry `f32` table. Round to 8 bits once, after saturation.
- Blur and resize MUST use premultiplied alpha, or transparent areas leave dark or coloured fringes.
- Blur with a separable kernel of radius `ceil(3 * sigma)` up to sigma 3. Above that, use three box-blur passes so the cost doesn't grow with the radius.
- Resize with Lanczos3 from `fast_image_resize`.

## 8. Decoding and encoding

**Opening**
1. Reject files over 100 MB.
2. Detect the format from the content, not the file extension.
3. Read the dimensions first. Reject more than 50 megapixels, or a side over 16,384, **before** allocating pixels. Also set the decoder's allocation limit.
4. Read the orientation and colour profile, decode, convert to RGBA.
5. If there is a colour profile, convert to sRGB with `moxcms`. If the profile is damaged or unsupported, continue as sRGB and return a warning. Handle grey images with a grey profile. CMYK files that cannot be converted correctly are rejected as unsupported.
6. Apply the EXIF orientation to the pixels.

The `image` crate opens some truncated JPEGs without an error and leaves part of the picture blank. That is accepted. Truncated PNGs return an error. In both cases the engine MUST NOT panic.

**Exporting**
- JPEG: quality 1 to 100, default 90. Blend transparent pixels onto a background colour, default white.
- PNG: keep transparency.
- Write only the pixels and what the format requires. An sRGB marker is allowed.
- Suggested file name: `edited.jpg` or `edited.png`, so the original name isn't leaked.

## 9. Engine and worker interface

```rust
#[wasm_bindgen]
pub struct Editor { /* private */ }

#[wasm_bindgen]
impl Editor {
    pub fn load(bytes: &[u8]) -> Result<Editor, JsValue>;
    pub fn info(&self) -> JsValue;               // width, height, format, warnings
    pub fn preview(&mut self, state: JsValue, max_edge: u32) -> Result<Frame, JsValue>;
    pub fn export_jpeg(&self, state: JsValue, quality: u8, background: u32) -> Result<Vec<u8>, JsValue>;
    pub fn export_png(&self, state: JsValue) -> Result<Vec<u8>, JsValue>;
}
```

`Frame` holds width, height and RGBA bytes. Errors are objects with a `code` and a `message`: `unsupported_format`, `too_large`, `corrupt_file`, `invalid_state`, `out_of_memory`.

**Worker rules**
- Each request has an ID, and each response repeats it. Use a TypeScript union type for all messages.
- Send pixels and files as transferred `ArrayBuffer`s. MUST NOT send a view of WebAssembly memory, because that memory can move when it grows.
- At most one preview runs at a time. While it runs, keep only the newest waiting state and drop older ones.
- Ignore a preview that belongs to a previous image.
- WebAssembly memory grows but never shrinks. Terminate the worker and start a new one whenever another image is opened.
- After a WebAssembly trap or panic the instance is unusable. Replace the worker, tell the user, and offer to reopen the file. Keep the edit state.

## 10. Interface

- Open by file picker, drag and drop, or paste.
- Canvas in the centre, controls at the side, or below on screens narrower than 700 px.
- Crop and redaction rectangles can be moved and resized by mouse, touch and keyboard. Offer free, 1:1, 4:3 and 16:9 crops.
- One slider drag is one undo step. Keep the last 100 states. Support `Ctrl/Cmd+Z` and `Ctrl/Cmd+Shift+Z`.
- Hold a button to compare with the original.
- The export dialog shows the format, quality, dimensions and actual file size.
- Show progress for anything over 200 ms. The interface MUST stay responsive during decode and export.
- Warn before closing the page with unexported edits.
- Meet WCAG 2.2 AA: labels, visible focus, contrast, full keyboard use, and respect for reduced motion.
- Show file names with `textContent`, never `innerHTML`.
- Say near the open button: "Your images stay on this device."

**Offline.** A service worker caches the app's own files under a version derived from the build. It MUST NOT cache or read images. An update is applied on the next visit, never during editing.

Support the current and previous major versions of Chrome, Edge, Firefox and Safari. If WebAssembly SIMD is missing, show a clear message.

## 11. Phases and gates

Every gate includes `make verify`.

### Phase 1: decode and encode
Create fixtures by script: all eight EXIF orientations, a non-sRGB profile, grey, transparent and 16-bit PNGs, WebP, a file with GPS data, and a file whose header claims huge dimensions.

Tests: PNG round trips are exact. All eight orientations give the same upright picture. The exported file from the GPS fixture contains none of the source metadata, checked by parsing the file's segments and chunks. Huge dimensions are rejected without a large allocation.

**Gate:** 100,000 randomly damaged files cause no panic.

### Phase 2: operations
- Test each formula against a simple `f64` version: at most 1 level of difference per channel.
- Compare the box-blur approximation with a true Gaussian at sigma 5, 20 and 50: mean difference at most 2 levels on a photo-like image.
- Property tests: neutral state returns identical pixels, four quarter turns restore the image, two flips restore it, alpha is unchanged by colour steps, extreme valid states never panic.
- Redaction: change the source pixels under a box to random values. The exported bytes MUST be identical.

**Gate:** all of these pass.

### Phase 3: WebAssembly and worker
Build the wrapper, worker and typed client. Test message ordering, newest-state-wins, errors and recovery from a forced crash.

Measure decode, preview and export of a 12-megapixel photo in Chromium, and record results, CPU and file sizes in `PROGRESS.md`. As a rough native reference on one machine, JPEG decoding took about 70 ms, resizing to 1600 px about 30 ms, and JPEG encoding about 300 ms. Expect WebAssembly to be slower.

**Gate:** the compressed (gzip) WebAssembly file is at most 1.5 MB, and a 1600 px preview with only colour changes takes at most 100 ms at the median on the test machine. If either limit is missed, profile first. If it is still missed, report the measurements as rule 7 requires.

### Phase 4: interface
Build section 10 except offline support. Playwright tests MUST use real files and real WebAssembly in Chromium, Firefox and WebKit:

- Open, edit, undo, redo, export, then decode the exported file and check its size and pixels.
- Crop and redact, rotate afterwards, and check that the same content is still covered.
- Drag a slider quickly; the final preview matches the final state.
- Complete the whole flow using only the keyboard.

**Gate:** all tests pass in all three browsers.

### Phase 5: privacy and offline
- Record all network requests, including those from workers. After loading, the full flow from open to export causes none.
- Every response has the headers in section 3, and there are no policy violations in the console.
- A test page that tries to contact another origin from the main thread **and** from the worker is blocked in both.
- Storage, IndexedDB and caches contain no image data or file name afterwards.
- With the network off, the app reloads and completes the full flow.

**Gate:** `npm --prefix web run e2e` passes three times in a row.

### Phase 6: large files and accessibility
- Open and export a 50-megapixel image in Chromium.
- Open 20 different 12-megapixel images in a row; memory doesn't grow steadily.
- Check that the main thread is never blocked for more than 100 ms during export.
- Run `axe` checks on every screen with no serious or critical issues.

**Gate:** all of these pass. Record peak memory. If 50 megapixels fails on a browser, lower that limit and document it.

### Phase 7: delivery
- README: what it does, screenshot, architecture, privacy design and how to verify it, limits, measured performance.
- Header configuration for one static host that supports custom headers, such as Cloudflare Pages or Netlify. State that GitHub Pages cannot set these headers.
- GitHub Actions running `make verify`.
- MUST NOT estimate numbers or claim privacy properties that no test covers.

**Gate:** follow the README from a clean clone and complete the full flow on the production build.

## 12. Definition of done

- [ ] All gates pass from a clean clone
- [ ] No request leaves the page after loading, proven by a test
- [ ] No source metadata in exported files, proven by a test
- [ ] No runtime npm dependencies, only development ones
- [ ] `PROGRESS.md` lists every deviation and known limitation

## 13. Layers

Added after phase 7. Where this section differs from an earlier one, this section wins.

### State

```ts
interface Layer {
  id: number;          // used by the interface only
  source: number;      // which opened image it shows
  visible: boolean;
  opacity: number;     // 0 to 100
  frame: Rect;         // place on the canvas in fractions of it, may reach outside
  edit: EditState;     // edits to this layer; `crop` picks the part shown, `resize` is always null
}

interface DocumentState {
  canvas: { width: number; height: number }; // pixels, set by the first image
  layers: Layer[];     // bottom first, 1 to 20
  crop: Rect | null;   // relative to the canvas
  resize: { width: number; height: number } | null; // output pixels
}
```

### Rendering

1. Per layer: rotate and flip, redact, cut out the part, scale to the frame, then colour, blur and sharpen as in section 6.
2. Stack the layers from bottom to top: normal blending on sRGB values, with straight alpha.
3. The document's crop and output size are applied while placing the layers, so each layer is scaled only once.

- A document whose only visible layer is an unscaled image filling the canvas MUST give the same bytes as section 6.
- Redactions belong to a layer and move with it. They cover that layer only, and still come before every later step. A layer with redactions MUST be fully opaque, because a box that is only nearly solid lets the layers below be recovered.
- Hidden layers and redacted pixels MUST NOT influence exported files.
- Rotating or flipping the picture moves every layer's frame and turns its content.
- Moving a layer MUST NOT render the layers again for the preview.

### Images and memory

- All opened images together have at most 100 megapixels. The limits in section 8 still apply to each.
- Adding a layer keeps the worker. Opening another picture still replaces it. A failed add leaves the document as it was.
- Images that no undo or redo state uses are freed.
- After a crash, every image in use is opened again.

### Interface

- A layer comes from an image file, or from copying an area of the selected layer.
- The panel lists the layers: select, show or hide, reorder, duplicate, delete, opacity.
- Layers can be moved and resized by mouse, touch and keyboard.
- Exposure, contrast, saturation, blur, sharpen, redaction and layer flips change the selected layer only. Rotate, flip, crop and size change the whole picture.
- Drop and paste open a new picture, as before.

### Phases and gates

Every gate includes `make verify`.

- **Phase 8: engine.** Gate: blending is within 1 level of an `f64` version; one layer gives the same bytes as a single image; changing hidden layers or pixels under a box leaves the exported bytes identical.
- **Phase 9: WebAssembly and worker.** Gate: moving one of five layers in a 1600 px preview takes at most 100 ms at the median.
- **Phase 10: interface.** Gate: add, move, edit, reorder, undo and export work in all three browsers, also with only the keyboard; editing one layer leaves the pixels of the others unchanged.
- **Phase 11: privacy, limits and documentation.** Gate: the network, storage, metadata, offline and `axe` tests also cover layers; `npm --prefix web run e2e` passes three times in a row; peak memory with 100 megapixels is recorded.
