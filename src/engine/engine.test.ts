import { describe, expect, it } from "vitest";
import { ok } from "../core/types";
import { createDefaultUserDossier, type EntitySoul } from "../domain/entity";
import { DEFAULT_PLAYER_SETUP, SAMPLE_CHARACTER, SAMPLE_DIRECTOR_ENTITY, SAMPLE_LORE, SAMPLE_RULEPACK, SAMPLE_WORLD } from "../domain/samples";
import { bakeSession, type Session } from "../domain/session";
import type { CompletionRequest, LlmClient } from "../llm/client";
import { DEFAULT_LLM_SETTINGS } from "../llm/settings";
import { MemoryKvStore } from "../storage/kv";
import { createRepo, createSingletonStore, KEY_PREFIX } from "../storage/repo";
import { ascendToEntity } from "./ascension";
import { createSessionController, sanitizePrepStoryXml } from "./controller";
import { type LuckyHistoryEntry, runFeelingLucky } from "./lucky";
import { acceptWizardProposal, buildWizardSystemPrompt, runWizardTurn } from "./wizard";

function createScriptedClient(replies: Array<{
	content: string;
	reasoning?: string;
	aborted?: boolean;
	toolCalls?: any[];
}>): {
	client: LlmClient;
	requests: CompletionRequest[];
} {
	let idx = 0;
	const requests: CompletionRequest[] = [];
	const client: LlmClient = {
		async complete(request) {
			requests.push(request);
			const next = replies[idx] ?? { content: "" };
			idx += 1;
			if (next.reasoning) request.callbacks?.onReasoning?.(next.reasoning, next.reasoning);
			if (next.content) request.callbacks?.onText?.(next.content, next.content);
			return ok({
				content: next.content,
				reasoning: next.reasoning ?? "",
				toolCalls: next.toolCalls ?? [],
				aborted: Boolean(next.aborted),
			});
		},
	};
	return { client, requests };
}

describe("engine orchestration: controller, pacing, compaction, green room, wizard, lucky", () => {
	it("runs Two-Phase KV-shared turn, pacing actions, partial resume, Green Room, and compaction", async () => {
		const kv = new MemoryKvStore();
		const sessionRepo = createRepo<Session>(kv, KEY_PREFIX.session, "Session");
		const entityRepo = createRepo<EntitySoul>(kv, KEY_PREFIX.entity, "Entity");
		const dossierStore = createSingletonStore(kv, `${KEY_PREFIX.dossier}user`, createDefaultUserDossier);
		await entityRepo.save(SAMPLE_DIRECTOR_ENTITY);

		const session = bakeSession({
			world: SAMPLE_WORLD,
			characters: [SAMPLE_CHARACTER],
			loreBooks: [SAMPLE_LORE],
			rulePacks: [SAMPLE_RULEPACK],
			player: DEFAULT_PLAYER_SETUP,
			directorEntity: SAMPLE_DIRECTOR_ENTITY,
		});
		await sessionRepo.save(session);

		const { client, requests } = createScriptedClient([
			// Turn 1 (Linger) Phase 1 + Phase 2
			{ content: "<narration>Steam rises from the tin cups.</narration><say who=\"Elena\" emotion=\"guarded\">Take the warm chair.</say>" },
			{ content: "<time advance=\"15m\" /><discovery who=\"char_elena\" slot=\"habit\">Pours two cups automatically.</discovery><pacing stage=\"complicate\" resonance=\"8\" /><instruction>Hold tension.</instruction>" },
			// Turn 2 (Send user) Aborted partial Phase 1
			{ content: "<narration>She freezes mid-sentence", aborted: true },
			// Turn 2 Resume Partial Phase 1 + Phase 2
			{ content: " as a bell chimes down the corridor.</narration>" },
			{ content: "<event pinned=\"true\" witnesses=\"char_elena,player\">The corridor bell chimed.</event>" },
			// Green Room
			{ content: "Elena: I am keeping my guard up until Rowan proves trustworthy.\nConsensus: Let the tea scene breathe for two more turns." },
			// Compaction
			{ content: "Title: Rain at the Reading Hall\nRowan and Elena waited out the flood while noticing fresh ink on her cuff." },
		]);

		const controller = createSessionController({
			session,
			client,
			sessionRepo,
			dossierStore,
			entityRepo,
			getSettings: () => DEFAULT_LLM_SETTINGS,
		});

		// 1. Linger pacing action
		const lingerRes = await controller.advanceTurn("linger");
		expect(lingerRes.ok).toBe(true);
		expect(controller.getState().runtime.pacing.stage).toBe("complicate");
		expect(controller.getState().runtime.pacing.payoffDepth).toBe(3);
		// Verify Phase 2 shared exact Phase 1 message prefix
		expect(requests[1]!.messages.slice(0, requests[0]!.messages.length)).toEqual(requests[0]!.messages);

		// 2. Partial abort + Resume Partial
		const sendRes = await controller.send("I ask about the ink on her sleeve.", "user");
		expect(sendRes.ok).toBe(true);
		const partialNodeId = controller.getState().session.headId!;
		expect(controller.getState().session.nodes[partialNodeId]!.partial).toBe(true);

		const resumeRes = await controller.resumePartial(partialNodeId);
		expect(resumeRes.ok).toBe(true);
		expect(controller.getState().session.nodes[partialNodeId]!.partial).toBe(false);
		expect(controller.getState().session.nodes[partialNodeId]!.content).toContain("corridor");

		// 3. Green Room updates Stage Instructions + Dossier
		const grRes = await controller.sendGreenRoom("Let's keep this slow.");
		expect(grRes.ok).toBe(true);
		expect(controller.getState().runtime.director.stageInstructions).toContain("Let the tea scene breathe");

		// 4. Compaction creates ChapterArchive and syncs Director Entity Soul
		const compactRes = await controller.compact(2);
		expect(compactRes.ok).toBe(true);
		expect(controller.getState().session.chapters).toHaveLength(1);
		const syncedDirector = await entityRepo.get(SAMPLE_DIRECTOR_ENTITY.id);
		expect(syncedDirector.ok && syncedDirector.value.memoryLedger.length).toBe(1);
	});

	it("stages unified Wizard diffs with TOML validation and saves Feeling Lucky history", async () => {
		const kv = new MemoryKvStore();
		const luckyRepo = createRepo<LuckyHistoryEntry>(kv, KEY_PREFIX.lucky, "LuckyHistory");

		const { client } = createScriptedClient([
			{
				content: "Updated world name.",
				toolCalls: [
					{
						id: "call_1",
						type: "function",
						function: {
							name: "replace_lines",
							arguments: JSON.stringify({
								target: "world:w1",
								start_line: 2,
								end_line: 2,
								content: "name = \"The Flooded Archive\"",
							}),
						},
					},
				],
			},
			{
				content: "<narration>Fog curls across the stone quay as lanterns swing in the wet wind.</narration>",
			},
		]);

		const wiz = await runWizardTurn({
			assetKind: "world",
			target: "world:w1",
			currentToml: "kind = \"world\"\nname = \"Old Archive\"\n",
			userPrompt: "Rename to The Flooded Archive",
			history: [],
			client,
			llmSettings: DEFAULT_LLM_SETTINGS,
		});
		expect(wiz.ok).toBe(true);
		if (!wiz.ok) return;
		expect(wiz.value.proposals).toHaveLength(1);
		expect(wiz.value.proposals[0]!.diff).toContain("+name = \"The Flooded Archive\"");
		expect(acceptWizardProposal(wiz.value.proposals[0]!).ok).toBe(true);

		const charSchemaPrompt = buildWizardSystemPrompt("character", "character:c1", "kind = \"character\"");
		expect(charSchemaPrompt).toContain("personaMask");
		expect(charSchemaPrompt).toContain("[[discoveries]]");

		const lucky = await runFeelingLucky({
			seedIdea: "Two rival archivists trapped in a flood",
			world: SAMPLE_WORLD,
			characters: [SAMPLE_CHARACTER],
			client,
			llmSettings: DEFAULT_LLM_SETTINGS,
			historyRepo: luckyRepo,
		});
		expect(lucky.ok).toBe(true);
		const savedList = await luckyRepo.list();
		expect(savedList.ok && savedList.value.length).toBe(1);
	});

	it("runs Pre-Game Direction, Baked Feeling Lucky, and Preparation (stripping player dialogue)", async () => {
		const kv = new MemoryKvStore();
		const sessionRepo = createRepo<Session>(kv, KEY_PREFIX.session, "Session");
		const luckyRepo = createRepo<LuckyHistoryEntry>(kv, KEY_PREFIX.lucky, "LuckyHistory");
		const dossierStore = createSingletonStore(kv, `${KEY_PREFIX.dossier}user`, createDefaultUserDossier);

		const session = bakeSession({
			world: SAMPLE_WORLD,
			characters: [SAMPLE_CHARACTER],
			loreBooks: [SAMPLE_LORE],
			rulePacks: [SAMPLE_RULEPACK],
			player: DEFAULT_PLAYER_SETUP,
			directorEntity: SAMPLE_DIRECTOR_ENTITY,
		});
		await sessionRepo.save(session);

		const { client } = createScriptedClient([
			// 1. Pre-Game Direction reply with XML directives
			{
				content: "Got it—we will build quiet dread before any reveal.\n<goal op=\"add\" id=\"g_dread\" title=\"Build rain-bound suspense\" progress=\"10\" />\n<gun op=\"plant\" id=\"bell_gun\" text=\"Flood bell rings a third time\" min=\"2\" max=\"4\" />\n<instruction>Focus on lantern shadows and Elena's reluctance.</instruction>",
			},
			// 2. Baked Feeling Lucky surprise rewrite
			{
				content: "<narration>Lightning flashes over the river. Elena locks the inner grille before turning.</narration>",
			},
			// 3. Preparation beat 1 (contains forbidden player <say> which sanitizer must strip!)
			{
				content: "<narration>Elena checks the wax seal alone.</narration><say who=\"Rowan\">I should not speak in prep!</say><say who=\"Elena\" emotion=\"wary\">Still dry. Good.</say>",
			},
			// 4. Phase 2 extraction for Prep beat 1
			{
				content: "<hook op=\"add\" id=\"h_seal\">Elena checked the wax seal before Rowan walked in.</hook>",
			},
		]);

		const controller = createSessionController({
			session,
			client,
			sessionRepo,
			dossierStore,
			luckyRepo,
			getSettings: () => DEFAULT_LLM_SETTINGS,
		});

		expect(controller.getState().session.phase).toBe("pregame");

		const dirRes = await controller.sendDirectionMessage("Keep it slow and mysterious with a surprise twist.");
		expect(dirRes.ok).toBe(true);
		expect(controller.getState().session.directionBrief).toContain("slow and mysterious");
		expect(controller.getState().runtime.director.guns.some(g => g.id === "bell_gun")).toBe(true);

		const luckyRes = await controller.applyLuckyOpening("Add a storm flash and locked grille.", "surprise");
		expect(luckyRes.ok).toBe(true);
		expect(controller.getState().session.rootNodeIds).toHaveLength(2); // Original + Lucky sibling

		const prepRes = await controller.runPreparation({
			count: 1,
			instructions: "Show Elena alone first.",
		});
		expect(prepRes.ok && prepRes.value).toBe(1);
		const headId = controller.getState().session.headId!;
		const prepNode = controller.getState().session.nodes[headId]!;
		expect(prepNode.isPrep).toBe(true);
		expect(prepNode.content).not.toContain("I should not speak in prep!");
		expect(prepNode.content).toContain("Still dry. Good.");

		expect(sanitizePrepStoryXml("<say who=\"player\">Hi</say><narration>Rain.</narration>", "Rowan")).toBe("<narration>Rain.</narration>");

		await controller.enterRoleplay();
		expect(controller.getState().session.phase).toBe("active");
	});

	it("handles reasoning-only/empty Direction responses and supports up to 16 Preparation beats", async () => {
		const kv = new MemoryKvStore();
		const sessionRepo = createRepo<Session>(kv, KEY_PREFIX.session, "Session");
		const dossierStore = createSingletonStore(kv, `${KEY_PREFIX.dossier}user`, createDefaultUserDossier);

		const session = bakeSession({
			world: SAMPLE_WORLD,
			characters: [SAMPLE_CHARACTER],
			loreBooks: [SAMPLE_LORE],
			rulePacks: [SAMPLE_RULEPACK],
			player: DEFAULT_PLAYER_SETUP,
			directorEntity: SAMPLE_DIRECTOR_ENTITY,
		});
		await sessionRepo.save(session);

		const scripted: Array<{ content: string; reasoning?: string }> = [
			// 1. Totally empty reply -> returns error instead of blank bubble
			{ content: "" },
			// 2. Reasoning-only reply -> surfaces diagnostic + collapsible reasoning
			{ content: "", reasoning: "Planning slow burn tension..." },
			// 3. 5 Preparation beats (story + director pairs = 10 responses)
			...Array.from({ length: 5 }, (_, i) => ([
				{ content: `<narration>Prologue beat ${i + 1}.</narration>` },
				{ content: `<thought>Beat ${i + 1} recorded.</thought>` },
			])).flat(),
		];

		const { client, requests } = createScriptedClient(scripted);
		const controller = createSessionController({
			session,
			client,
			sessionRepo,
			dossierStore,
			getSettings: () => DEFAULT_LLM_SETTINGS,
		});

		const emptyRes = await controller.sendDirectionMessage("Hello?");
		expect(emptyRes.ok).toBe(false);

		const reasonRes = await controller.sendDirectionMessage("Focus on quiet suspense.");
		expect(reasonRes.ok).toBe(true);
		if (reasonRes.ok) {
			expect(reasonRes.value.content).toContain("Thinking");
			expect(reasonRes.value.reasoning).toContain("Planning slow burn");
		}

		const prepRes = await controller.runPreparation({ count: 5 });
		expect(prepRes.ok && prepRes.value).toBe(5);

		// Verify Preparation chained beats 1 -> 5 strictly alternating roles with growing history
		const prepStoryReq1 = requests[2]!;
		const prepStoryReq2 = requests[4]!;
		const prepStoryReq3 = requests[6]!;
		expect(prepStoryReq2.messages.length).toBe(prepStoryReq1.messages.length + 2);
		expect(prepStoryReq3.messages.length).toBe(prepStoryReq2.messages.length + 2);
		expect(prepStoryReq2.messages.some(m => m.role === "assistant" && m.content.includes("Prologue beat 1"))).toBe(true);
		expect(prepStoryReq3.messages.some(m => m.role === "assistant" && m.content.includes("Prologue beat 2"))).toBe(true);
		expect(prepStoryReq3.messages[0]!.content).toBe(prepStoryReq1.messages[0]!.content);
	});

	it("edits assistant and user messages in place without LLM calls, includes all 5 Wizard schemas, and ascends relationship dossiers", async () => {
		const kv = new MemoryKvStore();
		const sessionRepo = createRepo<Session>(kv, KEY_PREFIX.session, "Session");
		const entityRepo = createRepo<EntitySoul>(kv, KEY_PREFIX.entity, "Entity");
		const dossierStore = createSingletonStore(kv, `${KEY_PREFIX.dossier}user`, createDefaultUserDossier);

		const session = bakeSession({
			world: SAMPLE_WORLD,
			characters: [SAMPLE_CHARACTER],
			loreBooks: [SAMPLE_LORE],
			rulePacks: [SAMPLE_RULEPACK],
			player: DEFAULT_PLAYER_SETUP,
			directorEntity: SAMPLE_DIRECTOR_ENTITY,
		});
		await sessionRepo.save(session);

		const { client, requests } = createScriptedClient([
			{
				content: JSON.stringify({
					archetype: "Guarded Archivist",
					corePersona: "Observant and fiercely loyal once won over.",
					actingPreferences: ["slow-burn", "noir mystery"],
					userBond: "Respects patience.",
					roleSummary: "Kept watch in the flooded hall.",
				}),
			},
		]);

		const controller = createSessionController({
			session,
			client,
			sessionRepo,
			dossierStore,
			entityRepo,
			getSettings: () => DEFAULT_LLM_SETTINGS,
		});

		const rootId = controller.getState().session.headId!;
		const editRes = await controller.editMessage(
			rootId,
			"<narration>Rain batters the leaded glass.</narration><choice id=\"c_edit\">Step toward the desk</choice>",
		);
		expect(editRes.ok).toBe(true);
		expect(requests).toHaveLength(0);
		expect(controller.getState().session.nodes[rootId]!.choices).toHaveLength(1);
		expect(controller.getState().session.baked.world.openingScene).toContain("Rain batters the leaded glass.");

		// Wizard schemas cover all 5 kinds with runtime explanations and skeletons
		for (const kind of ["world", "character", "entity", "lore", "rulepack"] as const) {
			const sysPrompt = buildWizardSystemPrompt(kind, `${kind}:draft`, `kind = "${kind}"`);
			expect(sysPrompt).toContain("Canonical Minimal Skeleton");
			expect(sysPrompt).toContain("Property Reference & Runtime Impact");
		}

		// Ascension transfers character relationship dossiers onto EntitySoul
		const elenaChar = controller.getState().runtime.characters.char_elena!;
		const ascendRes = await ascendToEntity({
			character: elenaChar,
			session: controller.getState().session,
			client,
			llmSettings: DEFAULT_LLM_SETTINGS,
			entityRepo,
		});
		expect(ascendRes.ok).toBe(true);
		if (ascendRes.ok) {
			expect(ascendRes.value.userDossier?.impression).toBe("Respects patience.");
			expect(ascendRes.value.userDossier?.metrics.trust).toBe(18);
		}
	});
});
