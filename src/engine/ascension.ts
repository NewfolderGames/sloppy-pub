import { createId, ok, type Result } from "../core/types";
import type { CharacterInstance } from "../domain/cast";
import { appendEntityMemory, type EntitySoul, upsertEntityRelationship } from "../domain/entity";
import { getActiveBranch, resolveRuntimeAt, type Session } from "../domain/session";
import { formatRelationDossierSummary } from "../domain/state";
import type { LlmClient } from "../llm/client";
import { type LlmSettings, resolveLlmScope } from "../llm/settings";
import type { Repo } from "../storage/repo";

/**
 * Distills a memorable session character or NPC into a persistent global EntitySoul
 * stored in the global Entity repository, preserving Relationship Dossiers.
 */
export async function ascendToEntity(input: {
	character: CharacterInstance;
	session: Session;
	client: LlmClient;
	llmSettings: LlmSettings;
	entityRepo: Repo<EntitySoul>;
}): Promise<Result<EntitySoul>> {
	const runtime = resolveRuntimeAt(input.session);
	const outgoingRels = runtime.relations.filter(r => r.from === input.character.id);
	const relSummary = outgoingRels
		.map((r) => {
			const label = r.to === "player"
				? input.session.baked.player.name
				: (runtime.characters[r.to]?.name ?? r.targetName ?? r.to);
			return formatRelationDossierSummary(r, label);
		})
		.join("\n");

	const recentTranscript = getActiveBranch(input.session)
		.slice(-12)
		.map(n => n.content)
		.join("\n\n");

	const settings = resolveLlmScope(input.llmSettings, "director");
	const res = await input.client.complete({
		messages: [
			{
				role: "system",
				content: "Extract a reusable global Entity Soul from this roleplay character. Reply in JSON with keys: archetype (string), corePersona (string), actingPreferences (string[]), userBond (string), roleSummary (string).",
			},
			{
				role: "user",
				content: [
					`Character: ${input.character.name}`,
					`Mask Layer reached: ${input.character.maskLayer}/4`,
					`Core Memories: ${input.character.coreMemories.join(" | ") || "None"}`,
					`Psychological Shifts: ${input.character.psychologicalShifts.join(" | ") || "None"}`,
					relSummary ? `Relationship Dossiers:\n${relSummary}` : "",
					`Recent Excerpt:\n${recentTranscript}`,
				].filter(Boolean).join("\n\n"),
			},
		],
		settings,
	});

	if (!res.ok) return res;

	let parsed: {
		archetype?: string;
		corePersona?: string;
		actingPreferences?: string[];
		userBond?: string;
		roleSummary?: string;
	} = {};
	try {
		const jsonMatch = res.value.content.match(/\{[\s\S]*\}/);
		if (jsonMatch) {
			parsed = JSON.parse(jsonMatch[0]) as typeof parsed;
		}
	} catch {
		// Fall back cleanly if the model returns plain prose.
	}

	const now = new Date().toISOString();
	let soul: EntitySoul = {
		kind: "entity",
		id: createId("ent"),
		role: "actor",
		name: input.character.name,
		archetype: parsed.archetype || "Ascended Character",
		corePersona: parsed.corePersona || res.value.content.trim().slice(0, 320),
		actingPreferences: Array.isArray(parsed.actingPreferences) ? parsed.actingPreferences : ["slow-burn drama"],
		memoryLedger: [
			{
				sessionId: input.session.id,
				worldName: input.session.baked.world.name,
				rolePlayed: input.character.name,
				summary: parsed.roleSummary || `Ascended from ${input.session.title}.`,
				recordedAt: now,
			},
		],
		metaRelationships: {},
		userBond: parsed.userBond || "Shared a memorable story arc.",
		createdAt: now,
		updatedAt: now,
	};

	const playerRel = outgoingRels.find(r => r.to === "player");
	soul = upsertEntityRelationship(soul, "user", {
		targetName: input.session.baked.player.name,
		role: playerRel?.role || "Story Counterpart",
		impression: parsed.userBond || playerRel?.impression || "Shared a memorable story arc.",
		behavioralStance: playerRel?.behavioralStance || "Remembers dynamic established during play.",
		metrics: playerRel?.metrics ?? { trust: 20, affection: 15, respect: 25 },
		learnedTraits: playerRel?.learnedTraits,
		thought: playerRel?.thoughts?.[playerRel.thoughts.length - 1]?.text,
		sessionId: input.session.id,
	});

	for (const rel of outgoingRels) {
		if (rel.to === "player") continue;
		const targetChar = runtime.characters[rel.to];
		const targetKey = targetChar?.entityId || rel.to;
		soul = upsertEntityRelationship(soul, targetKey, {
			targetName: targetChar?.name ?? rel.targetName ?? rel.to,
			role: rel.role,
			impression: rel.impression,
			behavioralStance: rel.behavioralStance,
			metrics: rel.metrics,
			learnedTraits: rel.learnedTraits,
			thought: rel.thoughts?.[rel.thoughts.length - 1]?.text,
			sessionId: input.session.id,
		});
	}

	const saved = await input.entityRepo.save(soul);
	if (!saved.ok) return saved;
	return ok(soul);
}

/**
 * Syncs a compacted chapter summary and updated Relationship Dossiers back into a bound EntitySoul.
 */
export async function syncEntityFromSession(
	soul: EntitySoul,
	session: Session,
	summary: string,
	entityRepo: Repo<EntitySoul>,
): Promise<Result<EntitySoul>> {
	const existing = await entityRepo.get(soul.id);
	const base = existing.ok ? existing.value : soul;
	let updated = appendEntityMemory(base, {
		sessionId: session.id,
		worldName: session.baked.world.name,
		rolePlayed: base.role === "director" ? "Director" : base.name,
		summary,
	});

	const runtime = resolveRuntimeAt(session);
	if (base.role === "actor") {
		const matchedChar = Object.values(runtime.characters).find(
			c => c.entityId === base.id || c.name.toLowerCase() === base.name.toLowerCase(),
		);
		if (matchedChar) {
			for (const rel of runtime.relations.filter(r => r.from === matchedChar.id)) {
				const targetChar = rel.to === "player" ? undefined : runtime.characters[rel.to];
				const targetKey = rel.to === "player" ? "user" : (targetChar?.entityId || rel.to);
				updated = upsertEntityRelationship(updated, targetKey, {
					targetName: rel.to === "player" ? session.baked.player.name : (targetChar?.name ?? rel.targetName ?? rel.to),
					role: rel.role,
					impression: rel.impression,
					behavioralStance: rel.behavioralStance,
					metrics: rel.metrics,
					learnedTraits: rel.learnedTraits,
					thought: rel.thoughts?.[rel.thoughts.length - 1]?.text,
					sessionId: session.id,
				});
			}
		}
	} else {
		updated = upsertEntityRelationship(updated, "user", {
			thought: `Directed chapter in "${session.title}": ${summary.slice(0, 140)}`,
			sessionId: session.id,
		});
	}

	const saved = await entityRepo.save(updated);
	if (!saved.ok) return saved;
	return ok(updated);
}
