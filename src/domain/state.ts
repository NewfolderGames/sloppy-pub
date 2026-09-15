export type StateMutationOp = "set" | "add" | "sub" | "mul" | "div";

export interface KvStateDef {
	key: string;
	label: string;
	initial: string;
	options?: string[];
	description?: string;
}

export interface RangeBand {
	min: number;
	max: number;
	label: string;
	directive: string;
}

export interface RangeStateDef {
	key: string;
	label: string;
	min: number;
	max: number;
	initial: number;
	maxDeltaPerTurn?: number;
	restingValue?: number;
	/** Units drifted toward restingValue per in-world hour elapsed. */
	decayRate?: number;
	bands: RangeBand[];
}

export interface StateValueMap {
	kv: Record<string, string>;
	range: Record<string, number>;
}

export interface RelationshipThought {
	turn?: number;
	text: string;
	recordedAt?: string;
}

export interface RelationEdge {
	from: string;
	to: string;
	targetName?: string;
	metrics: Record<string, number>;
	role?: string;
	impression?: string;
	behavioralStance?: string;
	learnedTraits?: string[];
	thoughts?: RelationshipThought[];
	updatedAt?: string;
}

export const MAX_RELATION_THOUGHTS = 8;
export const MAX_RELATION_LEARNED_TRAITS = 10;

export interface RelationMetricUpdate {
	key: string;
	op: StateMutationOp;
	value: number;
}

export interface RelationDossierPatch {
	from: string;
	to: string;
	targetName?: string;
	metricUpdates?: readonly RelationMetricUpdate[];
	role?: string;
	impression?: string;
	behavioralStance?: string;
	learnedTraits?: readonly string[];
	thought?: string;
	turn?: number;
}

export interface RelationDossierResult {
	relations: RelationEdge[];
	edge: RelationEdge;
	metricChanges: Array<{ key: string; previous: number; next: number }>;
	dossierChanged: boolean;
}

export function upsertRelationDossier(
	relations: readonly RelationEdge[],
	patch: RelationDossierPatch,
): RelationDossierResult {
	const idx = relations.findIndex(r => r.from === patch.from && r.to === patch.to);
	const existing = idx >= 0 ? relations[idx] : undefined;

	const nextMetrics: Record<string, number> = existing ? { ...existing.metrics } : {};
	const metricChanges: Array<{ key: string; previous: number; next: number }> = [];

	for (const update of patch.metricUpdates ?? []) {
		const current = nextMetrics[update.key] ?? 0;
		const res = applyRangeMutation(`${patch.from}->${patch.to}`, current, update.op, update.value, {
			key: update.key,
			label: update.key,
			min: -100,
			max: 100,
			initial: 0,
			maxDeltaPerTurn: 15,
			bands: [],
		});
		nextMetrics[update.key] = res.value;
		if (res.value !== res.previous) {
			metricChanges.push({ key: update.key, previous: res.previous, next: res.value });
		}
	}

	let dossierChanged = false;
	const targetName = patch.targetName?.trim() || existing?.targetName;
	let role = existing?.role;
	if (patch.role?.trim() && patch.role.trim() !== role) {
		role = patch.role.trim();
		dossierChanged = true;
	}

	let impression = existing?.impression;
	if (patch.impression?.trim() && patch.impression.trim() !== impression) {
		impression = patch.impression.trim();
		dossierChanged = true;
	}

	let behavioralStance = existing?.behavioralStance;
	if (patch.behavioralStance?.trim() && patch.behavioralStance.trim() !== behavioralStance) {
		behavioralStance = patch.behavioralStance.trim();
		dossierChanged = true;
	}

	const learnedTraits = [...(existing?.learnedTraits ?? [])];
	for (const rawTrait of patch.learnedTraits ?? []) {
		const trait = rawTrait.trim();
		if (!trait) continue;
		if (!learnedTraits.some(t => t.toLowerCase() === trait.toLowerCase())) {
			learnedTraits.push(trait);
			dossierChanged = true;
		}
	}
	const cappedTraits = learnedTraits.slice(-MAX_RELATION_LEARNED_TRAITS);

	const thoughts = [...(existing?.thoughts ?? [])];
	const cleanedThought = patch.thought?.trim();
	if (cleanedThought && !thoughts.some(t => t.text.toLowerCase() === cleanedThought.toLowerCase())) {
		thoughts.push({
			turn: patch.turn,
			text: cleanedThought,
			recordedAt: new Date().toISOString(),
		});
		dossierChanged = true;
	}
	const cappedThoughts = thoughts.slice(-MAX_RELATION_THOUGHTS);

	const edge: RelationEdge = {
		from: patch.from,
		to: patch.to,
		targetName,
		metrics: nextMetrics,
		role,
		impression,
		behavioralStance,
		learnedTraits: cappedTraits,
		thoughts: cappedThoughts,
		updatedAt: metricChanges.length > 0 || dossierChanged || !existing
			? new Date().toISOString()
			: existing.updatedAt,
	};

	const nextRelations: RelationEdge[] = relations.map(r => ({
		...r,
		metrics: { ...r.metrics },
		learnedTraits: r.learnedTraits ? [...r.learnedTraits] : undefined,
		thoughts: r.thoughts ? r.thoughts.map(t => ({ ...t })) : undefined,
	}));

	if (idx >= 0) {
		nextRelations[idx] = edge;
	} else {
		nextRelations.push(edge);
	}

	return {
		relations: nextRelations,
		edge,
		metricChanges,
		dossierChanged,
	};
}

export function formatRelationDossierSummary(edge: RelationEdge, targetLabel: string): string {
	const metricText = Object.entries(edge.metrics)
		.map(([k, v]) => `${k}=${v}`)
		.join(", ");
	const parts: string[] = [
		`Toward ${targetLabel}${edge.role ? ` [${edge.role}]` : ""}${metricText ? ` (${metricText})` : ""}`,
	];
	if (edge.impression) parts.push(`Impression: ${edge.impression}`);
	if (edge.behavioralStance) parts.push(`Stance: ${edge.behavioralStance}`);
	if (edge.learnedTraits && edge.learnedTraits.length > 0) {
		parts.push(`Learned: ${edge.learnedTraits.slice(-4).join("; ")}`);
	}
	if (edge.thoughts && edge.thoughts.length > 0) {
		parts.push(`Recent thoughts: ${edge.thoughts.slice(-2).map(t => t.text).join(" | ")}`);
	}
	return parts.join(" | ");
}

export interface BandCrossingEvent {
	scope: string;
	key: string;
	fromLabel: string;
	toLabel: string;
	directive: string;
	previousValue: number;
	nextValue: number;
}

export function createInitialStates(
	kvDefs: readonly KvStateDef[] = [],
	rangeDefs: readonly RangeStateDef[] = [],
): StateValueMap {
	const kv: Record<string, string> = {};
	for (const def of kvDefs) {
		kv[def.key] = def.initial;
	}
	const range: Record<string, number> = {};
	for (const def of rangeDefs) {
		range[def.key] = clamp(def.initial, def.min, def.max);
	}
	return { kv, range };
}

export function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

export function findRangeBand(def: RangeStateDef, value: number): RangeBand | undefined {
	return def.bands.find((band, idx) => {
		const isLast = idx === def.bands.length - 1;
		return value >= band.min && (isLast ? value <= band.max : value < band.max);
	});
}

export function computeNumericOp(current: number, op: StateMutationOp, operand: number): number {
	if (!Number.isFinite(operand)) return current;
	switch (op) {
		case "set":
			return operand;
		case "add":
			return current + operand;
		case "sub":
			return current - operand;
		case "mul":
			return current * operand;
		case "div":
			return operand === 0 ? current : current / operand;
	}
}

export interface RangeMutationResult {
	value: number;
	previous: number;
	crossing?: BandCrossingEvent;
}

/**
 * Applies a numeric mutation with per-turn delta clamping (`maxDeltaPerTurn`),
 * `[min, max]` bounds, and Band-Crossing detection.
 */
export function applyRangeMutation(
	scope: string,
	current: number,
	op: StateMutationOp,
	operand: number,
	def?: RangeStateDef,
): RangeMutationResult {
	const rawNext = computeNumericOp(current, op, operand);
	let bounded = rawNext;

	if (def) {
		if (def.maxDeltaPerTurn !== undefined && def.maxDeltaPerTurn > 0) {
			const delta = rawNext - current;
			const clampedDelta = clamp(delta, -def.maxDeltaPerTurn, def.maxDeltaPerTurn);
			bounded = current + clampedDelta;
		}
		bounded = clamp(bounded, def.min, def.max);
	}

	const nextValue = Math.round(bounded * 100) / 100;
	let crossing: BandCrossingEvent | undefined;
	if (def && def.bands.length > 0) {
		const prevBand = findRangeBand(def, current);
		const nextBand = findRangeBand(def, nextValue);
		if (prevBand && nextBand && prevBand.label !== nextBand.label) {
			crossing = {
				scope,
				key: def.key,
				fromLabel: prevBand.label,
				toLabel: nextBand.label,
				directive: nextBand.directive,
				previousValue: current,
				nextValue,
			};
		}
	}

	return { value: nextValue, previous: current, crossing };
}

/**
 * Drifts temporary Range states toward their `restingValue` when in-world time advances.
 */
export function applyTimeDecay(
	scope: string,
	values: Record<string, number>,
	defs: readonly RangeStateDef[],
	hoursElapsed: number,
): { next: Record<string, number>; crossings: BandCrossingEvent[] } {
	if (hoursElapsed <= 0) return { next: { ...values }, crossings: [] };

	const next: Record<string, number> = { ...values };
	const crossings: BandCrossingEvent[] = [];

	for (const def of defs) {
		if (def.restingValue === undefined || !def.decayRate || def.decayRate <= 0) continue;
		const current = next[def.key] ?? def.initial;
		if (current === def.restingValue) continue;

		const step = def.decayRate * hoursElapsed;
		const toward = current < def.restingValue
			? Math.min(def.restingValue, current + step)
			: Math.max(def.restingValue, current - step);
		const rounded = Math.round(toward * 100) / 100;

		const prevBand = findRangeBand(def, current);
		const nextBand = findRangeBand(def, rounded);
		if (prevBand && nextBand && prevBand.label !== nextBand.label) {
			crossings.push({
				scope,
				key: def.key,
				fromLabel: prevBand.label,
				toLabel: nextBand.label,
				directive: nextBand.directive,
				previousValue: current,
				nextValue: rounded,
			});
		}
		next[def.key] = rounded;
	}

	return { next, crossings };
}

export function readNumericState(states: StateValueMap, key: string): number | undefined {
	const rangeVal = states.range[key];
	if (rangeVal !== undefined) return rangeVal;
	const kvVal = states.kv[key];
	if (kvVal !== undefined && kvVal.trim() !== "") {
		const parsed = Number(kvVal);
		if (Number.isFinite(parsed)) return parsed;
	}
	return undefined;
}

export interface GateContext {
	world: StateValueMap;
	player: StateValueMap;
	characters: Record<string, { name: string; states: StateValueMap; maskLayer?: number }>;
	relations: readonly RelationEdge[];
}

export interface GateEvaluation {
	unlocked: boolean;
	reason?: string;
}

function resolveTokenValue(token: string, ctx: GateContext): number | string | undefined {
	const trimmed = token.trim();
	if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
		return Number(trimmed);
	}
	if ((trimmed.startsWith("\"") && trimmed.endsWith("\"")) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
		return trimmed.slice(1, -1);
	}

	const parts = trimmed.split(".");
	if (parts.length === 1) {
		const key = parts[0]!;
		const playerVal = ctx.player.range[key] ?? ctx.player.kv[key];
		if (playerVal !== undefined) return playerVal;
		const worldVal = ctx.world.range[key] ?? ctx.world.kv[key];
		if (worldVal !== undefined) return worldVal;
		// Check first matching directed relation metric toward player (e.g. `trust>=40`).
		const rel = ctx.relations.find(edge => edge.to === "player" && edge.metrics[key] !== undefined);
		if (rel) return rel.metrics[key];
		return undefined;
	}

	const [scope, key] = parts;
	if (!scope || !key) return undefined;
	if (scope === "player") return ctx.player.range[key] ?? ctx.player.kv[key];
	if (scope === "world") return ctx.world.range[key] ?? ctx.world.kv[key];

	const char = ctx.characters[scope];
	if (char) {
		if (key === "maskLayer") return char.maskLayer ?? 1;
		const direct = char.states.range[key] ?? char.states.kv[key];
		if (direct !== undefined) return direct;
	}

	const relEdge = ctx.relations.find(edge => edge.from === scope && edge.to === "player");
	if (relEdge && relEdge.metrics[key] !== undefined) {
		return relEdge.metrics[key];
	}

	return undefined;
}

function evalArithmeticExpr(expr: string, ctx: GateContext): number | string | undefined {
	const match = expr.match(/^(.+?)\s*([+*/-])\s*(.+)$/);
	if (!match) {
		return resolveTokenValue(expr, ctx);
	}
	const left = resolveTokenValue(match[1]!, ctx);
	const op = match[2]!;
	const right = resolveTokenValue(match[3]!, ctx);
	if (typeof left !== "number" || typeof right !== "number") return undefined;

	switch (op) {
		case "+":
			return left + right;
		case "-":
			return left - right;
		case "*":
			return left * right;
		case "/":
			return right === 0 ? undefined : left / right;
		default:
			return undefined;
	}
}

/**
 * Evaluates `<choice gate="...">` expressions supporting absolute states
 * (`trust>=40`, `mood==calm`) and relative comparisons (`player.renown - elena.rank >= 2`).
 */
export function evaluateChoiceGate(gate: string | undefined, ctx: GateContext): GateEvaluation {
	if (!gate || gate.trim() === "") return { unlocked: true };

	const clauses = gate.split("&&").map(c => c.trim()).filter(Boolean);
	for (const clause of clauses) {
		const match = clause.match(/^(.+?)\s*(>=|<=|==|!=|>|<)\s*(.+)$/);
		if (!match) continue;

		const lhsExpr = match[1]!.trim();
		const op = match[2]!;
		const rhsExpr = match[3]!.trim();

		const lhs = evalArithmeticExpr(lhsExpr, ctx);
		let rhs = evalArithmeticExpr(rhsExpr, ctx);
		if (rhs === undefined && (op === "==" || op === "!=") && /^[\w-]+$/.test(rhsExpr)) {
			rhs = rhsExpr;
		}

		let passed = false;
		if (typeof lhs === "number" && typeof rhs === "number") {
			if (op === ">=") passed = lhs >= rhs;
			else if (op === "<=") passed = lhs <= rhs;
			else if (op === ">") passed = lhs > rhs;
			else if (op === "<") passed = lhs < rhs;
			else if (op === "==") passed = lhs === rhs;
			else if (op === "!=") passed = lhs !== rhs;
		} else if (lhs !== undefined && rhs !== undefined) {
			const lStr = String(lhs).toLowerCase();
			const rStr = String(rhs).toLowerCase();
			if (op === "==") passed = lStr === rStr;
			else if (op === "!=") passed = lStr !== rStr;
		}

		if (!passed) {
			const actualLabel = lhs === undefined ? "unknown" : String(lhs);
			return {
				unlocked: false,
				reason: `Requires ${lhsExpr} ${op} ${rhsExpr} (current: ${actualLabel})`,
			};
		}
	}

	return { unlocked: true };
}
