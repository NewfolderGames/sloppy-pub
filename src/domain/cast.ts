import { createId } from "../core/types";
import { clamp, createInitialStates, type KvStateDef, type RangeStateDef, type RelationEdge, type StateValueMap } from "./state";

export type DialogueMood = "default" | "tense" | "vulnerable" | "angry" | "playful";
export type DiscoverySlot = "habit" | "tell" | "secret" | "soft_spot";
export type MaskLayer = 1 | 2 | 3 | 4;

export interface CharacterLinguistics {
	cadence: string;
	register: string;
	verbalTics: string[];
	speakingHabits: string;
	forbiddenPhrases: string[];
	exampleDialogues: Partial<Record<DialogueMood, string[]>>;
}

export interface CharacterDiscoveryDef {
	id: string;
	slot: DiscoverySlot;
	hint: string;
	text: string;
}

export interface CharacterDiscovery extends CharacterDiscoveryDef {
	unlockedAtTurn?: number;
}

export interface CharacterInitialRelation {
	to: string;
	role?: string;
	impression?: string;
	behavioralStance?: string;
	metrics: Record<string, number>;
	learnedTraits?: string[];
	thoughts?: string[];
}

export interface CharacterTemplate {
	kind: "character";
	id: string;
	namespace: string;
	name: string;
	tags: string[];
	avatar?: string;
	entityId?: string;
	summary: string;
	physical: string;
	skills: string;
	background: string;
	greeting: string;
	/** Psychological Triad */
	personaMask: string;
	shadowTruth: string;
	coreWound: string;
	linguistics: CharacterLinguistics;
	kvStates: KvStateDef[];
	rangeStates: RangeStateDef[];
	initialRelations: CharacterInitialRelation[];
	discoveries: CharacterDiscoveryDef[];
}

export interface CharacterOverrides {
	summary?: string;
	physical?: string;
	personaMask?: string;
	shadowTruth?: string;
	coreWound?: string;
}

export interface CharacterThought {
	turn: number;
	text: string;
	mask?: string;
	truth?: string;
}

export interface CharacterInstance {
	id: string;
	templateId?: string;
	entityId?: string;
	name: string;
	isNpc: boolean;
	states: StateValueMap;
	overrides: CharacterOverrides;
	thoughts: CharacterThought[];
	psychologicalShifts: string[];
	coreMemories: string[];
	emotions: string[];
	goals: string[];
	/** Slow-Burn emotional depth (1: Mask, 2: Cracks, 3: Shadow Truth, 4: Core Wound). */
	maskLayer: MaskLayer;
	/** 0-100 earned resonance driving gradual Mask Layer progression. */
	resonance: number;
	discoveries: CharacterDiscovery[];
}

export interface PlayerSetup {
	name: string;
	description: string;
	physical: string;
	background: string;
	kvStates: KvStateDef[];
	rangeStates: RangeStateDef[];
}

export const MASK_LAYER_LABELS: Record<MaskLayer, string> = {
	1: "Public Mask",
	2: "Cracks Showing",
	3: "Shadow Truth",
	4: "Core Wound",
};

export const MAX_ACTIVE_THOUGHTS = 8;

export function maskLayerFromResonance(resonance: number): MaskLayer {
	if (resonance >= 80) return 4;
	if (resonance >= 55) return 3;
	if (resonance >= 25) return 2;
	return 1;
}

/**
 * Advances a character's earned resonance with bounded per-turn growth so a single
 * turn cannot jump from Layer 1 (stranger) straight to Layer 4 (core wound).
 */
export function advanceCharacterResonance(
	instance: CharacterInstance,
	delta: number,
	maxStep = 14,
): { instance: CharacterInstance; layerChanged: boolean; previousLayer: MaskLayer } {
	const clampedDelta = clamp(delta, -maxStep, maxStep);
	const nextResonance = clamp(Math.round(instance.resonance + clampedDelta), 0, 100);
	const nextLayer = maskLayerFromResonance(nextResonance);
	return {
		instance: {
			...instance,
			resonance: nextResonance,
			maskLayer: nextLayer,
		},
		layerChanged: nextLayer !== instance.maskLayer,
		previousLayer: instance.maskLayer,
	};
}

export function pushCharacterThought(
	instance: CharacterInstance,
	thought: CharacterThought,
): CharacterInstance {
	const thoughts = [...instance.thoughts, thought];
	const psychologicalShifts = [...instance.psychologicalShifts];

	while (thoughts.length > MAX_ACTIVE_THOUGHTS) {
		const evicted = thoughts.shift();
		if (evicted) {
			const condensed = `[Turn ${evicted.turn}] ${evicted.text}`;
			if (!psychologicalShifts.includes(condensed)) {
				psychologicalShifts.push(condensed);
			}
		}
	}

	return { ...instance, thoughts, psychologicalShifts };
}

export function unlockCharacterDiscovery(
	instance: CharacterInstance,
	slot: DiscoverySlot,
	text: string,
	turn: number,
): { instance: CharacterInstance; unlocked: CharacterDiscovery; isNew: boolean } {
	const existing = instance.discoveries.find(
		d => d.unlockedAtTurn === undefined && d.slot === slot,
	);
	if (existing) {
		const updated: CharacterDiscovery = {
			...existing,
			text: text.trim() || existing.text,
			unlockedAtTurn: turn,
		};
		return {
			instance: {
				...instance,
				discoveries: instance.discoveries.map(d => (d.id === existing.id ? updated : d)),
			},
			unlocked: updated,
			isNew: true,
		};
	}

	const alreadyPresent = instance.discoveries.find(
		d => d.text.toLowerCase() === text.trim().toLowerCase(),
	);
	if (alreadyPresent) {
		return { instance, unlocked: alreadyPresent, isNew: false };
	}

	const created: CharacterDiscovery = {
		id: `disc_${instance.id}_${turn}_${instance.discoveries.length + 1}`,
		slot,
		hint: `Observed ${slot}`,
		text: text.trim(),
		unlockedAtTurn: turn,
	};

	return {
		instance: {
			...instance,
			discoveries: [...instance.discoveries, created],
		},
		unlocked: created,
		isNew: true,
	};
}

export function instantiateCharacter(template: CharacterTemplate): {
	instance: CharacterInstance;
	relations: RelationEdge[];
} {
	const instance: CharacterInstance = {
		id: template.id,
		templateId: template.id,
		entityId: template.entityId,
		name: template.name,
		isNpc: false,
		states: createInitialStates(template.kvStates, template.rangeStates),
		overrides: {},
		thoughts: [],
		psychologicalShifts: [],
		coreMemories: [],
		emotions: ["composed"],
		goals: [],
		maskLayer: 1,
		resonance: 10,
		discoveries: template.discoveries.map(d => ({ ...d })),
	};

	const relations: RelationEdge[] = template.initialRelations.map(rel => ({
		from: template.id,
		to: rel.to,
		role: rel.role,
		impression: rel.impression,
		behavioralStance: rel.behavioralStance,
		metrics: { ...rel.metrics },
		learnedTraits: rel.learnedTraits ? [...rel.learnedTraits] : [],
		thoughts: (rel.thoughts ?? []).map(text => ({ turn: 0, text })),
	}));

	if (!relations.some(r => r.to === "player")) {
		relations.push({
			from: template.id,
			to: "player",
			role: "unfamiliar",
			impression: "Still getting a read on them.",
			behavioralStance: "Holds public Persona Mask until trust is earned.",
			metrics: { trust: 0, affection: 0, respect: 0, tension: 0 },
			learnedTraits: [],
			thoughts: [],
		});
	}

	return { instance, relations };
}

/**
 * Converts a session-created NPC into a standalone CharacterTemplate asset with a
 * brand-new ID so saving to the global library never links or mutates the session.
 */
export function npcToCharacterTemplate(
	npc: CharacterInstance,
	options?: {
		relations?: readonly RelationEdge[];
		namespace?: string;
		worldName?: string;
	},
): CharacterTemplate {
	const outgoing = (options?.relations ?? []).filter(r => r.from === npc.id);
	const initialRelations: CharacterInitialRelation[] = outgoing.map(r => ({
		to: r.to,
		role: r.role,
		impression: r.impression,
		behavioralStance: r.behavioralStance,
		metrics: { ...r.metrics },
		learnedTraits: r.learnedTraits ? [...r.learnedTraits] : undefined,
		thoughts: r.thoughts && r.thoughts.length > 0 ? r.thoughts.map(t => t.text) : undefined,
	}));

	const kvStates: KvStateDef[] = Object.entries(npc.states.kv).map(([key, initial]) => ({
		key,
		label: key,
		initial,
	}));
	const rangeStates: RangeStateDef[] = Object.entries(npc.states.range).map(([key, value]) => ({
		key,
		label: key,
		min: Math.min(0, value),
		max: Math.max(100, value),
		initial: value,
		bands: [],
	}));

	const backgroundParts = [...npc.coreMemories, ...npc.psychologicalShifts].filter(Boolean);
	const fallbackSummary = options?.worldName
		? `${npc.name}, an NPC introduced during play in ${options.worldName}.`
		: `${npc.name}, an NPC introduced during play.`;

	return {
		kind: "character",
		id: createId("char"),
		namespace: options?.namespace ?? "session-npc",
		name: npc.name,
		tags: ["npc", "promoted"],
		summary: npc.overrides.summary || fallbackSummary,
		physical: npc.overrides.physical || "",
		skills: "",
		background: backgroundParts.join("\n"),
		greeting: "",
		personaMask: npc.overrides.personaMask || npc.overrides.summary || "Guarded everyday demeanor.",
		shadowTruth: npc.overrides.shadowTruth || npc.psychologicalShifts[0] || "Private motives still emerging.",
		coreWound: npc.overrides.coreWound || "Protects their standing and vulnerability from strangers.",
		linguistics: {
			cadence: "Grounded conversational cadence.",
			register: "Natural",
			verbalTics: [],
			speakingHabits: "",
			forbiddenPhrases: [],
			exampleDialogues: { default: [] },
		},
		kvStates,
		rangeStates,
		initialRelations,
		discoveries: npc.discoveries.map(d => ({
			id: d.id,
			slot: d.slot,
			hint: d.hint,
			text: d.text,
		})),
	};
}

export function selectMoodDialogueExamples(
	linguistics: CharacterLinguistics,
	emotions: readonly string[],
): string[] {
	const lower = emotions.map(e => e.toLowerCase());
	const matched: DialogueMood[] = [];

	if (lower.some(e => /tense|guarded|nervous|suspicious|cornered|wary/.test(e))) matched.push("tense");
	if (lower.some(e => /vulnerable|sad|lonely|soft|quiet|honest|tired/.test(e))) matched.push("vulnerable");
	if (lower.some(e => /angry|furious|bitter|annoyed|sharp/.test(e))) matched.push("angry");
	if (lower.some(e => /playful|amused|warm|teasing|smug/.test(e))) matched.push("playful");
	if (matched.length === 0) matched.push("default");

	const examples: string[] = [];
	for (const mood of matched) {
		const lines = linguistics.exampleDialogues[mood];
		if (lines) examples.push(...lines);
	}
	if (examples.length === 0 && linguistics.exampleDialogues.default) {
		examples.push(...linguistics.exampleDialogues.default);
	}
	return examples.slice(0, 3);
}
