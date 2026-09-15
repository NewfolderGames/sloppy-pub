import { importZipPack, parseToml } from "../core/codec";
import { createId, err, type Issue, ok, type Result } from "../core/types";
import type { CharacterTemplate } from "./cast";
import type { LoreBook, LoreEntry } from "./lore";
import { importRulePackToml, type RelativeOp, type RulePack, type RulePackBracket, type RulePairScope } from "./rulepack";
import type { KvStateDef, RangeStateDef } from "./state";
import { GREGORIAN_CALENDAR, type PoiNode, setWorldTime, type WorldCalendar, type WorldTemplate } from "./world";

/**
 * TEMPORARY V2 LOADER
 * Converts legacy Sloppy Pub v2 `.zip` (`sloppy-pub-pack`), v2 `.toml` world/character/lore
 * documents, and flexible external v2 `.toml`/`.pack`/`.json` Rule-Pack files into v3 records.
 * Delete this module and its modal button in LibraryView once legacy packs are migrated.
 */
export interface V2ImportBundle {
	worlds: WorldTemplate[];
	characters: CharacterTemplate[];
	loreBooks: LoreBook[];
	rulePacks: RulePack[];
	warnings: string[];
}

function asString(value: unknown, fallback = ""): string {
	return typeof value === "string" ? value : fallback;
}

function asStringArray(value: unknown): string[] {
	return Array.isArray(value) ? value.map(String).filter(Boolean) : [];
}

function splitV2States(rawStates: unknown): {
	kvStates: KvStateDef[];
	rangeStates: RangeStateDef[];
} {
	const kvStates: KvStateDef[] = [];
	const rangeStates: RangeStateDef[] = [];
	if (!Array.isArray(rawStates)) return { kvStates, rangeStates };

	for (const entry of rawStates) {
		if (typeof entry !== "object" || entry === null) continue;
		const rec = entry as Record<string, unknown>;
		const key = asString(rec.key).trim();
		if (!key) continue;
		const label = asString(rec.label, key);
		const kind = asString(rec.kind);

		if (kind === "range" || typeof rec.min === "number" || typeof rec.max === "number") {
			const min = typeof rec.min === "number" ? rec.min : 0;
			const max = typeof rec.max === "number" ? rec.max : 100;
			const initial = typeof rec.initial === "number" ? rec.initial : min;
			const rawBands = Array.isArray(rec.bands) ? rec.bands : [];
			const bands = rawBands
				.filter((b): b is Record<string, unknown> => typeof b === "object" && b !== null)
				.map(b => ({
					min: typeof b.min === "number" ? b.min : min,
					max: typeof b.max === "number" ? b.max : max,
					label: asString(b.label, "Band"),
					directive: asString(b.directive ?? b.description, ""),
				}));

			rangeStates.push({
				key,
				label,
				min,
				max,
				initial,
				maxDeltaPerTurn: typeof rec.maxDeltaPerTurn === "number" ? rec.maxDeltaPerTurn : undefined,
				restingValue: typeof rec.restingValue === "number" ? rec.restingValue : undefined,
				decayRate: typeof rec.decayRate === "number" ? rec.decayRate : undefined,
				bands,
			});
		} else {
			kvStates.push({
				key,
				label,
				initial: String(rec.initial ?? ""),
				description: asString(rec.description) || undefined,
				options: Array.isArray(rec.options) ? asStringArray(rec.options) : undefined,
			});
		}
	}

	return { kvStates, rangeStates };
}

function convertV2Calendar(raw: unknown): WorldCalendar {
	if (typeof raw !== "object" || raw === null) return GREGORIAN_CALENDAR;
	const rec = raw as Record<string, unknown>;
	const rawMonths = Array.isArray(rec.months) ? rec.months : [];
	const months = rawMonths
		.filter((m): m is Record<string, unknown> => typeof m === "object" && m !== null)
		.map((m, idx) => ({
			name: asString(m.name, `Month ${idx + 1}`),
			days: typeof m.days === "number" && m.days > 0 ? m.days : 30,
		}));

	if (months.length === 0) return GREGORIAN_CALENDAR;
	return {
		name: asString(rec.name, "Custom Calendar"),
		eraLabel: asString(rec.eraLabel ?? rec.era) || undefined,
		months,
	};
}

export function convertV2World(raw: Record<string, unknown>): WorldTemplate {
	const id = asString(raw.id).trim() || createId("world");
	const { kvStates, rangeStates } = splitV2States(raw.states);
	const rawPois = Array.isArray(raw.pois) ? raw.pois : [];
	const pois: PoiNode[] = rawPois
		.filter((p): p is Record<string, unknown> => typeof p === "object" && p !== null)
		.map((p, idx) => ({
			id: asString(p.id, `poi_${idx + 1}`),
			name: asString(p.name, `Location ${idx + 1}`),
			description: asString(p.description, ""),
			atmosphere: asString(p.atmosphere, asStringArray(p.tags).join(", ") || "quiet"),
			states: {},
			connectedPois: [],
			presentItems: [],
			residentNpcs: [],
		}));

	if (pois.length === 0) {
		pois.push({
			id: "start",
			name: asString(raw.name, "Starting Scene"),
			description: asString(raw.setting, ""),
			atmosphere: "grounded",
			states: {},
			connectedPois: [],
			presentItems: [],
			residentNpcs: [],
		});
	}

	const defaultTime = { year: 2026, month: 1, day: 1, hour: 18, minute: 0 };
	const startTimeStr = asString(raw.startTime);
	const initialTime = startTimeStr ? setWorldTime(defaultTime, startTimeStr) : defaultTime;

	const settingParts = [asString(raw.setting), asString(raw.background)].filter(Boolean);
	const rulesArr = asStringArray(raw.rules);
	const operatingRules = asString(raw.operatingRules) || rulesArr.map(r => `- ${r}`).join("\n");

	return {
		kind: "world",
		id,
		namespace: asString(raw.namespace, "v2-import"),
		name: asString(raw.name, "Imported v2 World"),
		tags: asStringArray(raw.tags),
		setting: settingParts.join("\n\n"),
		operatingRules,
		openingScene: asString(raw.openingScene, ""),
		calendar: convertV2Calendar(raw.calendar),
		initialTime,
		initialPoiId: asString(raw.initialPoiId) || pois[0]!.id,
		pois,
		kvStates,
		rangeStates,
		defaultLoreBookIds: asStringArray(raw.defaultLoreBookIds),
	};
}

export function convertV2Character(raw: Record<string, unknown>): CharacterTemplate {
	const id = asString(raw.id).trim() || createId("char");
	const { kvStates, rangeStates } = splitV2States(raw.states);

	// Map v2 flat `linguistics` string + `exampleDialogues` array into v3 Idiolect Matrix.
	const rawLing = raw.linguistics;
	const rawExamples = Array.isArray(raw.exampleDialogues) ? raw.exampleDialogues : [];
	const defaultExamples: string[] = [];
	for (const ex of rawExamples) {
		if (typeof ex === "string") {
			defaultExamples.push(ex);
		} else if (typeof ex === "object" && ex !== null) {
			const rec = ex as Record<string, unknown>;
			const lines = asString(rec.lines);
			if (lines) defaultExamples.push(rec.context ? `[${asString(rec.context)}] ${lines}` : lines);
		}
	}

	const linguistics = typeof rawLing === "object" && rawLing !== null
		? {
				cadence: asString((rawLing as Record<string, unknown>).cadence, "Natural conversational cadence."),
				register: asString((rawLing as Record<string, unknown>).register, "Grounded"),
				verbalTics: asStringArray((rawLing as Record<string, unknown>).verbalTics),
				speakingHabits: asString((rawLing as Record<string, unknown>).speakingHabits, ""),
				forbiddenPhrases: asStringArray((rawLing as Record<string, unknown>).forbiddenPhrases),
				exampleDialogues: { default: defaultExamples },
			}
		: {
				cadence: asString(rawLing, "Natural conversational cadence."),
				register: "Grounded",
				verbalTics: [],
				speakingHabits: "",
				forbiddenPhrases: [],
				exampleDialogues: { default: defaultExamples },
			};

	const rawRels = Array.isArray(raw.relationships) ? raw.relationships : [];
	const initialRelations = rawRels
		.filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null)
		.map((r) => {
			const metrics: Record<string, number> = {
				trust: typeof r.trust === "number" ? r.trust : 20,
				affection: typeof r.affection === "number" ? r.affection : 15,
			};
			if (typeof r.respect === "number") metrics.respect = r.respect;
			if (typeof r.tension === "number") metrics.tension = r.tension;
			const thoughtText = asString(r.thoughts).trim();
			return {
				to: asString(r.targetId ?? r.to, "player"),
				role: asString(r.role) || undefined,
				impression: asString(r.impression) || undefined,
				behavioralStance: asString(r.behavioralStance ?? r.stance) || undefined,
				metrics,
				learnedTraits: Array.isArray(r.learnedTraits) ? asStringArray(r.learnedTraits) : undefined,
				thoughts: Array.isArray(r.thoughts) ? asStringArray(r.thoughts) : thoughtText ? [thoughtText] : undefined,
			};
		});

	const psychology = asString(raw.psychology);
	const desires = asString(raw.desires);

	return {
		kind: "character",
		id,
		namespace: asString(raw.namespace, "v2-import"),
		name: asString(raw.name, "Imported Character"),
		tags: asStringArray(raw.tags),
		summary: asString(raw.summary, ""),
		physical: asString(raw.physical, ""),
		skills: asString(raw.skills, ""),
		background: asString(raw.background, ""),
		greeting: asString(raw.greeting, ""),
		personaMask: asString(raw.personaMask) || psychology || asString(raw.summary, "Guarded public exterior."),
		shadowTruth: asString(raw.shadowTruth) || desires || psychology || "Hidden vulnerability beneath the mask.",
		coreWound: asString(raw.coreWound) || desires || "Fears losing control or being misunderstood.",
		linguistics,
		kvStates,
		rangeStates,
		initialRelations,
		discoveries: [],
	};
}

export function convertV2LoreBook(raw: Record<string, unknown>): LoreBook {
	const id = asString(raw.id).trim() || createId("lore");
	const rawEntries = Array.isArray(raw.entries) ? raw.entries : [];
	const entries: LoreEntry[] = rawEntries
		.filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null)
		.filter(e => e.enabled !== false)
		.map((e, idx) => ({
			id: asString(e.id, `entry_${idx + 1}`),
			title: asString(e.title, `Entry ${idx + 1}`),
			content: asString(e.content, ""),
			keys: asStringArray(e.keys ?? e.keywords),
			priority: typeof e.priority === "number" ? e.priority : 50,
			always: Boolean(e.always ?? e.alwaysActive),
			sticky: typeof e.sticky === "number" ? e.sticky : 0,
			cooldown: typeof e.cooldown === "number" ? e.cooldown : 0,
			requirePoi: Array.isArray(e.requirePoi) ? asStringArray(e.requirePoi) : undefined,
			requirePresent: Array.isArray(e.requirePresent) ? asStringArray(e.requirePresent) : undefined,
		}));

	return {
		kind: "lore",
		id,
		namespace: asString(raw.namespace, "v2-import"),
		name: asString(raw.name, "Imported v2 LoreBook"),
		description: asString(raw.description) || undefined,
		entries,
	};
}

/**
 * Parses flexible v2/external Rule-Pack records, supporting string formulas
 * like `"height / target.height"` or `"rank - target.rank"` as well as structured tables.
 */
export function convertV2RulePack(raw: Record<string, unknown>): Result<RulePack> {
	const id = asString(raw.id).trim() || createId("pack");
	const name = asString(raw.name ?? raw.title).trim();
	if (!name) {
		return err({
			kind: "invalid",
			issues: [{ path: "name", message: "Rule-Pack requires a name." }],
		});
	}

	const rawTarget = asString(raw.target_pairs ?? raw.targetPairs ?? raw.scope, "char_to_player");
	const validScopes: RulePairScope[] = ["char_to_player", "char_to_char", "entity_to_poi", "entity_to_world"];
	const targetPairs: RulePairScope = validScopes.includes(rawTarget as RulePairScope)
		? (rawTarget as RulePairScope)
		: "char_to_player";

	let op: RelativeOp;
	let sourceKey: string;
	let targetKey: string | undefined;

	if (typeof raw.formula === "string") {
		const expr = raw.formula.trim();
		const divMatch = expr.match(/^([a-zA-Z0-9_.]+)\s*\/\s*([a-zA-Z0-9_.]+)$/);
		const subMatch = expr.match(/^([a-zA-Z0-9_.]+)\s*-\s*([a-zA-Z0-9_.]+)$/);
		if (divMatch) {
			op = "ratio";
			sourceKey = divMatch[1]!.split(".").pop()!;
			targetKey = divMatch[2]!.split(".").pop()!;
		} else if (subMatch) {
			op = "delta";
			sourceKey = subMatch[1]!.split(".").pop()!;
			targetKey = subMatch[2]!.split(".").pop()!;
		} else {
			op = "threshold";
			sourceKey = expr.split(".").pop() || "value";
		}
	} else if (typeof raw.formula === "object" && raw.formula !== null) {
		const f = raw.formula as Record<string, unknown>;
		const rawOp = asString(f.op, "ratio");
		op = rawOp === "delta" || rawOp === "threshold" ? rawOp : "ratio";
		sourceKey = asString(f.source_key ?? f.sourceKey ?? f.source, "value");
		targetKey = asString(f.target_key ?? f.targetKey ?? f.target) || undefined;
	} else {
		sourceKey = asString(raw.source_key ?? raw.sourceKey ?? raw.stat, "value");
		targetKey = asString(raw.target_key ?? raw.targetKey) || undefined;
		op = asString(raw.op) === "delta" ? "delta" : asString(raw.op) === "threshold" ? "threshold" : "ratio";
	}

	const rawList = Array.isArray(raw.brackets)
		? raw.brackets
		: Array.isArray(raw.tiers)
			? raw.tiers
			: Array.isArray(raw.rules)
				? raw.rules
				: [];

	const brackets: RulePackBracket[] = [];
	for (let i = 0; i < rawList.length; i++) {
		const item = rawList[i];
		if (typeof item !== "object" || item === null) continue;
		const b = item as Record<string, unknown>;
		const min = typeof b.min === "number" ? b.min : Number(b.min ?? -Infinity);
		const max = typeof b.max === "number" ? b.max : Number(b.max ?? Infinity);
		if (!Number.isFinite(min) || !Number.isFinite(max)) continue;
		brackets.push({
			min,
			max,
			label: asString(b.label ?? b.name, `Tier ${i + 1}`),
			perspectiveAnchors: asString(b.perspective_anchors ?? b.perspectiveAnchors ?? b.anchors ?? b.directive, ""),
			allowedMechanics: asString(b.allowed_mechanics ?? b.allowedMechanics ?? b.mechanics, ""),
			strictProhibitions: asString(b.strict_prohibitions ?? b.strictProhibitions ?? b.prohibitions ?? b.forbidden, ""),
			bannedTokens: asStringArray(b.banned_tokens ?? b.bannedTokens ?? b.ban_tokens),
		});
	}

	if (brackets.length === 0) {
		return err({
			kind: "invalid",
			issues: [{ path: "brackets", message: "No valid numeric brackets found." }],
		});
	}
	brackets.sort((a, b) => a.min - b.min);

	return ok({
		kind: "rulepack",
		id,
		name,
		version: asString(raw.version, "2.0.0"),
		enabled: typeof raw.enabled === "boolean" ? raw.enabled : true,
		description: asString(raw.description) || undefined,
		targetPairs,
		formula: { op, sourceKey, targetKey },
		brackets,
	});
}

function classifyAndImportRecord(
	raw: Record<string, unknown>,
	bundle: V2ImportBundle,
	sourceLabel: string,
	issues: Issue[],
): void {
	const kind = asString(raw.kind).toLowerCase();
	if (kind === "world" || ("pois" in raw && "setting" in raw)) {
		bundle.worlds.push(convertV2World(raw));
		return;
	}
	if (kind === "character" || ("psychology" in raw || "personaMask" in raw || "relationships" in raw)) {
		bundle.characters.push(convertV2Character(raw));
		return;
	}
	if (kind === "lore" || (Array.isArray(raw.entries) && !("brackets" in raw))) {
		bundle.loreBooks.push(convertV2LoreBook(raw));
		return;
	}
	if (kind === "rulepack" || "brackets" in raw || "tiers" in raw || "formula" in raw) {
		const res = convertV2RulePack(raw);
		if (res.ok) {
			bundle.rulePacks.push(res.value);
		} else if (res.error.kind === "invalid") {
			issues.push(...res.error.issues.map(i => ({ ...i, path: `${sourceLabel}:${i.path}` })));
		}
		return;
	}

	// Support JSON/TOML bundles holding arrays (`rulepacks`, `worlds`, `characters`, `loreBooks`).
	if (Array.isArray(raw.rulepacks) || Array.isArray(raw.rulePacks)) {
		const list = (raw.rulepacks ?? raw.rulePacks) as Record<string, unknown>[];
		for (let i = 0; i < list.length; i++) {
			classifyAndImportRecord(list[i]!, bundle, `${sourceLabel}.rulepacks[${i}]`, issues);
		}
		return;
	}

	bundle.warnings.push(`Skipped unrecognized document: ${sourceLabel}`);
}

/**
 * Imports pasted or uploaded text (`.toml`, `.pack`, or `.json`) from v2 or v3 formats.
 */
export function importV2Text(source: string, filename = "pasted.toml"): Result<V2ImportBundle> {
	const trimmed = source.trim();
	if (!trimmed) {
		return err({ kind: "invalid", issues: [{ path: filename, message: "Input is empty." }] });
	}

	const bundle: V2ImportBundle = {
		worlds: [],
		characters: [],
		loreBooks: [],
		rulePacks: [],
		warnings: [],
	};
	const issues: Issue[] = [];

	// Fast path for native v3 rulepack TOML
	if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
		const nativePack = importRulePackToml(trimmed);
		if (nativePack.ok) {
			bundle.rulePacks.push(nativePack.value);
			return ok(bundle);
		}
	}

	let raw: unknown;
	if (filename.endsWith(".json") || trimmed.startsWith("{") || trimmed.startsWith("[")) {
		try {
			raw = JSON.parse(trimmed);
		} catch (cause) {
			return err({
				kind: "invalid",
				issues: [{
					path: filename,
					message: cause instanceof Error ? cause.message : "Invalid JSON.",
				}],
			});
		}
	} else {
		const parsed = parseToml(trimmed);
		if (!parsed.ok) return parsed;
		raw = parsed.value;
	}

	if (Array.isArray(raw)) {
		raw.forEach((item, idx) => {
			if (typeof item === "object" && item !== null) {
				classifyAndImportRecord(item as Record<string, unknown>, bundle, `${filename}[${idx}]`, issues);
			}
		});
	} else if (typeof raw === "object" && raw !== null) {
		classifyAndImportRecord(raw as Record<string, unknown>, bundle, filename, issues);
	}

	const totalImported = bundle.worlds.length + bundle.characters.length + bundle.loreBooks.length + bundle.rulePacks.length;
	if (totalImported === 0 && issues.length > 0) {
		return err({ kind: "invalid", issues });
	}
	return ok(bundle);
}

/**
 * Imports a legacy v2 `sloppy-pub-pack` `.zip` archive (`manifest.toml` + `worlds/`, `characters/`, `lore/`, `rulepacks/`).
 */
export async function importV2PackZip(bytes: Uint8Array | ArrayBuffer): Promise<Result<V2ImportBundle>> {
	const unpacked = await importZipPack(bytes);
	if (!unpacked.ok) return unpacked;

	const bundle: V2ImportBundle = {
		worlds: [],
		characters: [],
		loreBooks: [],
		rulePacks: [],
		warnings: [],
	};
	const issues: Issue[] = [];

	for (const entry of unpacked.value.entries) {
		const parsed = parseToml(entry.toml);
		if (!parsed.ok) {
			bundle.warnings.push(`Failed to parse ${entry.path}`);
			continue;
		}
		classifyAndImportRecord(parsed.value, bundle, entry.path, issues);
	}

	const totalImported = bundle.worlds.length + bundle.characters.length + bundle.loreBooks.length + bundle.rulePacks.length;
	if (totalImported === 0 && issues.length > 0) {
		return err({ kind: "invalid", issues });
	}
	return ok(bundle);
}
