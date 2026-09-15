import { describe, expect, it } from "vitest";
import { compileLogitBias, evaluateRelativeRules, exportRulePackToml, importRulePackToml, type RulePack } from "./rulepack";
import { applyRangeMutation, applyTimeDecay, evaluateChoiceGate, type RangeStateDef } from "./state";

const TRUST_DEF: RangeStateDef = {
	key: "trust",
	label: "Trust",
	min: 0,
	max: 100,
	initial: 20,
	maxDeltaPerTurn: 10,
	restingValue: 25,
	decayRate: 5,
	bands: [
		{ min: 0, max: 30, label: "Guarded", directive: "Keeps distance." },
		{ min: 30, max: 70, label: "Warming", directive: "Shares partial truths." },
		{ min: 70, max: 100, label: "Bonded", directive: "Speaks openly." },
	],
};

describe("state math and external rule-packs", () => {
	it("clamps per-turn deltas, detects Band-Crossings, and decays toward restingValue", () => {
		const res = applyRangeMutation("elena", 25, "add", 40, TRUST_DEF);
		expect(res.value).toBe(35); // Clamped by maxDeltaPerTurn: 10
		expect(res.crossing?.fromLabel).toBe("Guarded");
		expect(res.crossing?.toLabel).toBe("Warming");

		const decayed = applyTimeDecay("elena", { trust: 35 }, [TRUST_DEF], 2);
		expect(decayed.next.trust).toBe(25);
		expect(decayed.crossings).toHaveLength(1);
	});

	it("evaluates absolute and relative choice gates with human-readable lock reasons", () => {
		const ctx = {
			world: { kv: { weather: "rain" }, range: {} },
			player: { kv: {}, range: { renown: 5, insight: 12 } },
			characters: {
				elena: { name: "Elena", states: { kv: {}, range: { rank: 4 } }, maskLayer: 2 },
			},
			relations: [{ from: "elena", to: "player", metrics: { trust: 28 } }],
		};

		expect(evaluateChoiceGate("insight>=12 && weather==rain", ctx).unlocked).toBe(true);
		const locked = evaluateChoiceGate("player.renown - elena.rank >= 2", ctx);
		expect(locked.unlocked).toBe(false);
		expect(locked.reason).toContain("current: 1");
	});

	it("activates only the single matching Rule-Pack bracket, handles zero divisors, and round-trips TOML", () => {
		const pack: RulePack = {
			kind: "rulepack",
			id: "pack_ratio",
			name: "Load Ratio",
			version: "1.0.0",
			enabled: true,
			targetPairs: "char_to_player",
			formula: { op: "ratio", sourceKey: "weight", targetKey: "capacity" },
			brackets: [
				{
					min: 0,
					max: 1,
					label: "Light",
					perspectiveAnchors: "{{source}} carries ratio {{value}} vs {{target}}.",
					allowedMechanics: "Agile movement.",
					strictProhibitions: "None.",
					bannedTokens: ["crushed"],
				},
				{
					min: 1,
					max: 10,
					label: "Overburdened",
					perspectiveAnchors: "{{source}} strains at {{value}}x {{target}}'s limit.",
					allowedMechanics: "Slow steps only.",
					strictProhibitions: "IMPOSSIBLE ACTIONS: sprinting or acrobatics.",
					bannedTokens: ["leaps", "sprints"],
				},
			],
		};

		const evalRes = evaluateRelativeRules([pack], {
			player: { id: "player", name: "Rowan", states: { kv: {}, range: { capacity: 10 } } },
			presentChars: [
				{ id: "elena", name: "Elena", states: { kv: {}, range: { weight: 15 } } },
			],
			world: { id: "world", name: "Archive", states: { kv: {}, range: {} } },
			previousBrackets: { "pack_ratio:elena->player": "Light" },
		});

		expect(evalRes.active).toHaveLength(1);
		expect(evalRes.active[0]!.label).toBe("Overburdened");
		expect(evalRes.active[0]!.perspectiveAnchors).toContain("1.5x");
		expect(evalRes.crossings).toHaveLength(1);
		expect(evalRes.bannedTokens).toEqual(["leaps", "sprints"]);
		expect(compileLogitBias(evalRes.bannedTokens)).toEqual({ leaps: -25, sprints: -25 });

		// Zero divisor safety check
		const zeroRes = evaluateRelativeRules([pack], {
			player: { id: "player", name: "Rowan", states: { kv: {}, range: { capacity: 0 } } },
			presentChars: [{
				id: "elena",
				name: "Elena",
				states: { kv: {}, range: { weight: 15 } },
			}],
			world: { id: "world", name: "Archive", states: { kv: {}, range: {} } },
		});
		expect(zeroRes.active).toHaveLength(0);

		// TOML round-trip
		const exported = exportRulePackToml(pack);
		expect(exported.ok).toBe(true);
		if (!exported.ok) return;
		const reimported = importRulePackToml(exported.value);
		expect(reimported.ok && reimported.value.id).toBe("pack_ratio");
		expect(reimported.ok && reimported.value.brackets[1]!.bannedTokens).toEqual(["leaps", "sprints"]);
	});
});
