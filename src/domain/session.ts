import { applyJsonPatch, diffJsonPatch, type JsonPatchOp } from "../core/patch";
import { createId, deepClone } from "../core/types";
import { type CharacterInstance, type CharacterTemplate, instantiateCharacter, type PlayerSetup } from "./cast";
import { createInitialDirector, type DirectorMode, type DirectorState, type Unpredictability } from "./director";
import type { EntitySoul } from "./entity";
import type { LoreBook, LoreStickyTracker } from "./lore";
import { createInitialPacing, type PacingAction, type PacingMode, type ScenePacingState } from "./pacing";
import type { RulePack } from "./rulepack";
import { type BandCrossingEvent, createInitialStates, type RelationEdge, type StateValueMap } from "./state";
import { GREGORIAN_CALENDAR, type PoiNode, type WorldTemplate, type WorldTime } from "./world";

export type SyncPolicy = "locked" | "live" | "promote_on_end";
export type InputSender = "user" | "ooc" | "app";
export type NodeRole = "user" | "assistant" | "system";
export type SessionPhase = "pregame" | "active";

export interface DirectionChatMessage {
	id: string;
	role: "user" | "assistant";
	content: string;
	reasoning?: string;
	createdAt: string;
}

export interface AuthorNote {
	content: string;
	role: "system" | "user" | "assistant";
	depth: number;
	enabled: boolean;
}

export interface StoryEvent {
	id: string;
	turn: number;
	text: string;
	pinned: boolean;
	witnesses: string[];
	rumor?: string;
	believedBy?: string[];
}

export interface QuestRecord {
	id: string;
	title: string;
	status: "active" | "completed" | "failed";
	updatedTurn: number;
}

export interface ConsequenceChip {
	kind: "state" | "relation" | "time" | "poi" | "mask" | "discovery" | "pacing" | "event" | "rule";
	text: string;
}

export interface ParsedChoice {
	id: string;
	text: string;
	gate?: string;
}

export interface RuntimeState {
	turn: number;
	time: WorldTime;
	location: string;
	activePoiId: string;
	presentCharIds: string[];
	worldStates: StateValueMap;
	playerStates: StateValueMap;
	pois: Record<string, PoiNode>;
	characters: Record<string, CharacterInstance>;
	relations: RelationEdge[];
	events: StoryEvent[];
	quests: QuestRecord[];
	loreSticky: LoreStickyTracker;
	ruleBrackets: Record<string, string>;
	recentBandCrossings: BandCrossingEvent[];
	pacing: ScenePacingState;
	director: DirectorState;
	authorNote: AuthorNote;
}

export interface MessageNode {
	id: string;
	parentId: string | null;
	childrenIds: string[];
	role: NodeRole;
	sender?: InputSender;
	action?: PacingAction;
	content: string;
	reasoning?: string;
	directorRaw?: string;
	createdAt: string;
	partial?: boolean;
	isPrep?: boolean;
	bookmark?: string;
	branchName?: string;
	chips?: ConsequenceChip[];
	choices?: ParsedChoice[];
	/** Compact RFC 6902 patch relative to parent runtime state. */
	patch?: JsonPatchOp[];
	/** Full snapshot saved every KEYFRAME_INTERVAL turns or chapter root. */
	keyframe?: RuntimeState;
}

export interface ChapterArchive {
	id: string;
	index: number;
	title: string;
	summary: string;
	keyShifts: string[];
	archivedNodes: MessageNode[];
	createdAt: string;
}

export interface GreenRoomMessage {
	id: string;
	speaker: string;
	role: "user" | "assistant";
	content: string;
	createdAt: string;
}

export interface BakedAssets {
	world: WorldTemplate;
	characters: CharacterTemplate[];
	loreBooks: LoreBook[];
	rulePacks: RulePack[];
	player: PlayerSetup;
	directorEntity?: EntitySoul;
	castEntities: Record<string, EntitySoul>;
}

export interface Session {
	id: string;
	title: string;
	phase?: SessionPhase;
	syncPolicy: SyncPolicy;
	seed: string;
	createdAt: string;
	updatedAt: string;
	baked: BakedAssets;
	rootRuntime: RuntimeState;
	nodes: Record<string, MessageNode>;
	rootNodeIds: string[];
	headId: string | null;
	chapters: ChapterArchive[];
	greenRoom: GreenRoomMessage[];
	directionChat?: DirectionChatMessage[];
	directionBrief?: string;
}

export const KEYFRAME_INTERVAL = 16;

export interface BakeSessionInput {
	title?: string;
	world: WorldTemplate;
	characters: CharacterTemplate[];
	loreBooks: LoreBook[];
	rulePacks: RulePack[];
	player: PlayerSetup;
	syncPolicy?: SyncPolicy;
	pacingMode?: PacingMode;
	directorMode?: DirectorMode;
	unpredictability?: Unpredictability;
	directorEntity?: EntitySoul;
	castEntities?: Record<string, EntitySoul>;
	startingPrompt?: string;
	seed?: string;
}

export function bakeSession(input: BakeSessionInput): Session {
	const id = createId("sess");
	const now = new Date().toISOString();
	const pois: Record<string, PoiNode> = {};
	for (const poi of input.world.pois) {
		pois[poi.id] = deepClone(poi);
	}

	const characters: Record<string, CharacterInstance> = {};
	const relations: RelationEdge[] = [];
	const presentCharIds: string[] = [];

	for (const tpl of input.characters) {
		const { instance, relations: charRels } = instantiateCharacter(tpl);
		const boundEntity = input.castEntities?.[tpl.id];
		if (boundEntity) {
			instance.entityId = boundEntity.id;
		}
		characters[instance.id] = instance;
		relations.push(...charRels);
		presentCharIds.push(instance.id);
	}

	const activePoiId = input.world.initialPoiId || input.world.pois[0]?.id || "start";
	const activePoi = pois[activePoiId];

	const rootRuntime: RuntimeState = {
		turn: 0,
		time: deepClone(input.world.initialTime),
		location: activePoi?.name ?? input.world.name,
		activePoiId,
		presentCharIds,
		worldStates: createInitialStates(input.world.kvStates, input.world.rangeStates),
		playerStates: createInitialStates(input.player.kvStates, input.player.rangeStates),
		pois,
		characters,
		relations,
		events: [],
		quests: [],
		loreSticky: { stickyUntil: {}, cooldownUntil: {} },
		ruleBrackets: {},
		recentBandCrossings: [],
		pacing: createInitialPacing(input.pacingMode ?? "slow_burn"),
		director: createInitialDirector({
			entityId: input.directorEntity?.id,
			personaName: input.directorEntity?.name,
			personaStyle: input.directorEntity?.corePersona,
			mode: input.directorMode ?? "guidance",
			unpredictability: input.unpredictability ?? "lively",
		}),
		authorNote: {
			content: "",
			role: "system",
			depth: 0,
			enabled: false,
		},
	};

	const nodes: Record<string, MessageNode> = {};
	const rootNodeIds: string[] = [];
	let headId: string | null = null;

	const openingText = input.startingPrompt?.trim() || input.world.openingScene.trim();
	if (openingText) {
		const openingId = createId("msg");
		nodes[openingId] = {
			id: openingId,
			parentId: null,
			childrenIds: [],
			role: "assistant",
			content: openingText,
			createdAt: now,
			keyframe: deepClone(rootRuntime),
		};
		rootNodeIds.push(openingId);
		headId = openingId;
	}

	return {
		id,
		title: input.title?.trim() || input.world.name,
		phase: "pregame",
		syncPolicy: input.syncPolicy ?? "locked",
		seed: input.seed ?? id,
		createdAt: now,
		updatedAt: now,
		baked: {
			world: deepClone(input.world),
			characters: deepClone(input.characters),
			loreBooks: deepClone(input.loreBooks),
			rulePacks: deepClone(input.rulePacks),
			player: deepClone(input.player),
			directorEntity: input.directorEntity ? deepClone(input.directorEntity) : undefined,
			castEntities: input.castEntities ? deepClone(input.castEntities) : {},
		},
		rootRuntime,
		nodes,
		rootNodeIds,
		headId,
		chapters: [],
		greenRoom: [],
		directionChat: [],
	};
}

/**
 * Starts a session immediately from a raw opening prompt or Feeling Lucky output
 * without requiring pre-built World or Character catalog entries.
 */
export function quickLoadSession(
	startingPrompt: string,
	options?: {
		title?: string;
		playerName?: string;
		pacingMode?: PacingMode;
		characters?: CharacterTemplate[];
		loreBooks?: LoreBook[];
		rulePacks?: RulePack[];
	},
): Session {
	const quickWorld: WorldTemplate = {
		kind: "world",
		id: createId("world"),
		namespace: "quick",
		name: options?.title?.trim() || "Quick Story",
		tags: ["quick-load"],
		setting: "An open narrative world shaped organically by the opening scene and player choices.",
		operatingRules: "Keep character reactions grounded, consistent, and emotionally earned.",
		openingScene: startingPrompt.trim(),
		calendar: GREGORIAN_CALENDAR,
		initialTime: { year: 2026, month: 10, day: 12, hour: 19, minute: 30 },
		initialPoiId: "opening_scene",
		pois: [
			{
				id: "opening_scene",
				name: "Opening Scene",
				description: "Where the story begins.",
				atmosphere: "expectant",
				states: {},
				connectedPois: [],
				presentItems: [],
				residentNpcs: [],
			},
		],
		kvStates: [],
		rangeStates: [],
	};

	const player: PlayerSetup = {
		name: options?.playerName?.trim() || "Traveler",
		description: "The player character.",
		physical: "",
		background: "",
		kvStates: [],
		rangeStates: [],
	};

	return bakeSession({
		title: options?.title?.trim() || "Quick Story",
		world: quickWorld,
		characters: options?.characters ?? [],
		loreBooks: options?.loreBooks ?? [],
		rulePacks: options?.rulePacks ?? [],
		player,
		pacingMode: options?.pacingMode ?? "slow_burn",
		startingPrompt,
	});
}

/**
 * Returns true while the session is still in its pre-game stage (before the
 * player has sent their first message or explicitly entered active roleplay).
 */
export function isSessionPreGame(session: Session): boolean {
	if (session.phase === "active") return false;
	const branch = getActiveBranch(session);
	const hasUserMessage = branch.some(n => n.role === "user");
	return !hasUserMessage;
}

/** Returns the ordered path of message nodes from root to targetId (or session.headId). */
export function getActiveBranch(session: Session, targetId?: string | null): MessageNode[] {
	const leafId = targetId !== undefined ? targetId : session.headId;
	if (!leafId) return [];

	const path: MessageNode[] = [];
	const seen = new Set<string>();
	let cursor: string | null = leafId;
	while (cursor) {
		if (seen.has(cursor)) break;
		seen.add(cursor);
		const node: MessageNode | undefined = session.nodes[cursor];
		if (!node) break;
		path.push(node);
		cursor = node.parentId;
	}
	path.reverse();
	return path;
}

/**
 * Reconstructs the exact RuntimeState at any node by walking back to the nearest
 * keyframe snapshot (or rootRuntime) and replaying RFC 6902 JSON patches forward.
 */
export function resolveRuntimeAt(session: Session, nodeId?: string | null): RuntimeState {
	const branch = getActiveBranch(session, nodeId);
	if (branch.length === 0) return deepClone(session.rootRuntime);

	let keyframeIdx = -1;
	for (let i = branch.length - 1; i >= 0; i--) {
		if (branch[i]!.keyframe) {
			keyframeIdx = i;
			break;
		}
	}

	let runtime = keyframeIdx >= 0
		? deepClone(branch[keyframeIdx]!.keyframe!)
		: deepClone(session.rootRuntime);

	for (let i = keyframeIdx + 1; i < branch.length; i++) {
		const patch = branch[i]!.patch;
		if (patch && patch.length > 0) {
			runtime = applyJsonPatch(runtime, patch);
		}
	}

	return runtime;
}

export function appendTreeNode(
	session: Session,
	input: {
		parentId: string | null;
		role: NodeRole;
		sender?: InputSender;
		action?: PacingAction;
		content: string;
		reasoning?: string;
		directorRaw?: string;
		partial?: boolean;
		isPrep?: boolean;
		chips?: ConsequenceChip[];
		choices?: ParsedChoice[];
		nextRuntime?: RuntimeState;
		branchName?: string;
	},
): { session: Session; node: MessageNode } {
	const id = createId("msg");
	const now = new Date().toISOString();
	const prevRuntime = resolveRuntimeAt(session, input.parentId);
	const parentPathLen = input.parentId ? getActiveBranch(session, input.parentId).length : 0;

	let patch: JsonPatchOp[] | undefined;
	let keyframe: RuntimeState | undefined;

	if (input.nextRuntime) {
		const isKeyframeTurn = (parentPathLen + 1) % KEYFRAME_INTERVAL === 0;
		if (isKeyframeTurn) {
			keyframe = deepClone(input.nextRuntime);
		} else {
			const computed = diffJsonPatch(prevRuntime, input.nextRuntime);
			if (computed.length > 0) patch = computed;
		}
	}

	const node: MessageNode = {
		id,
		parentId: input.parentId,
		childrenIds: [],
		role: input.role,
		sender: input.sender,
		action: input.action,
		content: input.content,
		reasoning: input.reasoning,
		directorRaw: input.directorRaw,
		createdAt: now,
		partial: input.partial,
		isPrep: input.isPrep,
		chips: input.chips,
		choices: input.choices,
		branchName: input.branchName,
		patch,
		keyframe,
	};

	const nodes: Record<string, MessageNode> = { ...session.nodes, [id]: node };
	let rootNodeIds = [...session.rootNodeIds];

	if (input.parentId && nodes[input.parentId]) {
		const parent = nodes[input.parentId]!;
		nodes[input.parentId] = {
			...parent,
			childrenIds: [...parent.childrenIds, id],
		};
	} else {
		rootNodeIds = [...rootNodeIds, id];
	}

	return {
		node,
		session: {
			...session,
			nodes,
			rootNodeIds,
			headId: id,
			updatedAt: now,
		},
	};
}

export function getSiblings(session: Session, nodeId: string): {
	siblings: MessageNode[];
	index: number;
} {
	const node = session.nodes[nodeId];
	if (!node) return { siblings: [], index: -1 };
	const ids = node.parentId
		? (session.nodes[node.parentId]?.childrenIds ?? [])
		: session.rootNodeIds;
	const siblings = ids.map(id => session.nodes[id]).filter((n): n is MessageNode => Boolean(n));
	return { siblings, index: siblings.findIndex(n => n.id === nodeId) };
}

/** Switches the active head to the deepest latest descendant of the chosen sibling node. */
export function selectSiblingBranch(session: Session, siblingId: string): Session {
	const initial = session.nodes[siblingId];
	if (!initial) return session;
	let cursor: MessageNode = initial;
	while (cursor.childrenIds.length > 0) {
		const lastChildId = cursor.childrenIds[cursor.childrenIds.length - 1]!;
		const child: MessageNode | undefined = session.nodes[lastChildId];
		if (!child) break;
		cursor = child;
	}
	return {
		...session,
		headId: cursor.id,
		updatedAt: new Date().toISOString(),
	};
}

export type BranchSessionMode = "copy_history" | "new_baked_prompt";

export interface BranchSessionOptions {
	title?: string;
	mode: BranchSessionMode;
	atNodeId?: string | null;
	worldSettingOverride?: string;
	operatingRulesOverride?: string;
	newOpeningPrompt?: string;
	carryOverRuntimeState?: boolean;
	keepDirectionBrief?: boolean;
}

/**
 * Creates a brand-new independent session copied or branched from an existing
 * session, optionally starting cleanly with a newly baked opening prompt while
 * carrying forward evolved character dossiers and states.
 */
export function cloneSessionAsBranch(source: Session, options: BranchSessionOptions): Session {
	const id = createId("sess");
	const now = new Date().toISOString();
	const baked = deepClone(source.baked);

	if (options.worldSettingOverride !== undefined && options.worldSettingOverride.trim() !== "") {
		baked.world.setting = options.worldSettingOverride.trim();
	}
	if (options.operatingRulesOverride !== undefined && options.operatingRulesOverride.trim() !== "") {
		baked.world.operatingRules = options.operatingRulesOverride.trim();
	}

	const title = options.title?.trim() || `${source.title} (Copy)`;
	const directionBrief = options.keepDirectionBrief === false ? undefined : source.directionBrief;

	if (options.mode === "new_baked_prompt") {
		const carried = options.carryOverRuntimeState !== false
			? resolveRuntimeAt(source, options.atNodeId)
			: deepClone(source.rootRuntime);
		carried.turn = 0;
		carried.recentBandCrossings = [];
		carried.pacing = {
			...carried.pacing,
			stage: "establish",
			beatsInStage: 0,
		};

		const opening = options.newOpeningPrompt?.trim() || baked.world.openingScene.trim();
		baked.world.openingScene = opening;

		const nodes: Record<string, MessageNode> = {};
		const rootNodeIds: string[] = [];
		let headId: string | null = null;

		if (opening) {
			const openingId = createId("msg");
			nodes[openingId] = {
				id: openingId,
				parentId: null,
				childrenIds: [],
				role: "assistant",
				content: opening,
				createdAt: now,
				keyframe: deepClone(carried),
			};
			rootNodeIds.push(openingId);
			headId = openingId;
		}

		return {
			id,
			title,
			phase: "pregame",
			syncPolicy: source.syncPolicy,
			seed: id,
			createdAt: now,
			updatedAt: now,
			baked,
			rootRuntime: carried,
			nodes,
			rootNodeIds,
			headId,
			chapters: [],
			greenRoom: [],
			directionChat: [],
			directionBrief,
		};
	}

	const branch = getActiveBranch(source, options.atNodeId);
	const nodes: Record<string, MessageNode> = {};
	const rootNodeIds: string[] = [];
	const idMap = new Map<string, string>();
	for (const node of branch) {
		idMap.set(node.id, createId("msg"));
	}

	for (let i = 0; i < branch.length; i++) {
		const orig = branch[i]!;
		const newId = idMap.get(orig.id)!;
		const prevOrig = i > 0 ? branch[i - 1] : undefined;
		const nextOrig = i < branch.length - 1 ? branch[i + 1] : undefined;
		const cloned = deepClone(orig);
		cloned.id = newId;
		cloned.parentId = prevOrig ? idMap.get(prevOrig.id) ?? null : null;
		cloned.childrenIds = nextOrig ? [idMap.get(nextOrig.id)!] : [];
		nodes[newId] = cloned;
		if (i === 0) {
			rootNodeIds.push(newId);
		}
	}

	const lastNode = branch[branch.length - 1];
	const headId = lastNode ? idMap.get(lastNode.id) ?? null : null;

	return {
		id,
		title,
		phase: source.phase ?? "active",
		syncPolicy: source.syncPolicy,
		seed: id,
		createdAt: now,
		updatedAt: now,
		baked,
		rootRuntime: deepClone(source.rootRuntime),
		nodes,
		rootNodeIds,
		headId,
		chapters: deepClone(source.chapters),
		greenRoom: deepClone(source.greenRoom),
		directionChat: deepClone(source.directionChat ?? []),
		directionBrief,
	};
}

export function listBranches(session: Session): Array<{
	nodeId: string;
	label: string;
	depth: number;
}> {
	const leaves: Array<{ nodeId: string; label: string; depth: number }> = [];
	for (const node of Object.values(session.nodes)) {
		if (node.childrenIds.length === 0) {
			const branch = getActiveBranch(session, node.id);
			const named = [...branch].reverse().find(n => n.branchName)?.branchName;
			leaves.push({
				nodeId: node.id,
				label: named || `Branch #${leaves.length + 1} (${branch.length} msgs)`,
				depth: branch.length,
			});
		}
	}
	return leaves;
}

/**
 * Exports the active branch and archived chapters to clean Markdown.
 * Optionally excludes OOC and app pacing triggers for a pure story read.
 */
export function exportSessionMarkdown(
	session: Session,
	options: { includeOoc?: boolean; includeApp?: boolean; includeChapters?: boolean } = {},
): string {
	const lines: string[] = [`# ${session.title}`, ""];

	if (options.includeChapters !== false && session.chapters.length > 0) {
		for (const chapter of session.chapters) {
			lines.push(`## Chapter ${chapter.index}: ${chapter.title}`, "", chapter.summary, "");
		}
	}

	const branch = getActiveBranch(session);
	for (const node of branch) {
		if (node.sender === "ooc" && !options.includeOoc) continue;
		if (node.sender === "app" && !options.includeApp) {
			if (node.action === "interlude") {
				lines.push("---", "");
			}
			continue;
		}
		if (node.role === "user") {
			const label = node.sender === "ooc" ? "[OOC]" : session.baked.player.name;
			lines.push(`**${label}:** ${node.content}`, "");
		} else {
			lines.push(node.content.trim(), "");
		}
	}

	return lines.join("\n").trim() + "\n";
}
