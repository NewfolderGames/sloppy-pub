import { describe, expect, it } from "vitest";
import { exportZipPack } from "../core/codec";
import { importV2PackZip, importV2Text } from "./v2_loader";

describe("temporary v2 pack & rulepack loader", () => {
	it("converts a legacy v2 sloppy-pub-pack ZIP containing world, character, lore, and rulepack", async () => {
		const worldToml = `
kind = "world"
id = "w_v2"
namespace = "legacy"
name = "Neo Harbor"
tags = ["noir"]
setting = "Foggy docks."
background = "Built atop sunken vaults."
rules = ["No magic.", "Keep stakes grounded."]
startTime = "2087-11-03 21:30"
openingScene = "Rain falls on neon piers."

[[pois]]
id = "pier_9"
name = "Pier 9"
description = "Rusted cranes."
tags = ["wet", "quiet"]

[[states]]
kind = "range"
key = "alert"
label = "Alert"
min = 0
max = 100
initial = 15
[[states.bands]]
min = 0
max = 50
label = "Calm"
description = "Patrols are sparse."
`;

		const charToml = `
kind = "character"
id = "c_v2"
namespace = "legacy"
name = "Mina"
summary = "Dock smuggler."
physical = "Short coat."
linguistics = "Clipped slang."
psychology = "Wary of uniforms."
desires = "Pay off her ship."
skills = "Lockpicking."
background = "Raised on barges."

[[relationships]]
targetId = "player"
role = "Reluctant contact"
trust = 30
affection = 20
thoughts = ["Could be useful."]
`;

		const loreToml = `
kind = "lore"
id = "l_v2"
namespace = "legacy"
name = "Harbor Lore"
scanDepth = 6

[[entries]]
id = "e1"
title = "Flood Bells"
content = "Ring twice when locks close."
keywords = ["bell", "flood"]
priority = 60
alwaysActive = true
enabled = true
`;

		const zip = await exportZipPack(
			{
				version: 1,
				namespace: "legacy",
				name: "Legacy Pack",
				exportedAt: "2026-01-01T00:00:00Z",
				files: ["worlds/w_v2.toml", "characters/c_v2.toml", "lore/l_v2.toml"],
			},
			[
				{ path: "worlds/w_v2.toml", toml: worldToml },
				{ path: "characters/c_v2.toml", toml: charToml },
				{ path: "lore/l_v2.toml", toml: loreToml },
			],
		);
		expect(zip.ok).toBe(true);
		if (!zip.ok) return;

		const loaded = await importV2PackZip(zip.value);
		expect(loaded.ok).toBe(true);
		if (!loaded.ok) return;

		expect(loaded.value.worlds).toHaveLength(1);
		expect(loaded.value.worlds[0]!.rangeStates[0]!.bands[0]!.directive).toBe("Patrols are sparse.");
		expect(loaded.value.worlds[0]!.initialTime.year).toBe(2087);

		expect(loaded.value.characters).toHaveLength(1);
		expect(loaded.value.characters[0]!.personaMask).toContain("Wary");
		expect(loaded.value.characters[0]!.initialRelations[0]!.metrics.trust).toBe(30);

		expect(loaded.value.loreBooks).toHaveLength(1);
		expect(loaded.value.loreBooks[0]!.entries[0]!.always).toBe(true);
		expect(loaded.value.loreBooks[0]!.entries[0]!.keys).toEqual(["bell", "flood"]);
	});

	it("imports flexible v2 external rulepacks with string formulas and legacy tier keys", () => {
		const rawPack = `
id = "rp_v2"
name = "Reach & Leverage"
scope = "char_to_player"
formula = "source.reach / target.reach"

[[tiers]]
min = 0.0
max = 1.0
label = "Shorter Reach"
anchors = "{{source}} stands inside {{target}}'s reach ({{value}})."
mechanics = "Close-quarters grappling."
prohibitions = "IMPOSSIBLE: effortless long-range strikes."
ban_tokens = ["towers", "looms"]
`;

		const res = importV2Text(rawPack, "reach.pack");
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(res.value.rulePacks).toHaveLength(1);
		const pack = res.value.rulePacks[0]!;
		expect(pack.formula).toEqual({ op: "ratio", sourceKey: "reach", targetKey: "reach" });
		expect(pack.brackets[0]!.bannedTokens).toEqual(["towers", "looms"]);
	});
});
