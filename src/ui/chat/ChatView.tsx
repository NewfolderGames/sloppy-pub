import { useMemo } from "react";
import { SCENE_ARC_LABELS } from "../../domain/pacing";
import { getActiveBranch, getSiblings } from "../../domain/session";
import { formatWorldTime } from "../../domain/world";
import { useAppStore } from "../store";
import styles from "./ChatView.module.css";
import { MessageItem } from "./MessageItem";
import { PreGamePanel } from "./PreGamePanel";

export function ChatView() {
	const controller = useAppStore(s => s.controller);
	const ctrlState = useAppStore(s => s.controllerState);
	const setDrawerOpen = useAppStore(s => s.setDrawerOpen);
	const setActiveTab = useAppStore(s => s.setActiveTab);

	const branch = useMemo(
		() => (ctrlState ? getActiveBranch(ctrlState.session) : []),
		[ctrlState],
	);

	if (!controller || !ctrlState) {
		return (
			<div className={styles.empty}>
				<p>No active session selected.</p>
				<button
					type="button"
					className="bare-btn-primary"
					onClick={() => setActiveTab("sessions")}
				>
					Open Sessions
				</button>
			</div>
		);
	}

	const {
		session,
		runtime,
		generating,
		phase,
		streamingDraft,
		streamingReasoning,
		prepProgress,
		lastError,
	} = ctrlState;
	const activePoi = runtime.pois[runtime.activePoiId];
	const activeHooks = runtime.pacing.hooks.filter(h => h.active);

	return (
		<section className={styles.view}>
			<div className={styles.sceneStrip}>
				<div className={styles.sceneMeta}>
					<strong className={styles.sessionTitle}>{session.title}</strong>
					<span className={styles.sep}>|</span>
					<span>{formatWorldTime(runtime.time, session.baked.world.calendar)}</span>
					<span className={styles.sep}>|</span>
					<span>{activePoi?.name ?? runtime.location}</span>
				</div>
				<div className={styles.sceneRight}>
					<button
						type="button"
						className={styles.stripBtn}
						onClick={() => setDrawerOpen(true, "scene")}
						title="View Scene Arc, Hooks, and Pacing Mode"
					>
						{SCENE_ARC_LABELS[runtime.pacing.stage]}
						{" "}
						·
						{runtime.pacing.mode.replace("_", "-")}
						{" "}
						(depth
						{runtime.pacing.payoffDepth}
						)
					</button>
					{activeHooks.length > 0 && (
						<button
							type="button"
							className={styles.stripBtn}
							onClick={() => setDrawerOpen(true, "scene")}
						>
							Hooks:
							{" "}
							{activeHooks.length}
						</button>
					)}
				</div>
			</div>

			{lastError && (
				<div className={styles.errorBanner} role="alert">
					<span>{lastError}</span>
				</div>
			)}

			<PreGamePanel />

			<div className={styles.messages}>
				{branch.map((node, index) => {
					const { siblings, index: sibIdx } = getSiblings(session, node.id);
					return (
						<MessageItem
							key={node.id}
							node={node}
							runtime={runtime}
							playerName={session.baked.player.name}
							isLeaf={index === branch.length - 1 && node.childrenIds.length === 0}
							generating={generating}
							siblingIndex={sibIdx}
							totalSiblings={siblings.length}
							prevSiblingId={sibIdx > 0 ? siblings[sibIdx - 1]?.id : undefined}
							nextSiblingId={sibIdx < siblings.length - 1 ? siblings[sibIdx + 1]?.id : undefined}
							onSelectSibling={id => void controller.selectSibling(id)}
							onRegenerate={id => void controller.regenerate(id)}
							onEditInPlace={(id, content) => void controller.editMessage(id, content)}
							onEditAndResend={(id, content) => void controller.editAndResend(id, content)}
							onResumePartial={id => void controller.resumePartial(id)}
							onSelectChoice={text => void controller.send(text, "user")}
						/>
					);
				})}

				{generating && (
					<div className={styles.streamingBox}>
						<div className={styles.streamingHeader}>
							{phase === "director"
								? "Director auditing turn & updating world..."
								: phase === "compacting"
									? "Compacting chapter archive..."
									: phase === "direction"
										? "Director planning pre-game direction..."
										: phase === "prep"
											? prepProgress
												? `Generating mood-setting prologue beat ${prepProgress.current} of ${prepProgress.total}...`
												: "Generating mood-setting prologue beat..."
											: phase === "lucky"
												? "Reworking opening scene via Feeling Lucky..."
												: "Generating story..."}
						</div>
						{streamingReasoning && (
							<details open className={styles.streamingReasoning}>
								<summary>Thinking</summary>
								<pre>{streamingReasoning}</pre>
							</details>
						)}
						{streamingDraft
							&& <div className={styles.streamingDraft}>{streamingDraft}</div>}
					</div>
				)}
			</div>
		</section>
	);
}
