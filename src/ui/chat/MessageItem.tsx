import { memo, useMemo, useState } from "react";
import Markdown from "react-markdown";
import rehypeRaw from "rehype-raw";
import type { MessageNode, RuntimeState } from "../../domain/session";
import { evaluateChoiceGate } from "../../domain/state";
import { parseStoryXml } from "../../domain/xml";
import styles from "./MessageItem.module.css";

interface MessageItemProps {
	node: MessageNode;
	runtime: RuntimeState;
	playerName: string;
	isLeaf: boolean;
	generating: boolean;
	siblingIndex: number;
	totalSiblings: number;
	prevSiblingId?: string;
	nextSiblingId?: string;
	onSelectSibling: (id: string) => void;
	onRegenerate: (id: string) => void;
	onEditInPlace: (id: string, content: string) => void;
	onEditAndResend: (id: string, content: string) => void;
	onResumePartial: (id: string) => void;
	onSelectChoice: (choiceText: string) => void;
}

function resolveBarKind(node: MessageNode): "assistant" | "user" | "ooc" | "app" | "interlude" {
	if (node.role === "assistant") {
		return node.action === "interlude" ? "interlude" : "assistant";
	}
	if (node.sender === "ooc") return "ooc";
	if (node.sender === "app") return node.action === "interlude" ? "interlude" : "app";
	return "user";
}

function MessageItemInner({
	node,
	runtime,
	playerName,
	isLeaf,
	generating,
	siblingIndex,
	totalSiblings,
	prevSiblingId,
	nextSiblingId,
	onSelectSibling,
	onRegenerate,
	onEditInPlace,
	onEditAndResend,
	onResumePartial,
	onSelectChoice,
}: MessageItemProps) {
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(node.content);
	const [copied, setCopied] = useState(false);

	const barKind = resolveBarKind(node);
	const parsed = useMemo(
		() => (node.role === "assistant" ? parseStoryXml(node.content) : null),
		[node.role, node.content],
	);

	const gateCtx = useMemo(() => ({
		world: runtime.worldStates,
		player: runtime.playerStates,
		characters: Object.fromEntries(
			Object.values(runtime.characters).map(c => [
				c.id,
				{ name: c.name, states: c.states, maskLayer: c.maskLayer },
			]),
		),
		relations: runtime.relations,
	}), [runtime]);

	const handleCopy = () => {
		void navigator.clipboard?.writeText(node.content);
		setCopied(true);
		setTimeout(() => setCopied(false), 1200);
	};

	const handleSaveInPlace = () => {
		if (!draft.trim()) return;
		setEditing(false);
		onEditInPlace(node.id, draft);
	};

	const handleSaveAndResend = () => {
		if (!draft.trim()) return;
		setEditing(false);
		onEditAndResend(node.id, draft);
	};

	return (
		<article className={styles.container} data-bar={barKind}>
			<div className={styles.headerRow}>
				<span className={styles.senderTag}>
					{node.role === "assistant"
						? node.isPrep ? "Prologue" : "Story"
						: node.sender === "ooc"
							? "OOC"
							: node.sender === "app"
								? `App · ${node.action ?? "continue"}`
								: playerName}
				</span>
				{node.partial && <span className={styles.partialBadge}>Partial</span>}
				{node.branchName && <span className={styles.metaTag}>{node.branchName}</span>}
			</div>

			{node.reasoning && (
				<details className={styles.collapsible}>
					<summary>Reasoning</summary>
					<pre className={styles.reasoningPre}>{node.reasoning}</pre>
				</details>
			)}

			{editing
				? (
						<div className={styles.editBox}>
							<textarea
								className={styles.editArea}
								rows={node.role === "assistant" ? 8 : 4}
								value={draft}
								onChange={e => setDraft(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
										e.preventDefault();
										handleSaveInPlace();
									} else if (e.key === "Escape") {
										setEditing(false);
									}
								}}
								autoFocus
							/>
							<div className={styles.editActions}>
								<button type="button" onClick={() => setEditing(false)}>Cancel</button>
								{node.role === "assistant"
									? (
											<button
												type="button"
												className="bare-btn-primary"
												onClick={handleSaveInPlace}
											>
												Save Edit
											</button>
										)
									: (
											<>
												<button type="button" onClick={handleSaveInPlace}>
													Save Only
												</button>
												<button
													type="button"
													className="bare-btn-primary"
													onClick={handleSaveAndResend}
												>
													Save &amp; Resend
												</button>
											</>
										)}
							</div>
						</div>
					)
				: node.role === "assistant" && parsed
					? (
							<div className={styles.blocks}>
								{parsed.blocks.map((block, idx) => {
									if (block.kind === "narration") {
										return (
											<div key={idx} className={styles.narration}>
												<Markdown
													rehypePlugins={[rehypeRaw]}
												>
													{block.text}
												</Markdown>
											</div>
										);
									}
									if (block.kind === "speech") {
										return (
											<div key={idx} className={styles.speech}>
												<div className={styles.speechHeader}>
													<strong>{block.who}</strong>
													{block.emotion && (
														<span className={styles.emotionTag}>
															(
															{block.emotion}
															)
														</span>
													)}
												</div>
												<div className={styles.speechBody}>
													<Markdown
														rehypePlugins={[rehypeRaw]}
													>
														{block.text}
													</Markdown>
												</div>
											</div>
										);
									}
									if (block.kind === "thought") {
										return (
											<details key={idx} className={styles.collapsible}>
												<summary>
													Subtext ·
													{" "}
													{block.who}
													{block.mask ? ` [mask: ${block.mask}${block.truth ? ` / truth: ${block.truth}` : ""}]` : ""}
												</summary>
												<p className={styles.thoughtBody}>{block.text}</p>
											</details>
										);
									}
									return (
										<div key={idx} className={styles.choices}>
											{block.choices.map((choice) => {
												const gate = evaluateChoiceGate(choice.gate, gateCtx);
												return (
													<button
														key={choice.id}
														type="button"
														className={styles.choiceBtn}
														disabled={generating || !gate.unlocked}
														onClick={() => onSelectChoice(choice.text)}
													>
														<span>{choice.text}</span>
														{!gate.unlocked && gate.reason && (
															<span
																className={styles.lockReason}
															>
																{gate.reason}
															</span>
														)}
													</button>
												);
											})}
										</div>
									);
								})}
							</div>
						)
					: (
							<div className={styles.userBody}>{node.content}</div>
						)}

			{node.chips && node.chips.length > 0 && (
				<div className={styles.chips}>
					{node.chips.map((chip, idx) => (
						<span key={idx} className={styles.chip} data-kind={chip.kind}>
							{chip.text}
						</span>
					))}
				</div>
			)}

			<div className={styles.actionBar}>
				{totalSiblings > 1 && (
					<div className={styles.pager}>
						<button
							type="button"
							className={styles.smallBtn}
							disabled={generating || !prevSiblingId}
							onClick={() => prevSiblingId && onSelectSibling(prevSiblingId)}
							aria-label="Previous branch"
						>
							&lt;
						</button>
						<span className={styles.pagerCount}>
							{siblingIndex + 1}
							/
							{totalSiblings}
						</span>
						<button
							type="button"
							className={styles.smallBtn}
							disabled={generating || !nextSiblingId}
							onClick={() => nextSiblingId && onSelectSibling(nextSiblingId)}
							aria-label="Next branch"
						>
							&gt;
						</button>
					</div>
				)}

				<div className={styles.actionsRight}>
					{node.partial && isLeaf && (
						<button
							type="button"
							className={styles.smallBtn}
							disabled={generating}
							onClick={() => onResumePartial(node.id)}
						>
							Resume
						</button>
					)}
					{node.role === "assistant" && (
						<button
							type="button"
							className={styles.smallBtn}
							disabled={generating}
							onClick={() => onRegenerate(node.id)}
						>
							Regen
						</button>
					)}
					{(node.role === "assistant" || (node.role === "user" && node.sender !== "app")) && (
						<button
							type="button"
							className={styles.smallBtn}
							disabled={generating}
							onClick={() => {
								setDraft(node.content);
								setEditing(true);
							}}
						>
							Edit
						</button>
					)}
					<button type="button" className={styles.smallBtn} onClick={handleCopy}>
						{copied ? "Copied" : "Copy"}
					</button>
				</div>
			</div>
		</article>
	);
}

export const MessageItem = memo(MessageItemInner);
