import { isAbsolute, relative, resolve, sep } from "node:path";
import {
	calculateAverageTokensPerSecond,
	formatTokenRate,
	formatTokens,
	formatLiveTokensPerSecond,
	estimateLiveOutputTokens,
	truncateModelName,
} from "./lib.ts";
import type { LiveContentBlock, TokenRateSample } from "./lib.ts";

type Usage = {
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
	cost?: { total?: number };
};

type FooterMessage = {
	role: string;
	usage?: Usage;
	durationMs?: number;
	content?: ReadonlyArray<LiveContentBlock>;
	timestamp?: number;
};

type FooterEntry = {
	type?: string;
	message?: FooterMessage;
	usage?: Usage;
};

type AssistantMessageEvent = {
	delta?: string;
	partial?: FooterMessage;
};

type MessageEvent = {
	message: FooterMessage;
	assistantMessageEvent?: AssistantMessageEvent;
};

type ContextUsage = {
	tokens?: number | null;
	contextWindow?: number;
	percent?: number | null;
};

type FooterData = {
	getGitBranch(): string | null;
	getExtensionStatuses(): ReadonlyMap<string, string>;
	getAvailableProviderCount(): number;
	onBranchChange(callback: () => void): () => void;
};

type FooterTheme = {
	fg(color: string, text: string): string;
};

type FooterComponent = {
	dispose?: () => void;
	invalidate(): void;
	render(width: number): string[];
};

type FooterContext = {
	mode: string;
	cwd?: string;
	sessionManager: {
		getBranch?: () => FooterEntry[];
		getEntries?: () => FooterEntry[];
		getCwd?: () => string;
		getSessionName?: () => string | undefined;
	};
	model?: {
		id?: string;
		contextWindow?: number;
		reasoning?: boolean;
		provider?: string;
	};
	thinkingLevel?: string;
	getContextUsage?: () => ContextUsage | undefined;
	ui: {
		setFooter(
			factory: (
				tui: { requestRender(): void },
				theme: FooterTheme,
				footerData: FooterData,
			) => FooterComponent,
		): void;
		setWorkingMessage(message?: string): void;
		setWorkingVisible(visible: boolean): void;
	};
};

type CommandContext = {
	sessionManager: FooterContext["sessionManager"];
	ui: {
		notify(message: string, kind?: "info" | "warning" | "error"): void;
	};
};

type ExtensionApi = {
	on(
		event: "session_start",
		handler: (event: unknown, ctx: FooterContext) => void,
	): void;
	on(
		event: "message_start" | "message_update" | "message_end",
		handler: (event: MessageEvent, ctx: FooterContext) => void,
	): void;
	registerCommand(
		name: string,
		options: {
			description: string;
			handler: (args: string, ctx: CommandContext) => void | Promise<void>;
		},
	): void;
};

function branchEntries(ctx: FooterContext): FooterEntry[] {
	return ctx.sessionManager.getBranch?.() ?? [];
}

function allEntries(ctx: FooterContext): FooterEntry[] {
	// The built-in footer aggregates the whole session, not just the active branch.
	return ctx.sessionManager.getEntries?.() ?? branchEntries(ctx);
}

/** Collect measurable assistant response rates for the /toks command. */
function tokenRateSamples(ctx: CommandContext): TokenRateSample[] {
	const samples: TokenRateSample[] = [];
	const entries = ctx.sessionManager.getEntries?.() ?? ctx.sessionManager.getBranch?.() ?? [];
	for (const entry of entries) {
		if (entry.type !== "message" || entry.message?.role !== "assistant") continue;
		const output = entry.message.usage?.output;
		const durationMs = entry.message.durationMs;
		if (typeof output !== "number" || durationMs === undefined || durationMs <= 0) continue;
		samples.push({ outputTokens: output, durationMs });
	}
	return samples;
}

function addUsage(
	totals: { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number },
	usage: Usage | undefined,
): void {
	if (!usage) return;
	if (typeof usage.input === "number") totals.input += usage.input;
	if (typeof usage.output === "number") totals.output += usage.output;
	if (typeof usage.cacheRead === "number") totals.cacheRead += usage.cacheRead;
	if (typeof usage.cacheWrite === "number") totals.cacheWrite += usage.cacheWrite;
	if (typeof usage.cost?.total === "number") totals.cost += usage.cost.total;
}

/** Collect the same cumulative usage and latest cache-hit data as the default footer. */
function getSessionStats(ctx: FooterContext): {
	totals: { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number };
	latestCacheHitRate: number | undefined;
} {
	const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
	let latestCacheHitRate: number | undefined;

	for (const entry of allEntries(ctx)) {
		if (entry.type === "usage") {
			addUsage(totals, entry.usage);
			continue;
		}
		if (entry.type !== "message") {
			if ((entry.type === "branch_summary" || entry.type === "compaction") && entry.usage) {
				addUsage(totals, entry.usage);
			}
			continue;
		}

		const message = entry.message;
		if (message?.role === "assistant") {
			addUsage(totals, message.usage);
			const promptTokens =
				(message.usage?.input ?? 0) +
				(message.usage?.cacheRead ?? 0) +
				(message.usage?.cacheWrite ?? 0);
			if (promptTokens > 0) {
				latestCacheHitRate = ((message.usage?.cacheRead ?? 0) / promptTokens) * 100;
			}
		} else if (message?.role === "toolResult" && message.usage) {
			addUsage(totals, message.usage);
		}
	}

	return { totals, latestCacheHitRate };
}

/** Replace a home directory with ~ when possible. */
function formatCwdForFooter(cwd: string, home: string | undefined): string {
	if (!home) return cwd;
	const resolvedCwd = resolve(cwd);
	const resolvedHome = resolve(home);
	const relativeToHome = relative(resolvedHome, resolvedCwd);
	const isInsideHome =
		relativeToHome === "" ||
		(relativeToHome !== ".." && !relativeToHome.startsWith(`..${sep}`) && !isAbsolute(relativeToHome));
	if (!isInsideHome) return cwd;
	return relativeToHome === "" ? "~" : `~${sep}${relativeToHome}`;
}

function sanitizeStatusText(text: string): string {
	return text
		.replace(/[\r\n\t]/g, " ")
		.replace(/ +/g, " ")
		.trim();
}

/** Local width helpers keep the extension free of external UI packages. */
function visibleWidth(text: string): number {
	return text.replace(/\x1b\[[0-9;]*m/g, "").length;
}

function truncateToWidth(text: string, width: number, ellipsis = "..."): string {
	if (visibleWidth(text) <= width) return text;
	const keep = Math.max(0, width - ellipsis.length);
	return `${text.slice(0, keep)}${ellipsis}`;
}

function contextStats(ctx: FooterContext): string | undefined {
	const usage = ctx.getContextUsage?.();
	const contextWindow = usage?.contextWindow ?? ctx.model?.contextWindow ?? 0;
	if (contextWindow <= 0) return undefined;

	const percent = usage?.percent;
	const percentText = percent === null || percent === undefined
		? "?"
		: `${percent.toFixed(1)}%`;
	return `${percentText}/${formatTokens(contextWindow)}`;
}

/** Use exact reported output usage when available, with a streamed-text fallback. */
function liveOutputTokens(event: MessageEvent): number | undefined {
	const reported = event.message.usage?.output;
	if (typeof reported === "number" && reported > 0) return reported;

	const estimated = estimateLiveOutputTokens(event.message.content);
	if (estimated !== undefined) return estimated;
	const partialEstimated = estimateLiveOutputTokens(event.assistantMessageEvent?.partial?.content);
	if (partialEstimated !== undefined) return partialEstimated;

	const delta = event.assistantMessageEvent?.delta;
	if (typeof delta === "string") {
		return estimateLiveOutputTokens([{ type: "text", text: delta }]);
	}
	return undefined;
}

export default function(pi: ExtensionApi) {
	let liveStartedAt: number | undefined;

	pi.on("message_start", (event, ctx) => {
		if (event.message.role !== "assistant") return;
		liveStartedAt = typeof event.message.timestamp === "number"
			? event.message.timestamp
			: Date.now();
		ctx.ui.setWorkingMessage();
	});

	pi.on("message_update", (event, ctx) => {
		if (event.message.role !== "assistant") return;
		const outputTokens = liveOutputTokens(event);
		if (outputTokens === undefined) return;
		const now = Date.now();
		if (liveStartedAt === undefined && typeof event.message.timestamp === "number") {
			liveStartedAt = event.message.timestamp;
		}
		if (liveStartedAt === undefined) {
			liveStartedAt = now;
			return;
		}
		const rate = formatLiveTokensPerSecond(outputTokens, liveStartedAt, now);
		if (rate === undefined) return;
		ctx.ui.setWorkingMessage(`Working... ${rate}`);
		ctx.ui.setWorkingVisible(true);
	});

	pi.on("message_end", (event, ctx) => {
		if (event.message.role !== "assistant") return;
		liveStartedAt = undefined;
		ctx.ui.setWorkingMessage();
	});

	pi.registerCommand("toks", {
		description: "Show average output token rate and token totals",
		handler: (_args, ctx) => {
			const samples = tokenRateSamples(ctx);
			const average = calculateAverageTokensPerSecond(samples);
			if (average === undefined) {
				ctx.ui.notify("No measurable assistant token rates", "warning");
				return;
			}

			const rateText = formatTokenRate(average);
			if (rateText === undefined) return;
			const outputTokens = samples.reduce(
				(total, sample) => total + sample.outputTokens,
				0,
			);
			ctx.ui.notify(
				`Average ${rateText} across ${samples.length} response${samples.length === 1 ? "" : "s"}; ${formatTokens(outputTokens)} output tokens`,
				"info",
			);
		},
	});

	pi.on("session_start", (_event: unknown, ctx: FooterContext) => {
		// Footer components are terminal-only; RPC and print modes have no footer.
		if (ctx.mode !== "tui") return;

		ctx.ui.setFooter((tui, theme, footerData) => {
			const unsub = footerData.onBranchChange(() => tui.requestRender());

			return {
				dispose: unsub,
				invalidate() { },
				render(width: number): string[] {
					const { totals, latestCacheHitRate } = getSessionStats(ctx);
					const statsParts: string[] = [];

					if (totals.input) statsParts.push(`↑${formatTokens(totals.input)}`);
					if (totals.output) statsParts.push(`↓${formatTokens(totals.output)}`);
					if (totals.cacheRead) statsParts.push(`R${formatTokens(totals.cacheRead)}`);
					if (totals.cacheWrite) statsParts.push(`W${formatTokens(totals.cacheWrite)}`);
					if ((totals.cacheRead > 0 || totals.cacheWrite > 0) && latestCacheHitRate !== undefined) {
						statsParts.push(`CH${latestCacheHitRate.toFixed(1)}%`);
					}
					if (totals.cost) statsParts.push(`$${totals.cost.toFixed(3)}`);

					const context = contextStats(ctx);
					if (context) statsParts.push(context);

					let statsLeft = statsParts.join(" ");
					let statsLeftWidth = visibleWidth(statsLeft);
					if (statsLeftWidth > width) {
						statsLeft = truncateToWidth(statsLeft, width, "...");
						statsLeftWidth = visibleWidth(statsLeft);
					}

					let pwd = formatCwdForFooter(
						ctx.sessionManager.getCwd?.() ?? ctx.cwd ?? "",
						process.env.HOME || process.env.USERPROFILE,
					);
					const branch = footerData.getGitBranch();
					if (branch) pwd = `${pwd} (${branch})`;
					const sessionName = ctx.sessionManager.getSessionName?.();
					if (sessionName) pwd = `${pwd} • ${sessionName}`;

					const modelName = truncateModelName(ctx.model?.id ?? "no-model");
					let rightSideWithoutProvider = modelName;
					if (ctx.model?.reasoning) {
						const thinkingLevel = ctx.thinkingLevel || "off";
						rightSideWithoutProvider += ` • thinking ${thinkingLevel}`;
					}

					let rightSide = rightSideWithoutProvider;
					if (footerData.getAvailableProviderCount() > 1 && ctx.model?.provider) {
						const providerRight = `(${ctx.model.provider}) ${rightSideWithoutProvider}`;
						if (statsLeftWidth + 2 + visibleWidth(providerRight) <= width) {
							rightSide = providerRight;
						}
					}

					const rightSideWidth = visibleWidth(rightSide);
					const totalNeeded = statsLeftWidth + 2 + rightSideWidth;
					let statsLine: string;
					if (totalNeeded <= width) {
						const padding = " ".repeat(width - statsLeftWidth - rightSideWidth);
						statsLine = statsLeft + padding + rightSide;
					} else {
						const availableForRight = width - statsLeftWidth - 2;
						if (availableForRight > 0) {
							const truncatedRight = truncateToWidth(rightSide, availableForRight, "");
							const truncatedRightWidth = visibleWidth(truncatedRight);
							const padding = " ".repeat(Math.max(0, width - statsLeftWidth - truncatedRightWidth));
							statsLine = statsLeft + padding + truncatedRight;
						} else {
							statsLine = statsLeft;
						}
					}

					const lines: string[] = [];
					lines.push(truncateToWidth(theme.fg("dim", pwd), width, theme.fg("dim", "...")));
					const dimStatsLeft = theme.fg("dim", statsLeft);
					const remainder = statsLine.slice(statsLeft.length);
					lines.push(dimStatsLeft + theme.fg("dim", remainder));

					const extensionStatuses = footerData.getExtensionStatuses();
					if (extensionStatuses.size > 0) {
						const sortedStatuses = Array.from(extensionStatuses.entries())
							.sort(([a], [b]) => a.localeCompare(b))
							.map(([, text]) => sanitizeStatusText(text));
						const statusLine = sortedStatuses.join(" ");
						lines.push(truncateToWidth(theme.fg("dim", statusLine), width, theme.fg("dim", "...")));
					}
					return lines;
				},
			};
		});
	});
}
