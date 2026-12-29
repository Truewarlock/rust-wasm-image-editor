# On Windows, run this from Git Bash.
.PHONY: verify checks web-checks fmt clippy test-rust wasm wasm-crash typecheck test-web build-web e2e

# Every check runs every time; checks that don't depend on each other run side by side.
verify:
	$(MAKE) -j5 --output-sync=target checks
	$(MAKE) -j3 --output-sync=target web-checks
	$(MAKE) e2e

checks: fmt clippy test-rust wasm wasm-crash
web-checks: typecheck test-web build-web

fmt:
	cargo fmt --all --check
clippy:
	cargo clippy --workspace --all-targets -- -D warnings
# Same optimisation level as the product, but no link-time optimisation: it only slows the test build.
test-rust: export CARGO_PROFILE_RELEASE_LTO = off
test-rust: export CARGO_PROFILE_RELEASE_CODEGEN_UNITS = 16
test-rust:
	cargo test --workspace --release
wasm:
	./scripts/build-wasm.sh
# The same engine with a deliberate panic, for the crash recovery tests. Never shipped.
wasm-crash: export CARGO_TARGET_DIR = target/crash
wasm-crash:
	./scripts/build-wasm.sh web/e2e/crash-wasm --features crash-test
typecheck:
	npm --prefix web run typecheck
test-web:
	npm --prefix web run test
build-web:
	npm --prefix web run build
# Needs the production build and both WebAssembly builds.
e2e:
	npm --prefix web run e2e
