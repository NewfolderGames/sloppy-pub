import { describe, expect, it } from "vitest";
import { exportZipPack, importZipPack, parseToml, resolveCollision, serializePrettyToml, serializeToml } from "./codec";
import { applyJsonPatch, diffJsonPatch } from "./patch";
import { createRng } from "./rng";
import { createId, slugify } from "./types";

describe("core utilities", () => {
	it("produces deterministic sequences from seeded RNG", () => {
		const a = createRng("sloppy-pub");
		const b = createRng("sloppy-pub");
		expect([a.next(), a.int(1, 20), a.pick(["x", "y", "z"])]).toEqual([
			b.next(),
			b.int(1, 20),
			b.pick(["x", "y", "z"]),
		]);
	});

	it("round-trips nested objects through RFC 6902 JSON patch", () => {
		const before = {
			turn: 1,
			scene: { poi: "tavern", present: ["elena"] },
			stats: { trust: 10, note: "guarded" },
		};
		const after = {
			turn: 2,
			scene: { poi: "archive", present: ["elena", "bram"] },
			stats: { trust: 25, tension: 40 },
		};
		const patch = diffJsonPatch(before, after);
		expect(patch.length).toBeGreaterThan(0);
		expect(applyJsonPatch(before, patch)).toEqual(after);
	});

	it("serializes and parses TOML and ZIP packs", async () => {
		const tomlRes = serializeToml({
			kind: "world",
			id: "w1",
			name: "Rainy Keep",
			extra: undefined,
		});
		expect(tomlRes.ok).toBe(true);
		if (!tomlRes.ok) return;

		const parsed = parseToml(tomlRes.value);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;
		expect(parsed.value.name).toBe("Rainy Keep");

		const zipRes = await exportZipPack(
			{
				version: 3,
				namespace: "noir",
				name: "Starter Pack",
				exportedAt: "2026-01-01T00:00:00.000Z",
				files: ["world.toml"],
			},
			[{ path: "world.toml", toml: tomlRes.value }],
		);
		expect(zipRes.ok).toBe(true);
		if (!zipRes.ok) return;

		const unpacked = await importZipPack(zipRes.value);
		expect(unpacked.ok).toBe(true);
		if (!unpacked.ok) return;
		expect(unpacked.value.manifest.namespace).toBe("noir");
		expect(unpacked.value.entries).toHaveLength(1);
	});

	it("resolves import collisions by overwrite, skip, and rename policies", () => {
		const existing = [{ id: "c_1", name: "Elena", namespace: "core" }];
		const incoming = { id: "c_1", name: "Elena", namespace: "core" };

		expect(resolveCollision(incoming, existing, "skip").action).toBe("skip");
		expect(resolveCollision(incoming, existing, "overwrite")).toEqual({
			action: "write",
			id: "c_1",
			name: "Elena",
		});

		const renamed = resolveCollision(incoming, existing, "rename", "char");
		expect(renamed.action).toBe("write");
		expect(renamed.id).not.toBe("c_1");
		expect(renamed.remappedFrom).toBe("c_1");
		expect(createId("test").startsWith("test_")).toBe(true);
		expect(slugify("Rainy Keep!")).toBe("rainy_keep");
	});

	it("renders prose fields as multiline TOML strings and round-trips identically", () => {
		const doc = {
			kind: "world",
			id: "w_multi",
			name: "Archive",
			setting: "First paragraph of the archive.\n\nSecond paragraph with \"quotes\" and a backslash \\ inside.",
			openingScene: "Rain hits the tall glass.\nElena closes the ledger.",
		};
		const pretty = serializePrettyToml(doc);
		expect(pretty.ok).toBe(true);
		if (!pretty.ok) return;

		expect(pretty.value).toContain("setting = \"\"\"\nFirst paragraph of the archive.");
		expect(pretty.value).toContain("openingScene = \"\"\"\nRain hits the tall glass.");

		const reparsed = parseToml(pretty.value);
		expect(reparsed.ok).toBe(true);
		if (!reparsed.ok) return;
		expect(reparsed.value).toEqual(doc);
	});
});
