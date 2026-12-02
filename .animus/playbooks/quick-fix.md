---
id: quick-fix
name: Quick Fix
description: Short, low-cost path for trivial copy, typo, or config tweaks.
when_to_use: Single-file typos, docs edits, or non-behavioral changes with low risk.
---
1. Skip `pm` and pre-implementation `qa`.
2. Delegate directly to `fullstack` to apply the change, run checks, and publish `pr_ref`.
3. Delegate to `reviewer` for a quick diff sanity check (`review_handoff`).
4. Call `finish_run`.
