# On Windows, run this from Git Bash.
.PHONY: verify checks web-checks fmt clippy test-rust wasm typecheck test-web build-web

# Every check runs every time; checks that don't depend on each other run side by side.
verify:
	$(MAKE) -j4 --output-sync=target checks
	$(MAKE) -j3 --output-sync=target web-checks

checks: fmt clippy test-rust wasm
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
typecheck:
	npm --prefix web run typecheck
test-web:
	npm --prefix web run test
build-web:
	npm --prefix web run build
