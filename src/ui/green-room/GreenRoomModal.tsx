import { useState } from "react";
import { BareModal } from "../common/BareModal";
import { useAppStore } from "../store";
import styles from "./GreenRoomModal.module.css";

export function GreenRoomModal() {
	const open = useAppStore(s => s.isGreenRoomOpen);
	const setOpen = useAppStore(s => s.setGreenRoomOpen);
	const controller = useAppStore(s => s.controller);
	const ctrlState = useAppStore(s => s.controllerState);
	const [input, setInput] = useState("");
	const [error, setError] = useState<string | null>(null);

	if (!controller || !ctrlState) return null;
	const messages = ctrlState.session.greenRoom;
	const busy = ctrlState.generating && ctrlState.phase === "green_room";

	const handleSend = async () => {
		const trimmed = input.trim();
		if (!trimmed || busy) return;
		setInput("");
		setError(null);
		const res = await controller.sendGreenRoom(trimmed);
		if (!res.ok) {
			setError(res.error.kind === "llm" ? res.error.message : "Green Room request failed.");
		}
	};

	return (
		<BareModal
			open={open}
			title="The Green Room (OOC Tabletop Meta-Chat)"
			onClose={() => setOpen(false)}
			wide
		>
			<p className={styles.hint}>
				Talk out-of-character with
				{" "}
				{ctrlState.runtime.director.personaName}
				{" "}
				and your cast about pacing, character motivations, or upcoming twists. Lines
				starting with
				{" "}
				<code>Consensus:</code>
				{" "}
				feed directly into Stage Instructions.
			</p>

			{error && <div className={styles.error}>{error}</div>}

			<div className={styles.log}>
				{messages.length === 0
					? (
							<p className={styles.empty}>
								No Green Room notes yet. Ask how a character feels
								or pitch a slow-burn twist.
							</p>
						)
					: messages.map(msg => (
							<div key={msg.id} className={styles.entry} data-role={msg.role}>
								<div className={styles.speaker}>{msg.speaker}</div>
								<div className={styles.content}>{msg.content}</div>
							</div>
						))}
			</div>

			<div className={styles.composer}>
				<textarea
					rows={2}
					className={styles.input}
					placeholder="Discuss pacing, motivations, or direction with the cast..."
					value={input}
					onChange={e => setInput(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
							e.preventDefault();
							void handleSend();
						}
					}}
				/>
				<button
					type="button"
					className="bare-btn-primary"
					disabled={busy || !input.trim()}
					onClick={() => void handleSend()}
				>
					{busy ? "Talking..." : "Send"}
				</button>
			</div>
		</BareModal>
	);
}
