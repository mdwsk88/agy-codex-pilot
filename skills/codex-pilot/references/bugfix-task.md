# Bugfix Task Specification: {{TASK_ID}}

## 1. Symptom & Reproduction
- **Observed Bug**: <!-- Failing behavior, error message, or stack trace (verbatim) -->
- **Expected Behavior**: <!-- Exact expected behavior -->
- **Reproduction Command / Scenario**:
  ```text
  {{REPRO_COMMAND}}
  ```

## 2. Scope & Constraints
- **Suspected Location(s)**:
  - `path/to/file` (symbol / line range)
- **Constraints**:
  - Keep the fix minimal and surgical; do NOT bundle unrelated refactors or formatting sweeps.
  - Add or update a regression test covering this exact bug.
  - Do NOT run `git commit`, `git push`, `git reset --hard`, or `git checkout --`.
  - Do NOT touch `.codex-tasks/`.

## 3. Fix Plan
1. Confirm root cause in code (if actual root cause differs, fix the real cause and explain clearly).
2. Apply minimal fix and regression test.

## 4. Verification Commands
```text
{{VERIFY_COMMANDS}}
```

## 5. Required Final Summary Format
1. **Confirmed Root Cause**: File, line, and failure mechanism.
2. **Fix & Regression Test**: Changed files and test added.
3. **Verification Results**: Exact commands run and pass/fail summary.
