# Progress

| Phase | Status |
|---|---|
| 1. Decode and encode | done |
| 2. Operations | done |
| 3. WebAssembly and worker | done |
| 4. Interface | done |
| 5. Privacy and offline | done |
| 6. Large files and accessibility | done |
| 7. Delivery | done |
| 8. Layers: engine | done |
| 9. Layers: WebAssembly and worker | done |
| 10. Layers: interface | done |
| 11. Layers: privacy, limits and documentation | done |

## Gate results

### Phase 1
- `make verify`: pass.
- 100,000 randomly damaged files (18 different sources): no panic, 17,172 still opened. They use a 1-megapixel limit so that damaged sizes stay cheap; another 3,000 use the product limits.
- Largest single allocation while rejecting the "huge" files: under 1 MB.

### Phase 2
- `make verify`: pass.
- Colour, blur up to sigma 3 and sharpen: at most 1 level from the `f64` versions.
- Box blur against a true Gaussian, mean difference: 0.26 levels at sigma 5, 0.36 at sigma 20, 0.80 at sigma 50.
- Property tests: 1,000 cases each. Random pixels under redactions give byte-identical PNG and JPEG exports.

### Phase 3
- `make verify`: pass. The crash test uses a real WebAssembly trap.
- WebAssembly file: 1,146,335 bytes, 452,938 bytes gzipped (budget 1.5 MB).
- `npm --prefix web run bench`, 12-megapixel JPEG (4000 x 3000, 2.5 MB), Intel Core i9-9900K, Windows 10, Chromium 161. Times are seen from the main thread:

| Step | Median |
|---|---|
| Open and decode | 141 ms |
| First preview, including the 1600 px copy | 97 ms (one run) |
| Preview, colour only (budget 100 ms) | 28 ms |
| Preview, blur 40 and sharpen 50 | 287 ms |
| Export JPEG, quality 90, with colour edits | 532 ms |
| Export PNG, with colour edits | 416 ms |

### Phase 4
- `make verify`: pass, including 36 of 36 browser tests (12 tests in Chromium 161, Firefox 162 and WebKit 27.2 as shipped with Playwright).
- Exported PNGs decoded by the browser match the canvas exactly.

### Phase 5
- `make verify`: pass. After it, `npm --prefix web run e2e` passed three times in a row: 60 of 60 each time.
- Earlier attempts at three in a row failed. The causes were two races in the tests, one message from Playwright's own Firefox driver (now ignored by its source), and two real bugs, both fixed:
  - Starting a worker makes Firefox check for a new `sw.js`, so opening an image caused a request. Now `/sw.js` has a long cache lifetime and only page load asks the server.
  - After a reload, Firefox restored the enabled state of the open buttons before the editor was ready, and a file chosen then was lost.

### Phase 6
- `make verify`: pass.
- 50 megapixels (8660 x 5773 JPEG) in Chromium: 371 MB of WebAssembly memory after opening, **971 MB at peak** while exporting with a turn, a redaction, colour, blur and sharpen. That JPEG export took 11.2 s.
- Main thread blocked for at most 21 ms over all runs during 12- and 50-megapixel exports (limit 100 ms).
- 20 different 12-megapixel images in a row: the page's process stayed between 144 and 148 MB (149 to 154 MB in the clean clone).
- `axe`: no serious or critical issues on any screen, wide and narrow, in all three browsers.
- The 50-megapixel limit was only tested in Chromium, as the plan asks. Firefox and Safari are untested at that size.

### Phase 7
- Followed the README in a fresh clone: install, build and `make verify` pass. The browser tests include the full flow on the production build.
- In the same clone, `npm --prefix web run e2e` passed three times in a row (70 passed, 2 skipped each time: finger dragging in Firefox and WebKit) and the benchmark was within budget.
- The clone used the Rust toolchain, `wasm-bindgen` tool, download caches and Playwright browsers already on the machine.

### Phase 8
- `make verify`: pass.
- Blending: at most 1 level from the `f64` version, for opaque and transparent layers at five opacities.
- Property tests, 1,000 cases each: one layer gives the same bytes as a single image, in previews and exports; random pixels in hidden layers and under boxes give byte-identical PNG and JPEG exports; reused previews equal fresh ones.

### Phase 9
- All parts of `make verify`: pass.
- WebAssembly file: 1,167,638 bytes, 462,672 bytes gzipped.
- Benchmark on the same machine as phase 3, five 12-megapixel-based layers from two images with different blur and sharpening. The older steps stayed the same within a few milliseconds.

| Step | Median |
|---|---|
| Preview, moving one of five layers (budget 100 ms) | 26 ms |
| First preview of five layers | 488 ms (one run) |
| Export JPEG, five layers | 3.4 s |

### Phase 10
- All parts of `make verify`: pass. Browser tests: 33 in Chromium, 32 in Firefox and in WebKit (the finger test is skipped there), and 3 with large files.
- The old browser tests pass unchanged. In the unit tests, only the way a state is built changed.

### Phase 11
- All parts of `make verify`: pass. After it, all browser tests passed three times in a row: 102 passed and 2 skipped each time. They were started as one process per browser side by side, then the large-file tests alone, instead of with one `npm --prefix web run e2e`; the tests and settings are the same, except for 3 workers per browser instead of 6 in all.
- The network, storage and offline tests now use three layers from two images with metadata, and check every chunk and segment of the exported files.
- 100 megapixels (two layers of 8660 x 5773, both with a redaction, colour, blur and sharpen) in Chromium: 721 MB of WebAssembly memory after opening, **1,919 MB at peak**. A JPEG and a PNG export together took 38 to 39 s. The main thread was blocked for at most 21 ms.
- Adding and removing 12 images of 12 megapixels: WebAssembly memory stayed at 175 MB.
- Not tested: 100 megapixels in Firefox and Safari, or on devices with little memory.

### Fixes after phase 11
- Fixed, each with a browser test that fails on the old code:
  - Export stayed enabled while another image was opening, and could apply the old edits to the new image.
  - A layer added while the export dialog was open counted as exported, so closing the page gave no warning.
  - Typing a layer's size could make its other side longer than the engine accepts. "Original layer size" had the same problem with a large image on a tiny canvas (unit test).
  - Cropping with a chosen output size and "Keep proportions" could ask for more than 50 megapixels.
  - An image that finished opening after the last free place was taken became layer 21.
- Fixed without a test of their own: a crash while an added image's file is being read, and no offer to reopen when the previous picture can't be restored.
- In a clean clone with these changes, all parts of `make verify` pass, and all browser tests passed three times in a row: 117 passed and 2 skipped each time. As in phase 11, they ran as one process per browser side by side with 3 workers each, then the large-file tests alone. The clone reused its Rust build from the same Rust code.

## Decisions and deviations

- Layers were first excluded by `AGENTS.md`; section 13 was added at the owner's request.
- Each layer is rounded to 8 bits when it is stacked. Keeping `f32` values would need four times the memory.
- Layers are placed on whole output pixels, so an unscaled layer keeps its exact pixels.
- Blur doesn't spread beyond a layer's frame: edges are clamped, as for a single image.
- Dragging moves the selected layer; a click without dragging selects the topmost layer under the pointer, by its frame.
- Layers have fixed names ("Background", "Layer 1"), not file names.
- "Original layer size" stops at 100 times the canvas, the most the engine accepts.
- When a crop would take the chosen size over the limits, the width shrinks too.
- "Copy area" leaves the original in place. Boxes that reach into the area are copied along.
- Drawing a redaction box on a faint layer sets its opacity to 100% in the same undo step.
- While a tool is active, layers are shown on the whole canvas, as was already the case for crop and redaction.
- "Hold to compare" shows the first image alone.
- Fully transparent pixels lose their invisible colour when layers are stacked.
- `moxcms` is pinned to 0.8, the version `image` 0.25 uses. The only duplicate crate is `miniz_oxide`, which comes from inside `png` itself.
- All CMYK JPEGs are rejected as unsupported, with or without a profile.
- 16-bit images are rounded to 8 bits before the colour profile is applied.
- Animated files open as a still picture.
- PNG export drops the alpha channel when every pixel is opaque. The pixels are the same and the file is smaller.
- `build-wasm.sh` adds `--remap-path-prefix` to the required flags, because panic messages would otherwise contain the builder's user name.
- `make verify` runs independent checks side by side. Native tests are built without LTO, which only affects build time; the WebAssembly file uses the full release profile.
- The contrast result is clamped to 0 to 1 before saturation, because the operations are defined on that range.
- Redactions are solid black.
- Sharpening keeps alpha unchanged. Blur also blurs alpha.
- Previews of a heavily cropped image are smaller than 1600 px, because they come from the reduced copy.
- The main thread compiles the WebAssembly once and gives the compiled module to each worker, so a new worker doesn't fetch it again.
- The crash tests use a second build of the engine with the `crash-test` feature, which panics at exposure 1.25. It goes to `web/e2e/crash-wasm` and is never part of the product build. Both builds have identical JavaScript glue.
- Unit tests of the client run the real handler and WebAssembly on Node worker threads.
- Properties of the edit state that Rust doesn't know are ignored, not rejected.
- While the crop or redaction tool is active, the canvas shows the whole picture without crop and resize.
- With "Keep proportions" on, changing the crop also adjusts the chosen output height.
- If a file can't be opened, the previous image is opened again with its edits.
- Opening another image asks first when there are unexported edits.
- Rectangles can also be set with number fields, because WCAG 2.2 asks for an alternative to dragging.
- `_headers` (Cloudflare Pages and Netlify format) is the only source of the response headers. The test server applies the same file.
- Known limitation: browsers ignore the HTTP cache for `sw.js` when their last check was over 24 hours ago. If a page stays open that long, opening an image can make the browser check `/sw.js` once. The request holds nothing about the image.
- The console shows a failed `/sw.js` load if the page is opened while the site can't be reached and the browser believes it is online.
- The large-file tests run in Chromium, one at a time after all other browser tests, because they need a lot of memory and measure time.
- Dragging with a finger is tested in Chromium only; Playwright can't do it in the other browsers.

- Development happens on Windows (Git Bash); GitHub Actions runs `make verify` on Linux. The first run there failed because `scripts/build-wasm.sh` was committed without its executable flag, which Windows doesn't show. Later runs failed when a new Rust version came out, because the parallel jobs all tried to install it; the workflow now installs it first.

## Open questions

- Which host and domain will be used? Nothing is deployed, so the headers have only been checked with the test server.
