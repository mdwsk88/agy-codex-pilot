# Changelog

All notable changes to **AGY Codex Pilot** will be documented in this file.

## [1.1.0] - 2026-12-29

### Added
- Rebranded for open-source release as **`agy-codex-pilot`** (`skills/codex-pilot/SKILL.md`, `[AGY-CODEX-PILOT]` log prefix, MIT License, bilingual `README.md` / `README_ZH.md`, `CONTRIBUTING.md`, GitHub Actions CI across macOS & Ubuntu on Node 20/22).
- Per-checkout exclusive write lock (`scripts/lib/lock.mjs`) with inode-verified stale-lock reaping and exit code `4` on concurrent writer conflict.
- Verified `--worktree` inspection (`worktree_verified` / `unverified_worktree`, `primaryUntouched` check, `HEAD^{tree}` comparison without stray 0-byte patches).
- Fail-loud Git snapshot and `--binary` net-delta diff verification (exit code `3` / `diffStatus: "failed"` on Git errors, `headChanged` detection, > 1 MiB `skippedUntrackedFiles` tracking).
- POSIX process-group timeout termination (`SIGTERM` -> `SIGKILL` with lingering-pipe settle deadline), `StringDecoder("utf8")` stream decoding, `0600` private log files, and failure-tail credential redaction.
- Expanded fully isolated regression test suite to 53 tests covering CLI guards, macOS APFS case-variant protection, Git failure injection, linked worktrees, locking, timeout cleanup, and packaging hygiene.

### Fixed
- Prevented missing option values from swallowing subsequent flags (e.g. `--task-id --sandbox read-only`) and silently escalating sandbox permissions.
- Prevented output paths from overwriting or unlinking `specFile`, Git-tracked files (including case-insensitive APFS variants and deleted tracked paths), `.git` metadata, or symlinks.
- Enforced strict UUID validation for `--resume` and rejected conflicting memory flags on resumed runs.
- Ensured `read-only` runs never mutate `.git/info/exclude` or refresh the repository index.
- Treated `turn.failed` JSONL events as failure even when the process exits `0`, and ensured spawn `error` events settle immediately without hanging.

## [1.0.0] - 2026-12-27

### Added
- Initial Google Antigravity plugin prototype for delegating tasks to local OpenAI Codex CLI (`codex exec` 0.180+) with `--no-read-memories`, zero-commit tree snapshots, net-delta patches, exact `thread_id` capture, 4 task templates, and tiered independent review.
