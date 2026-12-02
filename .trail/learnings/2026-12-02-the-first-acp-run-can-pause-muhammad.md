---
title: "The first ACP run can pause ten seconds while switching to the selected model's account"
author: Muhammad
date: 2026-12-02
branch: main
id: l-e30e0bd7
scope: repo
status: active
src: agent
touches:
  - "src/acp/server.ts#handleModelChangeRequest"
  - "src/acp/server.ts#paceAccountSwitch"
  - "src/paths.ts#DEFAULT_SWITCH_DELAY_MS"
  - test/acp-models.test.ts
---

## Decided
When diagnosing a long Starting ACP status, correlate the child ACP logs by wrapper PID across profile directories. An initial session can be ready before model selection moves the empty conversation to a different profile. One local trace showed 2.9 seconds to advertise models on the initial profile, 10.0 seconds to the second session/new, and 6.0 seconds for the second profile to advertise models. The first profile's session closed on rebind before the first prompt.

## Tried and ruled out
ACP initialize took under a millisecond in the child trace. Timing initialize alone misses both session startup and model routing. Replayed the existing capable-profile model routing test in an isolated fixture with production pacing and with the delay disabled. Model selection took 10,023 ms and 21 ms respectively.

## Watch out
The startup label can also cover ordinary cold backend startup, even without a handoff. A different provider-level health probe may run session/new, so look for the second profile applying the model and the first profile closing its session before the prompt. Reducing switch delay also affects handoffs after a quota failure.

In the code: this trace was captured when DEFAULT_SWITCH_DELAY_MS in src/paths.ts was 10,000 and handleModelChangeRequest in src/acp/server.ts applied it to the first model selection. New sessions now rank again as soon as the model is known and can move before the first prompt without pacing. The default is now zero for all handoffs. To verify that an explicit delay still works, use the ACP quota-failover test in test/acp-proxy.test.ts with --switch-delay 1.
