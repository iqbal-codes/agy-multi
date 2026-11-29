import { isRecord } from "../fs-utils";

/**
 * Controls which ACP runtime rules `agy-multi acp` injects into child sessions
 * via `_meta.antigravity.systemPrompt.append`.
 *
 * - `auto` (default): detects T3 Code from env/clientInfo and adds T3 delegation rules only there;
 *   all other ACP hosts receive slim generic ACP rules.
 * - `generic`: slim generic ACP rules only (never includes T3-specific delegation rules).
 * - `t3`: generic ACP rules plus T3 Code subagent delegation rules.
 * - `none`: disables ACP rule injection completely.
 */
export type AcpHostMode = "auto" | "generic" | "t3" | "none";
export type ResolvedAcpHostMode = "generic" | "t3" | "none";

export const ACP_RULES_MARKER = "<!-- agy-multi:acp-session-rules -->";

/** Slim ACP rules injected per-session for turn-based ACP hosts. */
export const ACP_GENERIC_RULES = `${ACP_RULES_MARKER}
# ACP Runtime Rules

This session runs behind an ACP proxy (\`agy-multi acp\`), which is turn-based:

- **Commands expected to finish (builds, tests, linters, scripts):**
  - Set \`WaitMsBeforeAsync: 10000\` (the runtime maximum; commands longer than 10s move to a background \`manage_task\`).
  - **Never tight-poll \`manage_task\`**: do not call \`manage_task\` with Action \`status\` repeatedly in the same turn without waiting.
  - When a command moves to the background, call \`schedule\` with \`DurationSeconds: 20\` (backing off \`30\` -> \`45\` -> \`60\` on subsequent checks) and \`TimerCondition: "<taskId>"\`, then **end the sub-turn with no further tool calls**. The ACP proxy sleeps at zero token cost and automatically resumes you to check \`manage_task\` with Action \`status\` once.
  - Never conclude the task claiming a build/test was launched in the background without observing its result.
  - During edit iterations, prefer fast/targeted checks and run full verification suites once after edits are complete.
- **Intentional long-running daemons (dev servers, watchers):** explicitly state the command/service/port, task ID, absolute log path, and how to inspect or terminate it via \`manage_task\`.`;

/** Appended only when the active ACP host is T3 Code (`--host t3` / `--t3` / `t3acp` / auto-detected). */
export const ACP_T3_SUBAGENT_RULES = `## T3 Code Subagent Delegation

- **Do not use internal \`invoke_subagent\` for user-facing tasks:** it runs inside the local daemon and is invisible to T3 Code.
- **Delegate subagents via T3 Code's ACP MCP bridge** so they appear as first-class child threads:
  \`\`\`bash
  ELECTRON_RUN_AS_NODE=1 "$T3_ACP_MCP_NODE" "$T3_ACP_MCP_ENTRYPOINT" acp-mcp-call delegate_task '{"task":"<task description>","target":{"providerInstanceId":"antigravity-acp","model":"gemini-3.8-flash"},"mode":"async","clientRequestId":"<unique-id>"}'
  \`\`\``;

const VALID_HOST_MODES = new Set<AcpHostMode>(["auto", "generic", "t3", "none"]);

export function parseAcpHostMode(value: string | undefined): AcpHostMode | undefined {
	if (!value) return undefined;
	const normalized = value.trim().toLowerCase() as AcpHostMode;
	return VALID_HOST_MODES.has(normalized) ? normalized : undefined;
}

export function isT3Host(
	clientInitialize?: unknown,
	env: Record<string, string | undefined> = process.env,
): boolean {
	if (env.T3_ACP_MCP_NODE?.trim() || env.T3_ACP_MCP_ENTRYPOINT?.trim()) return true;
	if (isRecord(clientInitialize) && isRecord(clientInitialize.clientInfo)) {
		const name = typeof clientInitialize.clientInfo.name === "string" ? clientInitialize.clientInfo.name : "";
		if (/\bt3\b|t3[-_\s]?code/i.test(name)) return true;
	}
	return false;
}

export function resolveAcpHostMode(
	mode: AcpHostMode = "auto",
	clientInitialize?: unknown,
	env: Record<string, string | undefined> = process.env,
): ResolvedAcpHostMode {
	if (mode === "none" || mode === "generic" || mode === "t3") return mode;
	return isT3Host(clientInitialize, env) ? "t3" : "generic";
}

export function buildAcpRulesBlock(mode: ResolvedAcpHostMode): string | undefined {
	if (mode === "none") return undefined;
	if (mode === "t3") return `${ACP_GENERIC_RULES}\n\n${ACP_T3_SUBAGENT_RULES}`;
	return ACP_GENERIC_RULES;
}
