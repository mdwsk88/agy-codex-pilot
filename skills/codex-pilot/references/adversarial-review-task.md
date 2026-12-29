# Adversarial Design & Risk Review: {{TASK_ID}}

## 1. Review Objective
Perform an **adversarial** review of the target code, plan, or changes below.
Do NOT merely list cosmetic nits — challenge the approach itself:
- Is this the right design, or is there a simpler/safer alternative?
- What hidden or fragile assumptions does it depend on?
- Where could it fail in real-world execution (permissions, data loss, race conditions, rollback, error handling, edge inputs, performance)?

## 2. Target Scope
- Focus on: `{{TARGET_PATHS_OR_DIFF}}`
- Extra focus area: `{{EXTRA_FOCUS}}`
- **Mode**: Read-only (`--sandbox read-only`). Do NOT edit files or run mutating commands.

## 3. Required Output Format
1. **High-Severity Findings**: Concrete `file:line`, failure scenario, and minimal fix or safer alternative.
2. **Medium / Design Trade-offs**: Unstated assumptions and maintainability risks.
3. **Verdict**: One short paragraph stating whether the current direction is sound and what must be addressed before shipping.
