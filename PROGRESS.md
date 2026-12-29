# Progress

| Phase | Status |
|---|---|
| 1. Decode and encode | done |
| 2. Operations | not started |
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

## Decisions and deviations

- `moxcms` is pinned to 0.8, the version `image` 0.25 uses. The only duplicate crate is `miniz_oxide`, which comes from inside `png` itself.
- All CMYK JPEGs are rejected as unsupported, with or without a profile.
- 16-bit images are rounded to 8 bits before the colour profile is applied.
- Animated files open as a still picture.
- PNG export drops the alpha channel when every pixel is opaque. The pixels are the same and the file is smaller.
- `build-wasm.sh` adds `--remap-path-prefix` to the required flags, because panic messages would otherwise contain the builder's user name.
- `make verify` runs independent checks side by side. Native tests are built without LTO, which only affects build time; the WebAssembly file uses the full release profile.

## Open questions

None.
