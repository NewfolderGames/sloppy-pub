import JSZip from "jszip";
import { parse as parseTomlRaw, stringify as stringifyTomlRaw } from "smol-toml";
import { createId, err, ok, type Result } from "./types";

export type CollisionPolicy = "overwrite" | "skip" | "rename";

export interface PackManifest {
	version: number;
	namespace: string;
	name: string;
	exportedAt: string;
	files: string[];
}

export interface PackEntry {
	path: string;
	toml: string;
}

/**
 * Strips undefined keys recursively because smol-toml rejects undefined values.
 */
function stripUndefined(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.filter(item => item !== undefined).map(stripUndefined);
	}
	if (typeof value === "object" && value !== null) {
		const cleaned: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value)) {
			if (v !== undefined) {
				cleaned[k] = stripUndefined(v);
			}
		}
		return cleaned;
	}
	return value;
}

export function serializeToml(record: Record<string, unknown>): Result<string> {
	try {
		const cleaned = stripUndefined(record) as Record<string, unknown>;
		return ok(stringifyTomlRaw(cleaned));
	} catch (cause) {
		return err({
			kind: "invalid",
			issues: [{
				path: "toml",
				message: cause instanceof Error ? cause.message : String(cause),
			}],
		});
	}
}

/**
 * Fields that should always render as multiline TOML strings (`"""..."""`) so
 * human authors and the AI Asset Wizard can edit prose cleanly with line diffs.
 */
export const MULTILINE_TOML_KEYS = new Set([
	"setting",
	"operatingRules",
	"openingScene",
	"description",
	"content",
	"summary",
	"physical",
	"skills",
	"background",
	"greeting",
	"personaMask",
	"shadowTruth",
	"coreWound",
	"speakingHabits",
	"corePersona",
	"userBond",
	"impression",
	"behavioralStance",
	"perspectiveAnchors",
	"perspective_anchors",
	"allowedMechanics",
	"allowed_mechanics",
	"strictProhibitions",
	"strict_prohibitions",
	"directive",
	"text",
]);

function escapeTomlMultiline(value: string): string {
	let escaped = value
		.replace(/\\/g, "\\\\")
		.replace(/\r/g, "")
		.replace(/"""/g, "\"\"\\\"");
	if (escaped.endsWith("\"")) {
		escaped = `${escaped.slice(0, -1)}\\"`;
	}
	return escaped;
}

/**
 * Formats a TOML document with `"""..."""` multiline blocks for long prose fields
 * and newline-containing strings, then verifies round-trip parse safety.
 */
export function serializePrettyToml(
	record: Record<string, unknown>,
	extraMultilineKeys: readonly string[] = [],
): Result<string> {
	const baseRes = serializeToml(record);
	if (!baseRes.ok) return baseRes;

	const keySet = new Set([...MULTILINE_TOML_KEYS, ...extraMultilineKeys]);
	const lines = baseRes.value.split("\n");
	const out: string[] = [];
	const lineRe = /^(\s*)([a-zA-Z0-9_-]+)\s*=\s*("(?:\\.|[^"\\])*")\s*$/;

	for (const line of lines) {
		const match = line.match(lineRe);
		if (!match) {
			out.push(line);
			continue;
		}
		const indent = match[1]!;
		const key = match[2]!;
		const rawLiteral = match[3]!;
		const decodedRes = parseToml(`v = ${rawLiteral}`);
		if (!decodedRes.ok || typeof decodedRes.value.v !== "string") {
			out.push(line);
			continue;
		}

		const value = decodedRes.value.v;
		const shouldMultiline = value.length > 0 && (
			keySet.has(key)
			|| value.includes("\n")
			|| value.length > 90
		);
		if (!shouldMultiline) {
			out.push(line);
			continue;
		}

		const escaped = escapeTomlMultiline(value);
		if (value.endsWith("\n")) {
			out.push(`${indent}${key} = """\n${escaped}"""`);
		} else {
			out.push(`${indent}${key} = """\n${escaped}\\\n"""`);
		}
	}

	const formatted = out.join("\n");
	const verify = parseToml(formatted);
	if (!verify.ok) {
		return baseRes;
	}
	return ok(formatted);
}

export function parseToml(source: string): Result<Record<string, unknown>> {
	try {
		const parsed = parseTomlRaw(source);
		return ok(parsed as Record<string, unknown>);
	} catch (cause) {
		return err({
			kind: "invalid",
			issues: [{
				path: "toml",
				message: cause instanceof Error ? cause.message : String(cause),
			}],
		});
	}
}

export async function exportZipPack(
	manifest: PackManifest,
	entries: readonly PackEntry[],
): Promise<Result<Uint8Array>> {
	const manifestToml = serializeToml(manifest as unknown as Record<string, unknown>);
	if (!manifestToml.ok) return manifestToml;

	try {
		const zip = new JSZip();
		zip.file("manifest.toml", manifestToml.value);
		for (const entry of entries) {
			zip.file(entry.path, entry.toml);
		}
		const bytes = await zip.generateAsync({ type: "uint8array" });
		return ok(bytes);
	} catch (cause) {
		return err({
			kind: "invalid",
			issues: [{
				path: "zip",
				message: cause instanceof Error ? cause.message : String(cause),
			}],
		});
	}
}

export async function importZipPack(
	bytes: Uint8Array | ArrayBuffer,
): Promise<Result<{ manifest: PackManifest; entries: PackEntry[] }>> {
	try {
		const zip = await JSZip.loadAsync(bytes);
		const manifestFile = zip.file("manifest.toml");
		if (!manifestFile) {
			return err({
				kind: "invalid",
				issues: [{ path: "manifest.toml", message: "Archive is missing manifest.toml." }],
			});
		}

		const parsedManifest = parseToml(await manifestFile.async("string"));
		if (!parsedManifest.ok) return parsedManifest;

		const raw = parsedManifest.value;
		const manifest: PackManifest = {
			version: typeof raw.version === "number" ? raw.version : 3,
			namespace: typeof raw.namespace === "string" ? raw.namespace : "default",
			name: typeof raw.name === "string" ? raw.name : "Imported Pack",
			exportedAt: typeof raw.exportedAt === "string" ? raw.exportedAt : new Date().toISOString(),
			files: Array.isArray(raw.files) ? raw.files.filter((f): f is string => typeof f === "string") : [],
		};

		const entries: PackEntry[] = [];
		for (const [path, file] of Object.entries(zip.files)) {
			if (file.dir || path === "manifest.toml" || !path.endsWith(".toml")) continue;
			entries.push({ path, toml: await file.async("string") });
		}

		return ok({ manifest, entries });
	} catch (cause) {
		return err({
			kind: "invalid",
			issues: [{
				path: "zip",
				message: cause instanceof Error ? cause.message : String(cause),
			}],
		});
	}
}

export interface CollisionInput {
	id: string;
	name: string;
	namespace?: string;
}

export interface CollisionResolution {
	action: "write" | "skip";
	id: string;
	name: string;
	remappedFrom?: string;
}

/**
 * Resolves ID or `namespace + name` collisions during asset pack import.
 */
export function resolveCollision(
	incoming: CollisionInput,
	existing: readonly CollisionInput[],
	policy: CollisionPolicy,
	prefix = "asset",
): CollisionResolution {
	const conflict = existing.find(
		item => item.id === incoming.id
			|| (
				(item.namespace ?? "default") === (incoming.namespace ?? "default")
				&& item.name.toLowerCase() === incoming.name.toLowerCase()
			),
	);

	if (!conflict) {
		return { action: "write", id: incoming.id, name: incoming.name };
	}

	if (policy === "skip") {
		return { action: "skip", id: incoming.id, name: incoming.name };
	}

	if (policy === "overwrite") {
		return { action: "write", id: conflict.id, name: incoming.name };
	}

	const nextId = createId(prefix);
	return {
		action: "write",
		id: nextId,
		name: `${incoming.name} (Imported)`,
		remappedFrom: incoming.id,
	};
}
