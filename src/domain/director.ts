import type { SeededRng } from "../core/rng";

export type DirectorMode = "guidance" | "direct_control";
export type Unpredictability = "tame" | "lively" | "wild";
export type GoalStatus = "active" | "achieved" | "abandoned";
export type GunStatus = "planted" | "ripe" | "overdue" | "fired" | "defused";

export interface DirectorGoal {
	id: string;
	title: string;
	status: GoalStatus;
	progress: number;
	updatedTurn: number;
}

export interface ChekhovGun {
	id: string;
	text: string;
	plantTurn: number;
	fireWindowMin: number;
	fireWindowMax: number;
	status: GunStatus;
	resolvedTurn?: number;
}

export interface ApproachCard {
	id: string;
	title: string;
	prompt: string;
	intensity: Unpredictability;
}

export interface DirectorRequest {
	id: string;
	turn: number;
	text: string;
	interpretation?: string;
}

export interface DirectorState {
	enabled: boolean;
	mode: DirectorMode;
	entityId?: string;
	personaName: string;
	personaStyle: string;
	unpredictability: Unpredictability;
	maxActiveGoals: number;
	thoughts: string[];
	goals: DirectorGoal[];
	guns: ChekhovGun[];
	clicheBanlist: string[];
	activeApproachCard?: ApproachCard;
	stageInstructions: string;
	requests: DirectorRequest[];
	lastEvaluatedTurn: number;
}

export interface RedactedDirectorView {
	enabled: boolean;
	mode: DirectorMode;
	personaName: string;
	personaStyle: string;
	thoughts: string[];
	goals: DirectorGoal[];
	revealedGuns: ChekhovGun[];
	hiddenGunCount: number;
	clicheBanlist: string[];
	stageInstructions?: string;
	activeApproachCard?: ApproachCard;
	requests: DirectorRequest[];
}

export const APPROACH_DECK: readonly ApproachCard[] = [
	{
		id: "card_quiet_revelation",
		title: "Quiet Tell",
		prompt: "Reveal a small contradiction in a present character's story through a physical detail rather than exposition.",
		intensity: "tame",
	},
	{
		id: "card_weather_trap",
		title: "Shared Shelter",
		prompt: "Let the environment (weather, lock, curfew, or crowd) keep the characters together slightly longer than planned.",
		intensity: "tame",
	},
	{
		id: "card_uninvited_guest",
		title: "Uninvited Arrival",
		prompt: "Introduce a brief interruption or messenger that shifts the power balance in the room.",
		intensity: "lively",
	},
	{
		id: "card_misread_motive",
		title: "Misread Intent",
		prompt: "Have an NPC misinterpret a neutral gesture from the player through the lens of their own Core Wound.",
		intensity: "lively",
	},
	{
		id: "card_broken_mask",
		title: "Sudden Reversal",
		prompt: "Force a character's public Persona Mask to slip briefly under an unexpected external complication.",
		intensity: "wild",
	},
	{
		id: "card_false_peace",
		title: "Stolen Calm",
		prompt: "Defuse rising tension abruptly into an unexpectedly ordinary, disarming ritual (tea, mending, walking).",
		intensity: "tame",
	},
];

export const MAX_DIRECTOR_THOUGHTS = 12;
export const MAX_CLICHE_BANLIST = 16;

export function createInitialDirector(options?: {
	entityId?: string;
	personaName?: string;
	personaStyle?: string;
	mode?: DirectorMode;
	unpredictability?: Unpredictability;
}): DirectorState {
	return {
		enabled: true,
		mode: options?.mode ?? "guidance",
		entityId: options?.entityId,
		personaName: options?.personaName ?? "The Lantern Keeper",
		personaStyle: options?.personaStyle ?? "Patient slow-burn dramatist who treasures subtext, tactile atmosphere, and earned turning points.",
		unpredictability: options?.unpredictability ?? "lively",
		maxActiveGoals: 4,
		thoughts: [],
		goals: [],
		guns: [],
		clicheBanlist: [
			"a shiver ran down their spine",
			"let out a breath they didn't know they were holding",
		],
		stageInstructions: "",
		requests: [],
		lastEvaluatedTurn: 0,
	};
}

/**
 * Updates Chekhov's Gun lifecycle deterministically as turns advance:
 * `planted -> ripe -> overdue` (while leaving `fired` and `defused` terminal).
 */
export function tickChekhovGuns(guns: readonly ChekhovGun[], currentTurn: number): ChekhovGun[] {
	return guns.map((gun) => {
		if (gun.status === "fired" || gun.status === "defused") return gun;
		const elapsed = currentTurn - gun.plantTurn;
		if (elapsed > gun.fireWindowMax) {
			return { ...gun, status: "overdue" };
		}
		if (elapsed >= gun.fireWindowMin) {
			return { ...gun, status: "ripe" };
		}
		return { ...gun, status: "planted" };
	});
}

/**
 * Deterministically draws an Approach Card according to `unpredictability` using
 * the session's seeded RNG before turn reduction.
 */
export function drawApproachCard(
	unpredictability: Unpredictability,
	rng: SeededRng,
): ApproachCard | undefined {
	const triggerChance = unpredictability === "tame" ? 0.25 : unpredictability === "lively" ? 0.45 : 0.7;
	if (rng.next() > triggerChance) return undefined;

	const allowed = APPROACH_DECK.filter((card) => {
		if (unpredictability === "tame") return card.intensity === "tame";
		if (unpredictability === "lively") return card.intensity !== "wild";
		return true;
	});
	return rng.pick(allowed);
}

export function enforceGoalLimit(goals: readonly DirectorGoal[], maxActive: number): DirectorGoal[] {
	const active = goals.filter(g => g.status === "active");
	if (active.length <= maxActive) return [...goals];

	const sortedEvict = [...active].sort((a, b) => a.progress - b.progress || a.updatedTurn - b.updatedTurn);
	const toEvict = new Set(sortedEvict.slice(0, active.length - maxActive).map(g => g.id));
	return goals.map(g => (toEvict.has(g.id) ? { ...g, status: "abandoned" } : g));
}

export function redactDirector(
	director: DirectorState,
	options: { spoilers: boolean; hideIntent: boolean },
): RedactedDirectorView {
	if (options.spoilers) {
		return {
			enabled: director.enabled,
			mode: director.mode,
			personaName: director.personaName,
			personaStyle: director.personaStyle,
			thoughts: [...director.thoughts],
			goals: [...director.goals],
			revealedGuns: [...director.guns],
			hiddenGunCount: 0,
			clicheBanlist: [...director.clicheBanlist],
			stageInstructions: director.stageInstructions,
			activeApproachCard: director.activeApproachCard,
			requests: [...director.requests],
		};
	}

	const revealedGuns = director.guns.filter(g => g.status === "fired" || g.status === "defused");
	const hiddenGunCount = director.guns.length - revealedGuns.length;

	return {
		enabled: director.enabled,
		mode: director.mode,
		personaName: director.personaName,
		personaStyle: director.personaStyle,
		thoughts: options.hideIntent ? [] : [...director.thoughts],
		goals: options.hideIntent ? [] : [...director.goals],
		revealedGuns,
		hiddenGunCount,
		clicheBanlist: [...director.clicheBanlist],
		requests: [...director.requests],
	};
}
