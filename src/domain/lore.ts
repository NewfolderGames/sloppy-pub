export interface LoreEntry {
	id: string;
	title: string;
	content: string;
	keys: string[];
	priority: number;
	always: boolean;
	sticky: number;
	cooldown: number;
	requirePoi?: string[];
	requirePresent?: string[];
}

export interface LoreBook {
	kind: "lore";
	id: string;
	namespace: string;
	name: string;
	description?: string;
	entries: LoreEntry[];
}

export interface LoreStickyTracker {
	/** Map from entryId -> turn number until which it stays sticky (inclusive). */
	stickyUntil: Record<string, number>;
	/** Map from entryId -> turn number until which it is on cooldown (inclusive). */
	cooldownUntil: Record<string, number>;
}

export type LoreReasonKind = "always" | "keyword" | "sticky" | "dropped_by_budget" | "scoped_out" | "cooldown";

export interface LoreDiagnostic {
	entryId: string;
	title: string;
	reason: LoreReasonKind;
	matchedKey?: string;
	tokens: number;
}

export interface ActivateLoreInput {
	books: readonly LoreBook[];
	scanText: string;
	turn: number;
	activePoiId: string;
	presentCharIds: readonly string[];
	stickyState: LoreStickyTracker;
	maxLoreTokens: number;
}

export interface ActivateLoreResult {
	/** Permanent entries routed to Zone 1 (Immutable Prefix). */
	alwaysEntries: LoreEntry[];
	/** Dynamic entries packed into Zone 3 within maxLoreTokens. */
	dynamicEntries: LoreEntry[];
	nextStickyState: LoreStickyTracker;
	diagnostics: LoreDiagnostic[];
}

export function estimateTokens(text: string): number {
	return Math.max(1, Math.ceil(text.length / 4));
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchLoreKey(scanText: string, key: string): boolean {
	const trimmed = key.trim();
	if (!trimmed) return false;

	if (trimmed.startsWith("/") && trimmed.lastIndexOf("/") > 0) {
		const lastSlash = trimmed.lastIndexOf("/");
		const pattern = trimmed.slice(1, lastSlash);
		const flags = trimmed.slice(lastSlash + 1) || "i";
		try {
			return new RegExp(pattern, flags).test(scanText);
		} catch {
			return false;
		}
	}

	const wordRegex = new RegExp(`\\b${escapeRegExp(trimmed)}\\b`, "i");
	return wordRegex.test(scanText);
}

function passesScopeGuards(entry: LoreEntry, activePoiId: string, presentCharIds: readonly string[]): boolean {
	if (entry.requirePoi && entry.requirePoi.length > 0 && !entry.requirePoi.includes(activePoiId)) {
		return false;
	}
	if (entry.requirePresent && entry.requirePresent.length > 0) {
		const present = new Set(presentCharIds);
		if (!entry.requirePresent.some(id => present.has(id))) {
			return false;
		}
	}
	return true;
}

/**
 * Deterministic LoreBook activation pipeline.
 * Routes `always: true` entries to Zone 1 and packs keyword/sticky entries into
 * Zone 3 ordered by priority up to `maxLoreTokens`.
 */
export function activateLore(input: ActivateLoreInput): ActivateLoreResult {
	const alwaysEntries: LoreEntry[] = [];
	const candidates: Array<{
		entry: LoreEntry;
		reason: "keyword" | "sticky";
		matchedKey?: string;
		tokens: number;
	}> = [];
	const diagnostics: LoreDiagnostic[] = [];

	const nextStickyUntil: Record<string, number> = { ...input.stickyState.stickyUntil };
	const nextCooldownUntil: Record<string, number> = { ...input.stickyState.cooldownUntil };

	for (const book of input.books) {
		for (const entry of book.entries) {
			const tokens = estimateTokens(`${entry.title}\n${entry.content}`);
			if (entry.always) {
				alwaysEntries.push(entry);
				diagnostics.push({
					entryId: entry.id,
					title: entry.title,
					reason: "always",
					tokens,
				});
				continue;
			}

			if (!passesScopeGuards(entry, input.activePoiId, input.presentCharIds)) {
				continue;
			}

			const stickyEnd = nextStickyUntil[entry.id];
			const isStickyActive = stickyEnd !== undefined && input.turn <= stickyEnd;
			if (stickyEnd !== undefined && input.turn > stickyEnd) {
				delete nextStickyUntil[entry.id];
				if (entry.cooldown > 0) {
					nextCooldownUntil[entry.id] = input.turn + entry.cooldown - 1;
				}
			}

			const cooldownEnd = nextCooldownUntil[entry.id];
			if (cooldownEnd !== undefined && input.turn > cooldownEnd) {
				delete nextCooldownUntil[entry.id];
			}
			const isCoolingDown = nextCooldownUntil[entry.id] !== undefined && input.turn <= nextCooldownUntil[entry.id]!;

			if (isStickyActive) {
				candidates.push({ entry, reason: "sticky", tokens });
				continue;
			}

			if (isCoolingDown) {
				diagnostics.push({
					entryId: entry.id,
					title: entry.title,
					reason: "cooldown",
					tokens,
				});
				continue;
			}

			const matchedKey = entry.keys.find(k => matchLoreKey(input.scanText, k));
			if (matchedKey) {
				if (entry.sticky > 0) {
					nextStickyUntil[entry.id] = input.turn + entry.sticky;
				}
				candidates.push({ entry, reason: "keyword", matchedKey, tokens });
			}
		}
	}

	candidates.sort((a, b) => b.entry.priority - a.entry.priority || a.entry.id.localeCompare(b.entry.id));

	const dynamicEntries: LoreEntry[] = [];
	let usedTokens = 0;
	for (const item of candidates) {
		if (usedTokens + item.tokens <= input.maxLoreTokens) {
			dynamicEntries.push(item.entry);
			usedTokens += item.tokens;
			diagnostics.push({
				entryId: item.entry.id,
				title: item.entry.title,
				reason: item.reason,
				matchedKey: item.matchedKey,
				tokens: item.tokens,
			});
		} else {
			diagnostics.push({
				entryId: item.entry.id,
				title: item.entry.title,
				reason: "dropped_by_budget",
				matchedKey: item.matchedKey,
				tokens: item.tokens,
			});
		}
	}

	return {
		alwaysEntries,
		dynamicEntries,
		nextStickyState: {
			stickyUntil: nextStickyUntil,
			cooldownUntil: nextCooldownUntil,
		},
		diagnostics,
	};
}
