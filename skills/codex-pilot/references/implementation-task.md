# Implementation Task Specification: {{TASK_ID}}

## 1. Objective
<!-- State clearly in 1-3 sentences what feature, change, or refactoring is being built and why. -->

## 2. Scope & File Boundaries
- **Files to Create / Modify**:
  - `path/to/target_file` — purpose of changes
- **Read-Only Reference Files** (inspect for types/conventions, do NOT modify):
  - `path/to/reference_file`
- **Constraints**:
  - Stay within the file boundaries above unless another file is strictly required to compile or pass tests (document any extra file in your summary).
  - Do NOT run `git commit`, `git push`, `git reset --hard`, or `git checkout --`. Leave changes in the working tree for review.
  - Do NOT touch `.codex-tasks/`.

## 3. Contract & Edge Cases
<!-- Specify interfaces, invariants, error handling, and edge cases — not full boilerplate code. -->
1. **Contract**: ...
2. **Edge Cases & Failure Modes**: ...

## 4. Verification Commands
Run inside the workspace before finishing and fix any issues introduced by your changes:
```text
{{VERIFY_COMMANDS}}
```

## 5. Required Final Summary Format
1. **Changed Files**: Path and 1-line summary per created/modified file.
2. **Verification Results**: Exact commands run and pass/fail output summary.
3. **Notes / Risks**: Any assumptions, trade-offs, or follow-up items.
