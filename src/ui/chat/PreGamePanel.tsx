import { useState } from "react";
import { isSessionPreGame } from "../../domain/session";
import type { LuckyEditMode } from "../../engine/lucky";
import { useAppStore } from "../store";
import styles from "./PreGamePanel.module.css";

type PreGameTab = "direction" | "lucky" | "prep";

const PREP_COUNTS = Array.from({ length: 16 }, (_, i) => i + 1);

export function PreGamePanel() {
	const controller = useAppStore(s => s.controller);
	const ctrlState = useAppStore(s => s.controllerState);

	const [tab, setTab] = useState<PreGameTab>("direction");
	const [dirInput, setDirInput] = useState("");
	const [luckyMode, setLuckyMode] = useState<LuckyEditMode>("surprise");
	const [luckyPrompt, setLuckyPrompt] = useState("");
	const [prepCount, setPrepCount] = useState(2);
	const [prepInstructions, setPrepInstructions] = useState("");
	const [notice, setNotice] = useState<string | null>(null);

	if (!controller || !ctrlState || !isSessionPreGame(ctrlState.session)) {
		return null;
	}

	const {
		session,
		runtime,
		generating,
		phase,
		streamingDraft,
		streamingReasoning,
		prepProgress,
	} = ctrlState;
	const directionChat = session.directionChat ?? [];

	const handleDirectionSend = async () => {
		const trimmed = dirInput.trim();
		if (!trimmed || generating) return;
		setDirInput("");
		setNotice(null);
		const res = await controller.sendDirectionMessage(trimmed);
		if (!res.ok) {
			if (res.error.kind !== "aborted") {
				setNotice(res.error.kind === "llm" ? res.error.message : "Direction message failed.");
			}
		}
	};

	const handleLucky = async () => {
		if (generating) return;
		setNotice(null);
		const res = await controller.applyLuckyOpening(luckyPrompt, luckyMode);
		if (res.ok) {
			setNotice(`Updated opening scene (${luckyMode}). Switch between versions with < 1/2 > on the opening turn.`);
		} else {
			setNotice(res.error.kind === "llm" ? res.error.message : "Feeling Lucky pass failed.");
		}
	};

	const handlePrep = async () => {
		if (generating) return;
		setNotice(null);
		const res = await controller.runPreparation({
			count: prepCount,
			instructions: prepInstructions,
		});
		if (res.ok) {
			setNotice(`Generated ${res.value} mood-setting prologue message(s) without user dialogue.`);
		} else {
			setNotice(res.error.kind === "llm" ? res.error.message : "Preparation failed.");
		}
	};

	return (
		<section className={styles.panel} aria-label="Pre-Game Setup">
			<header className={styles.header}>
				<div className={styles.titleRow}>
					<strong>Pre-Game Studio</strong>
					<span className={styles.meta}>Available before your first message</span>
				</div>
				<button
					type="button"
					className="bare-btn-primary"
					disabled={generating}
					onClick={() => void controller.enterRoleplay()}
				>
					Enter Roleplay -&gt;
				</button>
			</header>

			<nav className={styles.tabs}>
				<button
					type="button"
					className={`${styles.tabBtn} ${tab === "direction" ? styles.tabActive : ""}`}
					onClick={() => setTab("direction")}
				>
					1. Direction (
					{directionChat.length}
					)
				</button>
				<button
					type="button"
					className={`${styles.tabBtn} ${tab === "lucky" ? styles.tabActive : ""}`}
					onClick={() => setTab("lucky")}
				>
					2. Feeling Lucky
				</button>
				<button
					type="button"
					className={`${styles.tabBtn} ${tab === "prep" ? styles.tabActive : ""}`}
					onClick={() => setTab("prep")}
				>
					3. Preparation
				</button>
			</nav>

			{notice && <div className={styles.notice}>{notice}</div>}

			{tab === "direction" && (
				<div className={styles.body}>
					<p className={styles.hint}>
						Plan the story with
						{" "}
						<strong>{runtime.director.personaName}</strong>
						{" "}
						before turn 1: share themes, pacing preferences, character tensions, or
						twists you want seeded. Everything agreed here is remembered by the
						Director.
					</p>

					{(directionChat.length > 0 || (generating && phase === "direction")) && (
						<div className={styles.chatLog}>
							{directionChat.map(msg => (
								<div key={msg.id} className={styles.chatEntry} data-role={msg.role}>
									<span className={styles.speaker}>
										{msg.role === "user" ? "You" : runtime.director.personaName}
									</span>
									{msg.reasoning && (
										<details className={styles.reasoningBox}>
											<summary>Thinking</summary>
											<pre>{msg.reasoning}</pre>
										</details>
									)}
									<div className={styles.chatText}>{msg.content}</div>
								</div>
							))}
							{generating && phase === "direction" && (
								<div className={styles.chatEntry} data-role="assistant">
									<span className={styles.speaker}>
										{runtime.director.personaName}
										{" "}
										(responding...)
									</span>
									{streamingReasoning && (
										<details open className={styles.reasoningBox}>
											<summary>Thinking</summary>
											<pre>{streamingReasoning}</pre>
										</details>
									)}
									{streamingDraft
										&& <div className={styles.chatText}>{streamingDraft}</div>}
								</div>
							)}
						</div>
					)}

					<div className={styles.row}>
						<textarea
							rows={2}
							className={styles.flexArea}
							placeholder="Tell the Director what you want to see, avoid, or build slowly..."
							value={dirInput}
							onChange={e => setDirInput(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
									e.preventDefault();
									void handleDirectionSend();
								}
							}}
						/>
						{generating && phase === "direction"
							? (
									<button
										type="button"
										className="bare-btn-danger"
										onClick={() => controller.stop()}
									>
										Stop
									</button>
								)
							: (
									<button
										type="button"
										className="bare-btn-primary"
										disabled={generating || !dirInput.trim()}
										onClick={() => void handleDirectionSend()}
									>
										Discuss
									</button>
								)}
					</div>
				</div>
			)}

			{tab === "lucky" && (
				<div className={styles.body}>
					<p className={styles.hint}>
						Run a Feeling Lucky pass on this baked session&apos;s opening scene before
						entering play. The original opening remains preserved as a sibling branch.
					</p>
					<div className={styles.row}>
						{(["tweak", "surprise", "rewrite"] as LuckyEditMode[]).map(m => (
							<button
								key={m}
								type="button"
								className={luckyMode === m ? "bare-btn-primary" : ""}
								onClick={() => setLuckyMode(m)}
							>
								{m.toUpperCase()}
							</button>
						))}
					</div>
					<textarea
						rows={2}
						value={luckyPrompt}
						placeholder="Optional request (for example: add an unexpected midnight power outage, or rewrite as a tense encounter in the rain)..."
						onChange={e => setLuckyPrompt(e.target.value)}
					/>
					<div>
						<button
							type="button"
							className="bare-btn-primary"
							disabled={generating}
							onClick={() => void handleLucky()}
						>
							{generating && phase === "lucky" ? "Crafting..." : `Run Feeling Lucky (${luckyMode})`}
						</button>
					</div>
				</div>
			)}

			{tab === "prep" && (
				<div className={styles.body}>
					<p className={styles.hint}>
						Pre-generate up to 16 atmospheric prologue messages to set the mood before
						your first turn. Player dialogue, thoughts, and actions are strictly
						excluded.
					</p>
					<div className={styles.row}>
						<label className={styles.inlineLabel}>
							<span>Messages (1-16):</span>
							<select
								value={prepCount}
								disabled={generating}
								onChange={e => setPrepCount(Number(e.target.value))}
							>
								{PREP_COUNTS.map(n => (
									<option key={n} value={n}>
										{n}
										{" "}
										{n === 1 ? "beat" : "beats"}
									</option>
								))}
							</select>
						</label>
						<input
							type="text"
							className={styles.flexArea}
							value={prepInstructions}
							placeholder="Optional mood instructions (for example: show Elena alone checking the ledger before arrival)..."
							onChange={e => setPrepInstructions(e.target.value)}
						/>
						{generating && phase === "prep"
							? (
									<button
										type="button"
										className="bare-btn-danger"
										onClick={() => controller.stop()}
									>
										Stop
										{prepProgress ? ` (${prepProgress.current}/${prepProgress.total})` : ""}
									</button>
								)
							: (
									<button
										type="button"
										className="bare-btn-primary"
										disabled={generating}
										onClick={() => void handlePrep()}
									>
										Generate Prologue
									</button>
								)}
					</div>
				</div>
			)}
		</section>
	);
}
