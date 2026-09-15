import { compileLogitBias } from "../domain/rulepack";

export const LLM_SCOPES = [
	"session",
	"director",
	"direction",
	"prep",
	"green_room",
	"wizard",
	"lucky",
] as const;

export type LlmScope = (typeof LLM_SCOPES)[number];

export interface SamplingSettings {
	temperature?: number;
	top_p?: number;
	min_p?: number;
	repetition_penalty?: number;
	max_tokens?: number;
	stop?: string[];
	logit_bias?: Record<string, number>;
	extra?: Record<string, unknown>;
}

export interface ThinkingSettings {
	enabled: boolean;
	budget_tokens?: number;
	effort?: "low" | "medium" | "high";
}

export interface LlmSettings {
	host: string;
	apiKey?: string;
	model: string;
	contextBudget: number;
	maxLoreTokens: number;
	sampling: SamplingSettings;
	thinking: {
		default: ThinkingSettings;
		session: ThinkingSettings | "inherit";
		director: ThinkingSettings | "inherit";
		direction?: ThinkingSettings | "inherit";
		prep?: ThinkingSettings | "inherit";
		green_room: ThinkingSettings | "inherit";
		wizard: ThinkingSettings | "inherit";
		lucky: ThinkingSettings | "inherit";
	};
	scopes: {
		session: Partial<SamplingSettings> | "inherit";
		director: Partial<SamplingSettings> | "inherit";
		direction?: Partial<SamplingSettings> | "inherit";
		prep?: Partial<SamplingSettings> | "inherit";
		green_room: Partial<SamplingSettings> | "inherit";
		wizard: Partial<SamplingSettings> | "inherit";
		lucky: Partial<SamplingSettings> | "inherit";
	};
}

export interface ResolvedScopeSettings {
	host: string;
	apiKey?: string;
	model: string;
	sampling: SamplingSettings;
	thinking: ThinkingSettings;
}

export const DEFAULT_LLM_SETTINGS: LlmSettings = {
	host: "http://localhost:9931",
	model: "any",
	contextBudget: 65536,
	maxLoreTokens: 600,
	sampling: {
		temperature: 0.75,
		top_p: 0.95,
		min_p: 0.05,
		max_tokens: 1400,
	},
	thinking: {
		default: { enabled: false },
		session: "inherit",
		director: "inherit",
		direction: "inherit",
		prep: "inherit",
		green_room: "inherit",
		wizard: "inherit",
		lucky: "inherit",
	},
	scopes: {
		session: "inherit",
		director: { temperature: 0.35, max_tokens: 1400 },
		direction: { temperature: 0.7, max_tokens: 2048 },
		prep: { temperature: 0.75, max_tokens: 1800 },
		green_room: { temperature: 0.8, max_tokens: 1600 },
		wizard: { temperature: 0.25, max_tokens: 2048 },
		lucky: { temperature: 0.9, max_tokens: 1400 },
	},
};

export function resolveLlmScope(
	settings: LlmSettings,
	scope: LlmScope,
	rulePackBannedTokens: readonly string[] = [],
): ResolvedScopeSettings {
	const scopeSampling = settings.scopes[scope] ?? "inherit";
	const sampling: SamplingSettings = scopeSampling === "inherit"
		? { ...settings.sampling }
		: { ...settings.sampling, ...scopeSampling };

	if ((scope === "session" || scope === "prep") && rulePackBannedTokens.length > 0) {
		sampling.logit_bias = compileLogitBias(rulePackBannedTokens, sampling.logit_bias);
	}

	const scopeThinking = settings.thinking[scope] ?? "inherit";
	const thinking: ThinkingSettings = scopeThinking === "inherit"
		? { ...settings.thinking.default }
		: { ...scopeThinking };

	return {
		host: settings.host.replace(/\/+$/, ""),
		apiKey: settings.apiKey?.trim() ? settings.apiKey.trim() : undefined,
		model: settings.model || "any",
		sampling,
		thinking,
	};
}
