# Contributing to AGY Codex Pilot

Thank you for your interest in improving **AGY Codex Pilot**!

## Design Principles

- **Antigravity-native plugin**: Built specifically for Google Antigravity (`plugin.json` + `skills/codex-pilot/` + root `scripts/`).
- **Zero third-party dependencies**: Runtime and test code use only Node.js built-in modules (`node:*`, ESM `.mjs`) compatible with Node.js >= 20.
- **Clean, verifiable execution**: Prefer explicit failure codes and verifiable evidence over silent fallbacks or unverified assumptions.
- **Isolated tests**: Every E2E test in `tests/runner.e2e.test.mjs` must create and clean up its own temporary Git fixture using the offline mock Codex binary (no network calls, no access to user home directories).

## Local Development & Verification

```bash
# Run the full unit and isolated E2E test suite
node --test tests/*.test.mjs

# Validate the Antigravity plugin manifest strictly (if `agy` CLI is installed)
agy plugin validate --strict .
```

## Pull Request Checklist

1. Keep changes scoped and add regression tests for any bug fix or behavioral change.
2. Ensure `node --test tests/*.test.mjs` passes with 0 failures and 0 skipped tests.
3. Verify no personal paths, tokens, or `.codex-tasks/` artifacts are committed.
4. Update `README.md` / `README_ZH.md` and `skills/codex-pilot/SKILL.md` if CLI flags, exit codes, or workflow guarantees change.
