---
id: bugfix
name: Bug Fix Delivery
description: Repro-first bug fix flow with black-box regression check and code review.
when_to_use: Reported bugs from GitHub issues or operators.
---
1. If requirements or reproduction steps are unclear, delegate to `pm` for a crisp `ticket` Artifact.
2. Delegate to `qa` to capture reproduction/regression cases in `test_plan`.
3. Delegate to `fullstack` to fix the root cause, add regression tests, and publish `pr_ref`.
4. Delegate to `qa` for black-box verification + evidence (`qa_report`).
5. Delegate to `reviewer` for diff + QA review (`review_handoff`); run fix loop if needed.
