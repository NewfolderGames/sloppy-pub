export interface Issue {
	path: string;
	message: string;
	severity?: "error" | "warning";
}

export type DomainError
	= | { kind: "not_found"; entity: string; id: string }
		| { kind: "invalid"; issues: Issue[] }
		| { kind: "quota"; key: string }
		| { kind: "llm"; message: string; status?: number }
		| { kind: "aborted" }
		| { kind: "storage"; message: string };

export type Result<T, E = DomainError>
	= | { ok: true; value: T }
		| { ok: false; error: E };

export function ok<T>(value: T): Result<T, never> {
	return { ok: true, value };
}

export function err<E = DomainError>(error: E): Result<never, E> {
	return { ok: false, error };
}

export function formatDomainError(error: DomainError): string {
	switch (error.kind) {
		case "not_found":
			return `${error.entity} "${error.id}" was not found.`;
		case "invalid":
			return error.issues
				.map(issue => (issue.path ? `${issue.path}: ${issue.message}` : issue.message))
				.join("; ");
		case "quota":
			return `Storage quota exceeded while writing "${error.key}".`;
		case "llm":
			return error.status ? `LLM error (${error.status}): ${error.message}` : `LLM error: ${error.message}`;
		case "aborted":
			return "Operation was aborted.";
		case "storage":
			return `Storage error: ${error.message}`;
	}
}

export interface Clock {
	now(): number;

	iso(): string;
}

export const systemClock: Clock = {
	now: () => Date.now(),
	iso: () => new Date().toISOString(),
};

let idCounter = 0;

/** Generates compact, collision-resistant IDs with an optional domain prefix. */
export function createId(prefix = "id"): string {
	idCounter = (idCounter + 1) % 1_000_000;
	if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
		const raw = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
		return `${prefix}_${raw}`;
	}
	const stamp = Date.now().toString(36);
	const seq = idCounter.toString(36).padStart(4, "0");
	return `${prefix}_${stamp}_${seq}`;
}

export function deepClone<T>(value: T): T {
	if (typeof structuredClone === "function") {
		return structuredClone(value);
	}
	return JSON.parse(JSON.stringify(value)) as T;
}

export function slugify(input: string): string {
	return input
		.toLowerCase()
		.trim()
		.replace(/[^a-z0-9]+/g, "_")
		.replace(/^_+|_+$/g, "") || "item";
}
