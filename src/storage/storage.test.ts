import { describe, expect, it, vi } from "vitest";
import { MemoryKvStore } from "./kv";
import { createRepo, createSingletonStore, KEY_PREFIX } from "./repo";

describe("storage repos", () => {
	it("saves, reads, lists, deletes, and notifies subscribers", async () => {
		const kv = new MemoryKvStore();
		const repo = createRepo<{ id: string; name: string }>(kv, KEY_PREFIX.world, "World");
		const onChange = vi.fn();
		const unsub = repo.subscribe(onChange);

		await repo.save({ id: "w1", name: "Archive" });
		await repo.save({ id: "w2", name: "Harbor" });

		const loaded = await repo.get("w1");
		expect(loaded.ok && loaded.value.name).toBe("Archive");

		const listed = await repo.list();
		expect(listed.ok && listed.value.map(item => item.id)).toEqual(["w1", "w2"]);

		await repo.delete("w1");
		const missing = await repo.get("w1");
		expect(missing.ok).toBe(false);
		expect(onChange).toHaveBeenCalledTimes(3);

		unsub();
		await repo.delete("w2");
		expect(onChange).toHaveBeenCalledTimes(3);
	});

	it("returns fallback values from singleton store before first save", async () => {
		const kv = new MemoryKvStore();
		const store = createSingletonStore(kv, `${KEY_PREFIX.dossier}user`, () => ({ notes: [] as string[] }));

		const initial = await store.load();
		expect(initial.ok && initial.value.notes).toEqual([]);

		await store.save({ notes: ["slow burn"] });
		const saved = await store.load();
		expect(saved.ok && saved.value.notes).toEqual(["slow burn"]);
	});
});
