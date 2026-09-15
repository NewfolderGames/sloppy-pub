import { err, ok, type Result } from "../core/types";

export interface KvStore {
	get(key: string): Promise<Result<string | null>>;

	set(key: string, value: string): Promise<Result<void>>;

	delete(key: string): Promise<Result<void>>;

	listKeys(prefix: string): Promise<Result<string[]>>;

	clear(prefix?: string): Promise<Result<void>>;
}

export class MemoryKvStore implements KvStore {
	private readonly data = new Map<string, string>();

	async get(key: string): Promise<Result<string | null>> {
		return ok(this.data.get(key) ?? null);
	}

	async set(key: string, value: string): Promise<Result<void>> {
		this.data.set(key, value);
		return ok(undefined);
	}

	async delete(key: string): Promise<Result<void>> {
		this.data.delete(key);
		return ok(undefined);
	}

	async listKeys(prefix: string): Promise<Result<string[]>> {
		const keys: string[] = [];
		for (const key of this.data.keys()) {
			if (key.startsWith(prefix)) keys.push(key);
		}
		keys.sort();
		return ok(keys);
	}

	async clear(prefix?: string): Promise<Result<void>> {
		if (!prefix) {
			this.data.clear();
			return ok(undefined);
		}
		for (const key of [...this.data.keys()]) {
			if (key.startsWith(prefix)) this.data.delete(key);
		}
		return ok(undefined);
	}
}

const DEFAULT_DB_NAME = "sloppy_pub_v3";
const STORE_NAME = "kv";

function mapIdbError(key: string, cause: unknown): Result<never> {
	const name = cause instanceof DOMException ? cause.name : "";
	if (name === "QuotaExceededError") {
		return err({ kind: "quota", key });
	}
	return err({
		kind: "storage",
		message: cause instanceof Error ? cause.message : String(cause),
	});
}

/**
 * Async IndexedDB key-value store for 65K-context sessions, branching trees,
 * Rule-Packs, and Entity Souls without hitting LocalStorage's 5MB ceiling.
 */
export class IndexedDbKvStore implements KvStore {
	private readonly dbName: string;
	private dbPromise: Promise<IDBDatabase> | null = null;

	constructor(dbName = DEFAULT_DB_NAME) {
		this.dbName = dbName;
	}

	async get(key: string): Promise<Result<string | null>> {
		try {
			const db = await this.open();
			return await new Promise<Result<string | null>>((resolve) => {
				const tx = db.transaction(STORE_NAME, "readonly");
				const req = tx.objectStore(STORE_NAME).get(key);
				req.onsuccess = () => resolve(ok(typeof req.result === "string" ? req.result : null));
				req.onerror = () => resolve(mapIdbError(key, req.error));
			});
		} catch (cause) {
			return mapIdbError(key, cause);
		}
	}

	async set(key: string, value: string): Promise<Result<void>> {
		try {
			const db = await this.open();
			return await new Promise<Result<void>>((resolve) => {
				const tx = db.transaction(STORE_NAME, "readwrite");
				const req = tx.objectStore(STORE_NAME).put(value, key);
				req.onsuccess = () => resolve(ok(undefined));
				req.onerror = () => resolve(mapIdbError(key, req.error));
			});
		} catch (cause) {
			return mapIdbError(key, cause);
		}
	}

	async delete(key: string): Promise<Result<void>> {
		try {
			const db = await this.open();
			return await new Promise<Result<void>>((resolve) => {
				const tx = db.transaction(STORE_NAME, "readwrite");
				const req = tx.objectStore(STORE_NAME).delete(key);
				req.onsuccess = () => resolve(ok(undefined));
				req.onerror = () => resolve(mapIdbError(key, req.error));
			});
		} catch (cause) {
			return mapIdbError(key, cause);
		}
	}

	async listKeys(prefix: string): Promise<Result<string[]>> {
		try {
			const db = await this.open();
			return await new Promise<Result<string[]>>((resolve) => {
				const tx = db.transaction(STORE_NAME, "readonly");
				const req = tx.objectStore(STORE_NAME).getAllKeys();
				req.onsuccess = () => {
					const keys = req.result
						.map(k => String(k))
						.filter(k => k.startsWith(prefix))
						.sort();
					resolve(ok(keys));
				};
				req.onerror = () => resolve(mapIdbError(prefix, req.error));
			});
		} catch (cause) {
			return mapIdbError(prefix, cause);
		}
	}

	async clear(prefix?: string): Promise<Result<void>> {
		try {
			const db = await this.open();
			if (!prefix) {
				return await new Promise<Result<void>>((resolve) => {
					const tx = db.transaction(STORE_NAME, "readwrite");
					const req = tx.objectStore(STORE_NAME).clear();
					req.onsuccess = () => resolve(ok(undefined));
					req.onerror = () => resolve(mapIdbError("", req.error));
				});
			}

			const keysRes = await this.listKeys(prefix);
			if (!keysRes.ok) return keysRes;
			return await new Promise<Result<void>>((resolve) => {
				const tx = db.transaction(STORE_NAME, "readwrite");
				const store = tx.objectStore(STORE_NAME);
				for (const key of keysRes.value) {
					store.delete(key);
				}
				tx.oncomplete = () => resolve(ok(undefined));
				tx.onerror = () => resolve(mapIdbError(prefix, tx.error));
			});
		} catch (cause) {
			return mapIdbError(prefix ?? "", cause);
		}
	}

	private open(): Promise<IDBDatabase> {
		if (this.dbPromise) return this.dbPromise;

		this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open(this.dbName, 1);
			request.onupgradeneeded = () => {
				const db = request.result;
				if (!db.objectStoreNames.contains(STORE_NAME)) {
					db.createObjectStore(STORE_NAME);
				}
			};
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error ?? new Error("Failed to open IndexedDB."));
		});

		return this.dbPromise;
	}
}

export function createDefaultKvStore(): KvStore {
	if (typeof indexedDB !== "undefined") {
		return new IndexedDbKvStore();
	}
	return new MemoryKvStore();
}
