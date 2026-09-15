import { useState } from "react";
import type { PacingMode } from "../../domain/pacing";
import { listBranches, type Session, type SyncPolicy } from "../../domain/session";
import { type LuckyEditMode, runBakedFeelingLucky, runFeelingLucky } from "../../engine/lucky";
import { llmClient, luckyRepo, useAppStore } from "../store";
import { BranchSessionModal } from "./BranchSessionModal";
import styles from "./SessionsView.module.css";

export function SessionsView() {
	const sessions = useAppStore(s => s.sessions);
	const activeSessionId = useAppStore(s => s.activeSessionId);
	const worlds = useAppStore(s => s.worlds);
	const characters = useAppStore(s => s.characters);
	const loreBooks = useAppStore(s => s.loreBooks);
	const rulePacks = useAppStore(s => s.rulePacks);
	const entities = useAppStore(s => s.entities);
	const llmSettings = useAppStore(s => s.llmSettings);
	const uiPrefs = useAppStore(s => s.uiPrefs);
	const promptAddenda = useAppStore(s => s.promptAddenda);

	const selectSession = useAppStore(s => s.selectSession);
	const setActiveTab = useAppStore(s => s.setActiveTab);
	const createBakedSession = useAppStore(s => s.createBakedSession);
	const createQuickSession = useAppStore(s => s.createQuickSession);
	const deleteSession = useAppStore(s => s.deleteSession);
	const refreshLibrary = useAppStore(s => s.refreshLibrary);

	const initialWorld = worlds[0];
	const [title, setTitle] = useState("");
	const [worldId, setWorldId] = useState(initialWorld?.id ?? "");
	const [selectedCharIds, setSelectedCharIds] = useState<string[]>(characters.slice(0, 1).map(c => c.id));
	const [selectedLoreIds, setSelectedLoreIds] = useState<string[]>(() => {
		if (initialWorld?.defaultLoreBookIds && initialWorld.defaultLoreBookIds.length > 0) {
			return [...initialWorld.defaultLoreBookIds];
		}
		return loreBooks.map(b => b.id);
	});
	const [selectedRulePackIds, setSelectedRulePackIds] = useState<string[]>(() =>
		rulePacks.filter(p => p.enabled).map(p => p.id),
	);
	const [syncPolicy, setSyncPolicy] = useState<SyncPolicy>("locked");
	const [pacingMode, setPacingMode] = useState<PacingMode>(uiPrefs.defaultPacing);
	const [directorEntityId, setDirectorEntityId] = useState(entities.find(e => e.role === "director")?.id ?? "");

	// Baked Session Feeling Lucky controls
	const [bakedLuckyMode, setBakedLuckyMode] = useState<LuckyEditMode>("surprise");
	const [bakedLuckyRequest, setBakedLuckyRequest] = useState("");
	const [bakedOpeningOverride, setBakedOpeningOverride] = useState("");
	const [bakedLuckyBusy, setBakedLuckyBusy] = useState(false);

	const [quickSeed, setQuickSeed] = useState("");
	const [quickPrompt, setQuickPrompt] = useState("");
	const [luckyBusy, setLuckyBusy] = useState(false);
	const [branchTarget, setBranchTarget] = useState<Session | null>(null);
	const [status, setStatus] = useState<string | null>(null);

	const activeWorld = worlds.find(w => w.id === (worldId || worlds[0]?.id));
	const linkedLoreSet = new Set(activeWorld?.defaultLoreBookIds ?? []);

	const handleWorldChange = (nextWorldId: string) => {
		setWorldId(nextWorldId);
		const picked = worlds.find(w => w.id === nextWorldId);
		if (picked?.defaultLoreBookIds) {
			const validLinked = picked.defaultLoreBookIds.filter(id => loreBooks.some(b => b.id === id));
			setSelectedLoreIds(validLinked);
		} else {
			setSelectedLoreIds([]);
		}
	};

	const toggleId = (setter: React.Dispatch<React.SetStateAction<string[]>>, id: string) => {
		setter(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
	};

	const handleBakedLucky = async () => {
		if (!activeWorld) return;
		setBakedLuckyBusy(true);
		setStatus(null);
		const res = await runBakedFeelingLucky({
			world: activeWorld,
			characters: characters.filter(c => selectedCharIds.includes(c.id)),
			loreBooks: loreBooks.filter(b => selectedLoreIds.includes(b.id)),
			playerName: uiPrefs.player.name,
			currentOpening: bakedOpeningOverride.trim() || activeWorld.openingScene,
			userRequest: bakedLuckyRequest,
			mode: bakedLuckyMode,
			client: llmClient,
			llmSettings,
			promptAddenda,
			historyRepo: luckyRepo,
		});
		setBakedLuckyBusy(false);
		if (res.ok) {
			setBakedOpeningOverride(res.value.outputPrompt);
			await refreshLibrary();
		} else {
			setStatus(res.error.kind === "llm" ? res.error.message : "Baked Feeling Lucky failed.");
		}
	};

	const handleLucky = async () => {
		setLuckyBusy(true);
		setStatus(null);
		const res = await runFeelingLucky({
			seedIdea: quickSeed || "Two guarded people stranded by weather with an unspoken secret.",
			world: activeWorld,
			characters: characters.filter(c => selectedCharIds.includes(c.id)),
			entities,
			loreBooks: loreBooks.filter(b => selectedLoreIds.includes(b.id)),
			playerName: uiPrefs.player.name,
			client: llmClient,
			llmSettings,
			promptAddenda,
			historyRepo: luckyRepo,
		});
		setLuckyBusy(false);
		if (res.ok) {
			setQuickPrompt(res.value.outputPrompt);
			await refreshLibrary();
		} else {
			setStatus(res.error.kind === "llm" ? res.error.message : "Feeling Lucky failed.");
		}
	};

	return (
		<div className={styles.view}>
			{status && <p className={styles.error}>{status}</p>}

			<section className={styles.panel}>
				<h2>Active Sessions</h2>
				{sessions.length === 0
					? <p className={styles.muted}>No saved sessions yet.</p>
					: (
							<div className={styles.list}>
								{sessions.map((s) => {
									const branches = listBranches(s);
									const isCurrent = s.id === activeSessionId;
									return (
										<div
											key={s.id}
											className={`${styles.item} ${isCurrent ? styles.itemActive : ""}`}
										>
											<div className={styles.itemInfo}>
												<strong>{s.title}</strong>
												<span className={styles.muted}>
													World:
													{" "}
													{s.baked.world.name}
													{" "}
													· Lore:
													{" "}
													{s.baked.loreBooks.length}
													{" "}
													· Phase:
													{" "}
													{s.phase ?? "active"}
													{" "}
													· Sync:
													{" "}
													{s.syncPolicy}
													{" "}
													· Branches:
													{" "}
													{branches.length}
													{" "}
													· Chapters:
													{" "}
													{s.chapters.length}
												</span>
											</div>
											<div className={styles.actions}>
												<button
													type="button"
													className={isCurrent ? "bare-btn-primary" : ""}
													onClick={() => {
														void selectSession(s.id).then(() => setActiveTab("chat"));
													}}
												>
													{isCurrent ? "Open" : "Load"}
												</button>
												<button
													type="button"
													onClick={() => setBranchTarget(s)}
												>
													Branch
												</button>
												<button
													type="button"
													className="bare-btn-danger"
													onClick={() => void deleteSession(s.id)}
												>
													Delete
												</button>
											</div>
										</div>
									);
								})}
							</div>
						)}
			</section>

			<section className={styles.panel}>
				<h2>New Baked Session</h2>
				<div className={styles.grid}>
					<label className={styles.field}>
						<span>Session Title</span>
						<input
							type="text"
							value={title}
							placeholder="Optional title"
							onChange={e => setTitle(e.target.value)}
						/>
					</label>
					<label className={styles.field}>
						<span>World</span>
						<select
							value={worldId || worlds[0]?.id || ""}
							onChange={e => handleWorldChange(e.target.value)}
						>
							{worlds.map(w => (
								<option key={w.id} value={w.id}>{w.name}</option>
							))}
						</select>
					</label>
					<label className={styles.field}>
						<span>Pacing Mode</span>
						<select
							value={pacingMode}
							onChange={e => setPacingMode(e.target.value as PacingMode)}
						>
							<option value="slow_burn">Slow-Burn (Recommended)</option>
							<option value="steady">Steady</option>
							<option value="brisk">Brisk</option>
						</select>
					</label>
					<label className={styles.field}>
						<span>Asset Sync Policy</span>
						<select
							value={syncPolicy}
							onChange={e => setSyncPolicy(e.target.value as SyncPolicy)}
						>
							<option value="locked">Locked (Isolated)</option>
							<option value="live">Live (Sync library edits)</option>
							<option value="promote_on_end">Promote on End</option>
						</select>
					</label>
					<label className={styles.field}>
						<span>Director Entity</span>
						<select
							value={directorEntityId}
							onChange={e => setDirectorEntityId(e.target.value)}
						>
							<option value="">Default Director</option>
							{entities.filter(e => e.role === "director").map(d => (
								<option key={d.id} value={d.id}>{d.name}</option>
							))}
						</select>
					</label>
				</div>

				<div className={styles.field}>
					<span>Cast Characters</span>
					<div className={styles.checkWrap}>
						{characters.map(c => (
							<label key={c.id} className={styles.checkItem}>
								<input
									type="checkbox"
									checked={selectedCharIds.includes(c.id)}
									onChange={() => toggleId(setSelectedCharIds, c.id)}
								/>
								<span>{c.name}</span>
							</label>
						))}
					</div>
				</div>

				<div className={styles.field}>
					<span>Lore Books (auto-synced to selected World&apos;s linked lore; customize freely)</span>
					{loreBooks.length === 0
						? <p className={styles.muted}>No LoreBooks in Library yet.</p>
						: (
								<div className={styles.checkWrap}>
									{loreBooks.map(book => (
										<label key={book.id} className={styles.checkItem}>
											<input
												type="checkbox"
												checked={selectedLoreIds.includes(book.id)}
												onChange={() => toggleId(setSelectedLoreIds, book.id)}
											/>
											<span>
												{book.name}
												{linkedLoreSet.has(book.id) ? " (linked)" : ""}
											</span>
										</label>
									))}
								</div>
							)}
				</div>

				<div className={styles.field}>
					<span>External Rule-Packs</span>
					{rulePacks.length === 0
						? <p className={styles.muted}>No Rule-Packs in Library.</p>
						: (
								<div className={styles.checkWrap}>
									{rulePacks.map(pack => (
										<label key={pack.id} className={styles.checkItem}>
											<input
												type="checkbox"
												checked={selectedRulePackIds.includes(pack.id)}
												onChange={() => toggleId(setSelectedRulePackIds, pack.id)}
											/>
											<span>{pack.name}</span>
										</label>
									))}
								</div>
							)}
				</div>

				<div className={styles.field}>
					<span>Optional Baked Session Feeling Lucky (Modify Opening Before Entering)</span>
					<div className={styles.row}>
						<select
							value={bakedLuckyMode}
							onChange={e => setBakedLuckyMode(e.target.value as LuckyEditMode)}
						>
							<option value="tweak">Tweak (Small edit)</option>
							<option value="surprise">Surprise (Twist)</option>
							<option value="rewrite">Rewrite (Full rewrite)</option>
						</select>
						<input
							type="text"
							className={styles.flexInput}
							value={bakedLuckyRequest}
							placeholder="How should Feeling Lucky alter the opening scene?"
							onChange={e => setBakedLuckyRequest(e.target.value)}
						/>
						<button
							type="button"
							disabled={bakedLuckyBusy}
							onClick={() => void handleBakedLucky()}
						>
							{bakedLuckyBusy ? "Reworking..." : "Feeling Lucky"}
						</button>
					</div>
					{bakedOpeningOverride && (
						<textarea
							rows={4}
							value={bakedOpeningOverride}
							onChange={e => setBakedOpeningOverride(e.target.value)}
						/>
					)}
				</div>

				<div>
					<button
						type="button"
						className="bare-btn-primary"
						onClick={() => void createBakedSession({
							title: title.trim() || undefined,
							worldId: worldId || worlds[0]?.id || "",
							characterIds: selectedCharIds,
							loreBookIds: selectedLoreIds,
							rulePackIds: selectedRulePackIds,
							directorEntityId: directorEntityId || undefined,
							syncPolicy,
							pacingMode,
							startingPrompt: bakedOpeningOverride.trim() || undefined,
						})}
					>
						Start Baked Session (Enters Pre-Game Studio)
					</button>
				</div>
			</section>

			<section className={styles.panel}>
				<h2>Quick Load &amp; Feeling Lucky</h2>
				<div className={styles.row}>
					<input
						type="text"
						className={styles.flexInput}
						value={quickSeed}
						placeholder="Brief seed idea for Feeling Lucky (optional)..."
						onChange={e => setQuickSeed(e.target.value)}
					/>
					<button type="button" disabled={luckyBusy} onClick={() => void handleLucky()}>
						{luckyBusy ? "Generating..." : "Feeling Lucky"}
					</button>
				</div>
				<textarea
					rows={4}
					value={quickPrompt}
					placeholder="Paste or generate an opening scene prompt..."
					onChange={e => setQuickPrompt(e.target.value)}
				/>
				<div>
					<button
						type="button"
						className="bare-btn-primary"
						disabled={!quickPrompt.trim()}
						onClick={() => void createQuickSession(quickPrompt, quickSeed.slice(0, 48) || "Quick Story")}
					>
						Quick Load Into Chat
					</button>
				</div>
			</section>

			<BranchSessionModal
				session={branchTarget}
				onClose={() => setBranchTarget(null)}
			/>
		</div>
	);
}
