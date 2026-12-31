import assert from "node:assert/strict";
import { describe, it } from "node:test";
import extension from "../extensions/display-token-sec/index.ts";
import {
	calculateAverageTokensPerSecond,
	calculateTokensPerSecond,
	formatTokenRate,
	formatTokens,
	formatTokensPerSecond,
	formatLiveTokensPerSecond,
	estimateLiveOutputTokens,
	truncateModelName,
} from "../extensions/display-token-sec/lib.ts";

describe("display-token-sec helpers", () => {
	it("calculates output tokens per second from milliseconds", () => {
		assert.equal(calculateTokensPerSecond(100, 2000), 50);
		assert.equal(calculateTokensPerSecond(25, 500), 50);
	});

	it("does not invent a rate without a positive duration", () => {
		assert.equal(calculateTokensPerSecond(100, undefined), undefined);
		assert.equal(calculateTokensPerSecond(100, 0), undefined);
		assert.equal(formatTokensPerSecond(100, undefined), undefined);
		assert.equal(formatTokensPerSecond(100, 2000), "50.0 t/s");
		assert.equal(formatTokensPerSecond(1, 1500), "0.7 t/s");
	});

	it("calculates live streaming rates from elapsed time", () => {
		assert.equal(formatLiveTokensPerSecond(100, 1000, 2000), "100.0 t/s");
		assert.equal(formatLiveTokensPerSecond(50, 2000, 1000), undefined);
	});

	it("averages measurable response rates and ignores missing durations", () => {
		assert.equal(
			calculateAverageTokensPerSecond([
				{ outputTokens: 100, durationMs: 1000 },
				{ outputTokens: 50, durationMs: 2000 },
			]),
			62.5,
		);
		assert.equal(
			calculateAverageTokensPerSecond([
				{ outputTokens: 100, durationMs: 1000 },
				{ outputTokens: 50, durationMs: 0 },
			]),
			100,
		);
		assert.equal(calculateAverageTokensPerSecond([]), undefined);
	});

	it("estimates live output tokens from streamed text", () => {
		assert.equal(estimateLiveOutputTokens([{ type: "text", text: "abcd" }]), 2);
		assert.equal(estimateLiveOutputTokens([{ type: "thinking", thinking: "abcdefgh" }]), 3);
		assert.equal(estimateLiveOutputTokens([]), undefined);
	});

	it("puts live rates in the working message", () => {
		const handlers = new Map<string, (event: unknown, ctx: unknown) => void>();
		const pi = {
			on(event: string, handler: (event: unknown, ctx: unknown) => void) {
				handlers.set(event, handler);
			},
			registerCommand() {},
		};
		extension(pi);

		const workingMessages: Array<string | undefined> = [];
		let visible = false;
		const ctx = {
			ui: {
				setWorkingMessage(message?: string) {
					workingMessages.push(message);
				},
				setWorkingVisible(value: boolean) {
					visible = value;
				},
			},
		};
		handlers.get("message_start")?.({
			message: { role: "assistant", timestamp: Date.now() - 1000 },
		}, ctx);
		handlers.get("message_update")?.({
			message: {
				role: "assistant",
				content: [{ type: "text", text: "abcd" }],
			},
		}, ctx);

		const message = workingMessages.at(-1);
		assert.equal(typeof message, "string");
		assert.equal(message?.includes("t/s"), true);
		assert.equal(visible, true);

		handlers.get("message_end")?.({ message: { role: "assistant" } }, ctx);
		assert.equal(workingMessages.at(-1), undefined);
	});

	it("formats aggregate token rates", () => {
		assert.equal(formatTokenRate(62.5), "62.5 t/s");
		assert.equal(formatTokenRate(27.3), "27.3 t/s");
		assert.equal(formatTokenRate(undefined), undefined);
	});

	it("shows /toks average stats", async () => {
		let command: {
			name: string;
			options: {
				description: string;
				handler: (args: string, ctx: unknown) => void | Promise<void>;
			};
		} | undefined;
		const pi = {
			on() {},
			registerCommand(
				name: string,
				options: {
					description: string;
					handler: (args: string, ctx: unknown) => void | Promise<void>;
				},
			) {
				command = { name, options };
			},
		};
		extension(pi);
		assert.equal(command?.name, "toks");

		const notifications: string[] = [];
		const ctx = {
			sessionManager: {
				getEntries: () => [
					{
						type: "message",
						message: {
							role: "assistant",
							usage: { output: 100 },
							durationMs: 1000,
						},
					},
					{
						type: "message",
						message: {
							role: "assistant",
							usage: { output: 50 },
							durationMs: 2000,
						},
					},
				],
			},
			ui: {
				notify(message: string) {
					notifications.push(message);
				},
			},
		};
		await command?.options.handler("", ctx);
		assert.deepEqual(notifications, [
			"Average 62.5 t/s across 2 responses; 150 output tokens",
		]);
	});

	it("formats token counts compactly for the standard footer stats", () => {
		assert.equal(formatTokens(999), "999");
		assert.equal(formatTokens(1200), "1.2k");
		assert.equal(formatTokens(1000000), "1.0M");
	});

	it("leaves short model names unchanged", () => {
		assert.equal(truncateModelName("claude-sonnet-4-5"), "claude-sonnet-4-5");
		assert.equal(truncateModelName("a".repeat(48)), "a".repeat(48));
	});

	it("keeps the first 48 characters and adds an ellipsis to long names", () => {
		assert.equal(truncateModelName("b".repeat(49)), `${"b".repeat(48)}...`);
	});
});
