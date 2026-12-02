---
id: feature
name: Standard Feature Delivery
description: Full SDLC flow for new features or multi-file changes.
when_to_use: New features, schema/API changes, or multi-component UI work.
---
1. Delegate to `pm` to produce a refined `ticket` Artifact.
2. Delegate to `qa` with the `ticket` to produce a `test_plan` Artifact.
3. Delegate to `fullstack` with `ticket` + `test_plan` to implement, test, and open a PR (`pr_ref`).
4. Delegate to `qa` to verify the PR black-box against `test_plan` and publish `qa_report` + `evidence` Artifacts.
5. Delegate to `reviewer` to review the diff + `qa_report` and publish `review_handoff`.
6. If `qa_report` has failures or `review_handoff` requests changes, loop back to `fullstack` (fresh session with `review_handoff`) and re-verify until clean or Guardrail cap is hit.
7. Call `finish_run` once verified (human merges the PR).
