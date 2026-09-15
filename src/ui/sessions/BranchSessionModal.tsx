import { useState } from "react";
import { type BranchSessionMode, resolveRuntimeAt, type Session } from "../../domain/session";
import { generateBranchedBakedPrompt } from "../../engine/lucky";
import { BareModal } from "../common/BareModal";
import { llmClient, luckyRepo, useAppStore } from "../store";
import styles from "./BranchSessionModal.module.css";

interface BranchSessionModalProps {
	session: Session | null;
	onClose: () => void;
}

export function BranchSessionModal({ session, onClose }: BranchSessionModalProps) {
	if (!session) return null;

	return (
		<BareModal
			open
			title={`Branch / Copy Session — ${session.title}`}
			onClose={onClose}
		>
			<BranchSessionForm key={session.id} session={session} onClose={onClose} />
		</BareModal>
	);
}

function BranchSessionForm({ session, onClose }: { session: Session; onClose: () => void }) {
	const llmSettings = useAppStore(s => s.llmSettings);
	const promptAddenda = useAppStore(s => s.promptAddenda);
	const branchSession = useAppStore(s => s.branchSession);
	const setDrawerOpen = useAppStore(s => s.setDrawerOpen);

	const [title, setTitle] = useState(`${session.title} (Copy)`);
	const [mode, setMode] = useState<BranchSessionMode>("copy_history");
	const [worldSetting, setWorldSetting] = useState(session.baked.world.setting);
	const [operatingRules, setOperatingRules] = useState(session.baked.world.operatingRules);
	const [newOpeningPrompt, setNewOpeningPrompt] = useState(session.baked.world.openingScene);
	const [draftRequest, setDraftRequest] = useState("");
	const [carryOverState, setCarryOverState] = useState(true);
	const [keepDirectionBrief, setKeepDirectionBrief] = useState(Boolean(session.directionBrief));
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const handleDraftOpening = async () => {
		if (busy) return;
		setBusy(true);
		setError(null);
		const runtime = carryOverState ? resolveRuntimeAt(session) : session.rootRuntime;
		const res = await generateBranchedBakedPrompt({
			source: session,
			runtime,
			instructions: draftRequest,
			client: llmClient,
			llmSettings,
			promptAddenda,
			historyRepo: luckyRepo,
		});
		setBusy(false);
		if (res.ok) {
			setNewOpeningPrompt(res.value.outputPrompt);
		} else {
			setError(res.error.kind === "llm" ? res.error.message : "Failed to draft new baked prompt.");
		}
	};

	const handleSubmit = async () => {
		if (busy) return;
		setBusy(true);
		setError(null);
		const created = await branchSession(session.id, {
			title: title.trim() || `${session.title} (Copy)`,
			mode,
			worldSettingOverride: worldSetting !== session.baked.world.setting ? worldSetting : undefined,
			operatingRulesOverride: operatingRules !== session.baked.world.operatingRules ? operatingRules : undefined,
			newOpeningPrompt: mode === "new_baked_prompt" ? newOpeningPrompt : undefined,
			carryOverRuntimeState: carryOverState,
			keepDirectionBrief,
		});
		setBusy(false);
		if (created) {
			setDrawerOpen(false);
			onClose();
		} else {
			setError("Failed to branch session.");
		}
	};

	return (
		<div className={styles.form}>
			<p className={styles.hint}>
				Creates a brand-new independent session copied from this timeline without modifying
				the original.
			</p>

			<label className={styles.field}>
				<span>New Session Title</span>
				<input
					type="text"
					value={title}
					onChange={e => setTitle(e.target.value)}
				/>
			</label>

			<div className={styles.field}>
				<span>Branch Mode</span>
				<div className={styles.row}>
					<button
						type="button"
						className={mode === "copy_history" ? "bare-btn-primary" : ""}
						onClick={() => setMode("copy_history")}
					>
						Copy Full Timeline
					</button>
					<button
						type="button"
						className={mode === "new_baked_prompt" ? "bare-btn-primary" : ""}
						onClick={() => setMode("new_baked_prompt")}
					>
						Start with New Baked Prompt
					</button>
				</div>
			</div>

			{mode === "new_baked_prompt" && (
				<>
					<label className={styles.checkRow}>
						<input
							type="checkbox"
							checked={carryOverState}
							onChange={e => setCarryOverState(e.target.checked)}
						/>
						<span>Carry over current states, spawned NPCs, POIs, and Relationship Dossiers</span>
					</label>

					<div className={styles.field}>
						<span>Optional LLM Draft for New Baked Opening Prompt</span>
						<div className={styles.row}>
							<input
								type="text"
								className={styles.flexInput}
								value={draftRequest}
								placeholder="How should the new opening scene start?"
								onChange={e => setDraftRequest(e.target.value)}
							/>
							<button
								type="button"
								disabled={busy}
								onClick={() => void handleDraftOpening()}
							>
								{busy ? "Drafting..." : "Draft New Baked Prompt"}
							</button>
						</div>
					</div>

					<label className={styles.field}>
						<span>New Baked Opening Prompt</span>
						<textarea
							rows={5}
							value={newOpeningPrompt}
							onChange={e => setNewOpeningPrompt(e.target.value)}
						/>
					</label>
				</>
			)}

			<details className={styles.collapsible}>
				<summary>Edit Baked World Setting &amp; Operating Rules (Optional)</summary>
				<div className={styles.collapsibleBody}>
					<label className={styles.field}>
						<span>Baked World Setting</span>
						<textarea
							rows={3}
							value={worldSetting}
							onChange={e => setWorldSetting(e.target.value)}
						/>
					</label>
					<label className={styles.field}>
						<span>Baked Operating Rules</span>
						<textarea
							rows={2}
							value={operatingRules}
							onChange={e => setOperatingRules(e.target.value)}
						/>
					</label>
				</div>
			</details>

			{session.directionBrief && (
				<label className={styles.checkRow}>
					<input
						type="checkbox"
						checked={keepDirectionBrief}
						onChange={e => setKeepDirectionBrief(e.target.checked)}
					/>
					<span>Keep Pre-Game Direction Brief</span>
				</label>
			)}

			{error && <p className={styles.error}>{error}</p>}

			<div className={styles.actions}>
				<button type="button" disabled={busy} onClick={onClose}>
					Cancel
				</button>
				<button
					type="button"
					className="bare-btn-primary"
					disabled={busy}
					onClick={() => void handleSubmit()}
				>
					{busy ? "Creating..." : "Create Branched Session"}
				</button>
			</div>
		</div>
	);
}
