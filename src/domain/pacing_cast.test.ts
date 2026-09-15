import { describe, expect, it } from "vitest";
import { createRng } from "../core/rng";
import { advanceCharacterResonance, type CharacterInstance, instantiateCharacter, npcToCharacterTemplate, unlockCharacterDiscovery } from "./cast";
import { createInitialDirector, drawApproachCard, redactDirector, tickChekhovGuns } from "./director";
import { formatEntityDossiersForPrompt, upsertEntityRelationship } from "./entity";
import { applyPacingActionBonus, buildPacingDirectives, createInitialPacing, detectRushImpulse, transitionPacingStage } from "./pacing";
import { SAMPLE_CHARACTER, SAMPLE_DIRECTOR_ENTITY } from "./samples";

describe("slow-burn pacing, mask layers, and director", () => {
	it("bounds character resonance growth across Mask Layers and unlocks discoveries", () => {
		const { instance } = instantiateCharacter(SAMPLE_CHARACTER);
		expect(instance.maskLayer).toBe(1);

		// Single massive jump is clamped so character cannot jump from Layer 1 straight to Layer 4.
		const step1 = advanceCharacterResonance(instance, 80);
		expect(step1.instance.resonance).toBe(24);
		expect(step1.instance.maskLayer).toBe(1);

		const step2 = advanceCharacterResonance(step1.instance, 10);
		expect(step2.instance.maskLayer).toBe(2);
		expect(step2.layerChanged).toBe(true);

		const disc = unlockCharacterDiscovery(step2.instance, "tell", "Turns her ring inward.", 3);
		expect(disc.isNew).toBe(true);
		expect(disc.unlocked.unlockedAtTurn).toBe(3);
	});

	it("activates Emotional Inertia in slow_burn mode and dampens premature payoffs", () => {
		const { instance } = instantiateCharacter(SAMPLE_CHARACTER);
		let pacing = createInitialPacing("slow_burn");
		expect(detectRushImpulse("Let's skip ahead to the next morning.", "user")).toBe(true);

		const blocked = transitionPacingStage(pacing, "payoff");
		expect(blocked.stage).toBe("complicate"); // Dampened from establish -> complicate

		pacing = applyPacingActionBonus(pacing, "linger");
		pacing = applyPacingActionBonus(pacing, "observe");
		expect(pacing.payoffDepth).toBe(4);

		const report = buildPacingDirectives(pacing, [instance], 0);
		expect(report.emotionalInertiaActive).toBe(true);
		expect(report.payoffPrimed).toBe(true);
		expect(report.directives.some(d => d.includes("Emotional Inertia"))).toBe(true);
	});

	it("ticks Chekhov guns and redacts unfired guns and instructions when spoilers are off", () => {
		const director = createInitialDirector();
		director.thoughts.push("Secret thought");
		director.stageInstructions = "Have Elena hesitate.";
		director.guns.push(
			{
				id: "g1",
				text: "Loose floorboard",
				plantTurn: 1,
				fireWindowMin: 2,
				fireWindowMax: 4,
				status: "planted",
			},
			{
				id: "g2",
				text: "Spilled ink",
				plantTurn: 1,
				fireWindowMin: 1,
				fireWindowMax: 2,
				status: "fired",
				resolvedTurn: 2,
			},
		);

		const ticked = tickChekhovGuns(director.guns, 3);
		expect(ticked[0]!.status).toBe("ripe");

		const redacted = redactDirector({ ...director, guns: ticked }, {
			spoilers: false,
			hideIntent: false,
		});
		expect(redacted.revealedGuns.map(g => g.id)).toEqual(["g2"]);
		expect(redacted.hiddenGunCount).toBe(1);
		expect(redacted.stageInstructions).toBeUndefined();
		expect(redacted.thoughts).toEqual(["Secret thought"]);

		const zeroSpoiler = redactDirector(director, { spoilers: false, hideIntent: true });
		expect(zeroSpoiler.thoughts).toEqual([]);
		const rngA = createRng("seed-approach");
		const rngB = createRng("seed-approach");
		const drawsA = Array.from({ length: 10 }, () => drawApproachCard("wild", rngA)?.id);
		const drawsB = Array.from({ length: 10 }, () => drawApproachCard("wild", rngB)?.id);
		expect(drawsA).toEqual(drawsB);
		expect(drawsA.some(Boolean)).toBe(true);
	});

	it("converts a session NPC into a standalone CharacterTemplate and updates Entity relationship dossiers", () => {
		const npc: CharacterInstance = {
			id: "npc_bram",
			name: "Old Bram",
			isNpc: true,
			states: { kv: { shift: "night" }, range: { alertness: 65 } },
			overrides: { summary: "Storm-soaked night porter.", physical: "Heavy woolen cloak" },
			thoughts: [],
			psychologicalShifts: ["Respects calm visitors."],
			coreMemories: ["Checked the flooded sluice gate."],
			emotions: ["wary"],
			goals: [],
			maskLayer: 1,
			resonance: 12,
			discoveries: [],
		};

		const tpl = npcToCharacterTemplate(npc, {
			relations: [
				{
					from: "npc_bram",
					to: "player",
					role: "cautious ally",
					impression: "Polite traveler.",
					behavioralStance: "Offers dry firewood.",
					metrics: { trust: 32, respect: 25 },
					learnedTraits: ["Carries a brass watch"],
					thoughts: [{ turn: 2, text: "Helpful with the lantern." }],
				},
			],
			worldName: "The Rain-Bound Archive",
		});

		expect(tpl.id).not.toBe(npc.id);
		expect(tpl.id.startsWith("char_")).toBe(true);
		expect(tpl.name).toBe("Old Bram");
		expect(tpl.summary).toBe("Storm-soaked night porter.");
		expect(tpl.initialRelations[0]?.role).toBe("cautious ally");
		expect(tpl.initialRelations[0]?.thoughts).toEqual(["Helpful with the lantern."]);

		let entity = upsertEntityRelationship(SAMPLE_DIRECTOR_ENTITY, "user", {
			impression: "Favors unhurried mystery hooks.",
			metrics: { trust: 60 },
			learnedTraits: ["Enjoys tea-table banter"],
			thought: "Always save secrets for Layer 3.",
		});
		entity = upsertEntityRelationship(entity, "char_elena", {
			targetName: "Elena",
			role: "Lead Archivist",
			impression: "Carries quiet grief well.",
			metrics: { affinity: 75 },
		});

		const promptBlock = formatEntityDossiersForPrompt(entity);
		expect(promptBlock).toContain("User Dossier");
		expect(promptBlock).toContain("Enjoys tea-table banter");
		expect(promptBlock).toContain("Relation to Elena [Lead Archivist]");
	});
});
