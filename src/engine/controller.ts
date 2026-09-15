import { createId, deepClone, type DomainError, err, ok, type Result } from "../core/types";
import type { DirectorMode } from "../domain/director";
import { addUserDossierNote, type EntitySoul, formatEntityDossiersForPrompt, recordUserSignal, type UserDossier } from "../domain/entity";
import { detectRushImpulse, type PacingAction, type PacingMode } from "../domain/pacing";
import { applyTurn } from "../domain/reducer";
import { appendTreeNode, type AuthorNote, type ChapterArchive, type DirectionChatMessage, getActiveBranch, type GreenRoomMessage, type InputSender, isSessionPreGame, resolveRuntimeAt, type RuntimeState, selectSiblingBranch, type Session } from "../domain/session";
import { formatRelationDossierSummary } from "../domain/state";
import { parseDirectorXml, parseStoryXml, reflowStreamingDraft } from "../domain/xml";
import type { LlmClient } from "../llm/client";
import { appendDirectorPassSuffix, type AssembledPrompt, assembleSessionPrompt, buildDirectionSystemPrompt, buildPrepMessages, composePromptWithAddendum, defaultAppTriggerPrompt, type PromptAddenda } from "../llm/prompt";
import { type LlmSettings, resolveLlmScope } from "../llm/settings";
import type { Repo, SingletonStore } from "../storage/repo";
import { syncEntityFromSession } from "./ascension";
import { type LuckyEditMode, type LuckyHistoryEntry, runBakedFeelingLucky } from "./lucky";
import { runTurnPipeline } from "./pipeline";

export interface ControllerState {
	session: Session;
	runtime: RuntimeState;
	generating: boolean;
	phase: "idle" | "story" | "director" | "compacting" | "green_room" | "direction" | "prep" | "lucky";
	streamingDraft: string;
	streamingReasoning: string;
	prepProgress?: { current: number; total: number };
	lastError: string | null;
	lastAssembled?: AssembledPrompt;
}

export interface SessionControllerDeps {
	session: Session;
	client: LlmClient;
	sessionRepo: Repo<Session>;
	dossierStore: SingletonStore<UserDossier>;
	entityRepo?: Repo<EntitySoul>;
	luckyRepo?: Repo<LuckyHistoryEntry>;
	getSettings: () => LlmSettings;
	getPromptAddenda?: () => PromptAddenda;
}

export interface SessionController {
	getState(): ControllerState;

	subscribe(listener: () => void): () => void;

	send(content: string, sender?: InputSender): Promise<Result<void>>;

	advanceTurn(action?: PacingAction): Promise<Result<void>>;

	stop(): void;

	resumePartial(nodeId: string): Promise<Result<void>>;

	regenerate(nodeId: string): Promise<Result<void>>;

	editMessage(nodeId: string, nextContent: string): Promise<Result<void>>;

	editAndResend(nodeId: string, nextContent: string): Promise<Result<void>>;

	selectSibling(nodeId: string): Promise<void>;

	askDirector(requestText: string): Promise<Result<void>>;

	impersonate(): Promise<Result<string>>;

	compact(keepRecentCount?: number): Promise<Result<ChapterArchive>>;

	sendGreenRoom(text: string): Promise<Result<GreenRoomMessage>>;

	/** Pre-Game Direction Phase: chat with Director to plan the story before turn 1. */
	sendDirectionMessage(text: string): Promise<Result<DirectionChatMessage>>;

	/** Pre-Game Preparation Phase: pre-generate 1-3 mood-setting messages (zero player dialogue). */
	runPreparation(options: { count: number; instructions?: string }): Promise<Result<number>>;

	/** Pre-Game Baked Feeling Lucky: tweak, surprise, or rewrite opening scene before play. */
	applyLuckyOpening(request: string, mode: LuckyEditMode): Promise<Result<string>>;

	/** Transitions the session from `pregame` into `active` roleplay. */
	enterRoleplay(): Promise<void>;

	updateSteering(patch: {
		pacingMode?: PacingMode;
		directorMode?: DirectorMode;
		directorEnabled?: boolean;
		authorNote?: Partial<AuthorNote>;
	}): Promise<void>;

	inspectPrompt(spoilerRedacted?: boolean): AssembledPrompt;
}

/**
 * Programmatic safety net for Preparation Phase: strips any `<say>` or `<think>`
 * blocks mistakenly attributed to the player character so pre-generated prologue
 * beats never speak or think for the user.
 */
export function sanitizePrepStoryXml(raw: string, playerName: string): string {
	const escapedName = playerName.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const whoAlternation = escapedName ? `(?:player|user|${escapedName})` : "(?:player|user)";
	const pattern = new RegExp(
		`<(say|think)\\b[^>]*\\bwho\\s*=\\s*["']${whoAlternation}["'][^>]*>[\\s\\S]*?<\\/\\1>`,
		"gi",
	);
	return raw.replace(pattern, "").replace(/\n{3,}/g, "\n\n").trim();
}

export function createSessionController(deps: SessionControllerDeps): SessionController {
	let state: ControllerState = {
		session: deepClone(deps.session),
		runtime: resolveRuntimeAt(deps.session),
		generating: false,
		phase: "idle",
		streamingDraft: "",
		streamingReasoning: "",
		lastError: null,
	};

	let abortController: AbortController | null = null;
	const listeners = new Set<() => void>();

	function setState(patch: Partial<ControllerState>): void {
		state = { ...state, ...patch };
		for (const listener of listeners) {
			listener();
		}
	}

	async function persist(nextSession: Session): Promise<void> {
		const nextRuntime = resolveRuntimeAt(nextSession);
		setState({ session: nextSession, runtime: nextRuntime });
		await deps.sessionRepo.save(nextSession);
	}

	async function loadDossier(): Promise<UserDossier> {
		const res = await deps.dossierStore.load();
		if (res.ok) return res.value;
		return {
			updatedAt: new Date().toISOString(),
			preferredPacing: "slow_burn",
			likes: [],
			dislikes: [],
			notes: [],
			signals: {
				oocCount: 0,
				regenerateCount: 0,
				editResendCount: 0,
				continueCount: 0,
				lingerCount: 0,
				observeCount: 0,
				interludeCount: 0,
				rushImpulseCount: 0,
			},
		};
	}

	async function executeAssistantGeneration(options: {
		session: Session;
		parentId: string | null;
		dossier: UserDossier;
		action?: PacingAction;
		rushDetected?: boolean;
		prefillAssistantText?: string;
		replacePartialNodeId?: string;
		directorExtraContext?: string;
	}): Promise<Result<void>> {
		abortController = new AbortController();
		setState({
			generating: true,
			phase: "story",
			streamingDraft: options.prefillAssistantText ?? "",
			streamingReasoning: "",
			lastError: null,
		});

		const result = await runTurnPipeline({
			session: options.session,
			parentId: options.parentId,
			client: deps.client,
			llmSettings: deps.getSettings(),
			promptAddenda: deps.getPromptAddenda?.(),
			dossier: options.dossier,
			action: options.action,
			rushDetected: options.rushDetected,
			prefillAssistantText: options.prefillAssistantText,
			directorExtraContext: options.directorExtraContext,
			signal: abortController.signal,
			callbacks: {
				onPhaseChange: phase => setState({ phase }),
				onDraft: (cleanDraft, _raw, reasoning) => {
					setState({
						streamingDraft: cleanDraft,
						streamingReasoning: reasoning || state.streamingReasoning,
					});
				},
			},
		});

		abortController = null;

		if (!result.ok) {
			const message = result.error.kind === "aborted" ? null : result.error.kind === "llm" ? result.error.message : "Generation failed.";
			setState({
				generating: false,
				phase: "idle",
				streamingDraft: "",
				streamingReasoning: "",
				lastError: message,
			});
			return result;
		}

		const out = result.value;
		let updatedSession: Session = { ...options.session, phase: "active" };

		if (options.replacePartialNodeId && updatedSession.nodes[options.replacePartialNodeId]) {
			const existing = updatedSession.nodes[options.replacePartialNodeId]!;
			updatedSession = {
				...updatedSession,
				nodes: {
					...updatedSession.nodes,
					[existing.id]: {
						...existing,
						content: out.rawContent,
						reasoning: out.reasoning || existing.reasoning,
						directorRaw: out.directorRaw || existing.directorRaw,
						partial: out.partial,
						chips: out.chips,
						choices: out.choices,
						keyframe: deepClone(out.nextRuntime),
						patch: undefined,
					},
				},
				headId: existing.id,
				updatedAt: new Date().toISOString(),
			};
		} else {
			const appended = appendTreeNode(updatedSession, {
				parentId: options.parentId,
				role: "assistant",
				content: out.rawContent,
				reasoning: out.reasoning || undefined,
				directorRaw: out.directorRaw || undefined,
				partial: out.partial,
				chips: out.chips,
				choices: out.choices,
				nextRuntime: out.nextRuntime,
			});
			updatedSession = appended.session;
		}

		if (out.dossier) {
			await deps.dossierStore.save(out.dossier);
		}

		await persist(updatedSession);
		setState({
			generating: false,
			phase: "idle",
			streamingDraft: "",
			streamingReasoning: "",
			lastAssembled: out.assembled,
		});
		return ok(undefined);
	}

	return {
		getState: () => state,

		subscribe(listener: () => void): () => void {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},

		async send(content: string, sender: InputSender = "user"): Promise<Result<void>> {
			const trimmed = content.trim();
			if (!trimmed) return err({
				kind: "invalid",
				issues: [{ path: "content", message: "Message cannot be empty." }],
			});
			if (state.generating) return err({
				kind: "invalid",
				issues: [{ path: "state", message: "Generation already in progress." }],
			});

			let dossier = await loadDossier();
			const rushDetected = detectRushImpulse(trimmed, sender);
			if (sender === "ooc") dossier = recordUserSignal(dossier, "oocCount");
			if (rushDetected) dossier = recordUserSignal(dossier, "rushImpulseCount");
			await deps.dossierStore.save(dossier);

			const activeSession: Session = { ...state.session, phase: "active" };
			const appended = appendTreeNode(activeSession, {
				parentId: activeSession.headId,
				role: "user",
				sender,
				content: trimmed,
			});
			await persist(appended.session);

			return executeAssistantGeneration({
				session: appended.session,
				parentId: appended.node.id,
				dossier,
				rushDetected,
			});
		},

		async advanceTurn(action: PacingAction = "continue"): Promise<Result<void>> {
			if (state.generating) return err({
				kind: "invalid",
				issues: [{ path: "state", message: "Generation already in progress." }],
			});

			let dossier = await loadDossier();
			if (action === "continue") dossier = recordUserSignal(dossier, "continueCount");
			else if (action === "linger") dossier = recordUserSignal(dossier, "lingerCount");
			else if (action === "observe") dossier = recordUserSignal(dossier, "observeCount");
			else if (action === "interlude") dossier = recordUserSignal(dossier, "interludeCount");
			await deps.dossierStore.save(dossier);

			const promptText = defaultAppTriggerPrompt(action, state.session.baked.player.name);
			const activeSession: Session = { ...state.session, phase: "active" };
			const appended = appendTreeNode(activeSession, {
				parentId: activeSession.headId,
				role: "user",
				sender: "app",
				action,
				content: promptText,
			});
			await persist(appended.session);

			return executeAssistantGeneration({
				session: appended.session,
				parentId: appended.node.id,
				dossier,
				action,
			});
		},

		stop(): void {
			abortController?.abort();
		},

		async resumePartial(nodeId: string): Promise<Result<void>> {
			const node = state.session.nodes[nodeId];
			if (!node || !node.partial || node.role !== "assistant" || node.childrenIds.length > 0) {
				return err({
					kind: "invalid",
					issues: [{
						path: "nodeId",
						message: "Only a partial leaf assistant node can be resumed.",
					}],
				});
			}
			const dossier = await loadDossier();
			return executeAssistantGeneration({
				session: state.session,
				parentId: node.parentId,
				dossier,
				prefillAssistantText: node.content,
				replacePartialNodeId: node.id,
			});
		},

		async regenerate(nodeId: string): Promise<Result<void>> {
			const node = state.session.nodes[nodeId];
			if (!node || node.role !== "assistant") {
				return err({ kind: "not_found", entity: "AssistantMessage", id: nodeId });
			}
			let dossier = await loadDossier();
			dossier = recordUserSignal(dossier, "regenerateCount");
			await deps.dossierStore.save(dossier);

			return executeAssistantGeneration({
				session: state.session,
				parentId: node.parentId,
				dossier,
				directorExtraContext: "Note: The user chose to regenerate the previous response. Offer a fresher rhythm or distinct character angle.",
			});
		},

		async editMessage(nodeId: string, nextContent: string): Promise<Result<void>> {
			if (state.generating) {
				return err({
					kind: "invalid",
					issues: [{ path: "state", message: "Generation already in progress." }],
				});
			}
			const trimmed = nextContent.trim();
			if (!trimmed) {
				return err({
					kind: "invalid",
					issues: [{ path: "content", message: "Message cannot be empty." }],
				});
			}
			const existing = state.session.nodes[nodeId];
			if (!existing) {
				return err({ kind: "not_found", entity: "MessageNode", id: nodeId });
			}

			const updatedNode = { ...existing, content: trimmed };
			if (existing.role === "assistant") {
				updatedNode.choices = parseStoryXml(trimmed).choices;
			}

			const now = new Date().toISOString();
			let nextBaked = state.session.baked;
			if (isSessionPreGame(state.session) && existing.parentId === null && existing.role === "assistant") {
				nextBaked = {
					...state.session.baked,
					world: {
						...state.session.baked.world,
						openingScene: trimmed,
					},
				};
			}

			const nextSession: Session = {
				...state.session,
				baked: nextBaked,
				nodes: {
					...state.session.nodes,
					[nodeId]: updatedNode,
				},
				updatedAt: now,
			};
			await persist(nextSession);
			return ok(undefined);
		},

		async editAndResend(nodeId: string, nextContent: string): Promise<Result<void>> {
			const node = state.session.nodes[nodeId];
			if (!node || node.role !== "user") {
				return err({ kind: "not_found", entity: "UserMessage", id: nodeId });
			}
			let dossier = await loadDossier();
			dossier = recordUserSignal(dossier, "editResendCount");
			await deps.dossierStore.save(dossier);

			const sender = node.sender ?? "user";
			const rushDetected = detectRushImpulse(nextContent, sender);
			const appended = appendTreeNode(state.session, {
				parentId: node.parentId,
				role: "user",
				sender,
				action: node.action,
				content: nextContent.trim(),
			});
			await persist(appended.session);

			return executeAssistantGeneration({
				session: appended.session,
				parentId: appended.node.id,
				dossier,
				action: node.action,
				rushDetected,
			});
		},

		async selectSibling(nodeId: string): Promise<void> {
			if (state.generating) return;
			const switched = selectSiblingBranch(state.session, nodeId);
			await persist(switched);
		},

		async askDirector(requestText: string): Promise<Result<void>> {
			const trimmed = requestText.trim();
			if (!trimmed) return err({
				kind: "invalid",
				issues: [{ path: "request", message: "Feedback cannot be empty." }],
			});

			const nextRuntime = deepClone(state.runtime);
			const reqId = createId("dreq");
			nextRuntime.director.requests.push({
				id: reqId,
				turn: nextRuntime.turn,
				text: trimmed,
			});
			nextRuntime.director.stageInstructions = nextRuntime.director.stageInstructions
				? `${nextRuntime.director.stageInstructions}\nUser Ask-the-Director request: ${trimmed}`
				: `User Ask-the-Director request: ${trimmed}`;

			let dossier = await loadDossier();
			dossier = addUserDossierNote(dossier, "steering", `Asked Director: ${trimmed}`, state.session.id);
			await deps.dossierStore.save(dossier);

			const updatedSession = applyRuntimeSteeringRebase(state.session, nextRuntime);
			await persist(updatedSession);
			return ok(undefined);
		},

		async impersonate(): Promise<Result<string>> {
			const assembled = assembleSessionPrompt({
				session: state.session,
				runtime: state.runtime,
				addenda: deps.getPromptAddenda?.(),
				maxLoreTokens: deps.getSettings().maxLoreTokens,
			});
			const settings = resolveLlmScope(deps.getSettings(), "session");
			const res = await deps.client.complete({
				messages: [
					...assembled.messages,
					{
						role: "user",
						content: `Draft one concise, grounded in-character reply (2-4 sentences) from ${state.session.baked.player.name}'s perspective that fits the slow-burn mood. Output plain text only without XML tags.`,
					},
				],
				settings: { ...settings, sampling: { ...settings.sampling, max_tokens: 260 } },
			});
			if (!res.ok) return res;
			return ok(res.value.content.trim());
		},

		async compact(keepRecentCount = 4): Promise<Result<ChapterArchive>> {
			const branch = getActiveBranch(state.session);
			if (branch.length <= keepRecentCount) {
				return err({
					kind: "invalid",
					issues: [{
						path: "compact",
						message: "Not enough turns to compact into a chapter.",
					}],
				});
			}

			setState({ generating: true, phase: "compacting", lastError: null });
			const toArchive = branch.slice(0, branch.length - keepRecentCount);
			const transcript = toArchive
				.map(n => `${n.role === "user" ? state.session.baked.player.name : "Story"}: ${n.content}`)
				.join("\n\n");

			const settings = resolveLlmScope(deps.getSettings(), "director");
			const res = await deps.client.complete({
				messages: [
					{
						role: "system",
						content: "Summarize the following roleplay chapter into a short title on line 1 (`Title: ...`) and a cohesive 1-2 paragraph narrative summary preserving pinned facts, character trust shifts, and unresolved threads.",
					},
					{ role: "user", content: transcript },
				],
				settings,
			});

			setState({ generating: false, phase: "idle" });
			if (!res.ok) return res;

			const lines = res.value.content.trim().split("\n");
			const titleMatch = lines[0]?.match(/^title:\s*(.+)$/i);
			const title = titleMatch ? titleMatch[1]!.trim() : `Chapter ${state.session.chapters.length + 1}`;
			const summary = titleMatch ? lines.slice(1).join("\n").trim() : res.value.content.trim();

			const chapter: ChapterArchive = {
				id: createId("chap"),
				index: state.session.chapters.length + 1,
				title,
				summary,
				keyShifts: state.runtime.events.filter(e => e.pinned).map(e => e.text),
				archivedNodes: deepClone(toArchive),
				createdAt: new Date().toISOString(),
			};

			const kept = branch.slice(branch.length - keepRecentCount);
			const newRootRuntime = resolveRuntimeAt(state.session, toArchive[toArchive.length - 1]!.id);
			const nextNodes: Record<string, typeof branch[number]> = {};
			let prevId: string | null = null;
			for (let i = 0; i < kept.length; i++) {
				const oldNode = kept[i]!;
				const cloned = deepClone(oldNode);
				cloned.parentId = prevId;
				cloned.childrenIds = i < kept.length - 1 ? [kept[i + 1]!.id] : [];
				if (i === 0) {
					cloned.keyframe = resolveRuntimeAt(state.session, oldNode.id);
					cloned.patch = undefined;
				}
				nextNodes[cloned.id] = cloned;
				prevId = cloned.id;
			}

			const nextSession: Session = {
				...state.session,
				rootRuntime: newRootRuntime,
				nodes: nextNodes,
				rootNodeIds: kept[0] ? [kept[0].id] : [],
				headId: kept[kept.length - 1]?.id ?? null,
				chapters: [...state.session.chapters, chapter],
				updatedAt: new Date().toISOString(),
			};

			if (deps.entityRepo) {
				for (const soul of Object.values(nextSession.baked.castEntities)) {
					await syncEntityFromSession(soul, nextSession, summary, deps.entityRepo);
				}
				if (nextSession.baked.directorEntity) {
					await syncEntityFromSession(nextSession.baked.directorEntity, nextSession, summary, deps.entityRepo);
				}
			}

			await persist(nextSession);
			return ok(chapter);
		},

		async sendGreenRoom(text: string): Promise<Result<GreenRoomMessage>> {
			const trimmed = text.trim();
			if (!trimmed) return err({
				kind: "invalid",
				issues: [{ path: "text", message: "Message cannot be empty." }],
			});

			const userMsg: GreenRoomMessage = {
				id: createId("gr"),
				speaker: "You",
				role: "user",
				content: trimmed,
				createdAt: new Date().toISOString(),
			};

			const castSummary = Object.values(state.runtime.characters)
				.map((c) => {
					const playerRel = state.runtime.relations.find(r => r.from === c.id && r.to === "player");
					const relHint = playerRel ? ` — ${formatRelationDossierSummary(playerRel, state.session.baked.player.name)}` : "";
					return `${c.name} (Layer ${c.maskLayer}/4, emotions: ${c.emotions.join(", ")})${relHint}`;
				})
				.join("\n");

			const directorDossier = state.session.baked.directorEntity
				? formatEntityDossiersForPrompt(state.session.baked.directorEntity)
				: "";

			setState({ generating: true, phase: "green_room", lastError: null });
			const systemHeader = composePromptWithAddendum("green_room", deps.getPromptAddenda?.());
			const settings = resolveLlmScope(deps.getSettings(), "green_room");

			const res = await deps.client.complete({
				messages: [
					{
						role: "system",
						content: [
							systemHeader,
							`Director: ${state.runtime.director.personaName} (${state.runtime.director.personaStyle})`,
							directorDossier ? `Director Entity Dossier:\n${directorDossier}` : "",
							`Cast & Player Dossiers:\n${castSummary || "None"}`,
							`Current Scene Arc: ${state.runtime.pacing.stage} (${state.runtime.pacing.mode})`,
						].filter(Boolean).join("\n\n"),
					},
					...state.session.greenRoom.slice(-12).map(m => ({
						role: m.role,
						content: m.content,
					})),
					{ role: "user", content: trimmed },
				],
				settings,
			});

			setState({ generating: false, phase: "idle" });
			if (!res.ok) return res as Result<never, DomainError>;

			const replyMsg: GreenRoomMessage = {
				id: createId("gr"),
				speaker: state.runtime.director.personaName,
				role: "assistant",
				content: res.value.content.trim(),
				createdAt: new Date().toISOString(),
			};

			let nextSession: Session = {
				...state.session,
				greenRoom: [...state.session.greenRoom, userMsg, replyMsg],
				updatedAt: replyMsg.createdAt,
			};

			const consensusMatch = replyMsg.content.match(/consensus:\s*(.+)$/im);
			if (consensusMatch && consensusMatch[1]) {
				const consensus = consensusMatch[1].trim();
				const nextRuntime = deepClone(state.runtime);
				nextRuntime.director.stageInstructions = nextRuntime.director.stageInstructions
					? `${nextRuntime.director.stageInstructions}\nGreen Room consensus: ${consensus}`
					: `Green Room consensus: ${consensus}`;
				nextSession = applyRuntimeSteeringRebase(nextSession, nextRuntime);

				const dossier = await loadDossier();
				await deps.dossierStore.save(addUserDossierNote(dossier, "steering", `Green Room: ${consensus}`, nextSession.id));
			}

			await persist(nextSession);
			return ok(replyMsg);
		},

		async sendDirectionMessage(text: string): Promise<Result<DirectionChatMessage>> {
			const trimmed = text.trim();
			if (!trimmed) return err({
				kind: "invalid",
				issues: [{ path: "text", message: "Message cannot be empty." }],
			});
			if (!isSessionPreGame(state.session)) {
				return err({
					kind: "invalid",
					issues: [{
						path: "phase",
						message: "Direction Phase is only available before entering active roleplay.",
					}],
				});
			}
			if (state.generating) return err({
				kind: "invalid",
				issues: [{ path: "state", message: "Generation already in progress." }],
			});

			const existingChat = state.session.directionChat ?? [];
			const userMsg: DirectionChatMessage = {
				id: createId("dir"),
				role: "user",
				content: trimmed,
				createdAt: new Date().toISOString(),
			};

			setState({
				generating: true,
				phase: "direction",
				streamingDraft: "",
				streamingReasoning: "",
				lastError: null,
			});
			abortController = new AbortController();
			const systemPrompt = buildDirectionSystemPrompt(
				state.session,
				state.runtime,
				deps.getPromptAddenda?.(),
			);
			const settings = resolveLlmScope(deps.getSettings(), "direction");

			const res = await deps.client.complete({
				messages: [
					{ role: "system", content: systemPrompt },
					...existingChat.slice(-14).map(m => ({ role: m.role, content: m.content })),
					{ role: "user", content: trimmed },
				],
				settings,
				signal: abortController.signal,
				callbacks: {
					onText: (_delta, full) => {
						setState({ streamingDraft: full });
					},
					onReasoning: (_delta, fullReasoning) => {
						setState({ streamingReasoning: fullReasoning });
					},
				},
			});

			abortController = null;
			setState({
				generating: false,
				phase: "idle",
				streamingDraft: "",
				streamingReasoning: "",
			});
			if (!res.ok) return res as Result<never, DomainError>;

			const rawReply = res.value.content.trim();
			const reasoningText = res.value.reasoning.trim();

			if (!rawReply && !reasoningText) {
				if (res.value.aborted) {
					return err({ kind: "aborted" });
				}
				return err({
					kind: "llm",
					message: "Director returned an empty response. Check your LLM server logs, model template, or Max Output Tokens.",
				});
			}

			// Strip inline <think>...</think> if the model emitted raw think tags into content instead of reasoning_content.
			const inlineThinkMatches = [...rawReply.matchAll(/<think\b[^>]*>([\s\S]*?)<\/think>/gi)]
				.map(m => m[1]?.trim())
				.filter((s): s is string => Boolean(s));
			const combinedReasoning = [reasoningText, ...inlineThinkMatches].filter(Boolean).join("\n\n") || undefined;
			const withoutThink = rawReply
				.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, "")
				.replace(/<think\b[^>]*>[\s\S]*$/gi, "")
				.trim();

			const parsedDirectives = parseDirectorXml(withoutThink);

			// Strip emitted Director XML command tags from the visible Director reply text.
			const strippedProse = withoutThink
				.replace(/<(?:goal|gun|hook|user_note|instruction|thought|pacing|scene|time|poi|state|relation|emotion|event|quest|ban_phrase)\b[^>]*>[\s\S]*?<\/(?:goal|gun|hook|user_note|instruction|thought|pacing|scene|time|poi|state|relation|emotion|event|quest|ban_phrase)>/gi, "")
				.replace(/<(?:goal|gun|hook|scene|time|poi|pacing|quest)\b[^>]*\/>/gi, "")
				.trim();

			let cleanReply = strippedProse;
			if (!cleanReply) {
				if (parsedDirectives.commands.length > 0) {
					const summaryParts = parsedDirectives.commands.map(c => c.kind);
					cleanReply = `Recorded pre-game direction (${summaryParts.join(", ")}).`;
				} else if (combinedReasoning) {
					cleanReply = "[Director spent its output tokens in Thinking without writing a final reply. Expand Thinking below or raise Max Output Tokens / disable thinking in Settings.]";
				} else {
					cleanReply = withoutThink || rawReply;
				}
			}

			const assistantMsg: DirectionChatMessage = {
				id: createId("dir"),
				role: "assistant",
				content: cleanReply,
				reasoning: combinedReasoning,
				createdAt: new Date().toISOString(),
			};

			let nextRuntime = deepClone(state.runtime);
			let dossier = await loadDossier();

			if (parsedDirectives.commands.length > 0) {
				const reduced = applyTurn({
					runtime: nextRuntime,
					baked: state.session.baked,
					story: { blocks: [], choices: [], thoughts: [], spawnedNpcs: [], issues: [] },
					directorCommands: parsedDirectives.commands,
					dossier,
					sessionId: state.session.id,
				});
				// Keep turn counter at 0 during pre-game planning so Turn 1 stays Turn 1.
				reduced.runtime.turn = state.runtime.turn;
				nextRuntime = reduced.runtime;
				if (reduced.dossier) dossier = reduced.dossier;
			}

			// Always preserve user's direction request in directionBrief and Stage Instructions.
			const updatedBriefLines = [
				state.session.directionBrief?.trim() || "",
				`- User Direction: ${trimmed}`,
			].filter(Boolean);
			const nextBrief = updatedBriefLines.join("\n");

			if (!nextRuntime.director.stageInstructions.includes(trimmed)) {
				nextRuntime.director.stageInstructions = nextRuntime.director.stageInstructions
					? `${nextRuntime.director.stageInstructions}\nPre-Game Direction: ${trimmed}`
					: `Pre-Game Direction: ${trimmed}`;
			}

			dossier = addUserDossierNote(dossier, "steering", `Pre-Game Direction: ${trimmed}`, state.session.id);
			await deps.dossierStore.save(dossier);

			let nextSession: Session = {
				...state.session,
				directionChat: [...existingChat, userMsg, assistantMsg],
				directionBrief: nextBrief,
				updatedAt: assistantMsg.createdAt,
			};
			nextSession = applyRuntimeSteeringRebase(nextSession, nextRuntime);
			await persist(nextSession);
			return ok(assistantMsg);
		},

		async runPreparation(options: {
			count: number;
			instructions?: string;
		}): Promise<Result<number>> {
			if (!isSessionPreGame(state.session)) {
				return err({
					kind: "invalid",
					issues: [{
						path: "phase",
						message: "Preparation Phase is only available before entering active roleplay.",
					}],
				});
			}
			if (state.generating) return err({
				kind: "invalid",
				issues: [{ path: "state", message: "Generation already in progress." }],
			});

			const totalBeats = Math.min(16, Math.max(1, Math.round(options.count)));
			let workingSession = state.session;
			let generatedCount = 0;

			for (let beat = 1; beat <= totalBeats; beat++) {
				abortController = new AbortController();
				setState({
					generating: true,
					phase: "prep",
					prepProgress: { current: beat, total: totalBeats },
					streamingDraft: "",
					streamingReasoning: "",
					lastError: null,
				});

				const currentRuntime = resolveRuntimeAt(workingSession);
				const prepMessages = buildPrepMessages({
					session: workingSession,
					runtime: currentRuntime,
					beatIndex: beat,
					totalBeats,
					instructions: options.instructions,
					addenda: deps.getPromptAddenda?.(),
				});

				const prepSettings = resolveLlmScope(deps.getSettings(), "prep");
				const res = await deps.client.complete({
					messages: prepMessages,
					settings: prepSettings,
					signal: abortController.signal,
					callbacks: {
						onText: (_delta, full) => {
							setState({ streamingDraft: reflowStreamingDraft(full) });
						},
						onReasoning: (_delta, fullReasoning) => {
							setState({ streamingReasoning: fullReasoning });
						},
					},
				});

				const wasAborted = abortController.signal.aborted;
				abortController = null;
				if (!res.ok) {
					setState({
						generating: false,
						phase: "idle",
						prepProgress: undefined,
						streamingDraft: "",
						streamingReasoning: "",
						lastError: res.error.kind === "llm" ? res.error.message : "Preparation failed.",
					});
					return res;
				}
				if (res.value.aborted || wasAborted) break;

				const sanitized = sanitizePrepStoryXml(res.value.content, workingSession.baked.player.name);
				if (!sanitized) {
					setState({
						generating: false,
						phase: "idle",
						prepProgress: undefined,
						streamingDraft: "",
						streamingReasoning: "",
						lastError: `Preparation beat ${beat} returned empty content.`,
					});
					return err({
						kind: "llm",
						message: `Preparation beat ${beat} returned empty content.`,
					});
				}
				const parsedStory = parseStoryXml(sanitized);

				// Optional Phase 2 extraction to keep POI/time/hooks/emotions synced with prologue beats.
				let directorRaw = "";
				let directorCommands = parseDirectorXml("").commands;
				if (currentRuntime.director.enabled) {
					const dirMessages = appendDirectorPassSuffix(
						prepMessages,
						sanitized,
						currentRuntime,
						deps.getPromptAddenda?.(),
						"Pre-Game Preparation beat completed. Extract initial scene mood, hooks, and character state shifts without advancing past Establish.",
					);
					const dirRes = await deps.client.complete({
						messages: dirMessages,
						settings: resolveLlmScope(deps.getSettings(), "director"),
					});
					if (dirRes.ok && !dirRes.value.aborted) {
						directorRaw = dirRes.value.content;
						directorCommands = parseDirectorXml(directorRaw).commands;
					}
				}

				const dossier = await loadDossier();
				const reduced = applyTurn({
					runtime: currentRuntime,
					baked: workingSession.baked,
					story: parsedStory,
					directorCommands,
					dossier,
					sessionId: workingSession.id,
				});
				if (reduced.dossier) await deps.dossierStore.save(reduced.dossier);

				const appended = appendTreeNode(workingSession, {
					parentId: workingSession.headId,
					role: "assistant",
					content: sanitized,
					reasoning: res.value.reasoning || undefined,
					directorRaw: directorRaw || undefined,
					isPrep: true,
					chips: reduced.chips,
					choices: parsedStory.choices,
					nextRuntime: reduced.runtime,
				});
				workingSession = { ...appended.session, phase: "pregame" };
				await persist(workingSession);
				generatedCount += 1;
			}

			setState({
				generating: false,
				phase: "idle",
				prepProgress: undefined,
				streamingDraft: "",
				streamingReasoning: "",
			});
			return ok(generatedCount);
		},

		async applyLuckyOpening(request: string, mode: LuckyEditMode): Promise<Result<string>> {
			if (!isSessionPreGame(state.session)) {
				return err({
					kind: "invalid",
					issues: [{
						path: "phase",
						message: "Baked Feeling Lucky is only available before entering active roleplay.",
					}],
				});
			}
			if (state.generating) return err({
				kind: "invalid",
				issues: [{ path: "state", message: "Generation already in progress." }],
			});

			setState({ generating: true, phase: "lucky", lastError: null });
			const branch = getActiveBranch(state.session);
			const currentOpening = branch[0]?.content ?? state.session.baked.world.openingScene;

			const res = await runBakedFeelingLucky({
				world: state.session.baked.world,
				characters: state.session.baked.characters,
				loreBooks: state.session.baked.loreBooks,
				playerName: state.session.baked.player.name,
				currentOpening,
				directionBrief: state.session.directionBrief,
				userRequest: request,
				mode,
				client: deps.client,
				llmSettings: deps.getSettings(),
				promptAddenda: deps.getPromptAddenda?.(),
				historyRepo: deps.luckyRepo,
			});

			setState({ generating: false, phase: "idle" });
			if (!res.ok) {
				setState({ lastError: res.error.kind === "llm" ? res.error.message : "Feeling Lucky failed." });
				return res;
			}

			const newOpening = res.value.outputPrompt;
			// Create a non-destructive sibling root opening node so the original opening stays accessible via `< 1/2 >`.
			const appended = appendTreeNode(state.session, {
				parentId: null,
				role: "assistant",
				content: newOpening,
				branchName: `Lucky (${mode})`,
				nextRuntime: deepClone(state.runtime),
			});
			const nextSession: Session = {
				...appended.session,
				phase: "pregame",
				baked: {
					...appended.session.baked,
					world: {
						...appended.session.baked.world,
						openingScene: newOpening,
					},
				},
			};
			await persist(nextSession);
			return ok(newOpening);
		},

		async enterRoleplay(): Promise<void> {
			if (state.session.phase === "active") return;
			const nextSession: Session = {
				...state.session,
				phase: "active",
				updatedAt: new Date().toISOString(),
			};
			await persist(nextSession);
		},

		async updateSteering(patch): Promise<void> {
			const nextRuntime = deepClone(state.runtime);
			if (patch.pacingMode) nextRuntime.pacing.mode = patch.pacingMode;
			if (patch.directorMode) nextRuntime.director.mode = patch.directorMode;
			if (patch.directorEnabled !== undefined) nextRuntime.director.enabled = patch.directorEnabled;
			if (patch.authorNote) {
				nextRuntime.authorNote = { ...nextRuntime.authorNote, ...patch.authorNote };
			}
			const rebased = applyRuntimeSteeringRebase(state.session, nextRuntime);
			await persist(rebased);
		},

		inspectPrompt(spoilerRedacted = true): AssembledPrompt {
			return assembleSessionPrompt({
				session: state.session,
				runtime: state.runtime,
				addenda: deps.getPromptAddenda?.(),
				maxLoreTokens: deps.getSettings().maxLoreTokens,
				spoilerRedacted,
			});
		},
	};
}

/**
 * Steering Rebase: updates runtime guidance at the active cursor node without
 * mutating sibling branches' historical runtime snapshots.
 */
function applyRuntimeSteeringRebase(session: Session, nextRuntime: RuntimeState): Session {
	if (!session.headId || !session.nodes[session.headId]) {
		return {
			...session,
			rootRuntime: deepClone(nextRuntime),
			updatedAt: new Date().toISOString(),
		};
	}

	const head = session.nodes[session.headId]!;
	return {
		...session,
		nodes: {
			...session.nodes,
			[head.id]: {
				...head,
				keyframe: deepClone(nextRuntime),
				patch: undefined,
			},
		},
		updatedAt: new Date().toISOString(),
	};
}
