import { createId, deepClone } from "../core/types";
import { advanceCharacterResonance, type CharacterInstance, MASK_LAYER_LABELS, pushCharacterThought, unlockCharacterDiscovery } from "./cast";
import { type ApproachCard, enforceGoalLimit, MAX_CLICHE_BANLIST, MAX_DIRECTOR_THOUGHTS, tickChekhovGuns } from "./director";
import { addUserDossierNote, type UserDossier } from "./entity";
import { applyPacingActionBonus, type PacingAction, transitionPacingStage, upsertSceneHook } from "./pacing";
import { evaluateRelativeRules, type RuleParticipant } from "./rulepack";
import type { BakedAssets, ConsequenceChip, RuntimeState } from "./session";
import { applyRangeMutation, applyTimeDecay, upsertRelationDossier } from "./state";
import { advanceWorldTime, setWorldTime, upsertPoi } from "./world";
import type { DirectorCommand, ParsedStoryTurn } from "./xml";

export interface ApplyTurnInput {
	runtime: RuntimeState;
	baked: BakedAssets;
	story: ParsedStoryTurn;
	directorCommands: readonly DirectorCommand[];
	dossier?: UserDossier;
	sessionId?: string;
	action?: PacingAction;
	rushDetected?: boolean;
	drawnCard?: ApproachCard;
}

export interface ApplyTurnOutput {
	runtime: RuntimeState;
	chips: ConsequenceChip[];
	dossier?: UserDossier;
}

/**
 * Pure deterministic reducer for one completed Story + Director turn.
 * Accepts pre-drawn Approach Cards and parsed XML commands so branch replay
 * reproduces identical runtime state with zero side effects or internal RNG.
 */
export function applyTurn(input: ApplyTurnInput): ApplyTurnOutput {
	const next = deepClone(input.runtime);
	const chips: ConsequenceChip[] = [];
	let dossier = input.dossier ? deepClone(input.dossier) : undefined;

	next.turn += 1;
	next.recentBandCrossings = [];

	// 1. Apply pacing bonuses from user action (Linger / Observe / Interlude).
	next.pacing = applyPacingActionBonus(next.pacing, input.action);
	if (input.rushDetected) {
		next.pacing = { ...next.pacing, rushSignals: next.pacing.rushSignals + 1 };
	}

	// 2. Record character thoughts and NPC spawns emitted in Phase 1 Story XML.
	for (const thought of input.story.thoughts) {
		const target = findCharacter(next.characters, thought.who);
		if (target) {
			next.characters[target.id] = pushCharacterThought(target, {
				turn: next.turn,
				text: thought.text,
				mask: thought.mask,
				truth: thought.truth,
			});
		}
	}
	for (const npc of input.story.spawnedNpcs) {
		spawnOrUpdateNpc(next, chips, npc);
	}

	// 3. Tick Chekhov's Guns lifecycle deterministically.
	next.director.guns = tickChekhovGuns(next.director.guns, next.turn);
	if (input.drawnCard) {
		next.director.activeApproachCard = input.drawnCard;
	}

	let explicitPacingStage: RuntimeState["pacing"]["stage"] | undefined;
	let minutesElapsed = 0;
	let directResonanceDelta = input.action === "linger" || input.action === "observe" ? 6 : 0;

	// 4. Execute Phase 2 Director & State Extraction commands.
	for (const cmd of input.directorCommands) {
		switch (cmd.kind) {
			case "scene": {
				if (cmd.location) next.location = cmd.location;
				if (cmd.poi) {
					if (!next.pois[cmd.poi]) {
						next.pois = upsertPoi(next.pois, {
							id: cmd.poi,
							name: cmd.location || cmd.poi,
						});
						chips.push({ kind: "poi", text: `POI: ${next.pois[cmd.poi]!.name}` });
					}
					next.activePoiId = cmd.poi;
				}
				if (cmd.present) {
					next.presentCharIds = cmd.present;
				}
				break;
			}

			case "time": {
				if (cmd.advance) {
					const moved = advanceWorldTime(next.time, cmd.advance, input.baked.world.calendar);
					next.time = moved.time;
					minutesElapsed += moved.minutesAdded;
					if (moved.minutesAdded > 0) {
						chips.push({ kind: "time", text: `+${cmd.advance}` });
					}
				} else if (cmd.set) {
					next.time = setWorldTime(next.time, cmd.set);
					chips.push({ kind: "time", text: `Time set: ${cmd.set}` });
				}
				break;
			}

			case "poi": {
				const existed = Boolean(next.pois[cmd.id]);
				next.pois = upsertPoi(next.pois, {
					id: cmd.id,
					name: cmd.name,
					description: cmd.summary,
					atmosphere: cmd.atmosphere,
					connectedId: cmd.connected,
					travelTime: cmd.travelTime,
					stateKey: cmd.state ? "status" : undefined,
					stateVal: cmd.state,
				});
				if (!existed) {
					chips.push({ kind: "poi", text: `POI discovered: ${next.pois[cmd.id]!.name}` });
				}
				break;
			}

			case "state": {
				const num = Number(cmd.value);
				const isNum = cmd.value.trim() !== "" && Number.isFinite(num);

				if (cmd.target === "world") {
					const rangeDef = input.baked.world.rangeStates.find(d => d.key === cmd.key);
					if (rangeDef || isNum) {
						const current = next.worldStates.range[cmd.key] ?? rangeDef?.initial ?? 0;
						const res = applyRangeMutation("world", current, cmd.op, num, rangeDef);
						next.worldStates.range[cmd.key] = res.value;
						if (res.crossing) next.recentBandCrossings.push(res.crossing);
						if (res.value !== res.previous) {
							chips.push({
								kind: "state",
								text: `World ${cmd.key}: ${res.previous} -> ${res.value}`,
							});
						}
					} else {
						next.worldStates.kv[cmd.key] = cmd.value;
						chips.push({ kind: "state", text: `World ${cmd.key} = ${cmd.value}` });
					}
				} else if (cmd.target === "player") {
					const rangeDef = input.baked.player.rangeStates.find(d => d.key === cmd.key);
					if (rangeDef || isNum) {
						const current = next.playerStates.range[cmd.key] ?? rangeDef?.initial ?? 0;
						const res = applyRangeMutation("player", current, cmd.op, num, rangeDef);
						next.playerStates.range[cmd.key] = res.value;
						if (res.crossing) next.recentBandCrossings.push(res.crossing);
						if (res.value !== res.previous) {
							chips.push({
								kind: "state",
								text: `${input.baked.player.name} ${cmd.key}: ${res.previous} -> ${res.value}`,
							});
						}
					} else {
						next.playerStates.kv[cmd.key] = cmd.value;
						chips.push({
							kind: "state",
							text: `${input.baked.player.name} ${cmd.key} = ${cmd.value}`,
						});
					}
				} else {
					const char = findCharacter(next.characters, cmd.target);
					if (char) {
						const tpl = input.baked.characters.find(c => c.id === char.templateId);
						const rangeDef = tpl?.rangeStates.find(d => d.key === cmd.key);
						if (rangeDef || isNum) {
							const current = char.states.range[cmd.key] ?? rangeDef?.initial ?? 0;
							const res = applyRangeMutation(char.id, current, cmd.op, num, rangeDef);
							char.states.range[cmd.key] = res.value;
							if (res.crossing) next.recentBandCrossings.push(res.crossing);
							if (res.value !== res.previous) {
								chips.push({
									kind: "state",
									text: `${char.name} ${cmd.key}: ${res.previous} -> ${res.value}`,
								});
							}
						} else {
							char.states.kv[cmd.key] = cmd.value;
							chips.push({
								kind: "state",
								text: `${char.name} ${cmd.key} = ${cmd.value}`,
							});
						}
					}
				}
				break;
			}

			case "relation": {
				const fromId = normalizeParticipantRef(next.characters, input.baked.player.name, cmd.from);
				const toId = normalizeParticipantRef(next.characters, input.baked.player.name, cmd.to);
				const targetName = toId === "player"
					? input.baked.player.name
					: (next.characters[toId]?.name ?? cmd.to);

				const res = upsertRelationDossier(next.relations, {
					from: fromId,
					to: toId,
					targetName,
					metricUpdates: cmd.metricUpdates,
					role: cmd.role,
					impression: cmd.impression,
					behavioralStance: cmd.behavioralStance,
					learnedTraits: cmd.learnedTraits,
					thought: cmd.thought,
					turn: next.turn,
				});
				next.relations = res.relations;

				const fromName = fromId === "player" ? input.baked.player.name : (next.characters[fromId]?.name ?? fromId);
				for (const m of res.metricChanges) {
					chips.push({
						kind: "relation",
						text: `${fromName} -> ${targetName} ${m.key}: ${m.previous} -> ${m.next}`,
					});
				}
				if (res.dossierChanged && res.metricChanges.length === 0) {
					chips.push({
						kind: "relation",
						text: `${fromName} updated dossier on ${targetName}`,
					});
				}
				break;
			}

			case "emotion": {
				const char = findCharacter(next.characters, cmd.who);
				if (!char) break;
				if (cmd.op === "set") char.emotions = [cmd.value];
				else if (cmd.op === "add" && !char.emotions.includes(cmd.value)) char.emotions.push(cmd.value);
				else if (cmd.op === "remove") char.emotions = char.emotions.filter(e => e !== cmd.value);
				break;
			}

			case "override": {
				const char = findCharacter(next.characters, cmd.who);
				if (char) char.overrides[cmd.field] = cmd.value;
				break;
			}

			case "psych_shift": {
				const char = findCharacter(next.characters, cmd.who);
				if (char && !char.psychologicalShifts.includes(cmd.text)) {
					char.psychologicalShifts.push(cmd.text);
				}
				break;
			}

			case "core_memory": {
				const char = findCharacter(next.characters, cmd.who);
				if (char && !char.coreMemories.includes(cmd.text)) {
					char.coreMemories.push(cmd.text);
					chips.push({ kind: "event", text: `Core memory (${char.name})` });
				}
				break;
			}

			case "discovery": {
				const char = findCharacter(next.characters, cmd.who);
				if (char) {
					const res = unlockCharacterDiscovery(char, cmd.slot, cmd.text, next.turn);
					next.characters[char.id] = res.instance;
					if (res.isNew) {
						next.pacing.payoffDepth += 1;
						directResonanceDelta += 5;
						chips.push({
							kind: "discovery",
							text: `Discovered (${char.name}): ${cmd.slot}`,
						});
					}
				}
				break;
			}

			case "npc": {
				spawnOrUpdateNpc(next, chips, cmd);
				break;
			}

			case "event": {
				next.events.push({
					id: createId("evt"),
					turn: next.turn,
					text: cmd.text,
					pinned: cmd.pinned,
					witnesses: cmd.witnesses,
					rumor: cmd.rumor,
				});
				if (cmd.pinned) {
					chips.push({ kind: "event", text: `Pinned: ${cmd.text.slice(0, 40)}` });
				}
				break;
			}

			case "quest": {
				const existing = next.quests.find(q => q.id === cmd.id);
				const status = cmd.op === "complete" ? "completed" : cmd.op === "fail" ? "failed" : "active";
				if (existing) {
					existing.status = status;
					existing.title = cmd.title || existing.title;
					existing.updatedTurn = next.turn;
				} else {
					next.quests.push({
						id: cmd.id,
						title: cmd.title,
						status,
						updatedTurn: next.turn,
					});
				}
				break;
			}

			case "pacing": {
				if (cmd.stage) explicitPacingStage = cmd.stage;
				if (cmd.resonance !== undefined) directResonanceDelta += cmd.resonance;
				if (cmd.rush === true) next.pacing.rushSignals += 1;
				break;
			}

			case "hook": {
				next.pacing = upsertSceneHook(next.pacing, cmd.op, cmd.id, cmd.text, next.turn);
				break;
			}

			case "thought": {
				next.director.thoughts = [...next.director.thoughts, cmd.text].slice(-MAX_DIRECTOR_THOUGHTS);
				break;
			}

			case "interpret": {
				const req = next.director.requests.find(r => r.id === cmd.requestId)
					?? next.director.requests[next.director.requests.length - 1];
				if (req) req.interpretation = cmd.text;
				break;
			}

			case "user_note": {
				if (dossier) {
					dossier = addUserDossierNote(dossier, cmd.category, cmd.text, input.sessionId);
				}
				break;
			}

			case "goal": {
				const existing = next.director.goals.find(g => g.id === cmd.id);
				const status = cmd.op === "achieve" ? "achieved" : cmd.op === "abandon" ? "abandoned" : "active";
				if (existing) {
					existing.status = status;
					if (cmd.title) existing.title = cmd.title;
					if (cmd.progress !== undefined) existing.progress = cmd.progress;
					existing.updatedTurn = next.turn;
				} else {
					next.director.goals.push({
						id: cmd.id,
						title: cmd.title,
						status,
						progress: cmd.progress ?? 0,
						updatedTurn: next.turn,
					});
				}
				next.director.goals = enforceGoalLimit(next.director.goals, next.director.maxActiveGoals);
				break;
			}

			case "gun": {
				const existing = next.director.guns.find(g => g.id === cmd.id);
				if (cmd.op === "fire" || cmd.op === "defuse") {
					if (existing) {
						existing.status = cmd.op === "fire" ? "fired" : "defused";
						existing.resolvedTurn = next.turn;
						if (cmd.op === "fire") next.pacing.payoffDepth += 1;
					}
				} else if (!existing) {
					next.director.guns.push({
						id: cmd.id,
						text: cmd.text,
						plantTurn: next.turn,
						fireWindowMin: cmd.min ?? 2,
						fireWindowMax: cmd.max ?? 5,
						status: "planted",
					});
				}
				break;
			}

			case "ban_phrase": {
				if (!next.director.clicheBanlist.includes(cmd.text)) {
					next.director.clicheBanlist = [...next.director.clicheBanlist, cmd.text].slice(-MAX_CLICHE_BANLIST);
				}
				break;
			}

			case "instruction": {
				next.director.stageInstructions = cmd.text;
				break;
			}
		}
	}

	// 5. Apply momentum decay when in-world time advanced.
	if (minutesElapsed > 0) {
		const hours = minutesElapsed / 60;
		const worldDecay = applyTimeDecay("world", next.worldStates.range, input.baked.world.rangeStates, hours);
		next.worldStates.range = worldDecay.next;
		next.recentBandCrossings.push(...worldDecay.crossings);

		const playerDecay = applyTimeDecay("player", next.playerStates.range, input.baked.player.rangeStates, hours);
		next.playerStates.range = playerDecay.next;
		next.recentBandCrossings.push(...playerDecay.crossings);

		for (const char of Object.values(next.characters)) {
			const tpl = input.baked.characters.find(c => c.id === char.templateId);
			if (!tpl) continue;
			const charDecay = applyTimeDecay(char.id, char.states.range, tpl.rangeStates, hours);
			char.states.range = charDecay.next;
			next.recentBandCrossings.push(...charDecay.crossings);
		}
	}

	// 6. Advance Mask Layer resonance on present characters.
	if (directResonanceDelta !== 0) {
		for (const charId of next.presentCharIds) {
			const char = next.characters[charId];
			if (!char) continue;
			const res = advanceCharacterResonance(char, directResonanceDelta);
			next.characters[charId] = res.instance;
			if (res.layerChanged) {
				chips.push({
					kind: "mask",
					text: `${char.name}: Layer ${res.previousLayer} -> ${res.instance.maskLayer} (${MASK_LAYER_LABELS[res.instance.maskLayer]})`,
				});
			}
		}
	}

	// 7. Transition Slow-Burn Scene Arc stage.
	const prevStage = next.pacing.stage;
	next.pacing = transitionPacingStage(next.pacing, explicitPacingStage);
	if (next.pacing.stage !== prevStage) {
		chips.push({ kind: "pacing", text: `Arc: ${prevStage} -> ${next.pacing.stage}` });
	}

	// 8. Re-evaluate External Rule-Packs and record Bracket-Crossing alerts.
	const activePoi = next.pois[next.activePoiId];
	const presentParticipants: RuleParticipant[] = next.presentCharIds
		.map(id => next.characters[id])
		.filter((c): c is CharacterInstance => Boolean(c))
		.map(c => ({ id: c.id, name: c.name, states: c.states }));

	const relEval = evaluateRelativeRules(input.baked.rulePacks, {
		player: { id: "player", name: input.baked.player.name, states: next.playerStates },
		presentChars: presentParticipants,
		activePoi: activePoi
			? {
					id: activePoi.id,
					name: activePoi.name,
					states: { kv: activePoi.states, range: {} },
				}
			: undefined,
		world: { id: "world", name: input.baked.world.name, states: next.worldStates },
		previousBrackets: next.ruleBrackets,
	});
	next.ruleBrackets = relEval.nextBracketMap;
	for (const crossing of relEval.crossings) {
		chips.push({
			kind: "rule",
			text: `${crossing.packName}: ${crossing.fromLabel} -> ${crossing.toLabel}`,
		});
	}

	next.director.lastEvaluatedTurn = next.turn;
	return { runtime: next, chips, dossier };
}

function normalizeParticipantRef(
	characters: Record<string, CharacterInstance>,
	playerName: string,
	ref: string,
): string {
	const trimmed = ref.trim();
	const lower = trimmed.toLowerCase();
	if (lower === "player" || lower === "user" || (playerName.trim() !== "" && lower === playerName.trim().toLowerCase())) {
		return "player";
	}
	return findCharacter(characters, trimmed)?.id ?? trimmed;
}

function spawnOrUpdateNpc(
	next: RuntimeState,
	chips: ConsequenceChip[],
	npc: {
		id: string;
		name: string;
		entity?: string;
		summary?: string;
		physical?: string;
		role?: string;
	},
): void {
	const existing = next.characters[npc.id] ?? findCharacter(next.characters, npc.name);
	if (existing) {
		if (npc.summary && !existing.overrides.summary) existing.overrides.summary = npc.summary;
		if (npc.physical && !existing.overrides.physical) existing.overrides.physical = npc.physical;
		if (!next.presentCharIds.includes(existing.id)) {
			next.presentCharIds.push(existing.id);
		}
		return;
	}

	const summaryText = npc.summary || (npc.role ? `${npc.role}.` : undefined);
	next.characters[npc.id] = {
		id: npc.id,
		entityId: npc.entity,
		name: npc.name,
		isNpc: true,
		states: { kv: {}, range: {} },
		overrides: {
			summary: summaryText,
			physical: npc.physical,
		},
		thoughts: [],
		psychologicalShifts: [],
		coreMemories: [],
		emotions: ["neutral"],
		goals: [],
		maskLayer: 1,
		resonance: 5,
		discoveries: [],
	};
	if (!next.presentCharIds.includes(npc.id)) {
		next.presentCharIds.push(npc.id);
	}

	const relRes = upsertRelationDossier(next.relations, {
		from: npc.id,
		to: "player",
		role: npc.role || "newly met",
		impression: summaryText || `First encounter with the player.`,
		behavioralStance: "Responds cautiously in character according to role and tone.",
		metricUpdates: [
			{ key: "trust", op: "set", value: 0 },
			{ key: "affection", op: "set", value: 0 },
			{ key: "respect", op: "set", value: 0 },
			{ key: "tension", op: "set", value: 0 },
		],
		turn: next.turn,
	});
	next.relations = relRes.relations;

	chips.push({ kind: "event", text: `NPC entered: ${npc.name}` });
}

function findCharacter(
	characters: Record<string, CharacterInstance>,
	ref: string,
): CharacterInstance | undefined {
	if (characters[ref]) return characters[ref];
	const lower = ref.toLowerCase();
	return Object.values(characters).find(c => c.id.toLowerCase() === lower || c.name.toLowerCase() === lower);
}
