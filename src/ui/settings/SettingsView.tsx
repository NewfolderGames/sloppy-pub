import { useState } from "react";
import type { PacingMode } from "../../domain/pacing";
import { HARDCODED_DEFAULT_PROMPTS } from "../../llm/prompt";
import { DEFAULT_LLM_SETTINGS, LLM_SCOPES, type LlmScope } from "../../llm/settings";
import { type FontPref, type ThemePref, useAppStore } from "../store";
import styles from "./SettingsView.module.css";

export function SettingsView() {
	const llmSettings = useAppStore(s => s.llmSettings);
	const uiPrefs = useAppStore(s => s.uiPrefs);
	const promptAddenda = useAppStore(s => s.promptAddenda);
	const saveLlmSettings = useAppStore(s => s.saveLlmSettings);
	const saveUiPrefs = useAppStore(s => s.saveUiPrefs);
	const savePromptAddendum = useAppStore(s => s.savePromptAddendum);

	const [host, setHost] = useState(llmSettings.host);
	const [model, setModel] = useState(llmSettings.model);
	const [apiKey, setApiKey] = useState(llmSettings.apiKey ?? "");
	const [temp, setTemp] = useState(String(llmSettings.sampling.temperature ?? 0.75));
	const [maxTokens, setMaxTokens] = useState(String(llmSettings.sampling.max_tokens ?? 1400));
	const [contextBudget, setContextBudget] = useState(String(llmSettings.contextBudget));
	const [maxLoreTokens, setMaxLoreTokens] = useState(String(llmSettings.maxLoreTokens));
	const [thinkingEnabled, setThinkingEnabled] = useState(llmSettings.thinking.default.enabled);
	const [activeScope, setActiveScope] = useState<LlmScope>("session");
	const [savedNotice, setSavedNotice] = useState<string | null>(null);

	const handleSaveLlm = async () => {
		await saveLlmSettings({
			...llmSettings,
			host: host.trim() || DEFAULT_LLM_SETTINGS.host,
			model: model.trim() || "any",
			apiKey: apiKey.trim() || undefined,
			contextBudget: Number(contextBudget) || 65536,
			maxLoreTokens: Number(maxLoreTokens) || 600,
			sampling: {
				...llmSettings.sampling,
				temperature: Number(temp) || 0.75,
				max_tokens: Number(maxTokens) || 1400,
			},
			thinking: {
				...llmSettings.thinking,
				default: { ...llmSettings.thinking.default, enabled: thinkingEnabled },
			},
		});
		setSavedNotice("LLM settings saved to IndexedDB.");
	};

	const activeDefaultPrompt = HARDCODED_DEFAULT_PROMPTS[activeScope];
	const activeAddendum = promptAddenda[activeScope] ?? "";

	return (
		<div className={styles.view}>
			{savedNotice && <div className={styles.notice}>{savedNotice}</div>}

			<section className={styles.panel}>
				<h2>LLM Endpoint &amp; 65K Cache Budget</h2>
				<div className={styles.grid}>
					<label className={styles.field}>
						<span>OpenAI-Compatible Host (llama.cpp)</span>
						<input type="text" value={host} onChange={e => setHost(e.target.value)} />
					</label>
					<label className={styles.field}>
						<span>Model</span>
						<input type="text" value={model} onChange={e => setModel(e.target.value)} />
					</label>
					<label className={styles.field}>
						<span>API Key (optional)</span>
						<input
							type="password"
							value={apiKey}
							onChange={e => setApiKey(e.target.value)}
						/>
					</label>
					<label className={styles.field}>
						<span>Temperature</span>
						<input
							type="number"
							step="0.05"
							value={temp}
							onChange={e => setTemp(e.target.value)}
						/>
					</label>
					<label className={styles.field}>
						<span>Max Output Tokens</span>
						<input
							type="number"
							value={maxTokens}
							onChange={e => setMaxTokens(e.target.value)}
						/>
					</label>
					<label className={styles.field}>
						<span>Context Budget (tokens)</span>
						<input
							type="number"
							value={contextBudget}
							onChange={e => setContextBudget(e.target.value)}
						/>
					</label>
					<label className={styles.field}>
						<span>Max Dynamic Lore Tokens</span>
						<input
							type="number"
							value={maxLoreTokens}
							onChange={e => setMaxLoreTokens(e.target.value)}
						/>
					</label>
				</div>
				<label className={styles.checkRow}>
					<input
						type="checkbox"
						checked={thinkingEnabled}
						onChange={e => setThinkingEnabled(e.target.checked)}
					/>
					<span>Enable model thinking / reasoning_content by default</span>
				</label>
				<div>
					<button
						type="button"
						className="bare-btn-primary"
						onClick={() => void handleSaveLlm()}
					>
						Save LLM Settings
					</button>
				</div>
			</section>

			<section className={styles.panel}>
				<h2>Barebone UI, Spoilers &amp; Slow-Burn Defaults</h2>
				<div className={styles.grid}>
					<label className={styles.field}>
						<span>Theme</span>
						<select
							value={uiPrefs.theme}
							onChange={e => void saveUiPrefs({
								...uiPrefs,
								theme: e.target.value as ThemePref,
							})}
						>
							<option value="system">System</option>
							<option value="light">Light</option>
							<option value="dark">Dark</option>
						</select>
					</label>
					<label className={styles.field}>
						<span>Typography</span>
						<select
							value={uiPrefs.font}
							onChange={e => void saveUiPrefs({
								...uiPrefs,
								font: e.target.value as FontPref,
							})}
						>
							<option value="mono">Monospace (NanumGothicCoding)</option>
							<option value="sans">System Sans</option>
						</select>
					</label>
					<label className={styles.field}>
						<span>Default Pacing Mode</span>
						<select
							value={uiPrefs.defaultPacing}
							onChange={e => void saveUiPrefs({
								...uiPrefs,
								defaultPacing: e.target.value as PacingMode,
							})}
						>
							<option value="slow_burn">Slow-Burn</option>
							<option value="steady">Steady</option>
							<option value="brisk">Brisk</option>
						</select>
					</label>
					<label className={styles.field}>
						<span>Default Player Name</span>
						<input
							type="text"
							value={uiPrefs.player.name}
							onChange={e => void saveUiPrefs({
								...uiPrefs,
								player: { ...uiPrefs.player, name: e.target.value },
							})}
						/>
					</label>
				</div>

				<div className={styles.checkGroup}>
					<label className={styles.checkRow}>
						<input
							type="checkbox"
							checked={uiPrefs.spoilers}
							onChange={e => void saveUiPrefs({
								...uiPrefs,
								spoilers: e.target.checked,
							})}
						/>
						<span>Show Director Spoilers (unfired Chekhov&apos;s guns &amp; secret instructions)</span>
					</label>
					<label className={styles.checkRow}>
						<input
							type="checkbox"
							checked={uiPrefs.hideIntent}
							onChange={e => void saveUiPrefs({
								...uiPrefs,
								hideIntent: e.target.checked,
							})}
						/>
						<span>Zero-Spoiler Mode (hide Director thoughts &amp; goals)</span>
					</label>
				</div>
			</section>

			<section className={styles.panel}>
				<h2>Prompt Profiles (Hardcoded Defaults + Custom Addendum)</h2>
				<div className={styles.tabRow}>
					{LLM_SCOPES.map(scope => (
						<button
							key={scope}
							type="button"
							className={activeScope === scope ? "bare-btn-primary" : ""}
							onClick={() => setActiveScope(scope)}
						>
							{scope}
						</button>
					))}
				</div>

				<details open className={styles.readonlyBox}>
					<summary>
						Default Prompt for
						{" "}
						<code>{activeScope}</code>
						{" "}
						(Hardcoded · Read-Only)
					</summary>
					<pre className={styles.defaultPre}>{activeDefaultPrompt}</pre>
				</details>

				<label className={styles.field}>
					<span>
						Custom Addendum for
						{" "}
						<code>{activeScope}</code>
						{" "}
						(Appended after the hardcoded default prompt)
					</span>
					<textarea
						rows={5}
						value={activeAddendum}
						placeholder={`Optional extra style rules or constraints appended to the hardcoded ${activeScope} prompt...`}
						onChange={e => void savePromptAddendum(activeScope, e.target.value)}
					/>
				</label>
			</section>
		</div>
	);
}
