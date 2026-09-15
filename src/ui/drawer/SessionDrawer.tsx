import { useMemo, useState } from "react";
import { type CharacterInstance, MASK_LAYER_LABELS, npcToCharacterTemplate } from "../../domain/cast";
import { redactDirector } from "../../domain/director";
import { type PacingMode, sanitizeHookText, SCENE_ARC_LABELS, SCENE_ARC_ORDER } from "../../domain/pacing";
import { exportSessionMarkdown } from "../../domain/session";
import { findRangeBand } from "../../domain/state";
import { formatScopedPoiContext } from "../../domain/world";
import { ascendToEntity } from "../../engine/ascension";
import { BranchSessionModal } from "../sessions/BranchSessionModal";
import { entityRepo, llmClient, useAppStore } from "../store";
import styles from "./SessionDrawer.module.css";

export function SessionDrawer() {
	const isOpen = useAppStore(s => s.isDrawerOpen);
	const drawerTab = useAppStore(s => s.drawerTab);
	const setDrawerOpen = useAppStore(s => s.setDrawerOpen);
	const controller = useAppStore(s => s.controller);
	const ctrlState = useAppStore(s => s.controllerState);
	const uiPrefs = useAppStore(s => s.uiPrefs);
	const llmSettings = useAppStore(s => s.llmSettings);
	const dossier = useAppStore(s => s.dossier);
	const saveCharacter = useAppStore(s => s.saveCharacter);
	const refreshLibrary = useAppStore(s => s.refreshLibrary);

	const [askInput, setAskInput] = useState("");
	const [statusMsg, setStatusMsg] = useState<string | null>(null);
	const [ascendingId, setAscendingId] = useState<string | null>(null);
	const [branchOpen, setBranchOpen] = useState(false);

	const assembled = useMemo(
		() => {
			if (!controller || !ctrlState || !isOpen || (drawerTab !== "prompt" && drawerTab !== "rules")) {
				return null;
			}
			return controller.inspectPrompt(!uiPrefs.spoilers);
		},
		[controller, ctrlState, isOpen, drawerTab, uiPrefs.spoilers],
	);

	if (!isOpen || !controller || !ctrlState) return null;

	const { session, runtime } = ctrlState;
	const poiScoped = formatScopedPoiContext(runtime.pois, runtime.activePoiId);
	const directorView = redactDirector(runtime.director, {
		spoilers: uiPrefs.spoilers,
		hideIntent: uiPrefs.hideIntent,
	});

	const handleAscend = async (char: CharacterInstance) => {
		setAscendingId(char.id);
		const res = await ascendToEntity({
			character: char,
			session,
			client: llmClient,
			llmSettings,
			entityRepo,
		});
		setAscendingId(null);
		if (res.ok) {
			await refreshLibrary();
			setStatusMsg(`${char.name} ascended into global Entity roster.`);
		} else {
			setStatusMsg(`Ascension failed: ${res.error.kind === "llm" ? res.error.message : res.error.kind}`);
		}
	};

	const handleCompact = async () => {
		const res = await controller.compact(4);
		if (res.ok) {
			setStatusMsg(`Archived Chapter ${res.value.index}: ${res.value.title}`);
		} else {
			setStatusMsg(res.error.kind === "invalid" ? res.error.issues[0]?.message ?? "Cannot compact yet." : "Compaction failed.");
		}
	};

	const handleExportMd = () => {
		const md = exportSessionMarkdown(session, {
			includeOoc: false,
			includeApp: false,
			includeChapters: true,
		});
		void navigator.clipboard?.writeText(md);
		setStatusMsg("Copied story Markdown transcript to clipboard.");
	};

	const handleSaveNpcAsCharacter = async (npc: CharacterInstance) => {
		const template = npcToCharacterTemplate(npc, {
			relations: runtime.relations,
			worldName: session.baked.world.name,
		});
		await saveCharacter(template);
		setStatusMsg(`Saved NPC "${npc.name}" as a standalone Character asset (active session untouched).`);
	};

	const allCharacters = Object.values(runtime.characters);
	const castMembers = allCharacters.filter(c => !c.isNpc);
	const sessionNpcs = allCharacters.filter(c => c.isNpc);

	const renderCharacterCard = (char: CharacterInstance) => {
		const tpl = session.baked.characters.find(c => c.id === char.templateId);
		const isPresent = runtime.presentCharIds.includes(char.id);
		const summaryText = char.overrides.summary || tpl?.summary;
		const rels = [...runtime.relations.filter(r => r.from === char.id)].sort((a, b) =>
			a.to === "player" ? -1 : b.to === "player" ? 1 : 0,
		);
		const charStateItems = [
			...Object.entries(char.states.kv).map(([k, v]) => ({ k, v })),
			...Object.entries(char.states.range).map(([k, v]) => {
				const def = tpl?.rangeStates.find(d => d.key === k);
				const band = def ? findRangeBand(def, v) : undefined;
				return { k, v: band ? `${v} (${band.label})` : String(v) };
			}),
		];

		return (
			<div key={char.id} className={styles.card}>
				<div className={styles.cardHead}>
					<div className={styles.titleGroup}>
						<strong>{char.name}</strong>
						{char.isNpc && <span className={styles.badgeNpc}>NPC</span>}
						<span
							className={styles.badge}
						>
							{isPresent ? "In Scene" : "Off-Screen"}
						</span>
					</div>
					<span className={styles.meta}>
						Layer
						{" "}
						{char.maskLayer}
						/4 ·
						{" "}
						{MASK_LAYER_LABELS[char.maskLayer]}
					</span>
				</div>
				<div className={styles.meterTrack} title={`Resonance ${char.resonance}/100`}>
					<div className={styles.meterFill} style={{ width: `${char.resonance}%` }} />
				</div>
				{summaryText && <p className={styles.meta}>{summaryText}</p>}
				{char.overrides.physical && (
					<p className={styles.muted}>
						Appearance:
						{" "}
						{char.overrides.physical}
					</p>
				)}
				<p className={styles.muted}>
					Emotions:
					{" "}
					{char.emotions.join(", ") || "neutral"}
				</p>

				{charStateItems.length > 0 && (
					<div className={styles.metricRow}>
						{charStateItems.map(item => (
							<span key={item.k} className={styles.metricPill}>
								{item.k}
								:
								{" "}
								{item.v}
							</span>
						))}
					</div>
				)}

				{rels.length > 0 && (
					<div className={styles.dossierBox}>
						<div className={styles.subHead}>Relationship Dossiers</div>
						{rels.map((rel, idx) => {
							const targetLabel = rel.to === "player"
								? `${session.baked.player.name} (You)`
								: (runtime.characters[rel.to]?.name ?? rel.targetName ?? rel.to);
							const metricEntries = Object.entries(rel.metrics);
							const thoughts = rel.thoughts ?? [];
							const learnedTraits = rel.learnedTraits ?? [];

							return (
								<div key={`${rel.to}_${idx}`} className={styles.dossierCard}>
									<div className={styles.dossierHead}>
										<strong>
											-&gt;
											{" "}
											{targetLabel}
										</strong>
										{rel.role
											&& <span className={styles.slotTag}>{rel.role}</span>}
									</div>
									{metricEntries.length > 0 && (
										<div className={styles.metricRow}>
											{metricEntries.map(([k, v]) => (
												<span key={k} className={styles.metricPill}>
													{k}
													:
													{" "}
													{v}
												</span>
											))}
										</div>
									)}
									{rel.impression
										&& <p className={styles.meta}>{rel.impression}</p>}
									{rel.behavioralStance && (
										<p className={styles.muted}>
											Stance:
											{" "}
											{rel.behavioralStance}
										</p>
									)}
									{learnedTraits.length > 0 && (
										<p className={styles.muted}>
											Learned:
											{" "}
											{learnedTraits.join("; ")}
										</p>
									)}
									{thoughts.length > 0 && (
										<details className={styles.thoughtsBox}>
											<summary>
												Thoughts (
												{thoughts.length}
												)
											</summary>
											<ul className={styles.list}>
												{thoughts.map((t, tIdx) => (
													<li key={tIdx}>
														{t.turn !== undefined ? `[T${t.turn}] ` : ""}
														{t.text}
													</li>
												))}
											</ul>
										</details>
									)}
								</div>
							);
						})}
					</div>
				)}

				{char.discoveries.length > 0 && (
					<div className={styles.discoveryBox}>
						<div className={styles.subHead}>Discoveries</div>
						{char.discoveries.map(d => (
							<div key={d.id} className={styles.discoveryItem}>
								<span className={styles.slotTag}>{d.slot}</span>
								<span>
									{d.unlockedAtTurn !== undefined
										? d.text
										: `[ ??? ] ${d.hint}`}
								</span>
							</div>
						))}
					</div>
				)}

				<div className={styles.cardFoot}>
					{char.isNpc && (
						<button
							type="button"
							className={styles.miniBtn}
							onClick={() => void handleSaveNpcAsCharacter(char)}
						>
							Save as Character
						</button>
					)}
					<button
						type="button"
						className={styles.miniBtn}
						disabled={ascendingId === char.id}
						onClick={() => void handleAscend(char)}
					>
						{ascendingId === char.id ? "Ascending..." : "Ascend to Entity Soul"}
					</button>
				</div>
			</div>
		);
	};

	return (
		<div className={styles.overlay} onClick={() => setDrawerOpen(false)}>
			<aside
				className={styles.drawer}
				onClick={e => e.stopPropagation()}
				aria-label="Session Inspector"
			>
				<header className={styles.header}>
					<h2 className={styles.title}>Session Inspector</h2>
					<button type="button" onClick={() => setDrawerOpen(false)}>Close</button>
				</header>

				<nav className={styles.tabs}>
					{(["scene", "cast", "director", "rules", "prompt"] as const).map(tab => (
						<button
							key={tab}
							type="button"
							className={`${styles.tabBtn} ${drawerTab === tab ? styles.tabActive : ""}`}
							onClick={() => setDrawerOpen(true, tab)}
						>
							{tab.toUpperCase()}
						</button>
					))}
				</nav>

				{statusMsg && (
					<div className={styles.statusBar}>
						<span>{statusMsg}</span>
						<button
							type="button"
							className={styles.miniBtn}
							onClick={() => setStatusMsg(null)}
						>
							x
						</button>
					</div>
				)}

				<div className={styles.body}>
					{drawerTab === "scene" && (
						<>
							<section className={styles.section}>
								<h3>Slow-Burn Pacing & Scene Arc</h3>
								<div className={styles.row}>
									{(["slow_burn", "steady", "brisk"] as PacingMode[]).map(mode => (
										<button
											key={mode}
											type="button"
											className={runtime.pacing.mode === mode ? "bare-btn-primary" : ""}
											onClick={() => void controller.updateSteering({ pacingMode: mode })}
										>
											{mode.replace("_", " ")}
										</button>
									))}
								</div>
								<div className={styles.arcStrip}>
									{SCENE_ARC_ORDER.map(stage => (
										<span
											key={stage}
											className={`${styles.arcPill} ${runtime.pacing.stage === stage ? styles.arcActive : ""}`}
										>
											{SCENE_ARC_LABELS[stage]}
										</span>
									))}
								</div>
								<p className={styles.meta}>
									Payoff depth:
									{" "}
									<strong>{runtime.pacing.payoffDepth}</strong>
									{" "}
									· Beats in stage:
									{" "}
									{runtime.pacing.beatsInStage}
								</p>
							</section>

							<section className={styles.section}>
								<h3>Active Scene Hooks</h3>
								{runtime.pacing.hooks.filter(h => h.active).length === 0
									? (
											<p className={styles.muted}>
												No active hooks planted yet. Use
												Observe or Linger to surface threads.
											</p>
										)
									: (
											<ul className={styles.list}>
												{runtime.pacing.hooks.filter(h => h.active).map(h => (
													<li key={h.id}>{sanitizeHookText(h.text)}</li>
												))}
											</ul>
										)}
							</section>

							<section className={styles.section}>
								<h3>Active POI</h3>
								{poiScoped.active
									? (
											<div className={styles.card}>
												<strong>{poiScoped.active.name}</strong>
												<p className={styles.meta}>{poiScoped.active.description}</p>
												<p className={styles.muted}>
													Atmosphere:
													{poiScoped.active.atmosphere}
												</p>
												{poiScoped.adjacent.length > 0 && (
													<p className={styles.muted}>
														Adjacent:
														{" "}
														{poiScoped.adjacent.map(a => `${a.poi.name} (${a.travelTime})`).join(", ")}
													</p>
												)}
											</div>
										)
									: (
											<p className={styles.muted}>
												Location:
												{runtime.location}
											</p>
										)}
							</section>

							<section className={styles.section}>
								<h3>World States</h3>
								<div className={styles.kvGrid}>
									{Object.entries(runtime.worldStates.kv).map(([k, v]) => (
										<div key={k} className={styles.kvCard}>
											<span className={styles.kvKey}>{k}</span>
											<span>{v}</span>
										</div>
									))}
									{Object.entries(runtime.worldStates.range).map(([k, v]) => (
										<div key={k} className={styles.kvCard}>
											<span className={styles.kvKey}>{k}</span>
											<span>{v}</span>
										</div>
									))}
								</div>
							</section>

							<section className={styles.section}>
								<h3>
									Player States (
									{session.baked.player.name}
									)
								</h3>
								{Object.keys(runtime.playerStates.kv).length === 0 && Object.keys(runtime.playerStates.range).length === 0
									? (
											<p className={styles.muted}>
												No player states tracked for this
												setup.
											</p>
										)
									: (
											<div className={styles.kvGrid}>
												{Object.entries(runtime.playerStates.kv).map(([k, v]) => (
													<div key={k} className={styles.kvCard}>
														<span className={styles.kvKey}>{k}</span>
														<span>{v}</span>
													</div>
												))}
												{Object.entries(runtime.playerStates.range).map(([k, v]) => {
													const def = session.baked.player.rangeStates.find(d => d.key === k);
													const band = def ? findRangeBand(def, v) : undefined;
													return (
														<div key={k} className={styles.kvCard}>
															<span className={styles.kvKey}>{k}</span>
															<span>
																{v}
																{band ? ` (${band.label})` : ""}
															</span>
														</div>
													);
												})}
											</div>
										)}
							</section>

							<section className={styles.section}>
								<h3>Author&apos;s Note</h3>
								<label className={styles.checkRow}>
									<input
										type="checkbox"
										checked={runtime.authorNote.enabled}
										onChange={e => void controller.updateSteering({ authorNote: { enabled: e.target.checked } })}
									/>
									<span>Enable Author&apos;s Note injection (Zone 3)</span>
								</label>
								<textarea
									rows={3}
									value={runtime.authorNote.content}
									placeholder="Tone, prose constraint, or subtle plot nudge..."
									onChange={e => void controller.updateSteering({ authorNote: { content: e.target.value } })}
								/>
							</section>
						</>
					)}

					{drawerTab === "cast" && (
						<>
							<section className={styles.section}>
								<h3>
									Cast (
									{castMembers.length}
									) — Mask Layers &amp; Dossiers
								</h3>
								{castMembers.length === 0
									? (
											<p className={styles.muted}>
												No baked Cast members in this
												session.
											</p>
										)
									: castMembers.map(renderCharacterCard)}
							</section>

							<section className={styles.section}>
								<h3>
									Session NPCs (
									{sessionNpcs.length}
									)
								</h3>
								{sessionNpcs.length === 0
									? (
											<p className={styles.muted}>
												No session NPCs introduced yet.
												Spawned minor NPCs appear here with a Save as Character
												option.
											</p>
										)
									: sessionNpcs.map(renderCharacterCard)}
							</section>
						</>
					)}

					{drawerTab === "director" && (
						<>
							<section className={styles.section}>
								<h3>{directorView.personaName}</h3>
								<p className={styles.muted}>{directorView.personaStyle}</p>
								<div className={styles.row}>
									<label className={styles.checkRow}>
										<input
											type="checkbox"
											checked={runtime.director.enabled}
											onChange={e => void controller.updateSteering({ directorEnabled: e.target.checked })}
										/>
										<span>Director Enabled</span>
									</label>
									<button
										type="button"
										className={runtime.director.mode === "guidance" ? "bare-btn-primary" : ""}
										onClick={() => void controller.updateSteering({ directorMode: "guidance" })}
									>
										Guidance
									</button>
									<button
										type="button"
										className={runtime.director.mode === "direct_control" ? "bare-btn-primary" : ""}
										onClick={() => void controller.updateSteering({ directorMode: "direct_control" })}
									>
										Direct Control
									</button>
								</div>
							</section>

							<section className={styles.section}>
								<h3>Ask the Director</h3>
								<div className={styles.row}>
									<input
										type="text"
										className={styles.flexInput}
										value={askInput}
										placeholder="Request pacing, tonal, or character shift..."
										onChange={e => setAskInput(e.target.value)}
									/>
									<button
										type="button"
										className="bare-btn-primary"
										onClick={() => {
											if (!askInput.trim()) return;
											void controller.askDirector(askInput);
											setAskInput("");
											setStatusMsg("Director received your guidance for next turn.");
										}}
									>
										Send
									</button>
								</div>
							</section>

							<section className={styles.section}>
								<h3>Goals & Chekhov&apos;s Guns</h3>
								{directorView.goals.length === 0
									? <p className={styles.muted}>No visible goals yet.</p>
									: (
											<ul className={styles.list}>
												{directorView.goals.map(g => (
													<li key={g.id}>
														[
														{g.status}
														{" "}
														·
														{g.progress}
														%]
														{g.title}
													</li>
												))}
											</ul>
										)}
								<p className={styles.muted}>
									Revealed guns:
									{" "}
									{directorView.revealedGuns.length}
									{" "}
									· Hidden unfired guns:
									{" "}
									{directorView.hiddenGunCount}
								</p>
							</section>

							{session.baked.directorEntity?.userDossier && (
								<section className={styles.section}>
									<h3>Director Entity Dossier on You</h3>
									<div className={styles.dossierCard}>
										<div className={styles.dossierHead}>
											<strong>{session.baked.directorEntity.name}</strong>
											<span
												className={styles.slotTag}
											>
												{session.baked.directorEntity.userDossier.role}
											</span>
										</div>
										<div className={styles.metricRow}>
											{Object.entries(session.baked.directorEntity.userDossier.metrics).map(([k, v]) => (
												<span key={k} className={styles.metricPill}>
													{k}
													:
													{" "}
													{v}
												</span>
											))}
										</div>
										<p className={styles.meta}>{session.baked.directorEntity.userDossier.impression}</p>
										{session.baked.directorEntity.userDossier.behavioralStance && (
											<p className={styles.muted}>
												Stance:
												{" "}
												{session.baked.directorEntity.userDossier.behavioralStance}
											</p>
										)}
										{session.baked.directorEntity.userDossier.learnedTraits.length > 0 && (
											<p className={styles.muted}>
												Learned:
												{" "}
												{session.baked.directorEntity.userDossier.learnedTraits.join("; ")}
											</p>
										)}
									</div>
								</section>
							)}

							<section className={styles.section}>
								<h3>User Dossier (Learned Signals)</h3>
								<p className={styles.muted}>
									Linger:
									{" "}
									{dossier.signals.lingerCount}
									{" "}
									· Observe:
									{" "}
									{dossier.signals.observeCount}
									{" "}
									· Continue:
									{" "}
									{dossier.signals.continueCount}
									{" "}
									· OOC:
									{" "}
									{dossier.signals.oocCount}
									{" "}
									· Rush impulses:
									{" "}
									{dossier.signals.rushImpulseCount}
								</p>
								{dossier.notes.slice(-5).map(n => (
									<div key={n.id} className={styles.card}>
										<strong>
											[
											{n.category}
											]
										</strong>
										{" "}
										{n.text}
									</div>
								))}
							</section>
						</>
					)}

					{drawerTab === "rules" && (
						<section className={styles.section}>
							<h3>Active Pairwise Rule-Pack Brackets</h3>
							{!assembled || assembled.activeRuleBrackets.length === 0
								? (
										<p className={styles.muted}>
											No external Rule-Pack brackets triggered
											for present entities.
										</p>
									)
								: assembled.activeRuleBrackets.map(b => (
										<div key={b.pairKey} className={styles.card}>
											<strong>
												{b.packName}
												{" "}
												·
												{" "}
												{b.label}
											</strong>
											<p className={styles.meta}>
												{b.sourceName}
												{" "}
												-&gt;
												{" "}
												{b.targetName}
												{" "}
												(value:
												{" "}
												{b.value}
												)
											</p>
											<p className={styles.meta}>{b.perspectiveAnchors}</p>
											{b.strictProhibitions
												&& <p className={styles.muted}>{b.strictProhibitions}</p>}
										</div>
									))}
							{assembled && assembled.bannedTokens.length > 0 && (
								<p className={styles.muted}>
									Active logit_bias bans:
									{assembled.bannedTokens.join(", ")}
								</p>
							)}
						</section>
					)}

					{drawerTab === "prompt" && (
						<>
							<section className={styles.section}>
								<h3>65K KV-Cache Breakdown</h3>
								{assembled && (
									<div className={styles.kvGrid}>
										<div className={styles.kvCard}>
											<span className={styles.kvKey}>Zone 1 (Immutable)</span>
											<span>
												~
												{assembled.zoneTokens.zone1}
												{" "}
												tok
											</span>
										</div>
										<div className={styles.kvCard}>
											<span className={styles.kvKey}>Zone 2 (History)</span>
											<span>
												~
												{assembled.zoneTokens.zone2}
												{" "}
												tok
											</span>
										</div>
										<div className={styles.kvCard}>
											<span
												className={styles.kvKey}
											>
												Zone 3 (Dynamic Tail)
											</span>
											<span>
												~
												{assembled.zoneTokens.zone3}
												{" "}
												tok
											</span>
										</div>
										<div className={styles.kvCard}>
											<span className={styles.kvKey}>Total / Budget</span>
											<span>
												{assembled.zoneTokens.total}
												{" "}
												/
												{" "}
												{llmSettings.contextBudget}
											</span>
										</div>
									</div>
								)}
							</section>

							<section className={styles.section}>
								<h3>Chapters, Branching &amp; Export</h3>
								<div className={styles.row}>
									<button
										type="button"
										onClick={() => void handleCompact()}
									>
										Compact Chapter
									</button>
									<button type="button" onClick={() => setBranchOpen(true)}>
										Branch
										/ Copy Session
									</button>
									<button type="button" onClick={handleExportMd}>
										Copy Story
										Markdown
									</button>
								</div>
								{session.chapters.length === 0
									? (
											<p className={styles.muted}>
												No compacted chapters archived
												yet.
											</p>
										)
									: session.chapters.map(ch => (
											<details key={ch.id} className={styles.card}>
												<summary>
													Chapter
													{ch.index}
													:
													{ch.title}
												</summary>
												<p className={styles.meta}>{ch.summary}</p>
											</details>
										))}
							</section>
						</>
					)}
				</div>
			</aside>
			<BranchSessionModal
				session={branchOpen ? session : null}
				onClose={() => setBranchOpen(false)}
			/>
		</div>
	);
}
