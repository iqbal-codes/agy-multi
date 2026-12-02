#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { loadState } from "./account-pool";
import { parseAcpProxyOptions } from "./acp/cli-args";
import { runAcpProxy } from "./acp/server";
import { aggregateTokens, collectAllTurns, renderPeriodTable, renderStatsTable } from "./analytics";
import { isPublicGeminiModel } from "./model-catalog";
import { DEFAULT_SWITCH_DELAY_MS } from "./paths";
import { ProbeSync, type SyncProfileResult } from "./probe-sync";
import { addProfile, disableProfile, enableProfile, hasValidAuth, loginProfile, syncProfile, syncProfiles } from "./profile";
import { listProfiles, loadProfile, removeProfile } from "./registry";
import { RunFailure, runWithFailover } from "./runner";
import { ensureAgy } from "./setup";
import type { Profile } from "./types";
import { runUpdateCommand } from "./update";
import { formatMultiUsageReport, readCachedUsage } from "./usage";
import { VERSION } from "./version";

/** Short age for cache lines: `42s`, `7m`, `3h`, `2d`. */
function ageText(ms: number): string {
	const seconds = Math.max(0, Math.round(ms / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.round(minutes / 60);
	if (hours < 24) return `${hours}h`;
	return `${Math.round(hours / 24)}d`;
}

interface SyncSummaryEntry extends SyncProfileResult {
	authMissing?: boolean;
}

function printSyncSummary(result: SyncSummaryEntry): void {
	const quotaRaw =
		result.usage && result.usage.windows.length > 0
			? result.usage.windows.map(w => `${w.family} ${w.window} ${w.remainingPct}%`).join(", ")
			: "unavailable";
	const usageAge = result.usage ? ageText(Date.now() - result.usage.fetchedAt) : undefined;
	const quotaText =
		quotaRaw === "unavailable"
			? quotaRaw
			: result.usageRefreshed
				? quotaRaw
				: `cached (${quotaRaw}${usageAge ? `, ${usageAge} old` : ""})`;
	const modelsCount = result.models
		? result.models.models.filter(m => isPublicGeminiModel(m.modelId)).length
		: 0;
	const reasoningText =
		result.reasoningCount !== undefined ? `${result.reasoningCount} model(s)` : "skipped";
	const authHint = result.authMissing
		? `\tauth: missing (run \`agy-multi profile login ${result.slug}\`)`
		: "";
	console.log(`${result.slug}${authHint}\tquota: ${quotaText}\tmodels: ${modelsCount}\treasoning: ${reasoningText}`);
}

/**
 * Sync usage, models, and reasoning in parallel right after login or explicit profile sync.
 */
async function syncAccountCaches(
	profiles: Profile[],
	options: { force?: boolean; forceUsage?: boolean } = {},
): Promise<SyncSummaryEntry[]> {
	const authStates = new Map(
		await Promise.all(profiles.map(async profile => [profile.slug, await hasValidAuth(profile)] as const)),
	);
	const probes = new ProbeSync();
	const results = await probes.syncAll(profiles, {
		usage: true,
		models: true,
		reasoning: true,
		...options,
	});
	return results.map(result => ({
		...result,
		...(authStates.get(result.slug) === false ? { authMissing: true } : {}),
	}));
}

const HELP = `agy-multi — run the official agy CLI across multiple isolated accounts

Usage:
  agy-multi profile add [<slug>] [--home <dir>] [--remote] [--no-login] [--no-canary] [--clean]
  agy-multi profile login <slug> [--remote] [--no-canary]
  agy-multi profile list
  agy-multi profile disable <slug>
  agy-multi profile enable <slug>
  agy-multi profile sync [<slug>] [--force]
  agy-multi profile remove <slug>
  agy-multi quota [--profile <slug>] [--refresh]
  agy-multi multi-usage [--profile <slug>] [--refresh]
  agy-multi models [--profile <slug>] [--refresh]
  agy-multi usage [--daily | --weekly | --monthly] [--profile <slug>] [--json]
  agy-multi acp [--host <auto|generic|t3|none>] [--t3] [--no-acp-rules]
                [--sequential] [--clean] [--skills <list>]
                [--compaction-threshold <tokens>] [--switch-delay <seconds>]
                [--handoff-context <chars>] [-- agy acp args...]
  agy-multi t3acp [acp options...]   (shorthand for: agy-multi acp --host t3)
  agy-multi run --prompt <text> [--clean] [--no-skills] [--skills <list>]
                 [--system-prompt <text|file>] [--append-system-prompt <text|file>]
                 [--conversation <id>] [--model <id>] [--profile <slug>]
                 [--cwd <dir>] [--json] [--max-switches <n>]
  agy-multi state
  agy-multi update [--check] [--force]
  agy-multi --version

Profile Naming:
  profile add names the account account-1, account-2, … when <slug> is omitted;
  pass a slug to name it manually.

Sync & Quota:
  profile sync provisions shared configuration and always re-probes quota for
  all healthy accounts in parallel; --force also refreshes model catalogs.
  ACP automatically warms stale caches in the background on startup in pool
  mode. --refresh probes all accounts in parallel on demand.

ACP Options:
  --host <auto|generic|t3|none>  ACP rules profile injected per session (default: auto; auto-detects T3 Code).
  --t3                           Shorthand for --host t3 (same as \`agy-multi t3acp\`).
  --no-acp-rules                 Shorthand for --host none (disable ACP rule injection).
  --clean                        Bypasses ambient user skills, MCP servers, plugins, and rules.
  --skills <list>                Comma-separated skill names or directories to inject per session.
  --compaction-threshold <tokens> Auto-compacts conversation when context reaches this limit (default: 300000, 0 to disable).
  --switch-delay <seconds>       Pause before handing a turn to another account (default: ${DEFAULT_SWITCH_DELAY_MS / 1000}).
  --handoff-context <chars>      Cap the transcript replayed when a conversation cannot be resumed (default: all of it).
  --sequential                   Keep only one account active at a time; no background probing.

Subagent Clean Mode & Manual Injections (ala Pi Agent):
  --clean / --no-skills          Bypasses default skills, plugins, rules bloat and slash commands.
  --skills <list>                Comma-separated skill names or directories to inject.
  --system-prompt <text|file>    Custom system prompt (text or file path).
  --append-system-prompt <file>  Additional instructions appended to prompt.

Each profile is a separate HOME; the official agy binary and its OAuth client
are never modified.
`;

async function main(): Promise<void> {
	const rawArgs = Bun.argv.slice(2);
	if ((rawArgs[0] === "acp" || rawArgs[0] === "t3acp") && rawArgs[1] !== "--help" && rawArgs[1] !== "-h") {
		await ensureAgy({ autoInstall: true });
		const acpArgs = rawArgs[0] === "t3acp" ? ["--host", "t3", ...rawArgs.slice(1)] : rawArgs.slice(1);
		await runAcpProxy(parseAcpProxyOptions(acpArgs));
		return;
	}

	const { values, positionals } = parseArgs({
		args: Bun.argv.slice(2),
		allowPositionals: true,
		options: {
			prompt: { type: "string" },
			conversation: { type: "string" },
			model: { type: "string" },
			profile: { type: "string" },
			"max-switches": { type: "string" },
			"switch-delay": { type: "string" },
			"allow-account-pool": { type: "boolean" },
			cwd: { type: "string" },
			json: { type: "boolean" },
			"no-canary": { type: "boolean" },
			"no-login": { type: "boolean" },
			remote: { type: "boolean" },
			home: { type: "string" },
			clean: { type: "boolean" },
			"no-skills": { type: "boolean" },
			skills: { type: "string" },
			"system-prompt": { type: "string" },
			"append-system-prompt": { type: "string" },
			daily: { type: "boolean" },
			weekly: { type: "boolean" },
			monthly: { type: "boolean" },
			refresh: { type: "boolean" },
			check: { type: "boolean" },
			force: { type: "boolean" },
			version: { type: "boolean", short: "v" },
			help: { type: "boolean", short: "h" },
		},
	});

	const [command, subcommand, ...rest] = positionals;
	if (values.version) {
		console.log(VERSION);
		return;
	}
	if (!command || values.help) {
		console.log(HELP);
		return;
	}

	if (command === "update") {
		await runUpdateCommand({ check: Boolean(values.check), force: Boolean(values.force) });
		return;
	}

	if (command === "profile") {
		if (subcommand === "add") {
			const slug = rest[0];
			if (!values["no-login"] || !values["no-canary"]) {
				await ensureAgy();
			}
			const profile = await addProfile(slug, {
				home: values.home,
				login: !values["no-login"],
				canary: !values["no-canary"],
				remote: Boolean(values.remote),
				clean: Boolean(values.clean),
			});
			const status = profile.bannedAt
				? "banned"
				: profile.authRequiredAt
					? "auth-required"
					: profile.lastGenerationOkAt
						? "ok"
						: "unknown";
			console.log(`${profile.slug}\t${profile.email ?? "(no email)"}\t${status}`);
			if (!values["no-login"]) {
				const [summary] = await syncAccountCaches([profile], { force: true });
				if (summary) printSyncSummary(summary);
			}
			return;
		}
		if (subcommand === "login") {
			const slug = rest[0];
			if (!slug) throw new Error("usage: agy-multi profile login <slug> [--remote] [--no-canary]");
			await ensureAgy();
			const profile = await loginProfile(slug, {
				remote: Boolean(values.remote),
				canary: !values["no-canary"],
			});
			console.log(`logged in ${profile.slug}\t${profile.email ?? "(no email)"}`);
			const [summary] = await syncAccountCaches([profile], { force: true });
			if (summary) printSyncSummary(summary);
			return;
		}
		if (subcommand === "list") {
			const profiles = await listProfiles();
			if (!profiles.length) {
				console.log("no profiles");
				return;
			}
			for (const profile of profiles) {
				const status = profile.disabled
					? "disabled"
					: profile.bannedAt
						? "banned"
						: profile.authRequiredAt
							? "auth-required"
							: profile.lastGenerationOkAt
								? "ok"
								: "unknown";
				console.log(
					`${profile.slug}\t${profile.email ?? "(no email)"}\t${status}\tlastOk=${profile.lastGenerationOkAt ?? "-"}`,
				);
			}
			return;
		}
		if (subcommand === "disable") {
			const slug = rest[0];
			if (!slug) throw new Error("usage: agy-multi profile disable <slug>");
			const profile = await disableProfile(slug);
			console.log(`disabled ${profile.slug}`);
			return;
		}
		if (subcommand === "enable") {
			const slug = rest[0];
			if (!slug) throw new Error("usage: agy-multi profile enable <slug>");
			const profile = await enableProfile(slug);
			console.log(`enabled ${profile.slug}`);
			return;
		}
		if (subcommand === "sync") {
			const slug = rest[0];
			if (slug) {
				const profile = await loadProfile(slug);
				if (!profile) throw new Error(`profile not found: ${slug}`);
				if (!profile.home) {
					if (!(await syncProfile(slug))) throw new Error(`could not sync profile: ${slug}`);
					console.log(`synced ${slug}`);
				}
				const [summary] = await syncAccountCaches([profile], {
					forceUsage: true,
					force: Boolean(values.force),
				});
				if (summary) printSyncSummary(summary);
				else console.error(`${slug}: skipped (disabled, banned, or auth-required)`);
			} else {
				const synced = await syncProfiles();
				if (synced.length > 0) {
					console.log(`synced ${synced.length} profile(s): ${synced.join(", ")}`);
				}
				const profiles = await listProfiles();
				const results = await syncAccountCaches(profiles, {
					forceUsage: true,
					force: Boolean(values.force),
				});
				for (const summary of results) printSyncSummary(summary);
				const syncedSlugs = new Set(results.map(result => result.slug));
				const skipped = profiles.filter(profile => !syncedSlugs.has(profile.slug));
				if (skipped.length > 0) {
					console.error(`skipped ${skipped.length} unhealthy profile(s): ${skipped.map(p => p.slug).join(", ")}`);
				}
			}
			return;
		}
		if (subcommand === "remove") {
			const slug = rest[0];
			if (!slug) throw new Error("usage: agy-multi profile remove <slug>");
			await removeProfile(slug);
			console.log(`removed ${slug}`);
			return;
		}
		throw new Error(`unknown profile command: ${subcommand ?? "(none)"}`);
	}

	if (command === "quota") {
		const profiles = (await listProfiles()).filter(p => !values.profile || p.slug === values.profile);
		if (!profiles.length) {
			console.log("no profiles");
			return;
		}
		if (values.refresh) {
			await ensureAgy();
			const probes = new ProbeSync();
			await probes.syncAll(profiles, { usage: true, force: true });
		}
		let oldest: number | undefined;
		for (const profile of profiles) {
			const snapshot = await readCachedUsage(profile.slug);
			if (!snapshot) {
				console.log(`${profile.slug}\t(no cached usage; run with --refresh)`);
				continue;
			}
			oldest = Math.min(oldest ?? snapshot.fetchedAt, snapshot.fetchedAt);
			for (const window of snapshot.windows) {
				console.log(
					`${profile.slug}\t${window.family}\t${window.window}\t${window.remainingPct}%\t${window.resetsAt}`,
				);
			}
		}
		if (oldest !== undefined) {
			console.error(
				`# cached ${ageText(Date.now() - oldest)} ago; ${values.refresh ? "refreshed in parallel" : "--refresh syncs all accounts in parallel"}`,
			);
		}
		return;
	}

	if (command === "multi-usage") {
		const profiles = (await listProfiles()).filter(p => !values.profile || p.slug === values.profile);
		if (values.refresh) {
			await ensureAgy();
			const probes = new ProbeSync();
			await probes.syncAll(profiles, { usage: true, force: true });
		}
		const entries = await Promise.all(
			profiles.map(async profile => ({ profile, snapshot: await readCachedUsage(profile.slug) })),
		);
		console.log(formatMultiUsageReport(entries));
		return;
	}

	if (command === "models") {
		await ensureAgy();
		const profiles = (await listProfiles()).filter(p => !values.profile || p.slug === values.profile);
		if (!profiles.length) {
			console.log("no profiles");
			return;
		}
		const probes = new ProbeSync();
		const synced = await probes.syncAll(profiles, {
			usage: false,
			models: true,
			force: Boolean(values.refresh),
		});
		const bySlug = new Map(synced.map(row => [row.slug, row.models]));
		for (const profile of profiles) {
			const snapshot = bySlug.get(profile.slug) ?? null;
			if (!snapshot || snapshot.models.length === 0) {
				console.log(`${profile.slug}\t(unavailable)`);
				continue;
			}
			const models = snapshot.models.filter(model => isPublicGeminiModel(model.modelId));
			if (!models.length) console.log(`${profile.slug}\t(no Gemini models available)`);
			for (const model of models) {
				console.log(`${profile.slug}\t${model.modelId}\t${model.name ?? ""}`);
			}
		}
		return;
	}

	if (command === "usage" || command === "tokens") {
		const turns = await collectAllTurns(values.profile);
		const stats = aggregateTokens(turns);

		if (values.json) {
			if (values.daily) console.log(JSON.stringify(stats.today, null, 2));
			else if (values.weekly) console.log(JSON.stringify(stats.thisWeek, null, 2));
			else if (values.monthly) console.log(JSON.stringify(stats.thisMonth, null, 2));
			else console.log(JSON.stringify(stats, null, 2));
			return;
		}

		if (values.daily) console.log(renderPeriodTable(stats.today));
		else if (values.weekly) console.log(renderPeriodTable(stats.thisWeek));
		else if (values.monthly) console.log(renderPeriodTable(stats.thisMonth));
		else console.log(renderStatsTable(stats));
		return;
	}

	if (command === "run") {
		if (!values.prompt) throw new Error("usage: agy-multi run --prompt <text>");
		await ensureAgy();
		try {
			const skills = values.skills
				? values.skills
						.split(",")
						.map(s => s.trim())
						.filter(Boolean)
				: undefined;

			const report = await runWithFailover({
				prompt: values.prompt,
				conversationId: values.conversation,
				model: values.model,
				cwd: values.cwd,
				maxSwitches: values["max-switches"] ? Number(values["max-switches"]) : undefined,
				onlyProfile: values.profile,
				switchDelayMs: values["switch-delay"]
					? Math.round(Number(values["switch-delay"]) * 1000)
					: DEFAULT_SWITCH_DELAY_MS,
				clean: Boolean(values.clean || values["no-skills"]),
				systemPrompt: values["system-prompt"],
				appendSystemPrompt: values["append-system-prompt"],
				skills,
			});
			if (values.json) {
				console.log(
					JSON.stringify(
						{
							profile: report.profile.slug,
							kind: report.kind,
							switched: report.switched,
							attempts: report.attempts,
							result: report.outcome.result,
						},
						null,
						2,
					),
				);
			} else {
				console.log(report.outcome.result?.response ?? "");
			}
		} catch (error) {
			if (error instanceof RunFailure) {
				console.error(`run failed on ${error.profile.slug}: ${error.kind}`);
				const detail = error.outcome.stderr.trim() || error.outcome.stdout.trim();
				if (detail) console.error(detail);
				process.exitCode = 1;
				return;
			}
			throw error;
		}
		return;
	}

	if (command === "state") {
		console.log(JSON.stringify(await loadState(), null, 2));
		return;
	}

	console.log(HELP);
}

main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
});
