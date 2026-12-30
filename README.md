# AGY Codex Pilot

[![Tests](https://github.com/mdwsk88/agy-codex-pilot/actions/workflows/test.yml/badge.svg)](https://github.com/mdwsk88/agy-codex-pilot/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node >= 20](https://img.shields.io/badge/Node-%3E%3D20-339933.svg)](https://nodejs.org/)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](#repository-structure)

English | [简体中文](./README_ZH.md)

![AGY Codex Pilot — Clean, Verifiable Local Codex CLI Execution for Google Antigravity](./assets/cover.jpg)

**Clean, verifiable local OpenAI Codex CLI (`codex exec`) execution for Google Antigravity.**

AGY Codex Pilot pairs **Google Antigravity (Architect, Planner & Independent Reviewer)** with your local **OpenAI Codex CLI `0.180+` (Scoped Execution & Adversarial Review Worker)** through a zero-dependency Node.js ESM launcher and a structured 5-stage plugin workflow.

---

## Why AGY Codex Pilot? — 4-Layer Clean Invocation

Running two AI coding agents on the same machine often leads to stale memory bleed, dirty staging indexes, flooded chat windows, and silent verification failures. AGY Codex Pilot isolates all four layers:

1. **Memory & Config Hygiene**
   - Fresh runs pass `--no-read-memories` by default so Codex follows Antigravity's task spec instead of stale private Codex memories (note: this skips reading local memories and makes no guarantee about session writes).
   - Add `--ephemeral` for stateless runs that do not save a session rollout on disk, or `--ignore-user-config` to skip `$CODEX_HOME/config.toml` (including personal MCP startup noise) while still using `CODEX_HOME` authentication.
2. **Git Workspace Hygiene**
   - Captures pre- and post-run working-tree snapshots via a temporary `GIT_INDEX_FILE` inside `os.tmpdir()` — never touching your real staging index or auto-committing (`HEAD` changes are detected and flagged via `headChanged`).
   - `--sandbox read-only` skips Git snapshots and never modifies `.git/info/exclude`; place spec and outputs outside the repo for true zero-mutation audits.
   - Emits `--binary` net-delta patches, reports `Overlap` on pre-existing uncommitted files (on both fresh and resumed runs), and tracks untracked files over 1 MiB in `skippedUntrackedFiles`.
3. **Main-Thread Context Hygiene**
   - Streams full Codex JSONL output into a `0600`-permission `.log` file offloaded from the main Antigravity conversation, returning only a compact receipt, `--stat`, and summary path.
   - Automatically redacts common credentials (`Bearer`, `sk-`, `ghp_`, `xox*-`, `Authorization:`, `KEY/TOKEN/SECRET/PASSWORD=`) in failure log tails.
4. **Concurrency & Verifiable Acceptance Hygiene**
   - Enforces a per-checkout exclusive write lock (`scripts/lib/lock.mjs`, exit `4` on conflict) so concurrent writers cannot cross-contaminate `.patch` diffs; supports `--worktree` with verified linked-worktree checks (`worktree_verified` + `primaryUntouched`).
   - Fails loudly on Git snapshot/diff errors (exit `3`, `diffStatus: "failed"`), `turn.failed` JSONL events even with exit `0`, missing/flag-swallowing CLI options (exit `2`), and unsafe output paths (including macOS case-insensitive APFS collisions).
   - Captures exact `threadId` from JSONL and requires a strict UUID for `--resume` (never inventing or conflating thread IDs).

---

## Architecture & 5-Stage Lifecycle

```mermaid
flowchart LR
  A["Antigravity (Brain)"] -->|"1. Define scope & contract"| B[".codex-tasks/task-spec.md"]
  B -->|"2. UTF-8 stdin + write lock"| C["run-codex.mjs (Zero-Dep ESM)"]
  C -->|"3. Pre-run tmp-index snapshot"| D["Local Codex CLI (codex exec 0.180+)"]
  D -->|"JSONL -> 0600 .log + threadId"| C
  C -->|"4. Net-delta binary .patch + meta.json"| E["Antigravity Tiered Review"]
  E -->|"Defects found (max 2 rounds)"| F["Exact UUID --resume"]
  F --> C
  E -->|"Verified (no auto-commit)"| G["User Approval & Brain Sync"]
```

### Dogfooding Story
Version `1.1.0` was hardened using this plugin itself: we dispatched an adversarial `read-only` self-review to Codex CLI, independently verified every real finding (including flag-swallowing privilege escalation, macOS case-insensitive path aliasing, and process-group timeout cleanup), delegated the fixes back to Codex with exact `--resume` rework, and expanded the fully isolated test suite from 16 to **53 tests**.

---

## Prerequisites

- **Google Antigravity** (`agy` CLI / Desktop App)
- **OpenAI Codex CLI `0.180+`** installed and authenticated (`codex login`)
- **Node.js `>= 20`** (zero third-party npm dependencies)
- **Git**

---

## Installation

### 1. Global Install (Recommended)

```bash
git clone https://github.com/mdwsk88/agy-codex-pilot.git
agy plugin install ./agy-codex-pilot
```

### 2. Single-Workspace Install

```bash
mkdir -p /path/to/your-repo/.agents/plugins
cp -r ./agy-codex-pilot /path/to/your-repo/.agents/plugins/agy-codex-pilot
```

### 3. Verify Environment & Plugin Manifest

```bash
# Check local Codex CLI, login status, and Git
node ~/.gemini/config/plugins/agy-codex-pilot/scripts/run-codex.mjs setup

# Run the offline unit + isolated E2E test suite (zero API cost)
node --test tests/*.test.mjs

# Validate plugin manifest strictly
agy plugin validate --strict .
```

### Disable / Uninstall

```bash
agy plugin disable agy-codex-pilot
agy plugin uninstall agy-codex-pilot
```

---

## Usage in Antigravity

Once installed, simply ask Antigravity naturally in any workspace:

- **Feature / Refactor (`workspace-write`)**: *"Delegate implementing rate limiting to Codex CLI and independently review the patch."*
- **Bug Fix (`workspace-write`)**: *"Have Codex diagnose and fix this 500 error with a regression test."*
- **Read-Only Audit (`read-only`)**: *"Use Codex in read-only mode to audit this repo for concurrency and security risks."*
- **Adversarial Design Review (`read-only`)**: *"Ask Codex for an adversarial review of our design before writing code."*
- **Isolated Parallel Edit (`--worktree`)**: *"Run this refactor with Codex in an isolated Git worktree."*
- **Full-Access Ops / Deploy (`danger-full-access`)**: All three official Codex sandbox modes (`read-only`, `workspace-write`, `danger-full-access`) are supported without artificial code blocks; for external or production deployments, the skill guides Antigravity to confirm scope first and prints a preflight target header before execution.

---

## Direct CLI Reference

```bash
# Environment check
node scripts/run-codex.mjs setup [--codex-bin <path>] [--json]

# Run a fresh task (defaults: --sandbox workspace-write, --no-read-memories)
node scripts/run-codex.mjs run \
  --work-dir /abs/path/to/repo \
  --spec-file /abs/path/to/repo/.codex-tasks/001-spec.md \
  --summary-file /abs/path/to/repo/.codex-tasks/001-summary.md \
  --sandbox workspace-write \
  --effort medium

# Ultra-clean stateless audit (no memory reads, no rollout saved, skip user config.toml)
node scripts/run-codex.mjs run \
  --work-dir /abs/path/to/repo \
  --spec-file /tmp/audit-spec.md \
  --summary-file /tmp/audit-summary.md \
  --sandbox read-only \
  --ephemeral \
  --ignore-user-config

# Run inside an isolated Codex-managed Git worktree
node scripts/run-codex.mjs run \
  --work-dir /abs/path/to/repo \
  --spec-file /abs/path/to/repo/.codex-tasks/002-spec.md \
  --summary-file /abs/path/to/repo/.codex-tasks/002-summary.md \
  --sandbox workspace-write \
  --worktree

# Rework on an exact captured thread UUID
node scripts/run-codex.mjs run \
  --work-dir /abs/path/to/repo \
  --spec-file /abs/path/to/repo/.codex-tasks/001-rework-1.md \
  --summary-file /abs/path/to/repo/.codex-tasks/001-rework-1-summary.md \
  --sandbox workspace-write \
  --resume "<thread-uuid>"

# Inspect recorded tasks and captured thread IDs
node scripts/run-codex.mjs inspect --work-dir /abs/path/to/repo [--json]
```

### Exit Codes

| Exit Code | Meaning |
| --- | --- |
| `0` | Codex succeeded and snapshot/diff verification (if applicable) succeeded |
| `2` | Invalid CLI usage, conflicting flags, or unsafe output path |
| `3` | Codex exited `0`, but Git snapshot or diff verification failed (`diffStatus: "failed"`) |
| `4` | Another active writer holds the checkout lock (use `--worktree` for parallel edits) |
| `124` | Execution exceeded `--timeout-ms` (POSIX process group terminated) |
| `127` | `codex` binary could not be located or spawned |
| Other | Preserves Codex CLI's own nonzero exit code (or `1` on `turn.failed` with exit `0`) |

---

## Repository Structure

```text
agy-codex-pilot/
├── plugin.json                                     # Antigravity plugin manifest
├── LICENSE                                         # MIT License
├── README.md / README_ZH.md                        # English & Chinese documentation
├── CHANGELOG.md / CONTRIBUTING.md                  # Release notes & contributor guide
├── assets/
│   ├── logo.svg                                    # Plugin icon
│   └── cover.jpg                                   # README hero & social preview banner
├── .github/workflows/
│   └── test.yml                                    # CI matrix (Ubuntu & macOS, Node 20/22)
├── skills/
│   └── codex-pilot/
│       ├── SKILL.md                                # Antigravity 5-stage orchestration skill
│       └── references/
│           ├── implementation-task.md              # Feature & refactor spec template
│           ├── bugfix-task.md                      # Surgical bugfix template
│           ├── research-task.md                    # Read-only audit template
│           └── adversarial-review-task.md          # Cross-model adversarial review template
├── scripts/
│   ├── run-codex.mjs                               # CLI entrypoint (setup / run / inspect)
│   └── lib/
│       ├── args.mjs                                # Strict CLI parsing & Codex 0.180+ argv builder
│       ├── codex.mjs                               # PATH-ordered lookup, UTF-8 streaming, PGID timeout
│       ├── git.mjs                                 # Temporary-index snapshots, binary diffs, HEAD checks
│       └── lock.mjs                                # Per-checkout atomic write lock & stale-lock reaper
└── tests/
    ├── args.test.mjs                               # Argument, UUID & packaging hygiene unit tests
    └── runner.e2e.test.mjs                         # Isolated synthetic-repo E2E regression tests
```

---

## Platform Support & Known Boundaries

- **macOS**: Verified end-to-end (including APFS case-insensitive path collision guards and POSIX process-group timeout termination).
- **Linux**: Covered by GitHub Actions CI (`ubuntu-latest`, Node 20 & 22).
- **Windows**: Experimental — POSIX process-group killing (`detached` + `-pid`) and `0600` file-mode semantics differ on Windows.
- **Honest Verification Boundaries**:
  - The net-delta `.patch` measures visible working-tree changes between pre- and post-run snapshots; Git objects created by temporary snapshots may remain in the local Git object database until GC, and ignored files or untracked files > 1 MiB are outside patch coverage (oversized untracked files are listed in `skippedUntrackedFiles`).
  - Only the failure receipt tail is automatically redacted; raw `.log` and `-meta.json` files should still be treated as sensitive.

---

## Acknowledgements

Initial architectural inspiration (Antigravity Architect + Codex CLI Worker, zero-commit tree snapshots, and silent log offloading) came from [`lbc9168/antigravity-codex-worker`](https://github.com/lbc9168/antigravity-codex-worker) (MIT). **AGY Codex Pilot** is a native Antigravity Plugin and zero-dependency Node.js ESM rewrite targeting Codex CLI `0.180+`, adding clean-invocation defaults, strict CLI/path/APFS safety guards, per-checkout write locking, verified `--worktree` diffing, process-group timeout cleanup, and 53 isolated automated tests.

## License

[MIT](./LICENSE)
