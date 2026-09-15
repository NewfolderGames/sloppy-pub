import { describe, expect, it } from "vitest";
import { createDefaultUserDossier } from "./entity";
import { applyTurn } from "./reducer";
import { DEFAULT_PLAYER_SETUP, SAMPLE_CHARACTER, SAMPLE_DIRECTOR_ENTITY, SAMPLE_LORE, SAMPLE_RULEPACK, SAMPLE_WORLD } from "./samples";
import { appendTreeNode, bakeSession, cloneSessionAsBranch, exportSessionMarkdown, resolveRuntimeAt, selectSiblingBranch } from "./session";
import { parseDirectorXml, parseStoryXml, reflowStreamingDraft } from "./xml";

describe("XML parsing, deterministic reducer, and branching session tree", () => {
	it("parses Story XML leniently and filters incomplete or hidden tags during streaming reflow", () => {
		const raw = [
			"<narration>Rain strikes the glass.</narration>",
			"<think who=\"Elena\" mask=\"calm\" truth=\"nervous\">He saw the ink.</think>",
			"<say who=\"Elena\" emotion=\"guarded\">The doors stay shut until dawn.",
			"<choice id=\"c1\" gate=\"insight>=12\">Notice the ink on her cuff</choice>",
		].join("\n");

		const parsed = parseStoryXml(raw);
		expect(parsed.blocks.some(b => b.kind === "narration")).toBe(true);
		expect(parsed.blocks.some(b => b.kind === "speech")).toBe(true);
		expect(parsed.thoughts).toHaveLength(1);
		expect(parsed.choices).toHaveLength(1);
		expect(parsed.issues.length).toBeGreaterThan(0); // Unclosed <say> recovered cleanly

		const streaming = "<narration>Lantern light flickers.</narration><think who=\"Elena\">Hidden subtext";
		expect(reflowStreamingDraft(streaming)).toBe("Lantern light flickers.");
		expect(reflowStreamingDraft("Hello <say who=\"Ele")).toBe("Hello");
	});

	it("reduces Phase 1 + Phase 2 commands deterministically and reconstructs branches via patches", () => {
		let session = bakeSession({
			world: SAMPLE_WORLD,
			characters: [SAMPLE_CHARACTER],
			loreBooks: [SAMPLE_LORE],
			rulePacks: [SAMPLE_RULEPACK],
			player: DEFAULT_PLAYER_SETUP,
			directorEntity: SAMPLE_DIRECTOR_ENTITY,
		});

		const story = parseStoryXml(
			"<narration>She pours two tin cups of barley tea.</narration><say who=\"Elena\" emotion=\"wary\">Sit down before you track mud everywhere.</say>",
		);
		const director = parseDirectorXml(`
			<time advance="20m" />
			<relation from="char_elena" to="player" key="trust" op="add">8</relation>
			<discovery who="char_elena" slot="habit">Pours two cups out of habit.</discovery>
			<hook op="add" id="h1">Fresh ink on her cuff.</hook>
			<pacing stage="complicate" resonance="10" />
			<user_note op="add" category="pacing">Enjoys quiet tea dialogue.</user_note>
			<instruction>Keep Elena guarded while she tests Rowan's intentions.</instruction>
		`);

		const reduced = applyTurn({
			runtime: resolveRuntimeAt(session),
			baked: session.baked,
			story,
			directorCommands: director.commands,
			dossier: createDefaultUserDossier(),
			sessionId: session.id,
			action: "linger",
		});

		expect(reduced.runtime.turn).toBe(1);
		expect(reduced.runtime.pacing.stage).toBe("complicate");
		expect(reduced.runtime.pacing.payoffDepth).toBe(3); // +2 linger +1 discovery
		expect(reduced.runtime.characters.char_elena!.resonance).toBe(24);
		expect(reduced.runtime.characters.char_elena!.maskLayer).toBe(1);
		expect(reduced.chips.some(c => c.kind === "discovery")).toBe(true);
		expect(reduced.dossier?.notes).toHaveLength(1);

		const parentId = session.headId;
		const branchA = appendTreeNode(session, {
			parentId,
			role: "assistant",
			content: "Branch A prose",
			nextRuntime: reduced.runtime,
			chips: reduced.chips,
		});
		session = branchA.session;

		// Create alternate sibling branch B from original root
		const branchB = appendTreeNode(session, {
			parentId,
			role: "assistant",
			content: "Branch B prose",
			nextRuntime: resolveRuntimeAt(session, parentId),
		});
		session = branchB.session;
		expect(resolveRuntimeAt(session).turn).toBe(0);

		// Switch back to branch A and verify patch replay restores turn 1 & hook
		session = selectSiblingBranch(session, branchA.node.id);
		const restored = resolveRuntimeAt(session);
		expect(restored.turn).toBe(1);
		expect(restored.pacing.hooks).toHaveLength(1);

		const md = exportSessionMarkdown(session, { includeOoc: false, includeApp: false });
		expect(md).toContain("Branch A prose");
	});

	it("sanitizes trailing XML fragments on hooks, spawns Story/Director NPCs, reduces rich Relationship Dossiers, and branches sessions", () => {
		const session = bakeSession({
			world: SAMPLE_WORLD,
			characters: [SAMPLE_CHARACTER],
			loreBooks: [SAMPLE_LORE],
			rulePacks: [SAMPLE_RULEPACK],
			player: DEFAULT_PLAYER_SETUP,
			directorEntity: SAMPLE_DIRECTOR_ENTITY,
		});

		const story = parseStoryXml(
			"<narration>An archivist assistant hurries in.</narration><npc id=\"npc_bram\" name=\"Old Bram\" role=\"night porter\" summary=\"Lantern-carrying porter with muddy boots.\" />",
		);
		const director = parseDirectorXml(`
			<hook op="add" id="h_dirty">Fresh mud tracks by the cellar stairs />
			<relation from="Elena" to="Rowan" trust="+6" affection="+3" tension="-4" role="cautious ally" impression="Trusts his quiet patience." stance="Drops formality when no watchmen are near." learned="Notices ink stains quickly">Maybe he is not working for the council after all.</relation>
			<npc op="spawn" id="npc_mira" name="Mira" role="clerk" summary="Archivist runner" physical="Ink-smudged apron" />
		`);

		const reduced = applyTurn({
			runtime: resolveRuntimeAt(session),
			baked: session.baked,
			story,
			directorCommands: director.commands,
			dossier: createDefaultUserDossier(),
			sessionId: session.id,
		});

		// Hook stripped trailing ` />` cleanly
		expect(reduced.runtime.pacing.hooks[0]!.text).toBe("Fresh mud tracks by the cellar stairs");

		// Both Story-spawned NPC and Director-spawned NPC exist with summaries & starter dossiers
		expect(reduced.runtime.characters.npc_bram?.isNpc).toBe(true);
		expect(reduced.runtime.characters.npc_bram?.overrides.summary).toContain("Lantern-carrying");
		expect(reduced.runtime.characters.npc_mira?.overrides.physical).toBe("Ink-smudged apron");
		expect(reduced.runtime.presentCharIds).toContain("npc_bram");
		expect(reduced.runtime.presentCharIds).toContain("npc_mira");

		// Rich Relationship Dossier merged & normalized names -> IDs (`Elena` -> `char_elena`, `Rowan` -> `player`)
		const elenaPlayer = reduced.runtime.relations.find(r => r.from === "char_elena" && r.to === "player");
		expect(elenaPlayer?.metrics.trust).toBe(24);
		expect(elenaPlayer?.metrics.tension).toBe(28);
		expect(elenaPlayer?.role).toBe("cautious ally");
		expect(elenaPlayer?.impression).toBe("Trusts his quiet patience.");
		expect(elenaPlayer?.behavioralStance).toContain("Drops formality");
		expect(elenaPlayer?.learnedTraits).toContain("Notices ink stains quickly");
		expect(elenaPlayer?.thoughts?.some(t => t.text.includes("council"))).toBe(true);

		const turned = appendTreeNode(session, {
			parentId: session.headId,
			role: "assistant",
			content: "Turn 1 prose",
			nextRuntime: reduced.runtime,
		}).session;

		// Branching mode 1: copy_history creates isolated session with fresh ID
		const copied = cloneSessionAsBranch(turned, {
			title: "Branch Copy",
			mode: "copy_history",
		});
		expect(copied.id).not.toBe(turned.id);
		expect(copied.title).toBe("Branch Copy");
		expect(Object.keys(copied.nodes)).toHaveLength(Object.keys(turned.nodes).length);

		// Branching mode 2: new_baked_prompt starts in pregame with updated opening and carries over NPCs/dossiers
		const reBaked = cloneSessionAsBranch(turned, {
			title: "Fresh Morning Timeline",
			mode: "new_baked_prompt",
			newOpeningPrompt: "<narration>Sunlight breaks over the flooded stone quay.</narration>",
			carryOverRuntimeState: true,
		});
		expect(reBaked.phase).toBe("pregame");
		expect(reBaked.rootNodeIds).toHaveLength(1);
		expect(reBaked.baked.world.openingScene).toContain("Sunlight breaks");
		const reBakedRt = resolveRuntimeAt(reBaked);
		expect(reBakedRt.turn).toBe(0);
		expect(reBakedRt.characters.npc_bram?.isNpc).toBe(true);
		expect(reBakedRt.relations.find(r => r.from === "char_elena" && r.to === "player")?.role).toBe("cautious ally");
	});
});
