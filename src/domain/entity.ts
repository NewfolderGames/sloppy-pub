import { createId } from "../core/types";

export type EntityRole = "actor" | "director";

export interface EntityMemoryRecord {
	sessionId: string;
	worldName: string;
	rolePlayed: string;
	summary: string;
	recordedAt: string;
}

export interface EntityRelationshipDossier {
	targetId: string;
	targetName?: string;
	role: string;
	impression: string;
	behavioralStance: string;
	metrics: Record<string, number>;
	learnedTraits: string[];
	thoughts: Array<{ text: string; sessionId?: string; recordedAt: string }>;
	updatedAt: string;
}

export interface EntitySoul {
	kind: "entity";
	id: string;
	role: EntityRole;
	name: string;
	archetype: string;
	corePersona: string;
	actingPreferences: string[];
	memoryLedger: EntityMemoryRecord[];
	metaRelationships: Record<string, string>;
	userBond: string;
	userDossier?: EntityRelationshipDossier;
	relationships?: Record<string, EntityRelationshipDossier>;
	createdAt: string;
	updatedAt: string;
}

export type UserNoteCategory = "preference" | "refusal" | "steering" | "pacing";

export interface UserDossierNote {
	id: string;
	category: UserNoteCategory;
	text: string;
	recordedAt: string;
	sessionId?: string;
}

export interface UserDossier {
	updatedAt: string;
	preferredPacing: "slow_burn" | "steady" | "brisk";
	likes: string[];
	dislikes: string[];
	notes: UserDossierNote[];
	signals: {
		oocCount: number;
		regenerateCount: number;
		editResendCount: number;
		continueCount: number;
		lingerCount: number;
		observeCount: number;
		interludeCount: number;
		rushImpulseCount: number;
	};
}

export function createDefaultUserDossier(): UserDossier {
	return {
		updatedAt: new Date().toISOString(),
		preferredPacing: "slow_burn",
		likes: [],
		dislikes: [],
		notes: [],
		signals: {
			oocCount: 0,
			regenerateCount: 0,
			editResendCount: 0,
			continueCount: 0,
			lingerCount: 0,
			observeCount: 0,
			interludeCount: 0,
			rushImpulseCount: 0,
		},
	};
}

const MAX_DOSSIER_NOTES = 30;

export function addUserDossierNote(
	dossier: UserDossier,
	category: UserNoteCategory,
	text: string,
	sessionId?: string,
): UserDossier {
	const cleaned = text.trim();
	if (!cleaned) return dossier;

	const duplicate = dossier.notes.some(
		n => n.category === category && n.text.toLowerCase() === cleaned.toLowerCase(),
	);
	if (duplicate) return dossier;

	const nextNotes: UserDossierNote[] = [
		...dossier.notes,
		{
			id: createId("unote"),
			category,
			text: cleaned,
			recordedAt: new Date().toISOString(),
			sessionId,
		},
	].slice(-MAX_DOSSIER_NOTES);

	return {
		...dossier,
		updatedAt: new Date().toISOString(),
		notes: nextNotes,
	};
}

export function recordUserSignal(
	dossier: UserDossier,
	signal: keyof UserDossier["signals"],
): UserDossier {
	return {
		...dossier,
		updatedAt: new Date().toISOString(),
		signals: {
			...dossier.signals,
			[signal]: dossier.signals[signal] + 1,
		},
	};
}

export function appendEntityMemory(
	soul: EntitySoul,
	memory: Omit<EntityMemoryRecord, "recordedAt">,
): EntitySoul {
	const record: EntityMemoryRecord = {
		...memory,
		recordedAt: new Date().toISOString(),
	};
	return {
		...soul,
		memoryLedger: [...soul.memoryLedger, record].slice(-20),
		updatedAt: record.recordedAt,
	};
}

export function createDefaultEntityUserDossier(userBond = ""): EntityRelationshipDossier {
	return {
		targetId: "user",
		targetName: "User",
		role: "collaborator",
		impression: userBond || "Learning preferred pacing and dynamic range.",
		behavioralStance: "Matches player tone and remembers established trust across campaigns.",
		metrics: { trust: 20, affection: 15, respect: 25 },
		learnedTraits: [],
		thoughts: [],
		updatedAt: new Date().toISOString(),
	};
}

export function upsertEntityRelationship(
	soul: EntitySoul,
	targetId: string,
	patch: {
		targetName?: string;
		role?: string;
		impression?: string;
		behavioralStance?: string;
		metrics?: Record<string, number>;
		learnedTraits?: readonly string[];
		thought?: string;
		sessionId?: string;
	},
): EntitySoul {
	const now = new Date().toISOString();
	const isUser = targetId === "user" || targetId === "player";
	const normalizedId = isUser ? "user" : targetId;
	const existingDossier = isUser
		? (soul.userDossier ?? createDefaultEntityUserDossier(soul.userBond))
		: (soul.relationships?.[normalizedId] ?? {
				targetId: normalizedId,
				targetName: patch.targetName ?? normalizedId,
				role: "acquaintance",
				impression: soul.metaRelationships[normalizedId] ?? "",
				behavioralStance: "",
				metrics: {},
				learnedTraits: [],
				thoughts: [],
				updatedAt: now,
			});

	const nextMetrics = { ...existingDossier.metrics };
	for (const [k, v] of Object.entries(patch.metrics ?? {})) {
		if (Number.isFinite(v)) {
			nextMetrics[k] = Math.min(100, Math.max(-100, Math.round(v * 100) / 100));
		}
	}

	const nextTraits = [...existingDossier.learnedTraits];
	for (const raw of patch.learnedTraits ?? []) {
		const t = raw.trim();
		if (t && !nextTraits.some(x => x.toLowerCase() === t.toLowerCase())) {
			nextTraits.push(t);
		}
	}

	const nextThoughts = [...existingDossier.thoughts];
	const cleanedThought = patch.thought?.trim();
	if (cleanedThought && !nextThoughts.some(t => t.text.toLowerCase() === cleanedThought.toLowerCase())) {
		nextThoughts.push({
			text: cleanedThought,
			sessionId: patch.sessionId,
			recordedAt: now,
		});
	}

	const updatedDossier: EntityRelationshipDossier = {
		targetId: normalizedId,
		targetName: patch.targetName?.trim() || existingDossier.targetName,
		role: patch.role?.trim() || existingDossier.role,
		impression: patch.impression?.trim() || existingDossier.impression,
		behavioralStance: patch.behavioralStance?.trim() || existingDossier.behavioralStance,
		metrics: nextMetrics,
		learnedTraits: nextTraits.slice(-12),
		thoughts: nextThoughts.slice(-10),
		updatedAt: now,
	};

	if (isUser) {
		return {
			...soul,
			userBond: updatedDossier.impression || soul.userBond,
			userDossier: updatedDossier,
			updatedAt: now,
		};
	}

	const nextRelationships = {
		...(soul.relationships ?? {}),
		[normalizedId]: updatedDossier,
	};
	const nextMeta = {
		...soul.metaRelationships,
		[normalizedId]: updatedDossier.impression
			? `${updatedDossier.role}: ${updatedDossier.impression}`
			: updatedDossier.role,
	};

	return {
		...soul,
		relationships: nextRelationships,
		metaRelationships: nextMeta,
		updatedAt: now,
	};
}

export function formatEntityDossiersForPrompt(soul: EntitySoul): string {
	const lines: string[] = [];
	if (soul.userDossier) {
		const u = soul.userDossier;
		const metricStr = Object.entries(u.metrics).map(([k, v]) => `${k}=${v}`).join(", ");
		lines.push(
			`User Dossier [${u.role}]${metricStr ? ` (${metricStr})` : ""}: ${u.impression}${u.behavioralStance ? ` | Stance: ${u.behavioralStance}` : ""}${u.learnedTraits.length > 0 ? ` | Learned: ${u.learnedTraits.slice(-4).join("; ")}` : ""}`,
		);
	} else if (soul.userBond) {
		lines.push(`User Bond: ${soul.userBond}`);
	}

	const relEntries = Object.values(soul.relationships ?? {});
	for (const rel of relEntries) {
		const metricStr = Object.entries(rel.metrics).map(([k, v]) => `${k}=${v}`).join(", ");
		lines.push(
			`Relation to ${rel.targetName || rel.targetId} [${rel.role}]${metricStr ? ` (${metricStr})` : ""}: ${rel.impression}${rel.behavioralStance ? ` | Stance: ${rel.behavioralStance}` : ""}`,
		);
	}
	if (relEntries.length === 0) {
		for (const [k, v] of Object.entries(soul.metaRelationships)) {
			lines.push(`Relation to ${k}: ${v}`);
		}
	}
	return lines.join("\n");
}
