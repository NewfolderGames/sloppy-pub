import { parseToml, serializePrettyToml } from "../core/codec";
import { err, type Issue, ok, type Result } from "../core/types";
import { readNumericState, type StateValueMap } from "./state";

export type RulePairScope = "char_to_player" | "char_to_char" | "entity_to_poi" | "entity_to_world";
export type RelativeOp = "ratio" | "delta" | "threshold";

export interface RulePackFormula {
	op: RelativeOp;
	sourceKey: string;
	targetKey?: string;
}

export interface RulePackBracket {
	min: number;
	max: number;
	label: string;
	perspectiveAnchors: string;
	allowedMechanics: string;
	strictProhibitions: string;
	bannedTokens: string[];
}

export interface RulePack {
	kind: "rulepack";
	id: string;
	name: string;
	version: string;
	enabled: boolean;
	description?: string;
	targetPairs: RulePairScope;
	formula: RulePackFormula;
	brackets: RulePackBracket[];
}

export interface RuleParticipant {
	id: string;
	name: string;
	states: StateValueMap;
}

export interface ActiveRuleBracket {
	packId: string;
	packName: string;
	pairKey: string;
	sourceId: string;
	sourceName: string;
	targetId: string;
	targetName: string;
	value: number;
	label: string;
	perspectiveAnchors: string;
	allowedMechanics: string;
	strictProhibitions: string;
	bannedTokens: string[];
}

export interface BracketCrossingAlert {
	packId: string;
	packName: string;
	pairKey: string;
	fromLabel: string;
	toLabel: string;
	value: number;
}

export interface RelativeEvalContext {
	player: RuleParticipant;
	presentChars: readonly RuleParticipant[];
	activePoi?: RuleParticipant;
	world: RuleParticipant;
	previousBrackets?: Record<string, string>;
}

export interface RelativeEvalResult {
	active: ActiveRuleBracket[];
	crossings: BracketCrossingAlert[];
	nextBracketMap: Record<string, string>;
	bannedTokens: string[];
}

function renderRuleTemplate(
	text: string,
	sourceName: string,
	targetName: string,
	value: number,
): string {
	return text
		.replace(/\{\{source\}\}/g, sourceName)
		.replace(/\{\{target\}\}/g, targetName)
		.replace(/\{\{value\}\}/g, String(Math.round(value * 100) / 100));
}

function computeRelativeScalar(
	formula: RulePackFormula,
	source: RuleParticipant,
	target: RuleParticipant,
): number | undefined {
	const srcVal = readNumericState(source.states, formula.sourceKey);
	if (srcVal === undefined) return undefined;

	if (formula.op === "threshold") {
		return srcVal;
	}

	const targetKey = formula.targetKey || formula.sourceKey;
	const tgtVal = readNumericState(target.states, targetKey);
	if (tgtVal === undefined) return undefined;

	if (formula.op === "delta") {
		return srcVal - tgtVal;
	}

	// Guard against division by zero so Rule-Packs never inject NaN or Infinity.
	if (tgtVal === 0) return undefined;
	return srcVal / tgtVal;
}

function resolvePairs(
	scope: RulePairScope,
	ctx: RelativeEvalContext,
): Array<[RuleParticipant, RuleParticipant]> {
	const pairs: Array<[RuleParticipant, RuleParticipant]> = [];

	if (scope === "char_to_player") {
		for (const char of ctx.presentChars) {
			pairs.push([char, ctx.player]);
		}
	} else if (scope === "char_to_char") {
		for (let i = 0; i < ctx.presentChars.length; i++) {
			for (let j = 0; j < ctx.presentChars.length; j++) {
				if (i === j) continue;
				pairs.push([ctx.presentChars[i]!, ctx.presentChars[j]!]);
			}
		}
	} else if (scope === "entity_to_poi" && ctx.activePoi) {
		pairs.push([ctx.player, ctx.activePoi]);
		for (const char of ctx.presentChars) {
			pairs.push([char, ctx.activePoi]);
		}
	} else if (scope === "entity_to_world") {
		pairs.push([ctx.player, ctx.world]);
		for (const char of ctx.presentChars) {
			pairs.push([char, ctx.world]);
		}
	}

	return pairs;
}

/**
 * Evaluates enabled external Rule-Packs over currently present scene participants.
 * Zero context pollution invariant: only the single bracket matching each active
 * pair is returned; inactive brackets and absent characters are excluded.
 */
export function evaluateRelativeRules(
	packs: readonly RulePack[],
	ctx: RelativeEvalContext,
): RelativeEvalResult {
	const active: ActiveRuleBracket[] = [];
	const crossings: BracketCrossingAlert[] = [];
	const nextBracketMap: Record<string, string> = {};
	const bannedSet = new Set<string>();

	for (const pack of packs) {
		if (!pack.enabled) continue;
		const pairs = resolvePairs(pack.targetPairs, ctx);

		for (const [source, target] of pairs) {
			const scalar = computeRelativeScalar(pack.formula, source, target);
			if (scalar === undefined) continue;

			const matched = pack.brackets.find((bracket, idx) => {
				const isLast = idx === pack.brackets.length - 1;
				return scalar >= bracket.min && (isLast ? scalar <= bracket.max : scalar < bracket.max);
			});
			if (!matched) continue;

			const pairKey = `${pack.id}:${source.id}->${target.id}`;
			nextBracketMap[pairKey] = matched.label;

			const prevLabel = ctx.previousBrackets?.[pairKey];
			if (prevLabel && prevLabel !== matched.label) {
				crossings.push({
					packId: pack.id,
					packName: pack.name,
					pairKey,
					fromLabel: prevLabel,
					toLabel: matched.label,
					value: Math.round(scalar * 100) / 100,
				});
			}

			for (const token of matched.bannedTokens) {
				const cleaned = token.trim();
				if (cleaned) bannedSet.add(cleaned);
			}

			active.push({
				packId: pack.id,
				packName: pack.name,
				pairKey,
				sourceId: source.id,
				sourceName: source.name,
				targetId: target.id,
				targetName: target.name,
				value: Math.round(scalar * 100) / 100,
				label: matched.label,
				perspectiveAnchors: renderRuleTemplate(matched.perspectiveAnchors, source.name, target.name, scalar),
				allowedMechanics: renderRuleTemplate(matched.allowedMechanics, source.name, target.name, scalar),
				strictProhibitions: renderRuleTemplate(matched.strictProhibitions, source.name, target.name, scalar),
				bannedTokens: [...matched.bannedTokens],
			});
		}
	}

	return {
		active,
		crossings,
		nextBracketMap,
		bannedTokens: [...bannedSet],
	};
}

/**
 * Compiles banned token strings into a negative logit_bias dictionary for backends
 * that accept token strings or numeric token IDs in `logit_bias`.
 */
export function compileLogitBias(
	bannedTokens: readonly string[],
	baseBias: Record<string, number> = {},
	penalty = -25,
): Record<string, number> | undefined {
	const merged: Record<string, number> = { ...baseBias };
	for (const token of bannedTokens) {
		const trimmed = token.trim();
		if (trimmed && !(trimmed in merged)) {
			merged[trimmed] = penalty;
		}
	}
	return Object.keys(merged).length > 0 ? merged : undefined;
}

export function exportRulePackToml(pack: RulePack): Result<string> {
	return serializePrettyToml({
		kind: "rulepack",
		id: pack.id,
		name: pack.name,
		version: pack.version,
		enabled: pack.enabled,
		description: pack.description,
		target_pairs: pack.targetPairs,
		formula: {
			op: pack.formula.op,
			source_key: pack.formula.sourceKey,
			target_key: pack.formula.targetKey,
		},
		brackets: pack.brackets.map(b => ({
			min: b.min,
			max: b.max,
			label: b.label,
			perspective_anchors: b.perspectiveAnchors,
			allowed_mechanics: b.allowedMechanics,
			strict_prohibitions: b.strictProhibitions,
			banned_tokens: b.bannedTokens,
		})),
	});
}

export function importRulePackToml(source: string): Result<RulePack> {
	const parsed = parseToml(source);
	if (!parsed.ok) return parsed;

	const raw = parsed.value;
	const issues: Issue[] = [];

	const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : "";
	const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : "";
	if (!id) issues.push({ path: "id", message: "Rule-Pack requires a non-empty string id." });
	if (!name) issues.push({
		path: "name",
		message: "Rule-Pack requires a non-empty string name.",
	});

	const rawTarget = raw.target_pairs ?? raw.targetPairs;
	const validScopes: RulePairScope[] = ["char_to_player", "char_to_char", "entity_to_poi", "entity_to_world"];
	const targetPairs = typeof rawTarget === "string" && validScopes.includes(rawTarget as RulePairScope)
		? (rawTarget as RulePairScope)
		: null;
	if (!targetPairs) {
		issues.push({
			path: "target_pairs",
			message: `Must be one of: ${validScopes.join(", ")}.`,
		});
	}

	const rawFormula = (raw.formula ?? {}) as Record<string, unknown>;
	const validOps: RelativeOp[] = ["ratio", "delta", "threshold"];
	const op = typeof rawFormula.op === "string" && validOps.includes(rawFormula.op as RelativeOp)
		? (rawFormula.op as RelativeOp)
		: null;
	const sourceKey = String(rawFormula.source_key ?? rawFormula.sourceKey ?? "").trim();
	const targetKey = rawFormula.target_key ?? rawFormula.targetKey;
	if (!op) issues.push({
		path: "formula.op",
		message: `Must be one of: ${validOps.join(", ")}.`,
	});
	if (!sourceKey) issues.push({
		path: "formula.source_key",
		message: "Formula requires source_key.",
	});

	const rawBrackets = Array.isArray(raw.brackets) ? raw.brackets : [];
	const brackets: RulePackBracket[] = [];
	for (let i = 0; i < rawBrackets.length; i++) {
		const b = rawBrackets[i] as Record<string, unknown>;
		const min = typeof b.min === "number" ? b.min : Number.NaN;
		const max = typeof b.max === "number" ? b.max : Number.NaN;
		const label = typeof b.label === "string" ? b.label.trim() : "";
		if (!Number.isFinite(min) || !Number.isFinite(max) || max < min) {
			issues.push({ path: `brackets[${i}]`, message: "Bracket requires finite min <= max." });
			continue;
		}
		if (!label) {
			issues.push({ path: `brackets[${i}].label`, message: "Bracket requires a label." });
			continue;
		}
		const rawBanned = b.banned_tokens ?? b.bannedTokens;
		brackets.push({
			min,
			max,
			label,
			perspectiveAnchors: String(b.perspective_anchors ?? b.perspectiveAnchors ?? ""),
			allowedMechanics: String(b.allowed_mechanics ?? b.allowedMechanics ?? ""),
			strictProhibitions: String(b.strict_prohibitions ?? b.strictProhibitions ?? ""),
			bannedTokens: Array.isArray(rawBanned) ? rawBanned.map(String) : [],
		});
	}

	if (brackets.length === 0) {
		issues.push({ path: "brackets", message: "Rule-Pack requires at least one bracket." });
	}

	if (issues.length > 0 || !targetPairs || !op) {
		return err({ kind: "invalid", issues });
	}

	brackets.sort((a, b) => a.min - b.min);
	return ok({
		kind: "rulepack",
		id,
		name,
		version: typeof raw.version === "string" ? raw.version : "1.0.0",
		enabled: typeof raw.enabled === "boolean" ? raw.enabled : true,
		description: typeof raw.description === "string" ? raw.description : undefined,
		targetPairs,
		formula: {
			op,
			sourceKey,
			targetKey: typeof targetKey === "string" && targetKey.trim() ? targetKey.trim() : undefined,
		},
		brackets,
	});
}
