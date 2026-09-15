import { deepClone } from "./types";

/**
 * Compact RFC 6902 JSON Patch subset (`add`, `remove`, `replace`).
 * Why: Message tree nodes store small diffs against their parent runtime state,
 * while full keyframes save every 16 turns so branch switching stays fast and
 * bounded in IndexedDB without pulling in an external patch dependency.
 */
export type JsonPatchOp
	= | { op: "add"; path: string; value: unknown }
		| { op: "remove"; path: string }
		| { op: "replace"; path: string; value: unknown };

function escapeSegment(segment: string): string {
	return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}

function unescapeSegment(segment: string): string {
	return segment.replace(/~1/g, "/").replace(/~0/g, "~");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepEqual(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	if (typeof a !== typeof b || a === null || b === null) return false;
	if (Array.isArray(a) && Array.isArray(b)) {
		if (a.length !== b.length) return false;
		for (let i = 0; i < a.length; i++) {
			if (!deepEqual(a[i], b[i])) return false;
		}
		return true;
	}
	if (isPlainObject(a) && isPlainObject(b)) {
		const keysA = Object.keys(a);
		const keysB = Object.keys(b);
		if (keysA.length !== keysB.length) return false;
		for (const key of keysA) {
			if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
			if (!deepEqual(a[key], b[key])) return false;
		}
		return true;
	}
	return false;
}

function collectDiff(before: unknown, after: unknown, basePath: string, ops: JsonPatchOp[]): void {
	if (deepEqual(before, after)) return;

	if (isPlainObject(before) && isPlainObject(after)) {
		const beforeKeys = Object.keys(before);
		const afterKeys = Object.keys(after);

		for (const key of beforeKeys) {
			if (!Object.prototype.hasOwnProperty.call(after, key) || after[key] === undefined) {
				ops.push({ op: "remove", path: `${basePath}/${escapeSegment(key)}` });
			}
		}

		for (const key of afterKeys) {
			const nextVal = after[key];
			if (nextVal === undefined) continue;
			const childPath = `${basePath}/${escapeSegment(key)}`;
			if (!Object.prototype.hasOwnProperty.call(before, key) || before[key] === undefined) {
				ops.push({ op: "add", path: childPath, value: deepClone(nextVal) });
			} else {
				collectDiff(before[key], nextVal, childPath, ops);
			}
		}
		return;
	}

	// Replace arrays atomically to keep patch sequences short and deterministic.
	ops.push({ op: "replace", path: basePath || "/", value: deepClone(after) });
}

export function diffJsonPatch(before: unknown, after: unknown): JsonPatchOp[] {
	const ops: JsonPatchOp[] = [];
	collectDiff(before, after, "", ops);
	return ops;
}

export function applyJsonPatch<T>(base: T, ops: readonly JsonPatchOp[]): T {
	let root: unknown = deepClone(base);

	for (const op of ops) {
		if (op.path === "" || op.path === "/") {
			if (op.op === "add" || op.op === "replace") {
				root = deepClone(op.value);
			}
			continue;
		}

		const segments = op.path.split("/").slice(1).map(unescapeSegment);
		if (segments.length === 0) continue;

		let cursor: unknown = root;
		for (let i = 0; i < segments.length - 1; i++) {
			const seg = segments[i]!;
			if (Array.isArray(cursor)) {
				cursor = cursor[Number(seg)];
			} else if (isPlainObject(cursor)) {
				if (!(seg in cursor) || cursor[seg] === undefined) {
					cursor[seg] = {};
				}
				cursor = cursor[seg];
			} else {
				cursor = undefined;
				break;
			}
		}

		const leaf = segments[segments.length - 1]!;
		if (Array.isArray(cursor)) {
			const idx = leaf === "-" ? cursor.length : Number(leaf);
			if (op.op === "add") {
				cursor.splice(idx, 0, deepClone(op.value));
			} else if (op.op === "remove") {
				cursor.splice(idx, 1);
			} else {
				cursor[idx] = deepClone(op.value);
			}
		} else if (isPlainObject(cursor)) {
			if (op.op === "remove") {
				delete cursor[leaf];
			} else {
				cursor[leaf] = deepClone(op.value);
			}
		}
	}

	return root as T;
}
