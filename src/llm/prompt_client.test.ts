import { describe, expect, it } from "vitest";
import { deepClone } from "../core/types";
import { DEFAULT_PLAYER_SETUP, SAMPLE_CHARACTER, SAMPLE_DIRECTOR_ENTITY, SAMPLE_LORE, SAMPLE_RULEPACK, SAMPLE_WORLD } from "../domain/samples";
import { appendTreeNode, bakeSession, resolveRuntimeAt } from "../domain/session";
import { createLlmClient, normalizeCompletionUrl, parseSseBuffer } from "./client";
import { appendDirectorPassSuffix, assembleSessionPrompt, buildPrepMessages, composePromptWithAddendum, HARDCODED_DEFAULT_PROMPTS } from "./prompt";
import { DEFAULT_LLM_SETTINGS, resolveLlmScope } from "./settings";

describe("65K KV-cache prompt assembler and SSE LLM client", () => {
	it("keeps Zone 1 and Zone 2 byte-identical across dynamic state, POI, pacing, and Rule-Pack changes", () => {
		let session = bakeSession({
			world: SAMPLE_WORLD,
			characters: [SAMPLE_CHARACTER],
			loreBooks: [SAMPLE_LORE],
			rulePacks: [SAMPLE_RULEPACK],
			player: DEFAULT_PLAYER_SETUP,
			directorEntity: SAMPLE_DIRECTOR_ENTITY,
		});
		session = appendTreeNode(session, {
			parentId: session.headId,
			role: "user",
			sender: "user",
			content: "I notice the iron-gall ink on her cuff.",
		}).session;

		const rt1 = resolveRuntimeAt(session);
		const p1 = assembleSessionPrompt({ session, runtime: rt1 });

		const rt2 = deepClone(rt1);
		rt2.turn = 4;
		rt2.time = { year: 1924, month: 10, day: 18, hour: 22, minute: 45 };
		rt2.activePoiId = "brazier_alcove";
		rt2.location = "Brazier Alcove";
		rt2.pacing.stage = "deepen";
		rt2.pacing.payoffDepth = 5;
		rt2.characters.char_elena!.maskLayer = 3;
		rt2.playerStates.range.renown = 9;
		rt2.director.stageInstructions = "Reveal a subtle crack in her composure.";

		const p2 = assembleSessionPrompt({ session, runtime: rt2 });

		// Zone 1 (system index 0) and Zone 2 (all history messages before the final Zone 3 system tail) must match bit-for-bit.
		expect(p1.messages[0]!.content).toBe(p2.messages[0]!.content);
		expect(p1.messages.slice(1, -1)).toEqual(p2.messages.slice(1, -1));
		// Zone 3 dynamic tail reflects updated state, player states, and relationship dossiers.
		expect(p1.messages[p1.messages.length - 1]!.content).not.toBe(p2.messages[p2.messages.length - 1]!.content);
		const z3 = p2.messages[p2.messages.length - 1]!.content;
		expect(z3).toContain("Brazier Alcove");
		expect(z3).toContain("Player.renown = 9");
		expect(z3).toContain("Toward Rowan (player) [guarded stranger]");

		// Phase 2 Director suffix appends directly onto Phase 1 messages preserving prefix.
		const phase2 = appendDirectorPassSuffix(p2.messages, "<narration>Tea steams.</narration>", rt2);
		expect(phase2.slice(0, p2.messages.length)).toEqual(p2.messages);
	});

	it("chains multi-beat Pre-Game Preparation with static system prompt and strict alternating user/assistant turns", () => {
		let session = bakeSession({
			world: SAMPLE_WORLD,
			characters: [SAMPLE_CHARACTER],
			loreBooks: [SAMPLE_LORE],
			rulePacks: [SAMPLE_RULEPACK],
			player: DEFAULT_PLAYER_SETUP,
			directorEntity: SAMPLE_DIRECTOR_ENTITY,
		});

		const beat1Msgs = buildPrepMessages({
			session,
			runtime: resolveRuntimeAt(session),
			beatIndex: 1,
			totalBeats: 3,
		});

		// Root opening exists -> alternating user/assistant + final user turn
		expect(beat1Msgs.map(m => m.role)).toEqual(["system", "user", "assistant", "user"]);

		const rt2 = deepClone(resolveRuntimeAt(session));
		rt2.director.stageInstructions = "Shift lantern shadows toward the grille.";
		session = appendTreeNode(session, {
			parentId: session.headId,
			role: "assistant",
			isPrep: true,
			content: "<narration>Elena trims the brass wick lower.</narration>",
			nextRuntime: rt2,
		}).session;

		const beat2Msgs = buildPrepMessages({
			session,
			runtime: resolveRuntimeAt(session),
			beatIndex: 2,
			totalBeats: 3,
		});

		// System prompt byte-identical across beats despite live state updates; roles strictly alternate!
		expect(beat2Msgs[0]!.content).toBe(beat1Msgs[0]!.content);
		expect(beat2Msgs.map(m => m.role)).toEqual(["system", "user", "assistant", "user", "assistant", "user"]);
		expect(beat2Msgs[beat2Msgs.length - 1]!.content).toContain("Shift lantern shadows toward the grille.");
		expect(beat2Msgs[beat2Msgs.length - 1]!.content).toContain("NEVER restart or rewrite the opening scene");
	});

	it("keeps hardcoded detailed XML defaults immutable and appends custom addenda", () => {
		expect(HARDCODED_DEFAULT_PROMPTS.session).toContain("<narration>");
		expect(HARDCODED_DEFAULT_PROMPTS.session).toContain("<say who=");
		expect(HARDCODED_DEFAULT_PROMPTS.director).toContain("<discovery");
		expect(HARDCODED_DEFAULT_PROMPTS.prep).toContain("NEVER write `<say>` or `<think>` blocks for the player");

		const composed = composePromptWithAddendum(
			"session",
			{ session: "Write in atmospheric noir sentences." },
			{ player: "Rowan" },
		);
		expect(composed).toContain("Rowan");
		expect(composed).toContain("## User Custom Addendum");
		expect(composed).toContain("Write in atmospheric noir sentences.");
	});

	it("parses chunked SSE streams including reasoning_content and tool calls", async () => {
		const buf1 = parseSseBuffer("data: {\"a\":1}\n\ndata: {\"b\":");
		expect(buf1.frames).toEqual(["{\"a\":1}"]);
		expect(buf1.remainder).toBe("data: {\"b\":");

		const chunks = [
			"data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"Thinking...\"}}]}\n\n",
			"data: {\"choices\":[{\"delta\":{\"content\":\"Hello \"}}]}\n\n",
			"data: {\"choices\":[{\"delta\":{\"content\":\"world\",\"tool_calls\":[{\"index\":0,\"id\":\"c1\",\"type\":\"function\",\"function\":{\"name\":\"replace_\",\"arguments\":\"{\\\"a\\\":\"}}]}}]}\n\n",
			"data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"name\":\"lines\",\"arguments\":\"1}\"}}]}}]}\n\n",
			"data: [DONE]\n\n",
		];

		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				const enc = new TextEncoder();
				for (const chunk of chunks) {
					controller.enqueue(enc.encode(chunk));
				}
				controller.close();
			},
		});

		const mockFetch: typeof fetch = async () => new Response(stream, {
			status: 200,
			headers: { "content-type": "text/event-stream" },
		});

		const client = createLlmClient(mockFetch);
		const res = await client.complete({
			messages: [{ role: "user", content: "Hi" }],
			settings: resolveLlmScope(DEFAULT_LLM_SETTINGS, "session", ["smirks"]),
		});

		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(res.value.reasoning).toBe("Thinking...");
		expect(res.value.content).toBe("Hello world");
		expect(res.value.toolCalls).toHaveLength(1);
		expect(res.value.toolCalls[0]!.function).toEqual({
			name: "replace_lines",
			arguments: "{\"a\":1}",
		});
	});

	it("flushes trailing SSE frames without double newline and sends chat_template_kwargs when thinking is off", async () => {
		expect(normalizeCompletionUrl("http://localhost:9931")).toBe("http://localhost:9931/v1/chat/completions");
		expect(normalizeCompletionUrl("http://localhost:9931/v1")).toBe("http://localhost:9931/v1/chat/completions");

		let sentBody: Record<string, unknown> = {};
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				const enc = new TextEncoder();
				// No trailing \n\n on final frame
				controller.enqueue(enc.encode("data: {\"choices\":[{\"delta\":{\"content\":\"Final frame\"}}]}"));
				controller.close();
			},
		});

		const mockFetch: typeof fetch = async (_url, init) => {
			sentBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
			return new Response(stream, {
				status: 200,
				headers: { "content-type": "text/event-stream" },
			});
		};

		const client = createLlmClient(mockFetch);
		const res = await client.complete({
			messages: [{ role: "user", content: "Plan opening" }],
			settings: resolveLlmScope(DEFAULT_LLM_SETTINGS, "direction"),
		});
		expect(res.ok && res.value.content).toBe("Final frame");
		expect((sentBody.chat_template_kwargs as Record<string, unknown>)?.enable_thinking).toBe(false);
	});
});
