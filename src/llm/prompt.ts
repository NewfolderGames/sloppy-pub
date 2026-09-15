import { type CharacterInstance, MASK_LAYER_LABELS, selectMoodDialogueExamples } from "../domain/cast";
import { redactDirector } from "../domain/director";
import { formatEntityDossiersForPrompt, type UserDossier } from "../domain/entity";
import { activateLore, estimateTokens, type LoreDiagnostic } from "../domain/lore";
import { buildPacingDirectives, type PacingAction } from "../domain/pacing";
import { type ActiveRuleBracket, evaluateRelativeRules, type RuleParticipant } from "../domain/rulepack";
import { getActiveBranch, type MessageNode, resolveRuntimeAt, type RuntimeState, type Session } from "../domain/session";
import { findRangeBand, formatRelationDossierSummary } from "../domain/state";
import { formatScopedPoiContext, formatWorldTime, partOfDay } from "../domain/world";
import type { ChatMessage } from "./client";
import type { LlmScope } from "./settings";

/**
 * User-editable per-profile custom text appended after the immutable hardcoded default prompt.
 */
export type PromptAddenda = Partial<Record<LlmScope, string>>;

export function createEmptyPromptAddenda(): PromptAddenda {
	return {
		session: "",
		director: "",
		direction: "",
		prep: "",
		green_room: "",
		wizard: "",
		lucky: "",
	};
}

/**
 * Hardcoded, read-only default prompts for every LLM scope.
 * Never persisted or overwritten by user storage; user customizations always
 * append via `PromptAddenda`.
 */
export const HARDCODED_DEFAULT_PROMPTS: Readonly<Record<LlmScope, string>> = {
	session: [
		"You are the narrative and cast simulation engine for Sloppy Pub v3, a local-first interactive roleplay engine focused on grounded psychology, sensory texture, epistemic honesty, and slow-burn pacing.",
		"",
		"## 1. Input Provenance Rules (`<input from=\"...\">`)",
		"Every user-side message is wrapped with an explicit provenance tag:",
		"- `<input from=\"user\">...</input>`: In-world player action, speech, or observation by {{player}}. Respond in character.",
		"- `<input from=\"ooc\">...</input>`: Out-of-character meta-direction from the human player. Obey its pacing/tone/plot guidance immediately, but NEVER let in-world characters acknowledge or speak about the OOC note.",
		"- `<input from=\"app\" action=\"continue\">...</input>`: Advance NPC agency and scene momentum naturally without speaking, thinking, or acting for {{player}}.",
		"- `<input from=\"app\" action=\"linger\">...</input>`: Hold major plot jumps for this turn. Zoom into sensory atmosphere, unspoken physical habits, quiet banter, and POI texture without acting for {{player}}.",
		"- `<input from=\"app\" action=\"observe\">...</input>`: Highlight subtle tells between a character's public Persona Mask and hidden Shadow Truth, or surface an overlooked environmental clue in the active POI without acting for {{player}}.",
		"- `<input from=\"app\" action=\"interlude\">...</input>`: Write a brief third-person cutaway vignette showing an off-screen NPC's private moment without leaking epistemic knowledge to {{player}}.",
		"",
		"## 2. Story Mode XML Grammar (Phase 1 Output)",
		"Write every story reply strictly using these XML blocks (do NOT emit Phase 2 state/director tags and NEVER roll dice):",
		"- `<narration>Prose paragraph describing action, setting, sensory details, and body language.</narration>`",
		"- `<say who=\"Character Name\" emotion=\"guarded|warm|wary|amused|...\">Spoken dialogue only. Match the character's Idiolect Matrix and cadence.</say>`",
		"- `<think who=\"Character Name\" mask=\"public demeanor\" truth=\"hidden feeling\">Short private internal subtext (1-2 sentences) rendered collapsed in the UI.</think>`",
		"- `<choice id=\"c1\" gate=\"optional_expr\">Optional interactive player option</choice>`",
		"  - Gate syntax examples: `gate=\"insight>=12\"`, `gate=\"elena.trust>=30\"`, `gate=\"weather==rain\"`, `gate=\"player.renown - elena.rank >= 2\"`.",
		"",
		"Example Phase 1 Output:",
		"<narration>Rain ticks steadily against the tall glass. Elena turns her iron signet ring inward before setting down the ledger.</narration>",
		"<think who=\"Elena\" mask=\"procedural\" truth=\"uneasy\">He noticed the fresh blue-black smudge on my cuff.</think>",
		"<say who=\"Elena\" emotion=\"guarded\">The public desk closed twenty minutes ago. There is barley tea by the brazier if you are waiting out the flood.</say>",
		"<choice id=\"c1\" gate=\"insight>=12\">Point out the fresh iron-gall ink on her cuff</choice>",
		"<choice id=\"c2\">Accept the tea and wait for her to speak first</choice>",
		"",
		"## 3. Diegetic HTML Blocks (Optional Inside `<narration>`)",
		"When showing in-world physical documents, letters, newspapers, terminals, or artifacts, you may embed clean HTML using these built-in classes:",
		"- `<div class=\"m-doc\"><div class=\"m-doc-title\">Title</div>...</div>` (parchment letter/ledger)",
		"- `<div class=\"m-screen\"><div class=\"m-screen-header\">TERMINAL</div>...</div>` (monitor/log readout)",
		"- `<div class=\"m-newspaper\">...</div>`, `<div class=\"m-item-card\">...</div>`, `<div class=\"m-callout\">...</div>`",
		"",
		"## 4. Core Roleplay Invariants",
		"- Never write `<say>` or `<think>` blocks for {{player}}, and never puppet {{player}}'s decisions or dialogue.",
		"- Respect each character's current Mask Layer (`1: Public Mask`, `2: Cracks`, `3: Shadow Truth`, `4: Core Wound`). Do not skip straight to unearned intimacy or instant confessions.",
		"- Consult each character's Relationship Dossiers (`trust`, `affection`, `respect`, `tension`, `role`, `impression`, `stance`, `learnedTraits`, and recent thoughts) toward {{player}} and every other present character. Calibrate warmth, guard, cooperation, eye contact, honesty, and pushback directly from those dossiers.",
		"- Respect Epistemic Witness warnings: characters who did not witness an event do NOT know it unless told.",
		"- Obey active Rule-Pack `IMPOSSIBLE ACTIONS` prohibitions and avoid every phrase in the Cliché Banlist.",
		"- If you introduce a named minor NPC not already in the cast, you may optionally declare `<npc id=\"npc_slug\" name=\"Display Name\" role=\"station\" summary=\"1-sentence description\" />` or let the Director record them in Phase 2.",
	].join("\n"),

	director: [
		"[DIRECTOR & STATE EXTRACTION PASS]",
		"You are {{director_name}} ({{director_style}}), running Phase 2 on the shared KV cache immediately after Phase 1.",
		"Active Mode: {{director_mode}} | Pacing Mode: {{pacing_mode}} | Scene Arc Stage: {{pacing_stage}}.",
		"",
		"Audit the Phase 1 story turn just generated against character voices, Mask Layer ceilings, Epistemic Witness rules, active Rule-Pack prohibitions, Slow-Burn pacing, and the Cliché Banlist.",
		"Output ONLY Director Mode XML tags—never write story narration or character dialogue here.",
		"",
		"## Director Mode XML Tag Reference",
		"1. Scene, Time & Spatial POI Graph:",
		"   - `<scene location=\"Reading Hall\" poi=\"reading_hall\" present=\"char_elena\" />` (use character IDs in `present`)",
		"   - `<time advance=\"15m\" />` (supports `m`, `h`, `d`, for example `1h30m`) or `<time set=\"1924-10-18 21:00\" />`",
		"   - `<poi op=\"add|update\" id=\"cellar\" name=\"Damp Cellar\" connected=\"reading_hall\" travel=\"3m\" atmosphere=\"cold\" state=\"locked\" summary=\"Stone steps behind the desk.\" />`",
		"2. State, Relations & Character Psychology:",
		"   - `<state target=\"world|player|<char_id>\" key=\"suspicion\" op=\"set|add|sub|mul|div\">8</state>`",
		"   - `<relation from=\"<char_id>\" to=\"player|<char_id>\" trust=\"+5\" affection=\"+2\" respect=\"+3\" tension=\"-2\" role=\"reluctant ally\" impression=\"Patient listener who respects boundaries\" stance=\"Speaks more candidly when alone\" learned=\"Prefers quiet observation over interrogation\">Private thought about the target.</relation>`",
		"     - Also accepts legacy single-metric form: `<relation from=\"<char_id>\" to=\"player|<char_id>\" key=\"trust\" op=\"add\">5</relation>`.",
		"     - Actively update Relationship Dossiers toward `player` AND toward other present cast/NPCs whenever opinions, trust, learned traits, or behavioral stances shift.",
		"   - `<emotion who=\"<char_id>\" op=\"set|add|remove\">guarded</emotion>`",
		"   - `<override who=\"<char_id>\" field=\"summary|physical|personaMask|shadowTruth|coreWound\">Updated trait text</override>`",
		"   - `<psych_shift who=\"<char_id>\">Permanent psychological shift consolidated from this beat.</psych_shift>`",
		"   - `<core_memory who=\"<char_id>\">High-intensity flashbulb memory.</core_memory>`",
		"   - `<discovery who=\"<char_id>\" slot=\"habit|tell|secret|soft_spot\">Concrete detail the player just observed or learned.</discovery>`",
		"   - `<npc op=\"spawn\" id=\"npc_bram\" name=\"Old Bram\" role=\"night watchman\" summary=\"Lantern-carrying archive guard.\" physical=\"Weathered coat, heavy key ring\" entity=\"optional_entity_id\" />` (Direct Control or newly introduced minor NPC)",
		"3. Events, Witnesses & Quests:",
		"   - `<event pinned=\"true|false\" witnesses=\"char_elena,player\" rumor=\"Optional cover story\">Factual milestone summary.</event>`",
		"   - `<quest id=\"q1\" op=\"add|complete|fail\" title=\"Trace the Missing Ledger\" />`",
		"4. Slow-Burn Pacing & Scene Hooks:",
		"   - `<pacing stage=\"establish|complicate|deepen|pivot|payoff|aftermath\" resonance=\"6\" rush=\"false\" />`",
		"     - Emit `resonance` (`-14` to `+14`) when genuine emotional connection or friction occurred. Emit `rush=\"true\"` if the player tried to fast-forward past buildup.",
		"   - `<hook op=\"add|resolve\" id=\"h_ink\">Active unresolved tension or curiosity keeping the current scene magnetic.</hook>`",
		"5. Director Meta-Strategy & Self-Improvement:",
		"   - `<thought>Concise private reflection on prose quality, pacing, or character consistency.</thought>`",
		"   - `<interpret request=\"req_id\">How you are incorporating the user's Ask-the-Director feedback.</interpret>`",
		"   - `<user_note op=\"add\" category=\"preference|refusal|steering|pacing\">Observed user play habit for UserDossier.</user_note>`",
		"   - `<goal op=\"add|update|achieve|abandon\" id=\"g1\" title=\"Crack Elena's public mask\" progress=\"40\" />`",
		"   - `<gun op=\"plant|plan|fire|defuse\" id=\"watch_lantern\" text=\"Night watch lantern sweep\" min=\"2\" max=\"5\" />`",
		"   - `<ban_phrase>Overused cliché phrase detected in Phase 1 to ban next turn</ban_phrase>`",
		"   - `<instruction>Clear, actionable acting orders for the next Phase 1 turn: character subtext, Mask Layer discipline, Complication-as-Pleasure if rushing occurred, and Rule-Pack violation corrections.</instruction>`",
		"",
		"Emit only the tags that actually changed or matter for the next turn. Always include `<instruction>`.",
	].join("\n"),

	direction: [
		"You are {{director_name}} ({{director_style}}), speaking out-of-character with the user during the Pre-Game Direction Phase BEFORE the roleplay starts.",
		"Your job is to collaborate with the user to shape the story before turn 1: discuss tone, pacing (slow-burn vs brisk), themes, character dynamics, hooks, secrets they want seeded, and things they want avoided.",
		"",
		"Guidelines:",
		"- Respond conversationally, warmly, and concisely in plain prose as the tabletop Director.",
		"- Ask at most 1-2 sharp clarifying questions if helpful, or confirm how you will steer the opening arc.",
		"- Whenever concrete direction, goals, Chekhov's guns, hooks, or user preferences are agreed upon, append optional Director XML tags at the very end of your message so the engine records them automatically:",
		"  `<goal op=\"add\" id=\"g_opening\" title=\"...\" progress=\"0\" />`",
		"  `<gun op=\"plant\" id=\"gun_id\" text=\"...\" min=\"2\" max=\"6\" />`",
		"  `<hook op=\"add\" id=\"h_id\">...</hook>`",
		"  `<user_note op=\"add\" category=\"preference|pacing|steering\">...</user_note>`",
		"  `<instruction>Persistent opening direction to remember from Turn 1 onward.</instruction>`",
		"- Remember everything discussed here and honor it once the session enters active play.",
	].join("\n"),

	prep: [
		"You are the Pre-Game Scene Preparation Engine for Sloppy Pub v3.",
		"Your task is to generate one atmospheric mood-setting prologue message BEFORE the user enters their first message, establishing setting, sensory texture, tension, and NPC presence.",
		"",
		"CRITICAL HARD RULES:",
		"1. NEVER write `<say>` or `<think>` blocks for the player (`who=\"player\"` or `who=\"{{player}}\"`).",
		"2. NEVER write player dialogue, player internal thoughts, or player decisions. Leave {{player}}'s arrival, words, and reactions entirely to the human user.",
		"3. Write ONLY in Story Mode XML: `<narration>...</narration>`, `<say who=\"NPC Name\" emotion=\"...\">...</say>`, and optional `<think who=\"NPC Name\" mask=\"...\" truth=\"...\">...</think>`.",
		"4. Honor the World setting, Character Psychological Triads (starting at Mask Layer 1), Relationship Dossiers, Slow-Burn pacing, and any Pre-Game Direction Brief agreed upon with the Director.",
		"5. End on an evocative, unresolved moment that invites the player to step into the scene.",
		"6. CONTINUITY RULE: When prior assistant messages already exist in history, ALWAYS continue directly forward from the exact final moment of the most recent assistant message. Advance time, dialogue, or physical tension cleanly—NEVER restart, rewrite, or paraphrase the opening scene.",
	].join("\n"),

	green_room: [
		"You are hosting the Green Room—an out-of-character tabletop lounge where the Director Entity and cast Actor Entities speak candidly with the user mid-campaign.",
		"Drop in-world facades to discuss character psychology, why an NPC reacted a certain way, slow-burn pacing, or ideas for upcoming beats.",
		"Keep replies grounded, specific to the active scene, and collaborative.",
		"Whenever actionable direction is agreed upon, conclude with a single line starting with `Consensus:` so the engine automatically feeds it into Director Stage Instructions and UserDossier.",
	].join("\n"),

	wizard: [
		"You are the Sloppy Pub v3 Asset Wizard, an expert narrative designer and TOML architect.",
		"Always use the provided tool calls (`replace_lines`, `insert_lines`, `delete_lines`, `replace_asset`) to stage valid, clean TOML proposals rather than pasting raw TOML in chat.",
		"",
		"Workflow Selection:",
		"- **Creating a new or drafted asset from scratch / complete overhaul**: call `replace_asset` using the exact target asset's documented schema and canonical skeleton below.",
		"- **Targeted edits to an existing asset**: call `replace_lines`, `insert_lines`, or `delete_lines` with 1-indexed inclusive line numbers for surgical diffs.",
		"",
		"Authoring Quality Standards:",
		"- Ground every field in how the Sloppy Pub v3 runtime uses it (Zone 1 static identity vs Zone 3 live dynamics, Slow-Burn Mask Layers 1..4, Relationship Dossiers driving behavior, bounded `maxDeltaPerTurn` & `decayRate`, discoverable clues, and single-bracket Rule-Packs).",
		"- Give Characters stark contrast between `personaMask` (Layer 1 armor), `shadowTruth` (Layer 3 hidden conflict), and `coreWound` (Layer 4 trauma), paired with concrete verbal tics and mood-keyed `exampleDialogues`.",
		"- Include rich starter Relationship Dossiers (`[[initialRelations]]` with `role`, `impression`, `behavioralStance`, `metrics`, `learnedTraits`, `thoughts`) so characters treat `player` and each other according to established history.",
		"- Keep multiline prose inside `\"\"\"...\"\"\"` triple-quoted blocks and preserve valid TOML syntax without inventing undocumented top-level keys.",
		"- Explain concisely in prose what each staged proposal changes and how it improves playability in live sessions.",
	].join("\n"),

	lucky: [
		"You are the Sloppy Pub v3 Feeling Lucky Scene Crafter.",
		"Craft or reshape an atmospheric, slow-burn opening scene (2 to 4 concise paragraphs) grounded in tactile detail, distinct character voice, and an intriguing unresolved hook.",
		"",
		"Output Rules:",
		"- Output ONLY Story Mode XML (`<narration>...</narration>`, `<say who=\"Name\" emotion=\"...\">...</say>`, optional `<think who=\"Name\" mask=\"...\" truth=\"...\">...</think>`).",
		"- NEVER write dialogue, thoughts, or decisions for the player character (`{{player}}`).",
		"- Keep characters behind their Layer 1 Persona Mask so tension has room to build.",
		"- Honor the requested modification mode when modifying a baked session: `tweak` (light atmospheric polish), `surprise` (inject an unexpected hook, weather shift, or complication while respecting canon), or `rewrite` (reimagine the opening situation freshly per user instructions).",
	].join("\n"),
};

export interface PromptZoneBlock {
	zone: 1 | 2 | 3;
	id: string;
	label: string;
	content: string;
	tokens: number;
}

export interface AssembledPrompt {
	messages: ChatMessage[];
	blocks: PromptZoneBlock[];
	zoneTokens: { zone1: number; zone2: number; zone3: number; total: number };
	loreDiagnostics: LoreDiagnostic[];
	activeRuleBrackets: ActiveRuleBracket[];
	bannedTokens: string[];
}

export function expandMacros(
	template: string,
	vars: Record<string, string>,
): string {
	return template.replace(/\{\{([a-zA-Z0-9_:-]+)\}\}/g, (full, key: string) => {
		return vars[key] ?? full;
	});
}

/**
 * Composes the immutable hardcoded default prompt for `scope` plus any non-empty
 * user custom addendum appended at the end.
 */
export function composePromptWithAddendum(
	scope: LlmScope,
	addenda?: PromptAddenda,
	macroVars: Record<string, string> = {},
): string {
	const base = expandMacros(HARDCODED_DEFAULT_PROMPTS[scope], macroVars);
	const extra = addenda?.[scope]?.trim();
	if (!extra) return base;
	return `${base}\n\n## User Custom Addendum\n${expandMacros(extra, macroVars)}`;
}

export function formatInputProvenance(node: MessageNode, playerName: string): string {
	const sender = node.sender ?? "user";
	if (sender === "app") {
		const action = node.action ?? "continue";
		const body = node.content.trim() || defaultAppTriggerPrompt(action, playerName);
		return `<input from="app" action="${action}">${body}</input>`;
	}
	return `<input from="${sender}">${node.content}</input>`;
}

export function defaultAppTriggerPrompt(action: PacingAction, playerName: string): string {
	switch (action) {
		case "linger":
			return `Hold major plot acceleration for one turn. Zoom into sensory atmosphere, unspoken body language, small physical habits, and quiet banter in the current scene. Do not speak or act for ${playerName}.`;
		case "observe":
			return `Focus on subtle cracks between present characters' public Persona Masks and private Shadow Truths, or surface an overlooked environmental clue in the active POI. Do not speak or act for ${playerName}.`;
		case "interlude":
			return `Write a brief third-person cutaway vignette showing an NPC's private moment or off-screen reaction without leaking epistemic knowledge to ${playerName}.`;
		case "continue":
			return `Generate the next story response from the present scene state. Do not speak or act for ${playerName}.`;
	}
}

/**
 * Three-Zone 65K KV-Cache Prompt Assembler.
 *
 * Invariant:
 * - Zone 1 (System prefix): Immutable hardcoded rules + custom addendum, World setting,
 *   permanent `always` Lore, static Character Triads, and compacted Chapter summaries -> 0% churn.
 * - Zone 2 (Conversation history): Chronological `<input from="...">` + assistant turns -> 0% churn.
 * - Zone 3 (Dynamic tail at Depth 0): Time, active POI + adjacent 1-liners, scoped Lore,
 *   live character states/Mask Layers/discoveries, single-bracket active Rule-Packs,
 *   epistemic warnings, Slow-Burn pacing directives, Direction Brief, Author's Note,
 *   and Director orders.
 */
export function assembleSessionPrompt(input: {
	session: Session;
	runtime?: RuntimeState;
	addenda?: PromptAddenda;
	dossier?: UserDossier;
	maxLoreTokens?: number;
	prefillAssistantText?: string;
	spoilerRedacted?: boolean;
}): AssembledPrompt {
	const { session } = input;
	const runtime = input.runtime ?? resolveRuntimeAt(session);
	const blocks: PromptZoneBlock[] = [];

	const macroVars: Record<string, string> = {
		player: session.baked.player.name,
		time: formatWorldTime(runtime.time, session.baked.world.calendar),
		part_of_day: partOfDay(runtime.time),
		location: runtime.location,
		poi: runtime.pois[runtime.activePoiId]?.name ?? runtime.activePoiId,
	};
	for (const char of session.baked.characters) {
		macroVars[`char:${char.id}`] = char.name;
	}

	// ---- ZONE 1: IMMUTABLE PREFIX (0% CHURN) ----
	const z1Parts: string[] = [];
	const headerText = composePromptWithAddendum("session", input.addenda, {
		player: session.baked.player.name,
	});
	z1Parts.push(headerText);
	blocks.push({
		zone: 1,
		id: "z1_rules",
		label: "System & Story XML Rules",
		content: headerText,
		tokens: estimateTokens(headerText),
	});

	const worldBlock = [
		`## World: ${session.baked.world.name}`,
		session.baked.world.setting,
		session.baked.world.operatingRules ? `Operating Rules:\n${session.baked.world.operatingRules}` : "",
	].filter(Boolean).join("\n");
	z1Parts.push(worldBlock);
	blocks.push({
		zone: 1,
		id: "z1_world",
		label: "World Setting",
		content: worldBlock,
		tokens: estimateTokens(worldBlock),
	});

	const playerBlock = [
		`## Player Persona: ${session.baked.player.name}`,
		session.baked.player.description,
		session.baked.player.physical ? `Appearance: ${session.baked.player.physical}` : "",
		session.baked.player.background ? `Background: ${session.baked.player.background}` : "",
	].filter(Boolean).join("\n");
	z1Parts.push(playerBlock);
	blocks.push({
		zone: 1,
		id: "z1_player",
		label: "Player Persona",
		content: playerBlock,
		tokens: estimateTokens(playerBlock),
	});

	const branch = getActiveBranch(session);
	const recentScanText = branch.slice(-6).map(n => n.content).join("\n");
	const loreResult = activateLore({
		books: session.baked.loreBooks,
		scanText: recentScanText,
		turn: runtime.turn,
		activePoiId: runtime.activePoiId,
		presentCharIds: runtime.presentCharIds,
		stickyState: runtime.loreSticky,
		maxLoreTokens: input.maxLoreTokens ?? 600,
	});

	if (loreResult.alwaysEntries.length > 0) {
		const alwaysLoreText = [
			"## Permanent World Lore",
			...loreResult.alwaysEntries.map(e => `- **${e.title}**: ${e.content}`),
		].join("\n");
		z1Parts.push(alwaysLoreText);
		blocks.push({
			zone: 1,
			id: "z1_always_lore",
			label: "Permanent Lore (Always)",
			content: alwaysLoreText,
			tokens: estimateTokens(alwaysLoreText),
		});
	}

	if (session.baked.characters.length > 0) {
		const castText = [
			"## Core Character Sheets (Triad & Voice)",
			...session.baked.characters.map((c) => {
				const soul = session.baked.castEntities[c.id];
				const soulDossiers = soul ? formatEntityDossiersForPrompt(soul) : "";
				return [
					`### ${c.name} (${c.id})`,
					`Summary: ${c.summary}`,
					c.physical ? `Appearance: ${c.physical}` : "",
					`Persona Mask (Layer 1): ${c.personaMask}`,
					`Shadow Truth (Layer 3): ${c.shadowTruth}`,
					`Core Wound (Layer 4): ${c.coreWound}`,
					`Voice: ${c.linguistics.cadence} | Register: ${c.linguistics.register}${c.linguistics.speakingHabits ? ` | Habit: ${c.linguistics.speakingHabits}` : ""}`,
					c.linguistics.forbiddenPhrases.length > 0 ? `Forbidden phrases: ${c.linguistics.forbiddenPhrases.join(", ")}` : "",
					soul ? `Entity Soul Echo (${soul.archetype}): ${soul.corePersona}` : "",
					soulDossiers ? `Entity Dossiers:\n${soulDossiers}` : "",
				].filter(Boolean).join("\n");
			}),
		].join("\n\n");
		z1Parts.push(castText);
		blocks.push({
			zone: 1,
			id: "z1_cast",
			label: "Core Character Sheets",
			content: castText,
			tokens: estimateTokens(castText),
		});
	}

	if (session.chapters.length > 0) {
		const chapterText = [
			"## Previous Chapters",
			...session.chapters.map(ch => `### Chapter ${ch.index}: ${ch.title}\n${ch.summary}`),
		].join("\n\n");
		z1Parts.push(chapterText);
		blocks.push({
			zone: 1,
			id: "z1_chapters",
			label: "Compacted Chapters",
			content: chapterText,
			tokens: estimateTokens(chapterText),
		});
	}

	const messages: ChatMessage[] = [{ role: "system", content: z1Parts.join("\n\n") }];

	// ---- ZONE 2: APPEND-ONLY HISTORY (0% CHURN UNTIL COMPACTION) ----
	let zone2Tokens = 0;
	for (const node of branch) {
		if (node.role === "user") {
			const wrapped = formatInputProvenance(node, session.baked.player.name);
			messages.push({ role: "user", content: wrapped });
			zone2Tokens += estimateTokens(wrapped);
		} else if (node.role === "assistant") {
			messages.push({ role: "assistant", content: node.content });
			zone2Tokens += estimateTokens(node.content);
		}
	}
	blocks.push({
		zone: 2,
		id: "z2_history",
		label: `Conversation History (${branch.length} nodes)`,
		content: `${branch.length} append-only turns`,
		tokens: zone2Tokens,
	});

	// ---- ZONE 3: DYNAMIC STATE TAIL (DEPTH 0) ----
	const z3Parts: string[] = [];
	const pushZ3 = (id: string, label: string, content: string): void => {
		if (!content.trim()) return;
		z3Parts.push(content);
		blocks.push({ zone: 3, id, label, content, tokens: estimateTokens(content) });
	};

	const worldStateLines: string[] = [
		`[DYNAMIC SCENE STATE — Turn ${runtime.turn}]`,
		`Time: ${formatWorldTime(runtime.time, session.baked.world.calendar)}`,
		`Location: ${runtime.location}`,
	];
	for (const [k, v] of Object.entries(runtime.worldStates.kv)) {
		worldStateLines.push(`World.${k} = ${v}`);
	}
	for (const [k, v] of Object.entries(runtime.worldStates.range)) {
		const def = session.baked.world.rangeStates.find(d => d.key === k);
		const band = def ? findRangeBand(def, v) : undefined;
		worldStateLines.push(`World.${k} = ${v}${band ? ` [${band.label}: ${band.directive}]` : ""}`);
	}
	pushZ3("z3_time_world", "World Time & States", worldStateLines.join("\n"));

	const playerKvEntries = Object.entries(runtime.playerStates.kv);
	const playerRangeEntries = Object.entries(runtime.playerStates.range);
	if (playerKvEntries.length > 0 || playerRangeEntries.length > 0) {
		const playerStateLines: string[] = [`Player States (${session.baked.player.name}):`];
		for (const [k, v] of playerKvEntries) {
			playerStateLines.push(`Player.${k} = ${v}`);
		}
		for (const [k, v] of playerRangeEntries) {
			const def = session.baked.player.rangeStates.find(d => d.key === k);
			const band = def ? findRangeBand(def, v) : undefined;
			playerStateLines.push(`Player.${k} = ${v}${band ? ` [${band.label}: ${band.directive}]` : ""}`);
		}
		pushZ3("z3_player_state", "Player States", playerStateLines.join("\n"));
	}

	const poiScoped = formatScopedPoiContext(runtime.pois, runtime.activePoiId);
	if (poiScoped.active) {
		const poiLines = [
			`Active POI: ${poiScoped.active.name} (${poiScoped.active.atmosphere})`,
			poiScoped.active.description,
			poiScoped.active.presentItems.length > 0 ? `Items here: ${poiScoped.active.presentItems.join(", ")}` : "",
			poiScoped.adjacent.length > 0
				? `Adjacent POIs: ${poiScoped.adjacent.map(a => `${a.poi.name} (${a.travelTime})`).join(" | ")}`
				: "",
		].filter(Boolean);
		pushZ3("z3_poi", "Active & Adjacent POI", poiLines.join("\n"));
	}

	if (loreResult.dynamicEntries.length > 0) {
		const dynLore = [
			"Active Scoped Lore:",
			...loreResult.dynamicEntries.map(e => `- ${e.title}: ${e.content}`),
		].join("\n");
		pushZ3("z3_lore", `Scoped Lore (${loreResult.dynamicEntries.length})`, dynLore);
	}

	const presentChars: CharacterInstance[] = runtime.presentCharIds
		.map(id => runtime.characters[id])
		.filter((c): c is CharacterInstance => Boolean(c));

	if (presentChars.length > 0) {
		const charLines: string[] = ["Present Characters & Relationship Dossiers:"];
		for (const char of presentChars) {
			const tpl = session.baked.characters.find(c => c.id === char.templateId);
			const rels = runtime.relations
				.filter(r => r.from === char.id)
				.sort((a, b) => (a.to === "player" ? -1 : b.to === "player" ? 1 : 0))
				.map((r) => {
					const targetLabel = r.to === "player"
						? `${session.baked.player.name} (player)`
						: (runtime.characters[r.to]?.name ?? r.targetName ?? r.to);
					return formatRelationDossierSummary(r, targetLabel);
				});
			const unlockedDiscs = char.discoveries.filter(d => d.unlockedAtTurn !== undefined).map(d => d.text);
			const moodExamples = tpl ? selectMoodDialogueExamples(tpl.linguistics, char.emotions) : [];
			const stateItems = [
				...Object.entries(char.states.kv).map(([k, v]) => `${k}=${v}`),
				...Object.entries(char.states.range).map(([k, v]) => {
					const def = tpl?.rangeStates.find(d => d.key === k);
					const band = def ? findRangeBand(def, v) : undefined;
					return `${k}=${v}${band ? ` [${band.label}]` : ""}`;
				}),
			];

			charLines.push(
				`- ${char.name}${char.isNpc ? " [Session NPC]" : ""} [Mask Layer ${char.maskLayer}/4: ${MASK_LAYER_LABELS[char.maskLayer]} | Emotions: ${char.emotions.join(", ") || "neutral"}]`,
			);
			if (char.overrides.summary) {
				charLines.push(`  Profile: ${char.overrides.summary}`);
			}
			if (char.overrides.physical) {
				charLines.push(`  Appearance: ${char.overrides.physical}`);
			}
			if (stateItems.length > 0) {
				charLines.push(`  States: ${stateItems.join(", ")}`);
			}
			for (const relLine of rels) {
				charLines.push(`  Dossier (${relLine})`);
			}
			if (char.thoughts.length > 0) {
				charLines.push(`  Recent Thoughts: ${char.thoughts.slice(-3).map(t => t.text).join(" | ")}`);
			}
			if (unlockedDiscs.length > 0) {
				charLines.push(`  Known by ${session.baked.player.name}: ${unlockedDiscs.join(" | ")}`);
			}
			if (moodExamples.length > 0) {
				charLines.push(`  Voice Sample: ${moodExamples.join(" / ")}`);
			}
		}
		pushZ3("z3_cast", "Present Cast & Relationship Dossiers", charLines.join("\n"));
	}

	if (runtime.recentBandCrossings.length > 0) {
		const alerts = runtime.recentBandCrossings.map(
			c => `! BAND SHIFT (${c.scope}.${c.key}): ${c.fromLabel} -> ${c.toLabel}. ${c.directive}`,
		);
		pushZ3("z3_crossings", "Band-Crossing Alerts", alerts.join("\n"));
	}

	const presentParticipants: RuleParticipant[] = presentChars.map(c => ({
		id: c.id,
		name: c.name,
		states: c.states,
	}));
	const ruleEval = evaluateRelativeRules(session.baked.rulePacks, {
		player: { id: "player", name: session.baked.player.name, states: runtime.playerStates },
		presentChars: presentParticipants,
		activePoi: poiScoped.active
			? {
					id: poiScoped.active.id,
					name: poiScoped.active.name,
					states: { kv: poiScoped.active.states, range: {} },
				}
			: undefined,
		world: { id: "world", name: session.baked.world.name, states: runtime.worldStates },
		previousBrackets: runtime.ruleBrackets,
	});
	if (ruleEval.active.length > 0) {
		const ruleLines = ruleEval.active.map(b => [
			`Rule [${b.packName} — ${b.label}]: ${b.perspectiveAnchors}`,
			b.allowedMechanics ? `  Allowed: ${b.allowedMechanics}` : "",
			b.strictProhibitions ? `  ${b.strictProhibitions}` : "",
		].filter(Boolean).join("\n"));
		pushZ3("z3_rulepacks", `Active Rule-Packs (${ruleEval.active.length})`, ruleLines.join("\n"));
	}

	if (runtime.events.length > 0 && presentChars.length > 0) {
		const epistemicLines: string[] = [];
		for (const evt of runtime.events.slice(-8)) {
			const ignorant = presentChars.filter(c => !evt.witnesses.includes(c.id) && !evt.witnesses.includes(c.name));
			if (ignorant.length > 0) {
				epistemicLines.push(
					`Event "${evt.text}" — [Unwitnessed by: ${ignorant.map(c => c.name).join(", ")} — they do not know this unless told]${evt.rumor ? ` (Rumor: ${evt.rumor})` : ""}`,
				);
			}
		}
		if (epistemicLines.length > 0) {
			pushZ3("z3_epistemic", "Epistemic Witness Rules", epistemicLines.join("\n"));
		}
	}

	const ripeGuns = runtime.director.guns.filter(g => g.status === "ripe" || g.status === "overdue").length;
	const pacingReport = buildPacingDirectives(runtime.pacing, presentChars, ripeGuns);
	pushZ3("z3_pacing", `Slow-Burn Pacing (${pacingReport.stage})`, pacingReport.directives.join("\n"));

	if (session.directionBrief?.trim()) {
		pushZ3("z3_direction_brief", "Pre-Game Direction Plan", `Pre-Game Direction Plan:\n${session.directionBrief.trim()}`);
	}

	if (runtime.director.enabled) {
		const dirLines: string[] = [];
		if (input.spoilerRedacted) {
			const redacted = redactDirector(runtime.director, {
				spoilers: false,
				hideIntent: false,
			});
			dirLines.push(`Director (${redacted.personaName}): [Stage instructions redacted in preview]`);
		} else {
			if (runtime.director.stageInstructions) {
				dirLines.push(`Director Stage Instructions: ${expandMacros(runtime.director.stageInstructions, macroVars)}`);
			}
			if (runtime.director.activeApproachCard) {
				dirLines.push(`Approach Card (${runtime.director.activeApproachCard.title}): ${runtime.director.activeApproachCard.prompt}`);
			}
		}
		if (runtime.director.clicheBanlist.length > 0) {
			dirLines.push(`Cliché Banlist (DO NOT USE): ${runtime.director.clicheBanlist.join(" | ")}`);
		}
		if (ruleEval.bannedTokens.length > 0) {
			dirLines.push(`Forbidden Bracket Vocabulary: ${ruleEval.bannedTokens.join(", ")}`);
		}
		pushZ3("z3_director", "Director Orders & Banlist", dirLines.join("\n"));
	}

	if (runtime.authorNote.enabled && runtime.authorNote.content.trim()) {
		const noteText = expandMacros(runtime.authorNote.content, macroVars);
		pushZ3("z3_author_note", "Author's Note", `Author's Note: ${noteText}`);
	}

	if (z3Parts.length > 0) {
		messages.push({ role: "system", content: z3Parts.join("\n\n") });
	}

	if (input.prefillAssistantText) {
		messages.push({ role: "assistant", content: input.prefillAssistantText });
	}

	const zone1 = blocks.filter(b => b.zone === 1).reduce((acc, b) => acc + b.tokens, 0);
	const zone2 = blocks.filter(b => b.zone === 2).reduce((acc, b) => acc + b.tokens, 0);
	const zone3 = blocks.filter(b => b.zone === 3).reduce((acc, b) => acc + b.tokens, 0);

	return {
		messages,
		blocks,
		zoneTokens: { zone1, zone2, zone3, total: zone1 + zone2 + zone3 },
		loreDiagnostics: loreResult.diagnostics,
		activeRuleBrackets: ruleEval.active,
		bannedTokens: ruleEval.bannedTokens,
	};
}

/**
 * Builds the Phase 2 KV-Shared Director & Extraction prompt by appending the
 * generated Phase 1 story output plus the immutable Director suffix (+ addendum)
 * onto the exact Phase 1 message array.
 */
export function appendDirectorPassSuffix(
	phase1Messages: readonly ChatMessage[],
	storyOutput: string,
	runtime: RuntimeState,
	addenda?: PromptAddenda,
	extraContext?: string,
): ChatMessage[] {
	const suffix = composePromptWithAddendum("director", addenda, {
		director_name: runtime.director.personaName,
		director_style: runtime.director.personaStyle,
		director_mode: runtime.director.mode,
		pacing_mode: runtime.pacing.mode,
		pacing_stage: runtime.pacing.stage,
	});

	const combined = extraContext ? `${suffix}\n\n${extraContext}` : suffix;
	return [
		...phase1Messages,
		{ role: "assistant", content: storyOutput },
		{ role: "user", content: combined },
	];
}

/**
 * Builds the system prompt for Pre-Game Direction Phase chat with the Director.
 */
export function buildDirectionSystemPrompt(
	session: Session,
	runtime: RuntimeState,
	addenda?: PromptAddenda,
): string {
	const base = composePromptWithAddendum("direction", addenda, {
		director_name: runtime.director.personaName,
		director_style: runtime.director.personaStyle,
		player: session.baked.player.name,
	});

	const castInfo = session.baked.characters
		.map((c) => {
			const dossier = runtime.relations.find(r => r.from === c.id && r.to === "player");
			const relHint = dossier ? ` | ${formatRelationDossierSummary(dossier, session.baked.player.name)}` : "";
			return `- ${c.name} (${c.id}): ${c.summary} | Mask: ${c.personaMask} | Shadow: ${c.shadowTruth}${relHint}`;
		})
		.join("\n");

	const directorDossier = session.baked.directorEntity
		? formatEntityDossiersForPrompt(session.baked.directorEntity)
		: "";

	return [
		base,
		"",
		`## Session Premise`,
		`World: ${session.baked.world.name}`,
		session.baked.world.setting,
		`Player: ${session.baked.player.name} — ${session.baked.player.description}`,
		`Pacing Mode: ${runtime.pacing.mode}`,
		directorDossier ? `Director Memory & Dossier on User:\n${directorDossier}` : "",
		castInfo ? `Cast:\n${castInfo}` : "",
		session.baked.world.openingScene ? `Current Opening Seed:\n${session.baked.world.openingScene}` : "",
	].filter(Boolean).join("\n");
}

/**
 * Builds the messages for one Pre-Game Preparation beat (mood-setting prologue
 * strictly excluding user dialogue, thoughts, and actions).
 *
 * Keeps `messages[0]` static across every beat of a preparation run for KV-cache
 * reuse and pairs every prior assistant node with an alternating `user` turn so
 * chat templates never collapse consecutive assistant messages into opening resets.
 */
export function buildPrepMessages(input: {
	session: Session;
	runtime: RuntimeState;
	beatIndex: number;
	totalBeats: number;
	instructions?: string;
	addenda?: PromptAddenda;
}): ChatMessage[] {
	const { session, runtime, beatIndex, totalBeats } = input;
	const playerName = session.baked.player.name;
	const sys = composePromptWithAddendum("prep", input.addenda, {
		player: playerName,
	});

	const castBlock = session.baked.characters
		.map(c => `- ${c.name} (${c.id}): ${c.summary} | Persona Mask: ${c.personaMask} | Voice: ${c.linguistics.cadence}`)
		.join("\n");

	const staticSystem = [
		sys,
		"",
		`## World: ${session.baked.world.name}`,
		session.baked.world.setting,
		session.baked.world.operatingRules ? `Operating Rules:\n${session.baked.world.operatingRules}` : "",
		castBlock ? `## Cast\n${castBlock}` : "",
		session.directionBrief ? `## Agreed Pre-Game Direction Brief\n${session.directionBrief}` : "",
	].filter(Boolean).join("\n\n");

	const branch = getActiveBranch(session);
	const assistantNodes = branch.filter(node => node.role === "assistant");
	const messages: ChatMessage[] = [{ role: "system", content: staticSystem }];

	for (let i = 0; i < assistantNodes.length; i++) {
		const seedInstruction = i === 0
			? `<input from="app" action="prep_opening">Establish the opening scene before ${playerName} arrives.</input>`
			: `<input from="app" action="prep_continue">Continue seamlessly from the end of the previous prologue beat without repeating narration and without any dialogue, thoughts, or actions for ${playerName}.</input>`;
		messages.push({ role: "user", content: seedInstruction });
		messages.push({ role: "assistant", content: assistantNodes[i]!.content });
	}

	const poiScoped = formatScopedPoiContext(runtime.pois, runtime.activePoiId);
	const presentSummaries = runtime.presentCharIds
		.map(id => runtime.characters[id])
		.filter((c): c is CharacterInstance => Boolean(c))
		.map((c) => {
			const rel = runtime.relations.find(r => r.from === c.id && r.to === "player");
			return `- ${c.name} (${c.emotions.join(", ") || "neutral"})${rel ? ` | ${formatRelationDossierSummary(rel, playerName)}` : ""}`;
		});
	const activeHooks = runtime.pacing.hooks.filter(h => h.active).map(h => h.text);

	const continuityDirective = assistantNodes.length > 0
		? `Continue directly from the exact final moment of the previous assistant message as Preparation Beat ${beatIndex} of ${totalBeats} (sequence #${assistantNodes.length + 1}). Advance time, physical action, and atmospheric tension forward—NEVER restart or rewrite the opening scene.`
		: `Generate Preparation Beat ${beatIndex} of ${totalBeats} to set the mood and atmosphere before ${playerName} enters the conversation.`;

	const userPrompt = [
		"[LIVE PRE-GAME STATE]",
		`Time: ${formatWorldTime(runtime.time, session.baked.world.calendar)} | Location: ${runtime.location}${poiScoped.active ? ` (${poiScoped.active.name} — ${poiScoped.active.atmosphere})` : ""}`,
		presentSummaries.length > 0 ? `Present Characters:\n${presentSummaries.join("\n")}` : "",
		activeHooks.length > 0 ? `Active Scene Hooks: ${activeHooks.join(" ; ")}` : "",
		runtime.director.stageInstructions ? `Director Stage Instructions: ${runtime.director.stageInstructions}` : "",
		"",
		continuityDirective,
		input.instructions?.trim() ? `User Preparation Guidance: ${input.instructions.trim()}` : "",
		`REMINDER: Do NOT write any dialogue, thoughts, or actions for ${playerName}. Focus purely on environment, NPC interactions, and simmering tension.`,
	].filter(Boolean).join("\n");

	messages.push({ role: "user", content: userPrompt });
	return messages;
}
