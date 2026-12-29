# Progress

| Phase | Status |
|---|---|
| 1. Decode and encode | done |
| 2. Operations | done |
| 3. WebAssembly and worker | not started |
| 4. Interface | not started |
| 5. Privacy and offline | not started |
| 6. Large files and accessibility | not started |
| 7. Delivery | not started |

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

## Decisions and deviations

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

## Open questions

None.
