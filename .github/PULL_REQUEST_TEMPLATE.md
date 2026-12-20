## Summary

<!-- Briefly describe what this pull request changes and why. -->

## Verification

- [ ] `node --test "test/*.test.js"` passes
- [ ] `cargo test --locked --manifest-path src-tauri/Cargo.toml` passes
- [ ] `cargo clippy --locked --all-targets --manifest-path src-tauri/Cargo.toml -- -D warnings` passes
- [ ] `cargo test --locked --manifest-path installer/Cargo.toml` passes
- [ ] `cargo clippy --locked --all-targets --manifest-path installer/Cargo.toml -- -D warnings` passes
- [ ] All 4 locale files (`en`, `ko`, `zh`, `ja`) updated if UI strings changed

## Notes

<!-- Screenshots (synthetic data only) or additional reviewer context. -->
