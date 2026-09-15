import { err, ok, type Result } from "../core/types";
import type { ResolvedScopeSettings } from "./settings";

export interface ChatMessage {
	role: "system" | "user" | "assistant" | "tool";
	content: string;
	name?: string;
	tool_call_id?: string;
	tool_calls?: ToolCallRequest[];
}

export interface ToolDefinition {
	type: "function";
	function: {
		name: string;
		description: string;
		parameters: Record<string, unknown>;
	};
}

export interface ToolCallRequest {
	id: string;
	type: "function";
	function: {
		name: string;
		arguments: string;
	};
}

export interface StreamCallbacks {
	onText?: (delta: string, fullText: string) => void;
	onReasoning?: (delta: string, fullReasoning: string) => void;
}

export interface CompletionRequest {
	messages: ChatMessage[];
	settings: ResolvedScopeSettings;
	tools?: ToolDefinition[];
	signal?: AbortSignal;
	callbacks?: StreamCallbacks;
}

export interface CompletionResponse {
	content: string;
	reasoning: string;
	toolCalls: ToolCallRequest[];
	aborted: boolean;
}

export interface LlmClient {
	complete(request: CompletionRequest): Promise<Result<CompletionResponse>>;
}

interface RawSseDelta {
	content?: string | null;
	reasoning_content?: string | null;
	reasoning?: string | null;
	tool_calls?: Array<{
		index?: number;
		id?: string;
		type?: "function";
		function?: {
			name?: string;
			arguments?: string;
		};
	}>;
}

export function normalizeCompletionUrl(host: string): string {
	const trimmed = host.trim().replace(/\/+$/, "");
	if (trimmed.endsWith("/v1/chat/completions")) return trimmed;
	if (trimmed.endsWith("/v1")) return `${trimmed}/chat/completions`;
	return `${trimmed}/v1/chat/completions`;
}

/**
 * Chunk-boundary-safe SSE frame parser for OpenAI-compatible streams.
 * Pass `flush = true` at stream EOF so a trailing frame without `\n\n` is never dropped.
 */
export function parseSseBuffer(buffer: string, flush = false): {
	frames: string[];
	remainder: string;
} {
	const normalized = buffer.replace(/\r\n/g, "\n");
	const parts = normalized.split("\n\n");
	const remainder = flush ? "" : (parts.pop() ?? "");
	const frames: string[] = [];

	for (const part of parts) {
		const dataLines = part
			.split("\n")
			.filter(line => line.startsWith("data:"))
			.map(line => line.slice(5).trim());
		if (dataLines.length > 0) {
			frames.push(dataLines.join("\n"));
		}
	}

	return { frames, remainder };
}

export function createLlmClient(fetchImpl: typeof fetch = fetch): LlmClient {
	return {
		async complete(request: CompletionRequest): Promise<Result<CompletionResponse>> {
			const { settings, messages, tools, signal, callbacks } = request;
			const url = normalizeCompletionUrl(settings.host);

			const body: Record<string, unknown> = {
				model: settings.model,
				messages,
				stream: true,
			};

			const s = settings.sampling;
			if (s.temperature !== undefined) body.temperature = s.temperature;
			if (s.top_p !== undefined) body.top_p = s.top_p;
			if (s.min_p !== undefined) body.min_p = s.min_p;
			if (s.repetition_penalty !== undefined) body.repetition_penalty = s.repetition_penalty;
			if (s.max_tokens !== undefined) body.max_tokens = s.max_tokens;
			if (s.stop && s.stop.length > 0) body.stop = s.stop;
			if (s.logit_bias && Object.keys(s.logit_bias).length > 0) body.logit_bias = s.logit_bias;
			if (s.extra) Object.assign(body, s.extra);

			if (settings.thinking.enabled) {
				if (settings.thinking.effort) body.reasoning_effort = settings.thinking.effort;
				if (settings.thinking.budget_tokens) body.thinking_budget = settings.thinking.budget_tokens;
			} else {
				// Standard llama.cpp / vLLM / SGLang toggle to prevent thinking models from burning max_tokens in reasoning_content.
				body.enable_thinking = false;
				body.chat_template_kwargs = {
					...(typeof body.chat_template_kwargs === "object" && body.chat_template_kwargs !== null
						? (body.chat_template_kwargs as Record<string, unknown>)
						: {}),
					enable_thinking: false,
				};
			}

			if (tools && tools.length > 0) {
				body.tools = tools;
			}

			const headers: Record<string, string> = {
				"Content-Type": "application/json",
			};
			if (settings.apiKey) {
				headers.Authorization = `Bearer ${settings.apiKey}`;
			}

			let content = "";
			let reasoning = "";
			const toolMap = new Map<number, ToolCallRequest>();

			const applyFrames = (frames: readonly string[]) => {
				for (const frame of frames) {
					if (frame === "[DONE]") continue;
					try {
						const parsed = JSON.parse(frame) as {
							choices?: Array<{ delta?: RawSseDelta; message?: RawSseDelta }>;
						};
						const choice = parsed.choices?.[0];
						const delta = choice?.delta ?? choice?.message;
						if (!delta) continue;

						const rDelta = delta.reasoning_content ?? delta.reasoning;
						if (typeof rDelta === "string" && rDelta.length > 0) {
							reasoning += rDelta;
							callbacks?.onReasoning?.(rDelta, reasoning);
						}

						if (typeof delta.content === "string" && delta.content.length > 0) {
							content += delta.content;
							callbacks?.onText?.(delta.content, content);
						}

						if (Array.isArray(delta.tool_calls)) {
							for (const tc of delta.tool_calls) {
								const idx = tc.index ?? 0;
								const existing = toolMap.get(idx) ?? {
									id: tc.id || `call_${idx}`,
									type: "function" as const,
									function: { name: "", arguments: "" },
								};
								if (tc.id) existing.id = tc.id;
								if (tc.function?.name) existing.function.name += tc.function.name;
								if (tc.function?.arguments) existing.function.arguments += tc.function.arguments;
								toolMap.set(idx, existing);
							}
						}
					} catch {
						// Ignore malformed partial JSON frames safely.
					}
				}
			};

			try {
				const response = await fetchImpl(url, {
					method: "POST",
					headers,
					body: JSON.stringify(body),
					signal,
				});

				if (!response.ok) {
					const errBody = await response.text().catch(() => "");
					return err({
						kind: "llm",
						status: response.status,
						message: errBody.trim() || response.statusText || "Request failed",
					});
				}

				const contentType = response.headers.get("content-type") ?? "";
				if (!response.body || contentType.includes("application/json")) {
					const json = (await response.json()) as {
						choices?: Array<{
							message?: {
								content?: string;
								reasoning_content?: string;
								reasoning?: string;
								tool_calls?: ToolCallRequest[];
							};
						}>;
					};
					const msg = json.choices?.[0]?.message;
					content = msg?.content ?? "";
					reasoning = msg?.reasoning_content ?? msg?.reasoning ?? "";
					if (content) callbacks?.onText?.(content, content);
					if (reasoning) callbacks?.onReasoning?.(reasoning, reasoning);
					return ok({
						content,
						reasoning,
						toolCalls: msg?.tool_calls ?? [],
						aborted: false,
					});
				}

				const reader = response.body.getReader();
				const decoder = new TextDecoder();
				let sseBuf = "";

				while (true) {
					const { value, done } = await reader.read();
					if (done) {
						sseBuf += decoder.decode();
						const { frames } = parseSseBuffer(sseBuf, true);
						applyFrames(frames);
						break;
					}
					sseBuf += decoder.decode(value, { stream: true });
					const { frames, remainder } = parseSseBuffer(sseBuf, false);
					sseBuf = remainder;
					applyFrames(frames);
				}

				return ok({
					content,
					reasoning,
					toolCalls: [...toolMap.entries()].sort((a, b) => a[0] - b[0]).map(e => e[1]),
					aborted: false,
				});
			} catch (cause) {
				if (signal?.aborted || (cause instanceof DOMException && cause.name === "AbortError")) {
					return ok({
						content,
						reasoning,
						toolCalls: [...toolMap.values()],
						aborted: true,
					});
				}
				return err({
					kind: "llm",
					message: cause instanceof Error ? cause.message : String(cause),
				});
			}
		},
	};
}
