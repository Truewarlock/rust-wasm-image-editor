# Image editor

[![verify](https://github.com/Truewarlock/rust-wasm-image-editor/actions/workflows/verify.yml/badge.svg?branch=main)](https://github.com/Truewarlock/rust-wasm-image-editor/actions/workflows/verify.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Crop, adjust and redact photos in the browser. Rust, compiled to WebAssembly, opens, edits and exports the images in a Web Worker. **Images never leave your device.**

![The editor with two layers and a redaction box, on generated test pictures](docs/screenshot.png)

- Opens JPEG, PNG and WebP. Exports JPEG and PNG.
- Crop, rotate, flip, resize; exposure, contrast, saturation, blur, sharpen; solid redaction boxes.
- Layers: add images, or copy an area to a new layer. Move, resize, reorder, hide and fade them, and edit each one on its own.
- Undo and redo, comparison with the original, full keyboard use.
- Works offline after the first visit.

## Run it

You need [Rust](https://rustup.rs), Node 24, GNU Make and Bash. On Windows, use Git Bash.

```bash
cargo install wasm-bindgen-cli --version 0.2.131 --locked   # must match Cargo.lock
npm --prefix web ci
npx --prefix web playwright install chromium firefox webkit  # only for the browser tests

./scripts/build-wasm.sh
npm --prefix web run build
npm --prefix web run serve     # http://localhost:4173, with the real response headers
```

For development, use `npm --prefix web run dev` after `build-wasm.sh`. It has no offline support and no security headers.

`make verify` runs every check: formatting, lints, Rust tests, both WebAssembly builds, type checks, unit tests, the production build and the browser tests.

## How it works

```
Main thread                          Web Worker
+------------------------+           +---------------------------+
| UI, canvas, undo list  |  state    | engine (WebAssembly)      |
|                        | --------> |  original pixels          |
|  DocumentState (small) |           |  reduced copies, previews |
|                        | <-------- |  render(state)            |
+------------------------+  pixels   +---------------------------+
```

- An edit changes a small `DocumentState`: a list of layers, each with its place and its edits. The engine renders the result from the original pixels every time, so undo is a list of states.
- The preview keeps each rendered layer, so moving one only stacks them again.
- Preview and export run the same code. The preview starts from a copy of at most 1600 pixels.
- Opening another picture starts a new worker, because WebAssembly memory never shrinks.

| Folder | Content |
|---|---|
| `crates/engine` | All image code. Pure Rust, no `unsafe`, no web dependency |
| `crates/engine-wasm` | Thin `wasm-bindgen` wrapper |
| `web/src` | Interface and worker, in TypeScript without a framework or runtime dependencies |
| `web/e2e` | Browser tests, benchmark and the test server |
| `fixtures` | Small test images and the script that makes them |

[AGENTS.md](AGENTS.md) is the specification. [PROGRESS.md](PROGRESS.md) lists results, decisions and deviations.

## Privacy

Each claim is checked by a test in [`web/e2e/privacy.spec.ts`](web/e2e/privacy.spec.ts), unless another file is named.

| Claim | How it is tested |
|---|---|
| Opening, editing and exporting cause no network request | A server counts every request during the full flow, in Chromium, Firefox and WebKit |
| Other sites can't be contacted | A test page tries it from the main thread and from a worker. The security policy blocks both |
| Nothing about the image is stored | Local storage, IndexedDB, caches, cookies and the private file system are searched afterwards |
| Exported files hold no source metadata | Files with GPS, EXIF, XMP, IPTC, comments and a thumbnail are exported and every segment is checked ([`codec.rs`](crates/engine/tests/codec.rs)) |
| Redacted content can't be recovered from the export | Changing the pixels under a box doesn't change one byte of the exported file ([`properties.rs`](crates/engine/tests/properties.rs), and with layers [`layers.rs`](crates/engine/tests/layers.rs)) |
| Hidden layers don't reach the export | Changing the pixels of a hidden layer doesn't change one byte either ([`layers.rs`](crates/engine/tests/layers.rs)) |

A redaction box belongs to one layer and moves with it. It doesn't cover other layers, so check copies and layers below for the same content.

To check it yourself, open the developer tools, select the Network tab, and edit a photo. Or turn off your network after the first visit and reload.

One exception: if the page stays open for more than 24 hours, the browser may check `/sw.js` for an update when you open an image. That request contains nothing about the image.

## Limits

- Files up to 100 MB, 50 megapixels and 16,384 pixels per side. The tests with 50 and 100 megapixels run in Chromium only.
- Up to 20 layers. All images in a picture together have at most 100 megapixels.
- Layers can't be saved for later: exported files are flat pictures.
- CMYK images are not supported. 16-bit images are edited in 8 bits. Animations open as a still picture.
- Some damaged JPEGs open with a part missing.
- It needs WebAssembly SIMD. The tests use the Chromium, Firefox and WebKit builds that come with Playwright. Safari itself and older browser versions have not been tested.

## Measured performance

12-megapixel JPEG (4000 x 3000), Intel Core i9-9900K, Windows 10, Chromium 161. Median times; repeat with `npm --prefix web run bench`.

| Step | Time |
|---|---|
| Open | 141 ms |
| Preview after a colour change | 28 ms |
| Preview with strong blur and sharpening | 287 ms |
| Export as JPEG | 532 ms |
| Export as PNG | 416 ms |
| Preview while moving one of five layers | 26 ms |
| Export five layers as JPEG | 3.4 s |

The WebAssembly file is 0.46 MB with gzip. Exporting a 50-megapixel image with all kinds of edits used up to 971 MB of WebAssembly memory. Two layers of 50 megapixels each used up to 1,919 MB.

## Hosting

Publish `web/dist` on a static host that supports custom response headers. The build includes a `_headers` file that **Cloudflare Pages** and **Netlify** read without further setup.

The headers are part of the privacy design, so **GitHub Pages is not suitable: it can't set them**. On another host, copy the rules from [`web/public/_headers`](web/public/_headers) to its configuration, including the `Cache-Control` rules, and make sure `.wasm` files are sent as `application/wasm`.

The site must be at the root of its domain and use HTTPS.

## License

[MIT](LICENSE)
