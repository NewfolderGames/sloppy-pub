import { createTwoFilesPatch } from "diff";
import { parseToml } from "../core/codec";
import { createId, err, type Issue, ok, type Result } from "../core/types";
import { importRulePackToml } from "../domain/rulepack";
import type { ChatMessage, LlmClient, ToolDefinition } from "../llm/client";
import { composePromptWithAddendum, type PromptAddenda } from "../llm/prompt";
import { type LlmSettings, resolveLlmScope } from "../llm/settings";

export type WizardAssetKind = "world" | "character" | "entity" | "lore" | "rulepack";

export interface WizardProposal {
	id: string;
	target: string;
	toolName: "replace_lines" | "insert_lines" | "delete_lines" | "replace_asset";
	originalToml: string;
	proposedToml: string;
	diff: string;
	addedLines: number;
	removedLines: number;
	status: "pending" | "accepted" | "rejected";
	validationIssues: Issue[];
}

export interface WizardMessage {
	id: string;
	role: "user" | "assistant";
	content: string;
	proposals: WizardProposal[];
}

const APP_CONTEXT_SUMMARY = [
	"## How Sloppy Pub v3 Consumes Assets at Runtime",
	"Understanding what each property controls during live gameplay lets you author cohesive Worlds, Cast, Entities, Lore, and Rule-Packs:",
	"- **Zone 1 (Immutable KV-Cached Prefix)**: Holds `world.setting`, `world.operatingRules`, permanent `always = true` Lore, Character Psychological Triads (`personaMask`, `shadowTruth`, `coreWound`) + core linguistics, and bound Entity Souls + Entity Dossiers. Never mutates mid-turn, keeping local LLM inference fast.",
	"- **Zone 2 (Conversation History)**: Chronological user/OOC/app inputs (`<input from=\"...\">`) paired with Story Mode XML turns (`<narration>`, `<say>`, `<think>`, `<choice>`).",
	"- **Zone 3 (Dynamic Depth-0 Tail)**: Injects live `Time`, `World` + `Player` + `Character` KV & Range States (with active Range Band directives), ONLY the `Active POI` + 1-line adjacent POIs, dynamically matched `Lore` (`keys` + `requirePoi` + `requirePresent` + `sticky`), each character's `Mask Layer (1..4)` & unlocked `Discoveries`, full **Relationship Dossiers** toward the player and other characters (which govern demeanor and cooperation), single-bracket External `Rule-Packs` (plus `logit_bias` banned tokens), Epistemic Witness alerts, and Slow-Burn Director instructions.",
	"- **Mechanics That Enforce Quality**: `maxDeltaPerTurn` stops single-turn stat jumps; `decayRate` drifts emotions/heat back toward `restingValue`; `<choice gate=\"...\">` evaluates player/world/character/relation expressions (such as `elena.trust>=30`); and `Mask Layer 1..2` keeps characters guarded in `slow_burn` pacing.",
].join("\n");

/**
 * Per-asset TOML schema documentation injected into the Wizard system prompt so
 * every Wizard understands what each field represents, how it affects runtime
 * sessions, and how to author complete valid TOML from scratch or line diffs.
 */
export const WIZARD_ASSET_SCHEMAS: Readonly<Record<WizardAssetKind, string>> = {
	world: [
		"## Target Asset Schema: `WorldTemplate` (`kind = \"world\"`)",
		"Controls static world identity (Zone 1), opening turn content (Turn 0), spatial travel graph (`[[pois]]`), calendar progression, and global simulation variables.",
		"",
		"### Property Reference & Runtime Impact",
		"- `kind = \"world\"` (required string literal)",
		"- `id` (string): Unique slug (`world_...`). Referenced by sessions and exports.",
		"- `namespace` (string): Pack grouping folder/author tag.",
		"- `name` (string): Shown in UI headers and `[World: ...]` Zone 1 header.",
		"- `tags` (string[]): Search/classification labels.",
		"- `defaultLoreBookIds` (string[]): Array of `LoreBook` IDs auto-checked when starting a Baked Session in this World.",
		"- `setting` (multiline `\"\"\"...\"\"\"` string): Placed permanently in Zone 1. Establish geography, social norms, sensory mood, and recurring pressures.",
		"- `operatingRules` (multiline `\"\"\"...\"\"\"` string): Placed permanently in Zone 1. Enforces realism ceilings, narrative restraint, violence/romance pacing, and world laws.",
		"- `openingScene` (multiline `\"\"\"...\"\"\"` string): Rendered verbatim as Turn 0 when starting a session. Should use Story Mode XML (`<narration>`, `<say>`, optional `<think>`) and never speak for the player.",
		"- `initialPoiId` (string): Must match one `[[pois]]` `id`; sets the starting room in Zone 3 (`Active POI`).",
		"- `[calendar]`: `name`, optional `eraLabel`, and `[[calendar.months]]` (`name`, `days`). Drives Director `<time advance=\"...\" />` rollovers.",
		"- `[initialTime]`: `year`, `month` (1-indexed), `day`, `hour` (0-23), `minute` (0-59).",
		"- `[[pois]]`: Connected locations. ONLY the active POI shows full description/items/atmosphere in Zone 3; neighbors appear as 1-line exits (`Adjacent POIs`).",
		"  - Fields: `id`, `name`, `description` (multiline), `atmosphere`, `[pois.states]` (key/value room conditions read by Rule-Packs `entity_to_poi`), `presentItems` (string[]), `residentNpcs` (string[]), `[[pois.connectedPois]]` (`poiId`, `travelTime` like `\"3m\"`, optional `note`).",
		"- `[[kvStates]]`: World categorical/string flags (`key`, `label`, `initial`, optional `options`, `description`). Mutated by `<state target=\"world\" ...>` and readable in `<choice gate=\"weather==storm\">`.",
		"- `[[rangeStates]]`: World bounded numeric meters (`key`, `label`, `min`, `max`, `initial`, optional `maxDeltaPerTurn` anti-spike cap, `restingValue` + `decayRate` per in-world hour, and non-overlapping `[[rangeStates.bands]]` with `min`, `max`, `label`, multiline `directive`). Crossing a band triggers an immediate `! BAND SHIFT` alert in Zone 3.",
		"",
		"### Canonical Minimal Skeleton",
		"```toml",
		"kind = \"world\"",
		"id = \"world_example\"",
		"namespace = \"custom\"",
		"name = \"Example World\"",
		"tags = [ \"slow-burn\", \"mystery\" ]",
		"defaultLoreBookIds = []",
		"initialPoiId = \"main_hall\"",
		"setting = \"\"\"\nTactile setting overview...\n\"\"\"",
		"operatingRules = \"\"\"\nKeep reactions grounded and slow-burn.\n\"\"\"",
		"openingScene = \"\"\"\n<narration>Opening sensory scene...</narration>\n\"\"\"",
		"",
		"[calendar]",
		"name = \"Gregorian\"",
		"[[calendar.months]]",
		"name = \"October\"",
		"days = 31",
		"",
		"[initialTime]",
		"year = 1924",
		"month = 10",
		"day = 18",
		"hour = 20",
		"minute = 0",
		"",
		"[[pois]]",
		"id = \"main_hall\"",
		"name = \"Main Hall\"",
		"description = \"\"\"\nDetailed room description...\n\"\"\"",
		"atmosphere = \"quiet and expectant\"",
		"presentItems = [ \"lantern\" ]",
		"residentNpcs = []",
		"connectedPois = []",
		"  [pois.states]",
		"  lighting = \"dim\"",
		"```",
	].join("\n"),

	character: [
		"## Target Asset Schema: `CharacterTemplate` (`kind = \"character\"`)",
		"Controls how an actor looks, thinks, speaks, resists premature intimacy (`Mask Layers 1..4`), reacts to states/Rule-Packs, and treats both `player` and cast members through Relationship Dossiers.",
		"",
		"### Property Reference & Runtime Impact",
		"- `kind = \"character\"` (required string literal)",
		"- `id`, `namespace`, `name`, `tags` (string[]), optional `avatar`, optional `entityId` (binds a persistent global `EntitySoul` across worlds).",
		"- `summary`, `physical`, `skills`, `background`, `greeting` (multiline `\"\"\"...\"\"\"` strings): Core identity placed in Zone 1 (`Core Character Sheets`).",
		"- **Psychological Triad** (multiline `\"\"\"...\"\"\"` strings, placed permanently in Zone 1 and enforced by Mask Layers):",
		"  - `personaMask`: Behavior shown while `Mask Layer` is `1` (`resonance < 25`). Keeps strangers at arm's length under `Emotional Inertia`.",
		"  - `shadowTruth`: Unmasked conflict emerging around `Mask Layer 3` (`resonance 55..79`).",
		"  - `coreWound`: Deep vulnerability guarded until `Mask Layer 4` (`resonance >= 80`).",
		"- **`[linguistics]`** (Idiolect Matrix):",
		"  - `cadence`, `register`, `speakingHabits` (multiline): Placed in Zone 1 to anchor sentence rhythm.",
		"  - `verbalTics` (string[]), `forbiddenPhrases` (string[]): Phrases this character never utters.",
		"  - `[linguistics.exampleDialogues]`: Arrays keyed by mood (`default`, `tense`, `vulnerable`, `angry`, `playful`). Selected dynamically into Zone 3 (`Voice Sample`) based on runtime emotions.",
		"- `[[kvStates]]` / `[[rangeStates]]`: Character-scoped stats (for example `rank`, `composure`, `height`) read by External Rule-Packs (`char_to_player` / `char_to_char`) and `<choice gate=\"...\">`.",
		"- **`[[initialRelations]]`** (Starter Relationship Dossiers — actively shape behavior toward `player` and other cast members from Turn 0):",
		"  - `to`: Target ID (`\"player\"` or another character ID).",
		"  - `role` (string): Dynamic bond label (for example `\"guarded stranger\"`, `\"estranged sibling\"`).",
		"  - `impression` (multiline `\"\"\"...\"\"\"` string): Current mental model of the target.",
		"  - `behavioralStance` (multiline `\"\"\"...\"\"\"` string): Concrete rules for how this character treats the target right now.",
		"  - `[initialRelations.metrics]`: Signed numbers (`-100..100`), such as `trust = 15`, `affection = 10`, `respect = 25`, `tension = 30`.",
		"  - `learnedTraits` (string[]): Observed facts this character already knows about the target.",
		"  - `thoughts` (string[]): Starter internal notes about the target.",
		"- `[[discoveries]]`: Slow-Burn unlockable slots (`id`, `slot = \"habit\"|\"tell\"|\"secret\"|\"soft_spot\"`, `hint` displayed while locked as `[ ??? ]`, multiline `text` revealed in Session Inspector & Zone 3 payoff callbacks when Director emits `<discovery>`).",
		"",
		"### Canonical Minimal Skeleton",
		"```toml",
		"kind = \"character\"",
		"id = \"char_example\"",
		"namespace = \"custom\"",
		"name = \"Mara\"",
		"tags = [ \"slow-burn\" ]",
		"summary = \"\"\"\nOne-paragraph character premise.\n\"\"\"",
		"physical = \"\"\"\nDistinct visual details and posture.\n\"\"\"",
		"skills = \"\"\"\nPractical capabilities.\n\"\"\"",
		"background = \"\"\"\nFormative history.\n\"\"\"",
		"greeting = \"\"\"\nTypical opening line.\n\"\"\"",
		"personaMask = \"\"\"\nPolite, deflective public exterior.\n\"\"\"",
		"shadowTruth = \"\"\"\nHidden need beneath the armor.\n\"\"\"",
		"coreWound = \"\"\"\nCore fear driving defense mechanisms.\n\"\"\"",
		"",
		"[linguistics]",
		"cadence = \"Measured, dry, unhurried.\"",
		"register = \"Formal-everyday\"",
		"verbalTics = [ \"Listen closely.\" ]",
		"speakingHabits = \"\"\"\nPauses to adjust her cuff before answering personal questions.\n\"\"\"",
		"forbiddenPhrases = [ \"my hero\" ]",
		"  [linguistics.exampleDialogues]",
		"  default = [ \"\\\"Leave the crate by the door and state your business.\\\"\" ]",
		"  tense = [ \"\\\"Step back from the ledger.\\\"\" ]",
		"",
		"[[initialRelations]]",
		"to = \"player\"",
		"role = \"guarded acquaintance\"",
		"impression = \"\"\"\nCautious of newcomers; watching whether their actions match their words.\n\"\"\"",
		"behavioralStance = \"\"\"\nAnswers succinctly and withholds trust until proven reliable.\n\"\"\"",
		"learnedTraits = []",
		"thoughts = [ \"Keep conversations strictly practical at first.\" ]",
		"  [initialRelations.metrics]",
		"  trust = 15",
		"  affection = 10",
		"  respect = 25",
		"  tension = 25",
		"",
		"[[discoveries]]",
		"id = \"disc_tell\"",
		"slot = \"tell\"",
		"hint = \"Watch how she holds her pen when bluffing.\"",
		"text = \"\"\"\nTaps the cap twice whenever she omits a detail.\n\"\"\"",
		"```",
	].join("\n"),

	entity: [
		"## Target Asset Schema: `EntitySoul` (`kind = \"entity\"`)",
		"Defines a persistent global Actor or Director Soul across campaigns. Bound entities inject `Entity Soul Echo`, `User Dossier`, and cross-entity relationships into Zone 1, Pre-Game Direction, and the OOC Green Room.",
		"",
		"### Property Reference & Runtime Impact",
		"- `kind = \"entity\"` (required string literal)",
		"- `id` (string), `role` (`\"actor\"` or `\"director\"`), `name` (string), `archetype` (string).",
		"- `corePersona` (multiline `\"\"\"...\"\"\"` string): Enduring temperament, dramatic instincts, or acting philosophy carried between worlds.",
		"- `actingPreferences` (string[]): Tropes, pacing rhythms, and tonal patterns this Entity favors.",
		"- `userBond` (multiline `\"\"\"...\"\"\"` string): Concise legacy summary of relationship with the user (kept synced with `[userDossier]`).",
		"- **`[userDossier]`** (Structured Relationship Dossier toward the human User):",
		"  - `targetId = \"user\"`, `targetName = \"User\"`, `role` (for example `\"Trusted Collaborator\"`), `impression` (multiline `\"\"\"...\"\"\"`), `behavioralStance` (multiline `\"\"\"...\"\"\"`), `[userDossier.metrics]` (`trust`, `affection`, `respect`), `learnedTraits` (string[]), `updatedAt` (ISO string).",
		"- **`[relationships.<entity_id>]`**: Map of rich `EntityRelationshipDossier` tables toward other Entities (`targetId`, `targetName`, `role`, `impression`, `behavioralStance`, `[relationships.<id>.metrics]`, `learnedTraits`, `updatedAt`).",
		"- `[metaRelationships]`: Legacy flat `entity_id -> summary` lookup kept for compatibility.",
		"- `[[memoryLedger]]`: Past campaign records (`sessionId`, `worldName`, `rolePlayed`, multiline `summary`, `recordedAt`).",
		"- `createdAt`, `updatedAt` (ISO timestamps).",
		"",
		"### Canonical Minimal Skeleton",
		"```toml",
		"kind = \"entity\"",
		"id = \"ent_example\"",
		"role = \"director\"",
		"name = \"The Night Clerk\"",
		"archetype = \"Atmospheric Slow-Burn Dramatist\"",
		"corePersona = \"\"\"\nPatient, observational storyteller who rewards curiosity with earned revelations.\n\"\"\"",
		"actingPreferences = [ \"slow-burn tension\", \"quiet dialogue\", \"environmental clues\" ]",
		"userBond = \"\"\"\nValues collaborative pacing and subtle foreshadowing.\n\"\"\"",
		"memoryLedger = []",
		"createdAt = \"2026-01-01T00:00:00.000Z\"",
		"updatedAt = \"2026-01-01T00:00:00.000Z\"",
		"",
		"[metaRelationships]",
		"",
		"[userDossier]",
		"targetId = \"user\"",
		"targetName = \"User\"",
		"role = \"Creative Collaborator\"",
		"impression = \"\"\"\nAppreciates restrained drama and strong subtext.\n\"\"\"",
		"behavioralStance = \"\"\"\nSuggests tactile complications rather than rushing plot reveals.\n\"\"\"",
		"learnedTraits = []",
		"thoughts = []",
		"updatedAt = \"2026-01-01T00:00:00.000Z\"",
		"  [userDossier.metrics]",
		"  trust = 35",
		"  affection = 30",
		"  respect = 40",
		"```",
	].join("\n"),

	lore: [
		"## Target Asset Schema: `LoreBook` (`kind = \"lore\"`)",
		"Provides deterministic encyclopedic memory. Permanent entries stay cached in Zone 1; scoped entries enter Zone 3 only when recent text matches keywords/regex AND location/character guards pass.",
		"",
		"### Property Reference & Runtime Impact",
		"- `kind = \"lore\"` (required string literal)",
		"- `id`, `namespace`, `name`, optional multiline `description`.",
		"- `[[entries]]`: Array of lore facts:",
		"  - `id` (string), `title` (string).",
		"  - `content` (multiline `\"\"\"...\"\"\"` string): Actual canon text injected into the prompt when active.",
		"  - `keys` (string[]): Case-insensitive whole words or `/regex/flags` scanned across the last 6 messages.",
		"  - `priority` (number): Higher-priority entries pack first within `maxLoreTokens` budget (Zone 3).",
		"  - `always` (boolean): `true` pins permanently to Zone 1 (`Permanent World Lore`, zero cache churn); `false` evaluates dynamically into Zone 3.",
		"  - `sticky` (number): Extra turns the entry stays active after triggering even if keywords drop out of recent chat.",
		"  - `cooldown` (number): Turns the entry stays dormant after its `sticky` window expires.",
		"  - `requirePoi` (string[]): Optional POI ID allowlist; entry only triggers while the player is in one of those POIs.",
		"  - `requirePresent` (string[]): Optional character ID allowlist; entry only triggers when one of those characters is in the scene.",
		"",
		"### Canonical Minimal Skeleton",
		"```toml",
		"kind = \"lore\"",
		"id = \"lore_example\"",
		"namespace = \"custom\"",
		"name = \"Example Codex\"",
		"description = \"\"\"\nWorld history and location-scoped secrets.\n\"\"\"",
		"",
		"[[entries]]",
		"id = \"entry_custom\"",
		"title = \"City Curfew Law\"",
		"content = \"\"\"\nAll river ferries halt at 20:00 under siren blast; patrols demand brass pass-tokens.\n\"\"\"",
		"keys = [ \"curfew\", \"ferry\", \"/patrols?/i\" ]",
		"priority = 80",
		"always = false",
		"sticky = 2",
		"cooldown = 1",
		"```",
	].join("\n"),

	rulepack: [
		"## Target Asset Schema: `RulePack` (`kind = \"rulepack\"`)",
		"Enforces relative physical, social, or psychological constraints WITHOUT polluting the prompt: ONLY the single matching bracket per active entity pair enters Zone 3.",
		"",
		"### Property Reference & Runtime Impact",
		"- `kind = \"rulepack\"` (required string literal)",
		"- `id`, `name`, `version` (string), `enabled` (boolean), optional multiline `description`.",
		"- `target_pairs`: Pairs evaluated every turn:",
		"  - `\"char_to_player\"` (present character vs player)",
		"  - `\"char_to_char\"` (every ordered pair of distinct present characters)",
		"  - `\"entity_to_poi\"` (present character vs active POI `states`)",
		"  - `\"entity_to_world\"` (present character vs global `worldStates`)",
		"- `[formula]`: Determines numeric bracket lookup value:",
		"  - `op = \"ratio\"` (`source / target`), `\"delta\"` (`source - target`), or `\"threshold\"` (`source` directly).",
		"  - `source_key`: Numeric key read from source's `rangeStates` or numeric `kvStates`.",
		"  - `target_key`: Required for `ratio`/`delta`; numeric key read from target.",
		"- `[[brackets]]`: Non-overlapping sorted `[min, max)` intervals (inclusive upper bound on last bracket):",
		"  - `min`, `max` (numbers), `label` (string shown in Bracket-Crossing chips when a turn shifts tiers).",
		"  - `perspective_anchors` (multiline `\"\"\"...\"\"\"`, supports `{{source}}`, `{{target}}`, `{{value}}`): Anchors how the pair perceives one another.",
		"  - `allowed_mechanics` (multiline `\"\"\"...\"\"\"`): Permitted interactions and leverage in this tier.",
		"  - `strict_prohibitions` (multiline `\"\"\"...\"\"\"`): Hard `IMPOSSIBLE ACTIONS:` enforced by Phase 2 Director.",
		"  - `banned_tokens` (string[]): Vocabulary suppressed via negative `logit_bias` (-100) ONLY while this bracket is active.",
		"",
		"### Canonical Minimal Skeleton",
		"```toml",
		"kind = \"rulepack\"",
		"id = \"pack_example\"",
		"name = \"Social Leverage\"",
		"version = \"1.0.0\"",
		"enabled = true",
		"description = \"\"\"\nEnforces rank deference or authority based on rank delta.\n\"\"\"",
		"target_pairs = \"char_to_player\"",
		"",
		"[formula]",
		"op = \"delta\"",
		"source_key = \"rank\"",
		"target_key = \"renown\"",
		"",
		"[[brackets]]",
		"min = -20",
		"max = 0",
		"label = \"Outranked\"",
		"perspective_anchors = \"\"\"\n{{source}} sits below {{target}}'s standing (delta {{value}}).\n\"\"\"",
		"allowed_mechanics = \"\"\"\nIndirect persuasion, formal deference, quiet evasion.\n\"\"\"",
		"strict_prohibitions = \"\"\"\nIMPOSSIBLE ACTIONS: {{source}} cannot dismiss {{target}} by rank alone.\n\"\"\"",
		"banned_tokens = []",
		"```",
	].join("\n"),
};

export function buildWizardSystemPrompt(
	assetKind: WizardAssetKind,
	target: string,
	currentToml: string,
	addenda?: PromptAddenda,
): string {
	const numbered = currentToml
		.split("\n")
		.map((line, i) => `${i + 1}: ${line}`)
		.join("\n");

	const base = composePromptWithAddendum("wizard", addenda);
	return [
		base,
		"",
		APP_CONTEXT_SUMMARY,
		"",
		WIZARD_ASSET_SCHEMAS[assetKind],
		"",
		`## Active Target: ${target} (kind: ${assetKind})`,
		"Current TOML (1-indexed lines):",
		"```toml",
		numbered,
		"```",
	].join("\n");
}

export const WIZARD_TOOLS: ToolDefinition[] = [
	{
		type: "function",
		function: {
			name: "replace_lines",
			description: "Replace 1-indexed inclusive line range [start_line, end_line] in the target TOML asset.",
			parameters: {
				type: "object",
				properties: {
					target: { type: "string" },
					start_line: { type: "number" },
					end_line: { type: "number" },
					content: { type: "string" },
				},
				required: ["target", "start_line", "end_line", "content"],
			},
		},
	},
	{
		type: "function",
		function: {
			name: "insert_lines",
			description: "Insert lines before 1-indexed `line` in the target TOML asset.",
			parameters: {
				type: "object",
				properties: {
					target: { type: "string" },
					line: { type: "number" },
					content: { type: "string" },
				},
				required: ["target", "line", "content"],
			},
		},
	},
	{
		type: "function",
		function: {
			name: "delete_lines",
			description: "Delete 1-indexed inclusive line range [start_line, end_line] in the target TOML asset.",
			parameters: {
				type: "object",
				properties: {
					target: { type: "string" },
					start_line: { type: "number" },
					end_line: { type: "number" },
				},
				required: ["target", "start_line", "end_line"],
			},
		},
	},
	{
		type: "function",
		function: {
			name: "replace_asset",
			description: "Replace the full TOML text of the target asset.",
			parameters: {
				type: "object",
				properties: {
					target: { type: "string" },
					content: { type: "string" },
				},
				required: ["target", "content"],
			},
		},
	},
];

export function applyLineTool(
	original: string,
	toolName: WizardProposal["toolName"],
	args: Record<string, unknown>,
): string {
	const lines = original.split("\n");
	if (toolName === "replace_asset") {
		return String(args.content ?? "");
	}
	if (toolName === "replace_lines") {
		const start = Math.max(1, Number(args.start_line) || 1);
		const end = Math.max(start, Number(args.end_line) || start);
		const replacement = String(args.content ?? "").split("\n");
		lines.splice(start - 1, end - start + 1, ...replacement);
		return lines.join("\n");
	}
	if (toolName === "insert_lines") {
		const line = Math.max(1, Math.min(lines.length + 1, Number(args.line) || 1));
		const inserted = String(args.content ?? "").split("\n");
		lines.splice(line - 1, 0, ...inserted);
		return lines.join("\n");
	}
	const start = Math.max(1, Number(args.start_line) || 1);
	const end = Math.max(start, Number(args.end_line) || start);
	lines.splice(start - 1, end - start + 1);
	return lines.join("\n");
}

export function validateWizardToml(target: string, toml: string): Issue[] {
	if (target.startsWith("rulepack")) {
		const res = importRulePackToml(toml);
		return res.ok
			? []
			: res.error.kind === "invalid"
				? res.error.issues
				: [{
						path: "toml",
						message: "Invalid rulepack.",
					}];
	}
	const parsed = parseToml(toml);
	return parsed.ok
		? []
		: parsed.error.kind === "invalid"
			? parsed.error.issues
			: [{
					path: "toml",
					message: "Invalid TOML.",
				}];
}

export function buildWizardProposal(
	target: string,
	toolName: WizardProposal["toolName"],
	originalToml: string,
	args: Record<string, unknown>,
): WizardProposal {
	const proposedToml = applyLineTool(originalToml, toolName, args);
	const diff = createTwoFilesPatch(target, target, originalToml, proposedToml, "current", "proposed");
	let addedLines = 0;
	let removedLines = 0;
	for (const line of diff.split("\n")) {
		if (line.startsWith("+") && !line.startsWith("+++")) addedLines += 1;
		else if (line.startsWith("-") && !line.startsWith("---")) removedLines += 1;
	}
	const validationIssues = validateWizardToml(target, proposedToml);

	return {
		id: createId("prop"),
		target,
		toolName,
		originalToml,
		proposedToml,
		diff,
		addedLines,
		removedLines,
		status: "pending",
		validationIssues,
	};
}

export async function runWizardTurn(input: {
	assetKind: WizardAssetKind;
	target: string;
	currentToml: string;
	userPrompt: string;
	history: readonly WizardMessage[];
	client: LlmClient;
	llmSettings: LlmSettings;
	promptAddenda?: PromptAddenda;
}): Promise<Result<WizardMessage>> {
	const systemPrompt = buildWizardSystemPrompt(
		input.assetKind,
		input.target,
		input.currentToml,
		input.promptAddenda,
	);

	const messages: ChatMessage[] = [
		{ role: "system", content: systemPrompt },
		...input.history.map(m => ({ role: m.role, content: m.content })),
		{ role: "user", content: input.userPrompt },
	];

	const settings = resolveLlmScope(input.llmSettings, "wizard");
	const res = await input.client.complete({
		messages,
		settings,
		tools: WIZARD_TOOLS,
	});
	if (!res.ok) return res;

	const proposals: WizardProposal[] = [];
	let workingToml = input.currentToml;
	for (const tc of res.value.toolCalls) {
		const name = tc.function.name;
		if (
			name !== "replace_lines"
			&& name !== "insert_lines"
			&& name !== "delete_lines"
			&& name !== "replace_asset"
		) {
			continue;
		}
		try {
			const args = JSON.parse(tc.function.arguments || "{}") as Record<string, unknown>;
			const proposal = buildWizardProposal(
				String(args.target || input.target),
				name,
				workingToml,
				args,
			);
			proposals.push(proposal);
			workingToml = proposal.proposedToml;
		} catch {
			// Skip malformed JSON tool arguments safely.
		}
	}

	return ok({
		id: createId("wiz"),
		role: "assistant",
		content: res.value.content.trim() || (proposals.length > 0 ? `Staged ${proposals.length} edit proposal(s).` : "No changes proposed."),
		proposals,
	});
}

export function acceptWizardProposal(proposal: WizardProposal): Result<string> {
	const issues = validateWizardToml(proposal.target, proposal.proposedToml);
	if (issues.length > 0) {
		return err({ kind: "invalid", issues });
	}
	return ok(proposal.proposedToml);
}
