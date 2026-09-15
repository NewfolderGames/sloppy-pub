import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";

const SRC_ROOT = import.meta.dirname;

/**
 * Strict 6-layer acyclic dependency order.
 * Files in any folder may only import from earlier folders or their own folder.
 */
export const LAYER_ORDER = [
	"core",
	"storage",
	"domain",
	"llm",
	"engine",
	"ui",
] as const;

interface SourceFile {
	path: string;
	source: string;
}

const SPECIFIER_PATTERNS = [
	/\b(?:import|export)\s+(?:type\s+)?(?:[^"'`;]*?\s+from\s+)?["']([^"']+)["']/g,
	/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
];

function findSpecifiers(source: string): string[] {
	const found = new Set<string>();
	for (const pattern of SPECIFIER_PATTERNS) {
		for (const match of source.matchAll(pattern)) {
			const spec = match[1];
			if (spec) found.add(spec);
		}
	}
	return [...found];
}

function resolveTargetLayer(filePath: string, specifier: string): string | null {
	let targetAbs: string;
	if (specifier.startsWith("@/")) {
		targetAbs = resolve(SRC_ROOT, specifier.slice(2));
	} else if (specifier.startsWith(".")) {
		targetAbs = resolve(SRC_ROOT, dirname(filePath), specifier);
	} else {
		return null;
	}

	const rel = relative(SRC_ROOT, targetAbs).split(sep).join("/");
	if (rel.startsWith("..")) return "__outside__";
	const parts = rel.split("/");
	if (parts.length <= 1) return null;
	return parts[0] ?? null;
}

export function checkLayerBoundaries(files: SourceFile[]): string[] {
	const violations: string[] = [];

	for (const file of files) {
		const segments = file.path.split("/");
		const folder = segments.length > 1 ? segments[0]! : null;
		if (folder === null) continue;

		const layerIndex = (LAYER_ORDER as readonly string[]).indexOf(folder);
		if (layerIndex === -1) {
			violations.push(`${file.path}: unknown top-level folder "${folder}"`);
			continue;
		}

		for (const specifier of findSpecifiers(file.source)) {
			if (specifier.endsWith(".css")) continue;
			const target = resolveTargetLayer(file.path, specifier);
			if (target === null) continue;
			if (target === "__outside__") {
				violations.push(`${file.path}: import "${specifier}" escapes src/`);
				continue;
			}
			if (target === folder) continue;

			const targetIndex = (LAYER_ORDER as readonly string[]).indexOf(target);
			if (targetIndex === -1) {
				violations.push(`${file.path}: import "${specifier}" targets unknown layer "${target}"`);
				continue;
			}
			if (targetIndex > layerIndex) {
				violations.push(
					`${file.path}: "${folder}" must not import from later layer "${target}" ("${specifier}")`,
				);
			}
		}
	}

	return violations;
}

function collectSources(directory: string): SourceFile[] {
	const files: SourceFile[] = [];
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		const full = join(directory, entry.name);
		if (entry.isDirectory()) {
			files.push(...collectSources(full));
			continue;
		}
		if (/\.(?:ts|tsx)$/.test(entry.name)) {
			files.push({
				path: relative(SRC_ROOT, full).split(sep).join("/"),
				source: readFileSync(full, "utf8"),
			});
		}
	}
	return files;
}

describe("6-layer architecture boundaries", () => {
	it("enforces acyclic imports across core -> storage -> domain -> llm -> engine -> ui", () => {
		const files = collectSources(SRC_ROOT);
		expect(files.length).toBeGreaterThan(0);
		expect(checkLayerBoundaries(files)).toEqual([]);
	});

	it("detects backward layer violations", () => {
		const violations = checkLayerBoundaries([
			{ path: "core/a.ts", source: "import { x } from \"@/storage/kv\";" },
			{ path: "domain/b.ts", source: "import { y } from \"../engine/pipeline\";" },
			{ path: "llm/c.ts", source: "import { z } from \"../ui/store\";" },
		]);
		expect(violations).toHaveLength(3);
	});
});
