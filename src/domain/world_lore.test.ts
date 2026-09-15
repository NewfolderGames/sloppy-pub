import { describe, expect, it } from "vitest";
import { activateLore, type LoreBook } from "./lore";
import { advanceWorldTime, formatScopedPoiContext, partOfDay, upsertPoi, type WorldCalendar } from "./world";

describe("world calendars, POI graph, and scoped lore", () => {
	it("advances time across custom calendars and computes partOfDay", () => {
		const customCal: WorldCalendar = {
			name: "Arcane",
			eraLabel: "AE",
			months: [
				{ name: "Frost", days: 10 },
				{ name: "Thaw", days: 10 },
			],
		};
		const start = { year: 400, month: 1, day: 10, hour: 23, minute: 30 };
		const res = advanceWorldTime(start, "2h", customCal);
		expect(res.time).toEqual({ year: 400, month: 2, day: 1, hour: 1, minute: 30 });
		expect(partOfDay(res.time)).toBe("night");
	});

	it("scopes POI context to active node plus adjacent connections", () => {
		let pois = upsertPoi({}, { id: "hall", name: "Hall", description: "Main room" });
		pois = upsertPoi(pois, {
			id: "vault",
			name: "Vault",
			connectedId: "hall",
			travelTime: "2m",
		});
		pois = upsertPoi(pois, { id: "roof", name: "Roof" });

		const scoped = formatScopedPoiContext(pois, "hall");
		expect(scoped.active?.id).toBe("hall");
		expect(scoped.adjacent.map(a => a.poi.id)).toEqual(["vault"]);
	});

	it("activates always, keyword, regex, scope-guarded, sticky, and budget-capped lore", () => {
		const book: LoreBook = {
			kind: "lore",
			id: "b1",
			namespace: "test",
			name: "Test Lore",
			entries: [
				{
					id: "always_1",
					title: "Core Rule",
					content: "Floodgates lock at night.",
					keys: [],
					priority: 100,
					always: true,
					sticky: 0,
					cooldown: 0,
				},
				{
					id: "ink_entry",
					title: "Iron-Gall Ink",
					content: "Treasury ink stains blue-black.",
					keys: ["/iron[- ]gall/i"],
					priority: 80,
					always: false,
					sticky: 1,
					cooldown: 1,
					requirePoi: ["reading_hall"],
				},
				{
					id: "low_prio",
					title: "Distant Rumor",
					content: "A long rumor text that exceeds small token budgets easily when packed second.",
					keys: ["rumor"],
					priority: 10,
					always: false,
					sticky: 0,
					cooldown: 0,
				},
			],
		};

		const turn1 = activateLore({
			books: [book],
			scanText: "She wiped iron-gall ink and mentioned a rumor.",
			turn: 1,
			activePoiId: "reading_hall",
			presentCharIds: ["elena"],
			stickyState: { stickyUntil: {}, cooldownUntil: {} },
			maxLoreTokens: 16,
		});
		expect(turn1.alwaysEntries.map(e => e.id)).toEqual(["always_1"]);
		expect(turn1.dynamicEntries.map(e => e.id)).toEqual(["ink_entry"]);
		expect(turn1.diagnostics.some(d => d.entryId === "low_prio" && d.reason === "dropped_by_budget")).toBe(true);

		// Turn 2: sticky keeps ink_entry active even without keyword match
		const turn2 = activateLore({
			books: [book],
			scanText: "Rain taps on the window.",
			turn: 2,
			activePoiId: "reading_hall",
			presentCharIds: ["elena"],
			stickyState: turn1.nextStickyState,
			maxLoreTokens: 100,
		});
		expect(turn2.dynamicEntries.map(e => e.id)).toEqual(["ink_entry"]);

		// Turn 3: sticky expired -> cooldown blocks immediate retrigger
		const turn3 = activateLore({
			books: [book],
			scanText: "More iron-gall ink appears.",
			turn: 3,
			activePoiId: "reading_hall",
			presentCharIds: ["elena"],
			stickyState: turn2.nextStickyState,
			maxLoreTokens: 100,
		});
		expect(turn3.dynamicEntries).toHaveLength(0);
		expect(turn3.diagnostics.some(d => d.entryId === "ink_entry" && d.reason === "cooldown")).toBe(true);
	});
});
