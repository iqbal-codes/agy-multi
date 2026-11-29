import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import {
	ACP_RULES_MARKER,
	buildAcpRulesBlock,
	isT3Host,
	parseAcpHostMode,
	resolveAcpHostMode,
} from "../src/acp/rules";
import { addProfile, ensureGlobalGeminiRules, removeManagedAcpRules, syncProfile } from "../src/profile";

const LEGACY_USER_LINE = "# Custom Instructions\nAlways speak kindly.";
const LEGACY_RULES = `# ACP & Multi-Agent Orchestration Rules

1. **Synchronous Execution & Command Handling (All ACP Clients):**
   - Always set \`WaitMsBeforeAsync: 10000\` (the maximum allowed) to ensure synchronous execution.

2. **Subagents & Multi-Agent Work:**
   - Uses \`T3_ACP_MCP_NODE\`.
   - Execute the task directly within the active thread rather than spawning hidden background subagents, unless the host provides a client-specific delegation tool.
`;

const MANAGED_V2_BLOCK = `<!-- agy-multi:acp-rules:start -->
<!-- version: 2 -->
# ACP & Multi-Agent Orchestration Rules
- Uses \`T3_ACP_MCP_NODE\`.
<!-- agy-multi:acp-rules:end -->`;

describe("ensureGlobalGeminiRules cleanup & per-session ACP rules", () => {
	it("does not create ~/.gemini/GEMINI.md when the file does not exist", async () => {
		const tempHome = join(tmpdir(), `test-gemini-home-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		try {
			await ensureGlobalGeminiRules(tempHome);
			const targetPath = join(tempHome, ".gemini", "GEMINI.md");
			expect(existsSync(targetPath)).toBe(false);
		} finally {
			rmSync(tempHome, { recursive: true, force: true });
		}
	});

	it("leaves user-only GEMINI.md untouched without appending ACP or T3 rules", async () => {
		const tempHome = join(tmpdir(), `test-gemini-home-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		const geminiDir = join(tempHome, ".gemini");
		const targetPath = join(geminiDir, "GEMINI.md");
		try {
			mkdirSync(geminiDir, { recursive: true });
			writeFileSync(targetPath, `${LEGACY_USER_LINE}\n`);

			await ensureGlobalGeminiRules(tempHome);

			const content = readFileSync(targetPath, "utf-8");
			expect(content).toBe(`${LEGACY_USER_LINE}\n`);
			expect(content).not.toContain("T3_ACP_MCP_NODE");
		} finally {
			rmSync(tempHome, { recursive: true, force: true });
		}
	});

	it("removes versioned managed ACP block while preserving user instructions before and after", async () => {
		const tempHome = join(tmpdir(), `test-gemini-home-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		const geminiDir = join(tempHome, ".gemini");
		const targetPath = join(geminiDir, "GEMINI.md");
		const trailingNote = "<!-- context7 -->\nUse Context7 MCP.\n<!-- context7 -->\n";
		try {
			mkdirSync(geminiDir, { recursive: true });
			writeFileSync(targetPath, `${LEGACY_USER_LINE}\n\n${MANAGED_V2_BLOCK}\n\n${trailingNote}`);

			await ensureGlobalGeminiRules(tempHome);
			await ensureGlobalGeminiRules(tempHome); // idempotent

			const content = readFileSync(targetPath, "utf-8");
			expect(content).toContain(LEGACY_USER_LINE);
			expect(content).toContain("Use Context7 MCP.");
			expect(content).not.toContain("agy-multi:acp-rules");
			expect(content).not.toContain("T3_ACP_MCP_NODE");
		} finally {
			rmSync(tempHome, { recursive: true, force: true });
		}
	});

	it("removes an unmarked legacy rules block while keeping surrounding user notes", async () => {
		const tempHome = join(tmpdir(), `test-gemini-home-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		const geminiDir = join(tempHome, ".gemini");
		const targetPath = join(geminiDir, "GEMINI.md");
		const trailingNote = "# My notes\nPrefer small diffs.";
		try {
			mkdirSync(geminiDir, { recursive: true });
			writeFileSync(targetPath, `${LEGACY_USER_LINE}\n\n${LEGACY_RULES}\n${trailingNote}\n`);

			await ensureGlobalGeminiRules(tempHome);

			const content = readFileSync(targetPath, "utf-8");
			expect(content).toContain(LEGACY_USER_LINE);
			expect(content).toContain(trailingNote);
			expect(content).not.toContain("# ACP & Multi-Agent Orchestration Rules");
			expect(content).not.toContain("T3_ACP_MCP_NODE");
		} finally {
			rmSync(tempHome, { recursive: true, force: true });
		}
	});

	it("cleanly handles a GEMINI.md that only contained the managed block", () => {
		expect(removeManagedAcpRules(`${MANAGED_V2_BLOCK}\n`)).toBe("");
	});

	it("resolves host modes (auto, generic, t3, none) and builds scoped ACP rule blocks", () => {
		expect(parseAcpHostMode("AUTO")).toBe("auto");
		expect(parseAcpHostMode("t3")).toBe("t3");
		expect(parseAcpHostMode("generic")).toBe("generic");
		expect(parseAcpHostMode("none")).toBe("none");
		expect(parseAcpHostMode("unknown")).toBeUndefined();

		expect(isT3Host(undefined, {})).toBe(false);
		expect(isT3Host(undefined, { T3_ACP_MCP_NODE: "/usr/bin/node" })).toBe(true);
		expect(isT3Host({ clientInfo: { name: "T3 Code" } }, {})).toBe(true);
		expect(isT3Host({ clientInfo: { name: "Zed" } }, {})).toBe(false);

		expect(resolveAcpHostMode("auto", { clientInfo: { name: "Zed" } }, {})).toBe("generic");
		expect(resolveAcpHostMode("auto", { clientInfo: { name: "T3 Code" } }, {})).toBe("t3");
		expect(resolveAcpHostMode("generic", { clientInfo: { name: "T3 Code" } }, { T3_ACP_MCP_NODE: "/x" })).toBe(
			"generic",
		);
		expect(resolveAcpHostMode("t3", undefined, {})).toBe("t3");
		expect(resolveAcpHostMode("none", { clientInfo: { name: "T3 Code" } }, {})).toBe("none");

		const generic = buildAcpRulesBlock("generic")!;
		expect(generic).toContain(ACP_RULES_MARKER);
		expect(generic).toContain("Never tight-poll `manage_task`");
		expect(generic).toContain("TimerCondition");
		expect(generic).not.toContain("T3_ACP_MCP_NODE");
		expect(generic).not.toContain("invoke_subagent");

		const t3 = buildAcpRulesBlock("t3")!;
		expect(t3).toContain("Never tight-poll `manage_task`");
		expect(t3).toContain("T3_ACP_MCP_NODE");
		expect(t3).toContain("invoke_subagent");

		expect(buildAcpRulesBlock("none")).toBeUndefined();
	});

	it("links shared skills, MCP configs, tokens, hooks, and agents from primary home rather than isolating per account", async () => {
		const sandbox = join(tmpdir(), `test-profile-shared-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		const realHome = join(sandbox, "real-home");
		const multiRoot = join(sandbox, "multi-root");
		const prevRealHome = process.env.REAL_HOME;
		const prevMultiRoot = process.env.AGY_MULTI_ROOT;

		try {
			mkdirSync(join(realHome, ".gemini", "config"), { recursive: true });
			mkdirSync(join(realHome, ".gemini", "skills", "shared-skill"), { recursive: true });
			mkdirSync(join(realHome, ".gemini", "hooks"), { recursive: true });
			mkdirSync(join(realHome, ".gemini", "agents"), { recursive: true });
			mkdirSync(join(realHome, ".gemini", "antigravity-cli", "mcp"), { recursive: true });
			writeFileSync(join(realHome, ".gemini", "config", "mcp_config.json"), '{"mcpServers":{"s1":{}}}');
			writeFileSync(join(realHome, ".gemini", "skills", "shared-skill", "SKILL.md"), "---\nname: shared-skill\n---\n");
			writeFileSync(join(realHome, ".gemini", "antigravity-cli", "mcp_oauth_tokens.json"), '{"t":"1"}');

			process.env.REAL_HOME = realHome;
			process.env.AGY_MULTI_ROOT = multiRoot;

			await addProfile("acct-shared", { login: false, canary: false });
			await syncProfile("acct-shared");

			const acctGemini = join(multiRoot, "profiles", "acct-shared", "home", ".gemini");
			for (const rel of [
				"config",
				"skills",
				"hooks",
				"agents",
				join("antigravity-cli", "mcp"),
				join("antigravity-cli", "mcp_oauth_tokens.json"),
			]) {
				const target = join(acctGemini, rel);
				expect(lstatSync(target).isSymbolicLink()).toBe(true);
				expect(realpathSync(target)).toBe(realpathSync(join(realHome, ".gemini", rel)));
			}
		} finally {
			if (prevRealHome === undefined) delete process.env.REAL_HOME;
			else process.env.REAL_HOME = prevRealHome;
			if (prevMultiRoot === undefined) delete process.env.AGY_MULTI_ROOT;
			else process.env.AGY_MULTI_ROOT = prevMultiRoot;
			rmSync(sandbox, { recursive: true, force: true });
		}
	});
});
