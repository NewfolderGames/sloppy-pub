import { createRng } from "../core/rng";
import { err, ok, type Result } from "../core/types";
import { drawApproachCard } from "../domain/director";
import type { UserDossier } from "../domain/entity";
import type { PacingAction } from "../domain/pacing";
import { applyTurn } from "../domain/reducer";
import { type ConsequenceChip, type ParsedChoice, resolveRuntimeAt, type RuntimeState, type Session } from "../domain/session";
import { parseDirectorXml, parseStoryXml, reflowStreamingDraft } from "../domain/xml";
import type { LlmClient } from "../llm/client";
import { appendDirectorPassSuffix, type AssembledPrompt, assembleSessionPrompt, type PromptAddenda } from "../llm/prompt";
import { type LlmSettings, resolveLlmScope } from "../llm/settings";

export interface TurnPipelineCallbacks {
	onPhaseChange?: (phase: "story" | "director") => void;
	onDraft?: (cleanDraft: string, rawDraft: string, reasoning: string) => void;
}

export interface RunTurnPipelineInput {
	session: Session;
	parentId: string | null;
	client: LlmClient;
	llmSettings: LlmSettings;
	promptAddenda?: PromptAddenda;
	dossier?: UserDossier;
	action?: PacingAction;
	rushDetected?: boolean;
	prefillAssistantText?: string;
	directorExtraContext?: string;
	signal?: AbortSignal;
	callbacks?: TurnPipelineCallbacks;
}

export interface RunTurnPipelineOutput {
	rawContent: string;
	reasoning: string;
	directorRaw: string;
	partial: boolean;
	nextRuntime: RuntimeState;
	chips: ConsequenceChip[];
	choices: ParsedChoice[];
	dossier?: UserDossier;
	assembled: AssembledPrompt;
}

/**
 * Executes the Two-Phase KV-Shared Turn Loop:
 * 1. Phase 1 streams Story Mode XML using Zones 1, 2, and 3 plus active Rule-Pack `logit_bias`.
 * 2. Phase 2 appends the Phase 1 output plus the immutable Director suffix (+ addendum) onto
 *    the exact Phase 1 message prefix so llama.cpp reuses the KV cache.
 */
export async function runTurnPipeline(
	input: RunTurnPipelineInput,
): Promise<Result<RunTurnPipelineOutput>> {
	const baseRuntime = resolveRuntimeAt(input.session, input.parentId);
	const assembled = assembleSessionPrompt({
		session: input.session,
		runtime: baseRuntime,
		addenda: input.promptAddenda,
		dossier: input.dossier,
		maxLoreTokens: input.llmSettings.maxLoreTokens,
		prefillAssistantText: input.prefillAssistantText,
	});

	input.callbacks?.onPhaseChange?.("story");

	const storySettings = resolveLlmScope(input.llmSettings, "session", assembled.bannedTokens);
	const phase1 = await input.client.complete({
		messages: assembled.messages,
		settings: storySettings,
		signal: input.signal,
		callbacks: {
			onText: (_delta, full) => {
				const combined = (input.prefillAssistantText ?? "") + full;
				input.callbacks?.onDraft?.(reflowStreamingDraft(combined), combined, "");
			},
			onReasoning: (_delta, fullReasoning) => {
				const combined = input.prefillAssistantText ?? "";
				input.callbacks?.onDraft?.(reflowStreamingDraft(combined), combined, fullReasoning);
			},
		},
	});

	if (!phase1.ok) return phase1;

	const combinedContent = (input.prefillAssistantText ?? "") + phase1.value.content;
	if (phase1.value.aborted) {
		if (!combinedContent.trim()) {
			return err({ kind: "aborted" });
		}
		const parsedPartial = parseStoryXml(combinedContent);
		const reducedPartial = applyTurn({
			runtime: baseRuntime,
			baked: input.session.baked,
			story: parsedPartial,
			directorCommands: [],
			dossier: input.dossier,
			sessionId: input.session.id,
			action: input.action,
			rushDetected: input.rushDetected,
		});
		return ok({
			rawContent: combinedContent,
			reasoning: phase1.value.reasoning,
			directorRaw: "",
			partial: true,
			nextRuntime: reducedPartial.runtime,
			chips: reducedPartial.chips,
			choices: parsedPartial.choices,
			dossier: reducedPartial.dossier,
			assembled,
		});
	}

	const parsedStory = parseStoryXml(combinedContent);
	let directorRaw = "";
	let directorCommands = parseDirectorXml("").commands;

	if (baseRuntime.director.enabled) {
		input.callbacks?.onPhaseChange?.("director");
		const phase2Messages = appendDirectorPassSuffix(
			assembled.messages,
			combinedContent,
			baseRuntime,
			input.promptAddenda,
			input.directorExtraContext,
		);
		const directorSettings = resolveLlmScope(input.llmSettings, "director");
		const phase2 = await input.client.complete({
			messages: phase2Messages,
			settings: directorSettings,
			signal: input.signal,
		});
		if (phase2.ok && !phase2.value.aborted) {
			directorRaw = phase2.value.content;
			directorCommands = parseDirectorXml(directorRaw).commands;
		}
	}

	const turnRng = createRng(`${input.session.seed}:turn:${baseRuntime.turn + 1}`);
	const drawnCard = baseRuntime.director.enabled
		? drawApproachCard(baseRuntime.director.unpredictability, turnRng)
		: undefined;

	const reduced = applyTurn({
		runtime: baseRuntime,
		baked: input.session.baked,
		story: parsedStory,
		directorCommands,
		dossier: input.dossier,
		sessionId: input.session.id,
		action: input.action,
		rushDetected: input.rushDetected,
		drawnCard,
	});

	return ok({
		rawContent: combinedContent,
		reasoning: phase1.value.reasoning,
		directorRaw,
		partial: false,
		nextRuntime: reduced.runtime,
		chips: reduced.chips,
		choices: parsedStory.choices,
		dossier: reduced.dossier,
		assembled,
	});
}
