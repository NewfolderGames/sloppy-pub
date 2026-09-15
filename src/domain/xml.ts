import type { Issue } from "../core/types";
import type { DiscoverySlot } from "./cast";
import type { SceneArcStage } from "./pacing";
import type { ParsedChoice } from "./session";
import type { StateMutationOp } from "./state";

export type PresentationBlock
	= | { kind: "narration"; text: string }
		| { kind: "speech"; who: string; emotion?: string; text: string }
		| { kind: "thought"; who: string; mask?: string; truth?: string; text: string }
		| { kind: "choices"; choices: ParsedChoice[] };

export interface SpawnedNpcCommand {
	id: string;
	name: string;
	entity?: string;
	summary?: string;
	physical?: string;
	role?: string;
}

export interface ParsedStoryTurn {
	blocks: PresentationBlock[];
	choices: ParsedChoice[];
	thoughts: Array<{ who: string; mask?: string; truth?: string; text: string }>;
	spawnedNpcs: SpawnedNpcCommand[];
	issues: Issue[];
}

export type DirectorCommand
	= | { kind: "scene"; location?: string; poi?: string; present?: string[] }
		| { kind: "time"; advance?: string; set?: string }
		| {
			kind: "poi";
			op: "add" | "update";
			id: string;
			name?: string;
			connected?: string;
			travelTime?: string;
			state?: string;
			summary?: string;
			atmosphere?: string;
		}
		| { kind: "state"; target: string; key: string; op: StateMutationOp; value: string }
		| {
			kind: "relation";
			from: string;
			to: string;
			key?: string;
			op?: StateMutationOp;
			value?: number;
			metricUpdates: Array<{ key: string; op: StateMutationOp; value: number }>;
			role?: string;
			impression?: string;
			behavioralStance?: string;
			learnedTraits?: string[];
			thought?: string;
		}
		| { kind: "emotion"; who: string; op: "set" | "add" | "remove"; value: string }
		| {
			kind: "override";
			who: string;
			field: "summary" | "physical" | "personaMask" | "shadowTruth" | "coreWound";
			value: string;
		}
		| { kind: "psych_shift"; who: string; text: string }
		| { kind: "core_memory"; who: string; text: string }
		| { kind: "discovery"; who: string; slot: DiscoverySlot; text: string }
		| {
			kind: "npc";
			op: "spawn";
			id: string;
			name: string;
			entity?: string;
			summary?: string;
			physical?: string;
			role?: string;
		}
		| { kind: "event"; pinned: boolean; witnesses: string[]; rumor?: string; text: string }
		| { kind: "quest"; id: string; op: "add" | "complete" | "fail"; title: string }
		| { kind: "pacing"; stage?: SceneArcStage; resonance?: number; rush?: boolean }
		| { kind: "hook"; op: "add" | "resolve"; id: string; text: string }
		| { kind: "thought"; text: string }
		| { kind: "interpret"; requestId: string; text: string }
		| {
			kind: "user_note";
			category: "preference" | "refusal" | "steering" | "pacing";
			text: string;
		}
	| {
	kind: "goal";
	op: "add" | "update" | "achieve" | "abandon";
	id: string;
	title: string;
	progress?: number;
}
	| {
	kind: "gun";
	op: "plant" | "plan" | "fire" | "defuse";
	id: string;
	text: string;
	min?: number;
	max?: number;
}
	| { kind: "ban_phrase"; text: string }
	| { kind: "instruction"; text: string };

export interface ParsedDirectorPass {
	commands: DirectorCommand[];
	issues: Issue[];
}

interface XmlToken {
	kind: "text" | "open" | "close" | "self";
	name?: string;
	attrs?: Record<string, string>;
	raw: string;
}

const ATTR_REGEX = /([a-zA-Z_][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function parseAttrs(attrText: string): Record<string, string> {
	const attrs: Record<string, string> = {};
	for (const match of attrText.matchAll(ATTR_REGEX)) {
		const key = match[1]!.toLowerCase();
		attrs[key] = match[2] ?? match[3] ?? "";
	}
	return attrs;
}

/**
 * Lenient XML tokenizer.
 * Why: Local LLMs frequently mix prose, diegetic HTML (`.m-doc`), and custom XML
 * tags with occasional typos or unclosed elements. Only recognized engine tags
 * tokenize as XML; unknown tags remain literal prose so nothing is ever dropped.
 */
function tokenizeRecognizedXml(source: string, knownTags: ReadonlySet<string>): XmlToken[] {
	const tokens: XmlToken[] = [];
	const tagRegex = /<(\/?)([a-zA-Z_][\w-]*)([^>]*?)(\/?)>/g;
	let lastIndex = 0;

	for (const match of source.matchAll(tagRegex)) {
		const index = match.index ?? 0;
		const closing = match[1] === "/";
		const tagName = match[2]!.toLowerCase();
		const attrRaw = match[3] ?? "";
		const selfClosing = match[4] === "/";

		if (!knownTags.has(tagName)) {
			continue;
		}

		if (index > lastIndex) {
			tokens.push({ kind: "text", raw: source.slice(lastIndex, index) });
		}

		if (closing) {
			tokens.push({ kind: "close", name: tagName, raw: match[0] });
		} else if (selfClosing) {
			tokens.push({ kind: "self", name: tagName, attrs: parseAttrs(attrRaw), raw: match[0] });
		} else {
			tokens.push({ kind: "open", name: tagName, attrs: parseAttrs(attrRaw), raw: match[0] });
		}

		lastIndex = index + match[0].length;
	}

	if (lastIndex < source.length) {
		tokens.push({ kind: "text", raw: source.slice(lastIndex) });
	}

	return tokens;
}

function cleanXmlPayload(raw: string): string {
	let cleaned = raw.trim();
	while (true) {
		const next = cleaned.replace(/\s*(?:<\/[a-zA-Z_][\w-]*\s*>?|\/?>)\s*$/, "").trim();
		if (next === cleaned) break;
		cleaned = next;
	}
	return cleaned;
}

function slugNpcId(name: string, index: number): string {
	const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
	return slug ? `npc_${slug}` : `npc_${index}`;
}

const STORY_TAGS = new Set(["narration", "say", "think", "choice", "npc"]);

export function parseStoryXml(source: string): ParsedStoryTurn {
	const tokens = tokenizeRecognizedXml(source, STORY_TAGS);
	const blocks: PresentationBlock[] = [];
	const choices: ParsedChoice[] = [];
	const thoughts: Array<{ who: string; mask?: string; truth?: string; text: string }> = [];
	const spawnedNpcs: SpawnedNpcCommand[] = [];
	const issues: Issue[] = [];

	let activeTag: { name: string; attrs: Record<string, string>; buf: string } | null = null;

	function recordNpc(attrs: Record<string, string>, bodyText: string): void {
		const name = (attrs.name || attrs.who || attrs.id || "").trim();
		if (!name) return;
		const id = (attrs.id || slugNpcId(name, spawnedNpcs.length + 1)).trim();
		const summary = cleanXmlPayload(attrs.summary || attrs.description || bodyText);
		spawnedNpcs.push({
			id,
			name,
			entity: attrs.entity || undefined,
			summary: summary || undefined,
			physical: attrs.physical || undefined,
			role: attrs.role || undefined,
		});
	}

	function flushActive(unclosed = false): void {
		if (!activeTag) return;
		const text = cleanXmlPayload(activeTag.buf);
		if (unclosed) {
			issues.push({
				path: activeTag.name,
				message: `Unclosed <${activeTag.name}> tag recovered leniently.`,
				severity: "warning",
			});
		}
		if (activeTag.name === "npc") {
			recordNpc(activeTag.attrs, text);
			activeTag = null;
			return;
		}
		if (text) {
			if (activeTag.name === "narration") {
				blocks.push({ kind: "narration", text });
			} else if (activeTag.name === "say") {
				blocks.push({
					kind: "speech",
					who: activeTag.attrs.who || "Character",
					emotion: activeTag.attrs.emotion || undefined,
					text,
				});
			} else if (activeTag.name === "think") {
				const entry = {
					who: activeTag.attrs.who || "Character",
					mask: activeTag.attrs.mask || undefined,
					truth: activeTag.attrs.truth || undefined,
					text,
				};
				thoughts.push(entry);
				blocks.push({ kind: "thought", ...entry });
			} else if (activeTag.name === "choice") {
				const choice: ParsedChoice = {
					id: activeTag.attrs.id || `c${choices.length + 1}`,
					text,
					gate: activeTag.attrs.gate || undefined,
				};
				choices.push(choice);
			}
		}
		activeTag = null;
	}

	for (const token of tokens) {
		if (token.kind === "text") {
			if (activeTag) {
				activeTag.buf += token.raw;
			} else {
				const trimmed = token.raw.trim();
				if (trimmed) {
					blocks.push({ kind: "narration", text: trimmed });
				}
			}
			continue;
		}

		if (token.kind === "self") {
			if (activeTag) flushActive(true);
			if (token.name === "npc") {
				recordNpc(token.attrs ?? {}, "");
			}
			continue;
		}

		if (token.kind === "open") {
			if (activeTag) flushActive(true);
			activeTag = { name: token.name!, attrs: token.attrs ?? {}, buf: "" };
			continue;
		}

		if (token.kind === "close") {
			if (activeTag && activeTag.name === token.name) {
				flushActive(false);
			} else {
				issues.push({
					path: token.name ?? "xml",
					message: `Stray closing </${token.name}> ignored.`,
					severity: "warning",
				});
			}
		}
	}

	if (activeTag) flushActive(true);
	if (choices.length > 0) {
		blocks.push({ kind: "choices", choices });
	}

	return { blocks, choices, thoughts, spawnedNpcs, issues };
}

const DIRECTOR_TAGS = new Set([
	"scene",
	"time",
	"poi",
	"state",
	"relation",
	"relationship",
	"emotion",
	"override",
	"psych_shift",
	"core_memory",
	"discovery",
	"npc",
	"event",
	"quest",
	"pacing",
	"hook",
	"thought",
	"interpret",
	"user_note",
	"goal",
	"gun",
	"ban_phrase",
	"instruction",
]);

const RELATION_METRIC_ATTRS = [
	"trust",
	"affection",
	"respect",
	"tension",
	"fear",
	"loyalty",
	"warmth",
	"suspicion",
	"familiarity",
] as const;

function parseMetricAttrValue(raw: string): { op: StateMutationOp; value: number } | null {
	const trimmed = raw.trim();
	if (!trimmed) return null;
	if (trimmed.startsWith("+")) {
		const num = Number(trimmed.slice(1));
		return Number.isFinite(num) ? { op: "add", value: num } : null;
	}
	if (trimmed.startsWith("-")) {
		const num = Number(trimmed.slice(1));
		return Number.isFinite(num) ? { op: "sub", value: num } : null;
	}
	const num = Number(trimmed);
	return Number.isFinite(num) ? { op: "set", value: num } : null;
}

function normalizeOp(raw: string | undefined): StateMutationOp {
	if (raw === "add" || raw === "sub" || raw === "mul" || raw === "div") return raw;
	return "set";
}

function toCommand(name: string, attrs: Record<string, string>, body: string): DirectorCommand | null {
	const text = cleanXmlPayload(body);
	switch (name) {
		case "scene":
			return {
				kind: "scene",
				location: attrs.location || undefined,
				poi: attrs.poi || undefined,
				present: attrs.present ? attrs.present.split(",").map(s => s.trim()).filter(Boolean) : undefined,
			};
		case "time":
			return {
				kind: "time",
				advance: attrs.advance || undefined,
				set: attrs.set || undefined,
			};
		case "poi":
			if (!attrs.id) return null;
			return {
				kind: "poi",
				op: attrs.op === "add" ? "add" : "update",
				id: attrs.id,
				name: attrs.name || undefined,
				connected: attrs.connected || undefined,
				travelTime: attrs.travel || attrs.travel_time || undefined,
				state: attrs.state || undefined,
				summary: cleanXmlPayload(attrs.summary || text) || undefined,
				atmosphere: attrs.atmosphere || undefined,
			};
		case "state":
			if (!attrs.target || !attrs.key) return null;
			return {
				kind: "state",
				target: attrs.target,
				key: attrs.key,
				op: normalizeOp(attrs.op),
				value: text || attrs.value || "",
			};
		case "relation":
		case "relationship": {
			if (!attrs.from || !attrs.to) return null;
			const metricUpdates: Array<{ key: string; op: StateMutationOp; value: number }> = [];
			let bodyConsumedAsMetric = false;

			if (attrs.key) {
				const rawNum = text || attrs.value || "";
				const val = Number(rawNum);
				if (rawNum !== "" && Number.isFinite(val)) {
					metricUpdates.push({ key: attrs.key, op: normalizeOp(attrs.op), value: val });
					if (!attrs.value && text !== "") {
						bodyConsumedAsMetric = true;
					}
				}
			}

			for (const metricKey of RELATION_METRIC_ATTRS) {
				if (metricKey === attrs.key) continue;
				const rawAttr = attrs[metricKey];
				if (!rawAttr) continue;
				const parsed = parseMetricAttrValue(rawAttr);
				if (parsed) {
					metricUpdates.push({ key: metricKey, op: parsed.op, value: parsed.value });
				}
			}

			const role = attrs.role?.trim() || undefined;
			const impression = attrs.impression?.trim() || undefined;
			const behavioralStance = (attrs.stance || attrs.behavioral_stance || attrs.behavior)?.trim() || undefined;
			const learnedRaw = attrs.learned || attrs.learned_trait || attrs.trait;
			const learnedTraits = learnedRaw
				? learnedRaw.split(/[;|]/).map(s => s.trim()).filter(Boolean)
				: undefined;
			const thought = !bodyConsumedAsMetric && text ? text : (attrs.thought?.trim() || undefined);

			if (
				metricUpdates.length === 0
				&& !role
				&& !impression
				&& !behavioralStance
				&& (!learnedTraits || learnedTraits.length === 0)
				&& !thought
			) {
				return null;
			}

			return {
				kind: "relation",
				from: attrs.from,
				to: attrs.to,
				key: attrs.key || metricUpdates[0]?.key,
				op: attrs.key ? normalizeOp(attrs.op) : metricUpdates[0]?.op,
				value: attrs.key ? metricUpdates[0]?.value : undefined,
				metricUpdates,
				role,
				impression,
				behavioralStance,
				learnedTraits,
				thought,
			};
		}
		case "emotion":
			if (!attrs.who || !text) return null;
			return {
				kind: "emotion",
				who: attrs.who,
				op: attrs.op === "add" || attrs.op === "remove" ? attrs.op : "set",
				value: text,
			};
		case "override": {
			const field = attrs.field;
			if (
				!attrs.who
				|| !text
				|| (field !== "summary" && field !== "physical" && field !== "personaMask" && field !== "shadowTruth" && field !== "coreWound")
			) {
				return null;
			}
			return { kind: "override", who: attrs.who, field, value: text };
		}
		case "psych_shift":
			if (!attrs.who || !text) return null;
			return { kind: "psych_shift", who: attrs.who, text };
		case "core_memory":
			if (!attrs.who || !text) return null;
			return { kind: "core_memory", who: attrs.who, text };
		case "discovery": {
			const slot = attrs.slot;
			const validSlot: DiscoverySlot = slot === "habit" || slot === "tell" || slot === "secret" || slot === "soft_spot"
				? slot
				: "tell";
			if (!attrs.who || !text) return null;
			return { kind: "discovery", who: attrs.who, slot: validSlot, text };
		}
		case "npc": {
			const name = (attrs.name || attrs.id || "").trim();
			if (!name) return null;
			const id = (attrs.id || slugNpcId(name, 1)).trim();
			const summary = cleanXmlPayload(attrs.summary || attrs.description || text);
			return {
				kind: "npc",
				op: "spawn",
				id,
				name,
				entity: attrs.entity || undefined,
				summary: summary || undefined,
				physical: attrs.physical || undefined,
				role: attrs.role || undefined,
			};
		}
		case "event":
			if (!text) return null;
			return {
				kind: "event",
				pinned: attrs.pinned === "true",
				witnesses: attrs.witnesses ? attrs.witnesses.split(",").map(s => s.trim()).filter(Boolean) : [],
				rumor: attrs.rumor || undefined,
				text,
			};
		case "quest":
			if (!attrs.id) return null;
			return {
				kind: "quest",
				id: attrs.id,
				op: attrs.op === "complete" || attrs.op === "fail" ? attrs.op : "add",
				title: cleanXmlPayload(attrs.title || text || attrs.id),
			};
		case "pacing": {
			const stageRaw = attrs.stage;
			const validStages: SceneArcStage[] = ["establish", "complicate", "deepen", "pivot", "payoff", "aftermath"];
			const stage = stageRaw && validStages.includes(stageRaw as SceneArcStage)
				? (stageRaw as SceneArcStage)
				: undefined;
			const resonance = attrs.resonance !== undefined ? Number(attrs.resonance) : undefined;
			return {
				kind: "pacing",
				stage,
				resonance: resonance !== undefined && Number.isFinite(resonance) ? resonance : undefined,
				rush: attrs.rush === "true" ? true : attrs.rush === "false" ? false : undefined,
			};
		}
		case "hook": {
			if (!attrs.id) return null;
			const hookText = cleanXmlPayload(text || attrs.text || attrs.title || attrs.summary || attrs.description || "");
			return {
				kind: "hook",
				op: attrs.op === "resolve" ? "resolve" : "add",
				id: attrs.id,
				text: hookText,
			};
		}
		case "thought":
			return text ? { kind: "thought", text } : null;
		case "interpret":
			return text ? { kind: "interpret", requestId: attrs.request || "", text } : null;
		case "user_note": {
			const cat = attrs.category;
			const category = cat === "refusal" || cat === "steering" || cat === "pacing" ? cat : "preference";
			return text ? { kind: "user_note", category, text } : null;
		}
		case "goal":
			if (!attrs.id) return null;
			return {
				kind: "goal",
				op: attrs.op === "update" || attrs.op === "achieve" || attrs.op === "abandon" ? attrs.op : "add",
				id: attrs.id,
				title: attrs.title || text || attrs.id,
				progress: attrs.progress !== undefined && Number.isFinite(Number(attrs.progress))
					? Number(attrs.progress)
					: undefined,
			};
		case "gun":
			if (!attrs.id) return null;
			return {
				kind: "gun",
				op: attrs.op === "plan" || attrs.op === "fire" || attrs.op === "defuse" ? attrs.op : "plant",
				id: attrs.id,
				text: attrs.text || text || attrs.id,
				min: attrs.min !== undefined && Number.isFinite(Number(attrs.min)) ? Number(attrs.min) : undefined,
				max: attrs.max !== undefined && Number.isFinite(Number(attrs.max)) ? Number(attrs.max) : undefined,
			};
		case "ban_phrase":
			return text ? { kind: "ban_phrase", text } : null;
		case "instruction":
			return text ? { kind: "instruction", text } : null;
		default:
			return null;
	}
}

export function parseDirectorXml(source: string): ParsedDirectorPass {
	const tokens = tokenizeRecognizedXml(source, DIRECTOR_TAGS);
	const commands: DirectorCommand[] = [];
	const issues: Issue[] = [];

	let active: { name: string; attrs: Record<string, string>; buf: string } | null = null;

	function flushActive(unclosed = false): void {
		if (!active) return;
		if (unclosed) {
			issues.push({
				path: active.name,
				message: `Unclosed <${active.name}> recovered.`,
				severity: "warning",
			});
		}
		const cmd = toCommand(active.name, active.attrs, active.buf);
		if (cmd) commands.push(cmd);
		active = null;
	}

	for (const token of tokens) {
		if (token.kind === "text") {
			if (active) active.buf += token.raw;
			continue;
		}
		if (token.kind === "self") {
			if (active) flushActive(true);
			const cmd = toCommand(token.name!, token.attrs ?? {}, "");
			if (cmd) commands.push(cmd);
			continue;
		}
		if (token.kind === "open") {
			if (active) flushActive(true);
			active = { name: token.name!, attrs: token.attrs ?? {}, buf: "" };
			continue;
		}
		if (token.kind === "close") {
			if (active && active.name === token.name) {
				flushActive(false);
			}
		}
	}

	if (active) flushActive(true);
	return { commands, issues };
}

/**
 * Live streaming reflow filter.
 * Strips incomplete trailing opening tags (`<say who="ele`) and hides internal
 * `<think>...</think>` blocks while streaming so the UI never flickers raw markup.
 */
export function reflowStreamingDraft(rawChunkBuffer: string): string {
	let output = rawChunkBuffer;
	// Remove complete hidden blocks during live draft display.
	output = output.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, "");
	// Hide an open unclosed <think> tail while streaming.
	output = output.replace(/<think\b[^>]*>[\s\S]*$/gi, "");
	// Remove complete <choice> and <npc> blocks from raw prose draft.
	output = output.replace(/<choice\b[^>]*>[\s\S]*?<\/choice>/gi, "");
	output = output.replace(/<choice\b[^>]*>[\s\S]*$/gi, "");
	output = output.replace(/<npc\b[^>]*>[\s\S]*?<\/npc>/gi, "");
	output = output.replace(/<npc\b[^>]*\/>/gi, "");
	output = output.replace(/<npc\b[^>]*>[\s\S]*$/gi, "");
	// Unwrap <narration> and <say> wrappers cleanly during streaming.
	output = output.replace(/<\/?narration\b[^>]*>/gi, "\n");
	output = output.replace(/<say\b[^>]*who=["']([^"']+)["'][^>]*>/gi, "\n$1: ");
	output = output.replace(/<\/?say\b[^>]*>/gi, "\n");
	// Trim any trailing incomplete tag fragment (`<...` without `>`).
	output = output.replace(/<[^>]*$/, "");
	return output.replace(/\n{3,}/g, "\n\n").trim();
}
