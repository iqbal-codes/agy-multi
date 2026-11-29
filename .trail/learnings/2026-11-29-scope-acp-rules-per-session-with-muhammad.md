---
title: Scope ACP rules per session with host modes and enforce daemon hold backoff
author: Muhammad
date: 2026-11-29
branch: main
id: l-7f536330
scope: repo
status: active
src: agent
touches:
  - install.ps1
  - install.sh
  - src/README.md
  - src/acp/cli-args.ts
  - src/acp/server.ts
  - src/acp/turn-supervisor.ts
  - src/index.ts
  - src/profile.ts
  - test/acp-cli-args.test.ts
  - test/acp-proxy.test.ts
---

## Decided
- Inject ACP runtime rules per session through `_meta.antigravity.systemPrompt.append` instead of writing a global block into `~/.gemini/GEMINI.md`, and have `ensureGlobalGeminiRules` strip any legacy/managed global block while leaving user instructions untouched. Global rules leaked ACP-only restrictions (mandatory `manage_task(list)` every turn, T3 `invoke_subagent` ban) into non-ACP sessions like Orca or native `agy`.
- Support `--host <auto|generic|t3|none>` (`--t3`, `--no-acp-rules`, and `agy-multi t3acp` shorthand) so T3 Code subagent delegation (`T3_ACP_MCP_NODE`) is only injected for T3 hosts (`auto` detects `T3_ACP_MCP_NODE` or T3 `clientInfo.name`), while other ACP hosts receive slim anti-tight-poll rules.
- Enforce progressive minimum wait backoff (`20s -> 30s -> 45s -> 60s`, overridable via `AGY_MULTI_HOLD_BACKOFF_MS`) in `TurnSupervisor` and update `daemonHoldPrompt` to forbid repeated in-turn `manage_task(status)` polling and instruct the model to arm `schedule(DurationSeconds, TimerCondition)` then end the turn immediately so the proxy sleeps at zero token cost.

## Tried and ruled out
- Keeping `Never end a turn while a manage_task task is still running` with `short schedule timers` in global `GEMINI.md`: `schedule` is non-blocking until turn end, so models trapped themselves inside a single turn tight-polling `manage_task(status)` dozens of times and burning tens of millions of cache-read tokens.

## In the code
- `src/acp/rules.ts` (`AcpHostMode`, `resolveAcpHostMode`, `buildAcpRulesBlock`)
- `src/acp/turn-supervisor.ts` (`DEFAULT_HOLD_BACKOFF_MS`, `resolveHoldBackoffMs`, `holdBackoffFloorMs`, `daemonHoldPrompt`)
- `src/acp/cli-args.ts`, `src/acp/server.ts`, `src/index.ts`, `src/profile.ts` (`removeManagedAcpRules`, `ensureGlobalGeminiRules`)
