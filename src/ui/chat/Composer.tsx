import { type KeyboardEvent, useState } from "react";
import type { PacingAction } from "../../domain/pacing";
import type { InputSender } from "../../domain/session";
import { useAppStore } from "../store";
import styles from "./Composer.module.css";

export function Composer() {
	const controller = useAppStore(s => s.controller);
	const ctrlState = useAppStore(s => s.controllerState);
	const setDrawerOpen = useAppStore(s => s.setDrawerOpen);

	const [text, setText] = useState("");
	const [sender, setSender] = useState<InputSender>("user");
	const [askOpen, setAskOpen] = useState(false);
	const [askText, setAskText] = useState("");
	const [impersonating, setImpersonating] = useState(false);

	if (!controller || !ctrlState) return null;
	const generating = ctrlState.generating;

	const handleSend = () => {
		const trimmed = text.trim();
		if (!trimmed || generating) return;
		setText("");
		void controller.send(trimmed, sender);
	};

	const handlePacingAction = (action: PacingAction) => {
		if (generating) return;
		void controller.advanceTurn(action);
	};

	const handleImpersonate = async () => {
		if (generating || impersonating) return;
		setImpersonating(true);
		const res = await controller.impersonate();
		setImpersonating(false);
		if (res.ok && res.value) {
			setText(res.value);
			setSender("user");
		}
	};

	const handleAskSubmit = () => {
		const trimmed = askText.trim();
		if (!trimmed) return;
		setAskText("");
		setAskOpen(false);
		void controller.askDirector(trimmed);
	};

	const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
		if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
			e.preventDefault();
			handleSend();
		}
	};

	return (
		<div className={styles.container}>
			{askOpen && (
				<div className={styles.askBar}>
					<input
						type="text"
						className={styles.askInput}
						placeholder="Ask the Director (for example: slow down and focus on Elena's hesitation)..."
						value={askText}
						onChange={e => setAskText(e.target.value)}
						onKeyDown={e => e.key === "Enter" && handleAskSubmit()}
					/>
					<button type="button" className="bare-btn-primary" onClick={handleAskSubmit}>
						Guide
					</button>
					<button type="button" onClick={() => setAskOpen(false)}>Cancel</button>
				</div>
			)}

			<div className={styles.inputWrap}>
				<textarea
					className={styles.textarea}
					rows={3}
					placeholder={
						sender === "ooc"
							? "Write an out-of-character note (<input from=\"ooc\">)... Ctrl+Enter to send"
							: "Write your action or dialogue (<input from=\"user\">)... Ctrl+Enter to send"
					}
					value={text}
					onChange={e => setText(e.target.value)}
					onKeyDown={handleKeyDown}
					aria-label="Story input"
				/>
			</div>

			<div className={styles.actionRow}>
				<div className={styles.group}>
					<button
						type="button"
						className={sender === "user" ? "bare-btn-primary" : ""}
						onClick={() => setSender("user")}
						title="Send as in-character player turn"
					>
						IC
					</button>
					<button
						type="button"
						className={sender === "ooc" ? "bare-btn-primary" : ""}
						onClick={() => setSender("ooc")}
						title="Send as out-of-character direction"
					>
						OOC
					</button>
					<button
						type="button"
						onClick={() => setAskOpen(prev => !prev)}
						title="Send private feedback directly to the Director"
					>
						Ask Director
					</button>
					<button
						type="button"
						disabled={generating || impersonating}
						onClick={() => void handleImpersonate()}
						title="Draft an in-character reply for your persona"
					>
						{impersonating ? "Drafting..." : "Draft IC"}
					</button>
					<button
						type="button"
						onClick={() => setDrawerOpen(true, "scene")}
						title="Open World, Cast & Pacing Inspector"
					>
						World Info
					</button>
				</div>

				<div className={styles.group}>
					<button
						type="button"
						disabled={generating}
						onClick={() => handlePacingAction("linger")}
						title="Slow-burn beat: hold plot jump and savor sensory atmosphere and banter"
					>
						Linger
					</button>
					<button
						type="button"
						disabled={generating}
						onClick={() => handlePacingAction("observe")}
						title="Observe a character's hidden tells or inspect the active POI"
					>
						Observe
					</button>
					<button
						type="button"
						disabled={generating}
						onClick={() => handlePacingAction("interlude")}
						title="Brief third-person cutaway of an off-screen NPC moment"
					>
						Interlude
					</button>
					<button
						type="button"
						disabled={generating}
						onClick={() => handlePacingAction("continue")}
						title="Advance the next NPC-driven turn without writing player prose"
					>
						Continue
					</button>
					{generating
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
									disabled={!text.trim()}
									onClick={handleSend}
								>
									Send
								</button>
							)}
				</div>
			</div>
		</div>
	);
}
