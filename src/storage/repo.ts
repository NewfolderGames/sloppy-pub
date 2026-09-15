import { err, ok, type Result } from "../core/types";
import type { KvStore } from "./kv";

export const STORAGE_ROOT = "sp:v3:";

export const KEY_PREFIX = {
	world: `${STORAGE_ROOT}asset:world:`,
	character: `${STORAGE_ROOT}asset:character:`,
	lore: `${STORAGE_ROOT}asset:lore:`,
	preset: `${STORAGE_ROOT}asset:preset:`,
	rulepack: `${STORAGE_ROOT}rulepack:`,
	entity: `${STORAGE_ROOT}entity:`,
	dossier: `${STORAGE_ROOT}dossier:`,
	session: `${STORAGE_ROOT}session:`,
	settings: `${STORAGE_ROOT}settings:`,
	profile: `${STORAGE_ROOT}profile:`,
	lucky: `${STORAGE_ROOT}lucky:history:`,
} as const;

export interface Repo<T extends { id: string }> {
	get(id: string): Promise<Result<T>>;

	save(item: T): Promise<Result<void>>;

	delete(id: string): Promise<Result<void>>;

	list(): Promise<Result<T[]>>;

	subscribe(listener: () => void): () => void;
}

export function createRepo<T extends { id: string }>(
	kv: KvStore,
	prefix: string,
	entityName: string,
): Repo<T> {
	const listeners = new Set<() => void>();

	function notify(): void {
		for (const listener of listeners) {
			listener();
		}
	}

	return {
		async get(id: string): Promise<Result<T>> {
			const res = await kv.get(`${prefix}${id}`);
			if (!res.ok) return res;
			if (res.value === null) {
				return err({ kind: "not_found", entity: entityName, id });
			}
			try {
				return ok(JSON.parse(res.value) as T);
			} catch (cause) {
				return err({
					kind: "storage",
					message: `Corrupt JSON for ${entityName} "${id}": ${cause instanceof Error ? cause.message : String(cause)}`,
				});
			}
		},

		async save(item: T): Promise<Result<void>> {
			const res = await kv.set(`${prefix}${item.id}`, JSON.stringify(item));
			if (res.ok) notify();
			return res;
		},

		async delete(id: string): Promise<Result<void>> {
			const res = await kv.delete(`${prefix}${id}`);
			if (res.ok) notify();
			return res;
		},

		async list(): Promise<Result<T[]>> {
			const keysRes = await kv.listKeys(prefix);
			if (!keysRes.ok) return keysRes;

			const items: T[] = [];
			for (const key of keysRes.value) {
				const rawRes = await kv.get(key);
				if (!rawRes.ok) return rawRes;
				if (rawRes.value === null) continue;
				try {
					items.push(JSON.parse(rawRes.value) as T);
				} catch {
					// Skip corrupt records during list scan so one bad entry does not brick the library.
				}
			}
			return ok(items);
		},

		subscribe(listener: () => void): () => void {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
	};
}

export interface SingletonStore<T> {
	load(): Promise<Result<T>>;

	save(value: T): Promise<Result<void>>;

	subscribe(listener: () => void): () => void;
}

export function createSingletonStore<T>(
	kv: KvStore,
	key: string,
	fallback: () => T,
): SingletonStore<T> {
	const listeners = new Set<() => void>();

	function notify(): void {
		for (const listener of listeners) {
			listener();
		}
	}

	return {
		async load(): Promise<Result<T>> {
			const res = await kv.get(key);
			if (!res.ok) return res;
			if (res.value === null) return ok(fallback());
			try {
				return ok(JSON.parse(res.value) as T);
			} catch {
				return ok(fallback());
			}
		},

		async save(value: T): Promise<Result<void>> {
			const res = await kv.set(key, JSON.stringify(value));
			if (res.ok) notify();
			return res;
		},

		subscribe(listener: () => void): () => void {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
	};
}
