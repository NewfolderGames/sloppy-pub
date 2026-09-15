import { createId, ok, type Result } from "../core/types";
import type { CharacterTemplate } from "../domain/cast";
import type { EntitySoul } from "../domain/entity";
import type { LoreBook } from "../domain/lore";
import { getActiveBranch, type RuntimeState, type Session } from "../domain/session";
import { formatRelationDossierSummary } from "../domain/state";
import type { WorldTemplate } from "../domain/world";
import type { LlmClient } from "../llm/client";
import { composePromptWithAddendum, type PromptAddenda } from "../llm/prompt";
import { type LlmSettings, resolveLlmScope } from "../llm/settings";
import type { Repo } from "../storage/repo";

export type LuckyEditMode = "tweak" | "surprise" | "rewrite";

export interface LuckyHistoryEntry {
	id: string;
	seedIdea: string;
	instructions: string;
	mode?: LuckyEditMode;
	outputPrompt: string;
	worldId?: string;
	createdAt: string;
}

export async function runFeelingLucky(input: {
	seedIdea: string;
	instructions?: string;
	world?: WorldTemplate;
	characters?: readonly CharacterTemplate[];
	entities?: readonly EntitySoul[];
	loreBooks?: readonly LoreBook[];
	playerName?: string;
	client: LlmClient;
	llmSettings: LlmSettings;
	promptAddenda?: PromptAddenda;
	historyRepo: Repo<LuckyHistoryEntry>;
}): Promise<Result<LuckyHistoryEntry>> {
	const contextLines: string[] = [];
	if (input.world) {
		contextLines.push(`World: ${input.world.name} — ${input.world.setting}`);
	}
	if (input.characters && input.characters.length > 0) {
		contextLines.push(
			`Characters: ${input.characters.map(c => `${c.name} (${c.summary}; Mask: ${c.personaMask})`).join(" | ")}`,
		);
	}
	if (input.entities && input.entities.length > 0) {
		contextLines.push(
			`Entity Souls: ${input.entities.map(e => `${e.name} [${e.archetype}]`).join(", ")}`,
		);
	}
	if (input.loreBooks && input.loreBooks.length > 0) {
		const titles = input.loreBooks.flatMap(b => b.entries.map(e => e.title)).slice(0, 6);
		if (titles.length > 0) contextLines.push(`Relevant Lore: ${titles.join(", ")}`);
	}

	const systemPrompt = composePromptWithAddendum("lucky", input.promptAddenda, {
		player: input.playerName || "Traveler",
	});
	const settings = resolveLlmScope(input.llmSettings, "lucky");
	const res = await input.client.complete({
		messages: [
			{ role: "system", content: systemPrompt },
			{
				role: "user",
				content: [
					`Seed Idea: ${input.seedIdea.trim() || "A rain-bound encounter where two strangers guard quiet secrets."}`,
					input.instructions?.trim() ? `Extra Instructions: ${input.instructions.trim()}` : "",
					contextLines.length > 0 ? `\nContext:\n${contextLines.join("\n")}` : "",
				].filter(Boolean).join("\n"),
			},
		],
		settings,
	});

	if (!res.ok) return res;

	const entry: LuckyHistoryEntry = {
		id: createId("lucky"),
		seedIdea: input.seedIdea.trim(),
		instructions: input.instructions?.trim() ?? "",
		outputPrompt: res.value.content.trim(),
		worldId: input.world?.id,
		createdAt: new Date().toISOString(),
	};

	await input.historyRepo.save(entry);
	return ok(entry);
}

/**
 * Feeling Lucky pass for a Baked Session: modifies, surprises, or rewrites the
 * baked opening scene before the player enters the story.
 */
export async function runBakedFeelingLucky(input: {
	world: WorldTemplate;
	characters: readonly CharacterTemplate[];
	loreBooks?: readonly LoreBook[];
	playerName: string;
	currentOpening: string;
	directionBrief?: string;
	userRequest: string;
	mode: LuckyEditMode;
	client: LlmClient;
	llmSettings: LlmSettings;
	promptAddenda?: PromptAddenda;
	historyRepo?: Repo<LuckyHistoryEntry>;
}): Promise<Result<LuckyHistoryEntry>> {
	const modeGuidance: Record<LuckyEditMode, string> = {
		tweak: "Mode: TWEAK — Keep the core setting and situation intact, making subtle atmospheric, sensory, or subtext improvements per the user's request.",
		surprise: "Mode: SURPRISE — Preserve the world and cast canon, but inject an unexpected atmospheric twist, secret tension, or intriguing complication that surprises the user.",
		rewrite: "Mode: COMPLETE REWRITE — Reimagine the opening scene from scratch inside this world and cast according to the user's request.",
	};

	const castText = input.characters
		.map(c => `- ${c.name}: ${c.summary} | Mask: ${c.personaMask}`)
		.join("\n");
	const loreTitles = (input.loreBooks ?? [])
		.flatMap(b => b.entries.map(e => e.title))
		.slice(0, 8)
		.join(", ");

	const systemPrompt = composePromptWithAddendum("lucky", input.promptAddenda, {
		player: input.playerName,
	});
	const settings = resolveLlmScope(input.llmSettings, "lucky");

	const res = await input.client.complete({
		messages: [
			{ role: "system", content: systemPrompt },
			{
				role: "user",
				content: [
					modeGuidance[input.mode],
					`World: ${input.world.name}\n${input.world.setting}`,
					castText ? `Cast:\n${castText}` : "",
					loreTitles ? `Lore Topics: ${loreTitles}` : "",
					input.directionBrief ? `Pre-Game Direction Brief:\n${input.directionBrief}` : "",
					`Current Baked Opening Scene:\n${input.currentOpening || "(None yet)"}`,
					`User Modification Request: ${input.userRequest.trim() || "Make the opening more intriguing and slow-burn while surprising me."}`,
				].filter(Boolean).join("\n\n"),
			},
		],
		settings,
	});

	if (!res.ok) return res;

	const entry: LuckyHistoryEntry = {
		id: createId("lucky"),
		seedIdea: input.userRequest.trim() || `[${input.mode}] ${input.world.name}`,
		instructions: `Baked session ${input.mode}`,
		mode: input.mode,
		outputPrompt: res.value.content.trim(),
		worldId: input.world.id,
		createdAt: new Date().toISOString(),
	};

	if (input.historyRepo) {
		await input.historyRepo.save(entry);
	}
	return ok(entry);
}

/**
 * Drafts a brand-new baked opening prompt for a branched copy of an existing
 * session, honoring carried-over states, relationship dossiers, and user direction.
 */
export async function generateBranchedBakedPrompt(input: {
	source: Session;
	runtime: RuntimeState;
	instructions: string;
	client: LlmClient;
	llmSettings: LlmSettings;
	promptAddenda?: PromptAddenda;
	historyRepo?: Repo<LuckyHistoryEntry>;
}): Promise<Result<LuckyHistoryEntry>> {
	const playerName = input.source.baked.player.name;
	const systemPrompt = composePromptWithAddendum("lucky", input.promptAddenda, {
		player: playerName,
	});
	const settings = resolveLlmScope(input.llmSettings, "lucky");

	const castText = Object.values(input.runtime.characters)
		.map((c) => {
			const rel = input.runtime.relations.find(r => r.from === c.id && r.to === "player");
			const relStr = rel ? ` | ${formatRelationDossierSummary(rel, playerName)}` : "";
			return `- ${c.name}${c.isNpc ? " (NPC)" : ""}: ${c.overrides.summary || "Cast"}${relStr}`;
		})
		.join("\n");
	const recentExcerpt = getActiveBranch(input.source)
		.slice(-4)
		.map(n => `${n.role === "user" ? playerName : "Story"}: ${n.content.slice(0, 360)}`)
		.join("\n\n");

	const res = await input.client.complete({
		messages: [
			{ role: "system", content: systemPrompt },
			{
				role: "user",
				content: [
					"Task: Draft a fresh, self-contained Baked Opening Scene (`<narration>`, `<say>`, optional `<think>`, zero dialogue or thoughts for " + playerName + ") for a new branched copy of this campaign.",
					`World: ${input.source.baked.world.name}\n${input.source.baked.world.setting}`,
					`Current Location: ${input.runtime.location}`,
					castText ? `Cast & Relationship Dossiers:\n${castText}` : "",
					recentExcerpt ? `Recent Context From Source Timeline:\n${recentExcerpt}` : "",
					`User Branched Premise Request: ${input.instructions.trim() || "Reimagine this timeline cleanly from a fresh evocative opening beat."}`,
				].filter(Boolean).join("\n\n"),
			},
		],
		settings,
	});

	if (!res.ok) return res;

	const entry: LuckyHistoryEntry = {
		id: createId("lucky"),
		seedIdea: input.instructions.trim() || `Branch of ${input.source.title}`,
		instructions: "Branched baked prompt",
		mode: "rewrite",
		outputPrompt: res.value.content.trim(),
		worldId: input.source.baked.world.id,
		createdAt: new Date().toISOString(),
	};

	if (input.historyRepo) {
		await input.historyRepo.save(entry);
	}
	return ok(entry);
}
