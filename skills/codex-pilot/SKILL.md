---
name: codex-pilot
description: >-
  Orchestrate local OpenAI Codex CLI (`codex exec`) cleanly as an execution and
  review worker while Google Antigravity acts as Chief Architect, Planner, and
  Quality Reviewer. Activate when the user asks to delegate coding, refactoring,
  bug fixing, deployment/ops tasks, codebase audits, or adversarial design
  reviews to Codex CLI (e.g., "delegate to Codex", "run with Codex", "let Codex
  review this", "让 Codex 写代码", "派给 Codex 执行", "用 Codex 审一下").
---

# AGY Codex Pilot (Architect + Clean Worker + Reviewer)

Split responsibilities cleanly between **Antigravity (Brain)** and **Codex CLI (Hands)**:

- **Antigravity (Architect & Reviewer)**: Understand user context/memory, design contracts, write concise task specs under `<workspace>/.codex-tasks/`, dispatch Codex cleanly, perform independent tiered review, and keep project memory / task boards up to date.
- **Codex CLI (`codex exec`)**: Execute scoped coding, debugging, research, adversarial review, or user-approved ops/deployment tasks.
- **Clean Invocation Defaults**: Fresh runs default to `--no-read-memories`, which skips reading Codex local memories so Codex follows Antigravity's task spec instead of stale private memories. This flag gives no guarantee about writes. Pass `--ephemeral` for stateless execution without a saved session rollout (ephemeral runs cannot be resumed), and pass `--ignore-user-config` when you also want to bypass `$CODEX_HOME/config.toml` (such as unrelated personal MCP servers).

## Resolving the Launcher Path

From the workspace root, prefer the workspace plugin and then the global installation:

```bash
RUNNER="$PWD/.agents/plugins/agy-codex-pilot/scripts/run-codex.mjs"
[ -f "$RUNNER" ] || RUNNER="$HOME/.gemini/config/plugins/agy-codex-pilot/scripts/run-codex.mjs"
```

Run `node "$RUNNER" setup` first if Codex availability or authentication has not been confirmed.

## Context-Budget Guardrails

1. **Keep the main thread lean**: Offload broad exploration (> 3 files) and medium/large diff reviews to `research` subagents or read-only Codex runs.
2. **Write contracts, not boilerplate**: Specs state objective, file boundaries, interfaces, edge cases, and verification commands — never full pre-written implementations.
3. **Never poll in a loop**: Dispatch with `WaitMsBeforeAsync: 10000` (and request unsandboxed execution when Antigravity's terminal sandbox blocks network access to OpenAI). Once backgrounded, wait for completion notification.
4. **Do not auto-commit**: Leave verified edits in the working tree (or worktree) and wait for explicit user approval before running `git commit` or `git push`.

## 5-Stage Lifecycle

### Stage 1: DEFINE (Scope & Risk Check)
- Read targeted files directly (≤ 3 files) or delegate broad discovery to a `research` subagent / `--sandbox read-only` Codex audit.
- Clarify ambiguous requirements with the user before writing the spec.
- **Sandbox selection**:
  - Audits, research, adversarial reviews → `--sandbox read-only`
  - Standard coding, bugfixes, local tests → `--sandbox workspace-write` (add `--worktree` when isolating edits from an active checkout)
  - Normal Codex model API access does not require increasing task permissions. If task commands need network or host services beyond the sandbox, `--sandbox danger-full-access` remains allowed when needed.
  - Before external or production deployment, confirm the target environment, action, work directory and extra writable directories with the user. Respect existing explicit approval for that scope. The launcher prints the actual directories, binary and sandbox before execution.

### Stage 2: COMPOSE (Task Spec)
Select a template from `./references/`:
- `implementation-task.md` — features & refactors
- `bugfix-task.md` — surgical fixes + regression tests
- `research-task.md` — read-only audits
- `adversarial-review-task.md` — cross-model design/risk challenge

Write a concise spec to `<workspace>/.codex-tasks/<task-id>-spec.md`. For an audit that must leave the checkout untouched, put both spec and outputs outside the repository. Give concurrent tasks distinct artifact paths. Existing untracked output files can be replaced.

### Stage 3: SPAWN (Silent-Log Dispatch + `thread_id` Capture)

```bash
node "$RUNNER" run \
  --work-dir "<workspace-abs-path>" \
  --spec-file "<workspace-abs-path>/.codex-tasks/<task-id>-spec.md" \
  --summary-file "<workspace-abs-path>/.codex-tasks/<task-id>-summary.md" \
  --sandbox workspace-write
```

Useful optional flags:
- `--worktree` — isolate changes in a Codex-managed Git worktree (cannot combine with `--resume`, `--resume-last`, `--ephemeral`, or `--ignore-user-config`)
- `--effort <minimal|low|medium|high|xhigh|max>` — set Codex reasoning effort (default: unset, inherits `~/.codex/config.toml`)
- `--model <model>` — override model (default: unset, inherits `~/.codex/config.toml`)
- `--ephemeral` — do not persist Codex session rollout on disk
- `--ignore-user-config` — skip `$CODEX_HOME/config.toml` (auth still uses `CODEX_HOME`) for ultra-clean invocation without personal MCP startup overhead
- `--read-memories` — opt in to local memory reads on fresh runs. Omit both memory flags when resuming
- `--add-dir <dir>` — grant extra writable directories (repeatable)
- `--skip-git-repo-check` — allow running outside a Git repository

The launcher resolves the explicit binary or the first executable on `PATH`. It pipes the spec via UTF-8 stdin and captures JSONL in a private (`0600`) raw log. Only the failure receipt tail gets automatic redaction. Treat logs and metadata as sensitive.

- Read-only runs skip Git snapshots and leave Git excludes alone. Write runs add an exclude only for outputs under `<git-root>/.codex-tasks/`.
- Direct writers hold a per-checkout lock. The binary `.patch` is the net change between two temporary-index snapshots. Other edits during that interval can appear in the patch. Git objects may persist. Review `Overlap` on both fresh and resumed tasks, HEAD warnings and `skippedUntrackedFiles` (untracked files over 1 MiB). Ignored files are outside snapshot coverage.
- Check `<task-id>-meta.json` for `diffStatus`, `diffError`, `requestedThreadId`, `capturedThreadId` and `threadIdMismatch`. Only resume with a verified captured UUID. A missing capture stays null.
- For `--worktree`, check `primaryUntouched` and require `worktree_verified` before relying on the worktree patch against its HEAD. For `unverified_worktree`, locate and check the checkout manually. Run acceptance and rework in the verified worktree directory.
- Exit `2` indicates a usage or path error, `3` indicates failed snapshots or diff with an otherwise successful worker, `4` indicates a conflicting checkout writer (use `--worktree`), and `124` indicates a timeout. A worker failure retains its nonzero exit.

Inspect past runs and `threadId` values anytime with:
```bash
node "$RUNNER" inspect --work-dir "<workspace-abs-path>"
```

### Stage 4: REVIEW (Tiered Independent Acceptance)
Never rely on Codex's summary alone:
1. Read `<task-id>-summary.md`, `<task-id>-meta.json`, and the net-delta `--stat`.
2. **Review `<task-id>.patch`**:
   - **Small** (≤ 3 files & ≤ ~200 changed lines): inspect directly with `read_file`.
   - **Medium / Large**: delegate `<task-id>-spec.md` + `<task-id>.patch` to a `research` subagent and request only pass/fail + concise `file:line` defects; spot-check flagged lines directly.
3. Run tests / build / lint independently in the checkout containing the changes.

### Stage 5: VERDICT (Exact Rework or Report)
- **If Review Fails**: Write concrete `file:line` feedback to `.codex-tasks/<task-id>-rework-1.md` and resume the verified thread UUID. For worktree tasks, substitute the verified worktree path for the workspace below and omit `--worktree`.
  ```bash
  node "$RUNNER" run \
    --work-dir "<workspace-abs-path>" \
    --spec-file "<workspace-abs-path>/.codex-tasks/<task-id>-rework-1.md" \
    --summary-file "<workspace-abs-path>/.codex-tasks/<task-id>-rework-1-summary.md" \
    --sandbox workspace-write \
    --resume "<threadId-from-meta>"
  ```
  Cap automatic rework at **2 rounds** before escalating to the user.
- **If Review Passes**:
  1. **Do NOT auto-commit.** Report changed files, `.patch` path, `threadId`, `Overlap` warnings (if any), and independent verification results; commit only if the user explicitly asks.
  2. **Sync the Brain**: If the task resulted in a durable architectural decision, status change, or milestone completion, update the relevant project memory / task board per your global workspace rules and list any external files updated.
