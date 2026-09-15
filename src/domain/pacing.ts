import type { CharacterInstance, MaskLayer } from "./cast";

export type PacingMode = "slow_burn" | "steady" | "brisk";
export type SceneArcStage = "establish" | "complicate" | "deepen" | "pivot" | "payoff" | "aftermath";
export type PacingAction = "continue" | "linger" | "observe" | "interlude";

export interface SceneHook {
	id: string;
	text: string;
	active: boolean;
	plantedTurn: number;
	resolvedTurn?: number;
}

export interface ScenePacingState {
	mode: PacingMode;
	stage: SceneArcStage;
	beatsInStage: number;
	/** Accumulates via linger/observe/discoveries/ripe guns to enrich payoff callbacks. */
	payoffDepth: number;
	hooks: SceneHook[];
	rushSignals: number;
	lastAction?: PacingAction;
}

export const SCENE_ARC_ORDER: readonly SceneArcStage[] = [
	"establish",
	"complicate",
	"deepen",
	"pivot",
	"payoff",
	"aftermath",
];

export const SCENE_ARC_LABELS: Record<SceneArcStage, string> = {
	establish: "Establish",
	complicate: "Complicate",
	deepen: "Deepen",
	pivot: "Pivot",
	payoff: "Payoff",
	aftermath: "Aftermath",
};

export function createInitialPacing(mode: PacingMode = "slow_burn"): ScenePacingState {
	return {
		mode,
		stage: "establish",
		beatsInStage: 0,
		payoffDepth: 0,
		hooks: [],
		rushSignals: 0,
	};
}

/**
 * Heuristic detector for player messages that try to fast-forward past buildup
 * (e.g. abrupt time skips or direct skip-to-climax commands).
 */
export function detectRushImpulse(inputText: string, sender: "user" | "ooc" | "app"): boolean {
	if (sender !== "user") return false;
	const lower = inputText.toLowerCase();
	return /\b(skip ahead|fast forward|skip to|get straight to|cut to the chase|hours later|next morning|immediately confess|immediately kiss|right away we)\b/.test(lower);
}

export function requiredBuildupBeats(mode: PacingMode): number {
	if (mode === "slow_burn") return 3;
	if (mode === "steady") return 1;
	return 0;
}

export interface PacingDirectiveReport {
	stage: SceneArcStage;
	emotionalInertiaActive: boolean;
	lowestMaskLayer: MaskLayer;
	payoffPrimed: boolean;
	directives: string[];
}

/**
 * Computes concise Zone 3 narrative guidance from the current Scene Arc,
 * active characters' Mask Layers, unlocked discoveries, and Rush Impulse state.
 * Never blocks user input; applies soft narrative friction and rewards buildup.
 */
export function buildPacingDirectives(
	pacing: ScenePacingState,
	presentChars: readonly CharacterInstance[],
	ripeGunCount: number,
): PacingDirectiveReport {
	const directives: string[] = [];
	const lowestMaskLayer: MaskLayer = presentChars.length > 0
		? (Math.min(...presentChars.map(c => c.maskLayer)) as MaskLayer)
		: 1;

	const minBeats = requiredBuildupBeats(pacing.mode);
	const payoffPrimed = pacing.payoffDepth >= Math.max(2, minBeats) || ripeGunCount > 0;

	if (pacing.mode === "slow_burn") {
		directives.push(
			`Pacing mode: SLOW-BURN (current arc stage: ${pacing.stage}, beats in stage: ${pacing.beatsInStage}). Favor sensory texture, subtext, small physical tells, and character banter over rapid plot resolution.`,
		);
	} else if (pacing.mode === "steady") {
		directives.push(
			`Pacing mode: STEADY (stage: ${pacing.stage}). Balance plot movement with grounded character reactions.`,
		);
	} else {
		directives.push(`Pacing mode: BRISK (stage: ${pacing.stage}). Keep scenes taut and decisive.`);
	}

	const emotionalInertiaActive = pacing.mode !== "brisk"
		&& lowestMaskLayer <= 2
		&& (pacing.stage === "establish" || pacing.stage === "complicate" || pacing.stage === "deepen");

	if (emotionalInertiaActive) {
		directives.push(
			`Emotional Inertia active (lowest present Mask Layer: ${lowestMaskLayer}/4): Characters keep their Persona Mask intact. If the player pushes for premature intimacy, instant confession, or abrupt climax, respond in character with realistic hesitation, witty deflection, a boundary check, or an atmospheric interruption instead of instant compliance.`,
		);
	}

	if (pacing.rushSignals > 0 && pacing.mode === "slow_burn") {
		directives.push(
			"Complication-as-Pleasure: Recent input tried to jump ahead. Introduce an intriguing sensory detail, unexpected interruption, or sharp character pushback that makes the present moment magnetic instead of fast-forwarding.",
		);
	}

	if (pacing.stage === "payoff") {
		if (payoffPrimed) {
			const unlocked = presentChars.flatMap(c => c.discoveries.filter(d => d.unlockedAtTurn !== undefined).map(d => `${c.name}: ${d.text}`));
			const callbackHint = unlocked.length > 0
				? ` Weave earned callbacks: ${unlocked.slice(-4).join(" | ")}.`
				: "";
			directives.push(
				`PRIMED PAYOFF (depth ${pacing.payoffDepth}): The buildup has been earned. Deliver a resonant, emotionally earned turning point.${callbackHint}`,
			);
		} else {
			directives.push(
				"Early payoff attempt: Let consequences remain partial or bittersweet so deeper threads stay alive.",
			);
		}
	} else if (pacing.stage === "aftermath") {
		directives.push(
			"AFTERMATH BEAT: Slow down after the recent peak. Show quiet fallout, physical stillness, and subtle shifts in how characters treat each other before starting the next conflict.",
		);
	}

	const activeHooks = pacing.hooks.filter(h => h.active);
	if (activeHooks.length > 0) {
		directives.push(
			`Active Scene Hooks (keep simmering, do not resolve all at once): ${activeHooks.map(h => sanitizeHookText(h.text)).filter(Boolean).join(" ; ")}`,
		);
	}

	return {
		stage: pacing.stage,
		emotionalInertiaActive,
		lowestMaskLayer,
		payoffPrimed,
		directives,
	};
}

export function applyPacingActionBonus(
	pacing: ScenePacingState,
	action?: PacingAction,
): ScenePacingState {
	if (!action) return pacing;
	const depthBonus = action === "linger" || action === "observe" ? 2 : action === "interlude" ? 1 : 0;
	return {
		...pacing,
		payoffDepth: pacing.payoffDepth + depthBonus,
		lastAction: action,
		rushSignals: action === "linger" || action === "observe"
			? Math.max(0, pacing.rushSignals - 1)
			: pacing.rushSignals,
	};
}

export function transitionPacingStage(
	pacing: ScenePacingState,
	requestedStage?: SceneArcStage,
): ScenePacingState {
	const beats = pacing.beatsInStage + 1;
	const minBeats = requiredBuildupBeats(pacing.mode);

	if (requestedStage && SCENE_ARC_ORDER.includes(requestedStage)) {
		// Prevent premature jump straight to payoff during slow_burn if zero buildup happened.
		if (
			requestedStage === "payoff"
			&& pacing.mode === "slow_burn"
			&& pacing.stage === "establish"
			&& pacing.payoffDepth < 2
		) {
			return { ...pacing, stage: "complicate", beatsInStage: 0 };
		}
		if (requestedStage !== pacing.stage) {
			return {
				...pacing,
				stage: requestedStage,
				beatsInStage: 0,
				payoffDepth: requestedStage === "aftermath" ? 0 : pacing.payoffDepth,
			};
		}
		return { ...pacing, beatsInStage: beats };
	}

	// Automatic gentle arc cadence when Director omits an explicit stage tag.
	if (pacing.stage === "payoff") {
		return { ...pacing, stage: "aftermath", beatsInStage: 0 };
	}
	if (pacing.stage === "aftermath" && beats >= Math.max(1, Math.floor(minBeats / 2) + 1)) {
		return { ...pacing, stage: "establish", beatsInStage: 0, payoffDepth: 0 };
	}
	if (pacing.stage === "establish" && beats >= Math.max(1, minBeats)) {
		return { ...pacing, stage: "complicate", beatsInStage: 0 };
	}
	if (pacing.stage === "complicate" && beats >= Math.max(1, minBeats)) {
		return { ...pacing, stage: "deepen", beatsInStage: 0 };
	}

	return { ...pacing, beatsInStage: beats };
}

export function sanitizeHookText(raw: string): string {
	let cleaned = raw.trim();
	while (true) {
		const next = cleaned.replace(/\s*(?:<\/[a-zA-Z_][\w-]*\s*>?|\/?>)\s*$/, "").trim();
		if (next === cleaned) break;
		cleaned = next;
	}
	return cleaned;
}

export function upsertSceneHook(
	pacing: ScenePacingState,
	op: "add" | "resolve",
	id: string,
	text: string,
	turn: number,
): ScenePacingState {
	if (op === "resolve") {
		return {
			...pacing,
			hooks: pacing.hooks.map(h => (h.id === id
				? {
						...h,
						active: false,
						resolvedTurn: turn,
					}
				: h)),
		};
	}

	const trimmed = sanitizeHookText(text);
	if (!trimmed) return pacing;
	const exists = pacing.hooks.some(h => h.id === id);
	const nextHooks = exists
		? pacing.hooks.map(h => (h.id === id ? { ...h, text: trimmed, active: true } : h))
		: [...pacing.hooks, { id, text: trimmed, active: true, plantedTurn: turn }];

	// Cap visible active hooks at 5 most recent.
	return { ...pacing, hooks: nextHooks.slice(-8) };
}
