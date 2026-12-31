/** Maximum number of model-name characters kept before an ellipsis. */
export const MODEL_NAME_MAX_LENGTH = 48;

/**
 * Keep at most the first 48 characters of a long model name and mark the
 * truncation with an ellipsis. Short names are left untouched.
 */
export function truncateModelName(modelName: string): string {
	if (modelName.length <= MODEL_NAME_MAX_LENGTH) return modelName;
	return `${modelName.slice(0, MODEL_NAME_MAX_LENGTH)}...`;
}

/**
 * Calculate output tokens per second from a response duration in
 * milliseconds. Undefined or non-positive durations do not provide a rate.
 */
export function calculateTokensPerSecond(
	outputTokens: number,
	durationMs: number | undefined,
): number | undefined {
	if (durationMs === undefined || durationMs <= 0) return undefined;
	return (outputTokens / durationMs) * 1000;
}

/** A response sample used for aggregate token-rate statistics. */
export type TokenRateSample = {
	outputTokens: number;
	durationMs?: number;
};

/**
 * Calculate the arithmetic mean of measurable per-response output rates in
 * one pass. Samples without a positive duration are ignored, and no temporary
 * rates array is retained while the harness renders or handles events.
 */
export function calculateAverageTokensPerSecond(
	samples: ReadonlyArray<TokenRateSample>,
): number | undefined {
	let totalRate = 0;
	let rateCount = 0;
	for (const sample of samples) {
		const durationMs = sample.durationMs;
		if (durationMs === undefined || durationMs <= 0) continue;
		const rate = (sample.outputTokens / durationMs) * 1000;
		totalRate += rate;
		rateCount++;
	}
	if (rateCount === 0) return undefined;
	return totalRate / rateCount;
}

/** Format a rate as a one-decimal t/s label. */
export function formatTokenRate(rate: number | undefined): string | undefined {
	return rate === undefined ? undefined : `${rate.toFixed(1)} t/s`;
}

/** Format a calculated rate as a one-decimal t/s label. */
export function formatTokensPerSecond(
	outputTokens: number,
	durationMs: number | undefined,
): string | undefined {
	const rate = calculateTokensPerSecond(outputTokens, durationMs);
	return formatTokenRate(rate);
}

/** Format a live rate using a start time and the current time. */
export function formatLiveTokensPerSecond(
	outputTokens: number,
	startedAt: number,
	now: number,
): string | undefined {
	return formatTokensPerSecond(outputTokens, now - startedAt);
}

export type LiveContentBlock = {
	type?: string;
	text?: string;
	thinking?: string;
};

/**
 * Estimate output tokens from streamed text when a provider does not report
 * live usage. Pi uses a conservative 3.5 characters-per-token estimate.
 */
export function estimateLiveOutputTokens(
	content: ReadonlyArray<LiveContentBlock> | undefined,
): number | undefined {
	let characters = 0;
	for (const block of content ?? []) {
		if (block.type === "text" && typeof block.text === "string") {
			characters += block.text.length;
		}
		else if (block.type === "thinking" && typeof block.thinking === "string") {
			characters += block.thinking.length;
		}
	}
	if (characters === 0) return undefined;
	return Math.ceil(characters / 3.5);
}

/** Format token counts compactly for the footer. */
export function formatTokens(count: number): string {
	if (count < 1000) return count.toString();
	if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1000000) return `${Math.round(count / 1000)}k`;
	if (count < 10000000) return `${(count / 1000000).toFixed(1)}M`;
	return `${Math.round(count / 1000000)}M`;
}
