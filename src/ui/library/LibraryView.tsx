import { type ChangeEvent, useState } from "react";
import { type CollisionPolicy, parseToml, serializePrettyToml } from "../../core/codec";
import { createId } from "../../core/types";
import type { CharacterTemplate } from "../../domain/cast";
import type { EntitySoul } from "../../domain/entity";
import type { LoreBook } from "../../domain/lore";
import { exportRulePackToml, importRulePackToml, type RulePack } from "../../domain/rulepack";
import { SAMPLE_CHARACTER, SAMPLE_DIRECTOR_ENTITY, SAMPLE_LORE, SAMPLE_RULEPACK, SAMPLE_WORLD } from "../../domain/samples";
import { importV2PackZip, importV2Text } from "../../domain/v2_loader";
import type { WorldTemplate } from "../../domain/world";
import { acceptWizardProposal, runWizardTurn, type WizardAssetKind, type WizardMessage, type WizardProposal } from "../../engine/wizard";
import { BareModal } from "../common/BareModal";
import { llmClient, useAppStore } from "../store";
import styles from "./LibraryView.module.css";

type LibraryTab = "worlds" | "characters" | "entities" | "lore" | "rulepacks";

const TAB_TO_ASSET_KIND: Record<LibraryTab, WizardAssetKind> = {
	worlds: "world",
	characters: "character",
	entities: "entity",
	lore: "lore",
	rulepacks: "rulepack",
};

export function LibraryView() {
	const worlds = useAppStore(s => s.worlds);
	const characters = useAppStore(s => s.characters);
	const entities = useAppStore(s => s.entities);
	const loreBooks = useAppStore(s => s.loreBooks);
	const rulePacks = useAppStore(s => s.rulePacks);
	const llmSettings = useAppStore(s => s.llmSettings);
	const promptAddenda = useAppStore(s => s.promptAddenda);

	const saveWorld = useAppStore(s => s.saveWorld);
	const deleteWorld = useAppStore(s => s.deleteWorld);
	const saveCharacter = useAppStore(s => s.saveCharacter);
	const deleteCharacter = useAppStore(s => s.deleteCharacter);
	const saveEntity = useAppStore(s => s.saveEntity);
	const deleteEntity = useAppStore(s => s.deleteEntity);
	const saveLoreBook = useAppStore(s => s.saveLoreBook);
	const deleteLoreBook = useAppStore(s => s.deleteLoreBook);
	const saveRulePack = useAppStore(s => s.saveRulePack);
	const deleteRulePack = useAppStore(s => s.deleteRulePack);
	const importV2Bundle = useAppStore(s => s.importV2Bundle);

	const [tab, setTab] = useState<LibraryTab>("worlds");
	const [selectedId, setSelectedId] = useState<string>("");
	const [tomlText, setTomlText] = useState("");
	const [status, setStatus] = useState<string | null>(null);

	// Asset Wizard state
	const [wizardOpen, setWizardOpen] = useState(false);
	const [wizardInput, setWizardInput] = useState("");
	const [wizardBusy, setWizardBusy] = useState(false);
	const [wizardHistory, setWizardHistory] = useState<WizardMessage[]>([]);

	// Temporary v2 Loader modal state
	const [v2ModalOpen, setV2ModalOpen] = useState(false);
	const [v2Paste, setV2Paste] = useState("");
	const [v2Policy, setV2Policy] = useState<CollisionPolicy>("overwrite");
	const [v2Result, setV2Result] = useState<string | null>(null);

	const assetKind = TAB_TO_ASSET_KIND[tab];
	const selectedWorld = tab === "worlds" ? worlds.find(w => w.id === selectedId) : undefined;

	const handleToggleWorldLoreLink = async (loreId: string) => {
		if (!selectedWorld) return;
		const current = selectedWorld.defaultLoreBookIds ?? [];
		const nextIds = current.includes(loreId)
			? current.filter(id => id !== loreId)
			: [...current, loreId];
		const updated: WorldTemplate = { ...selectedWorld, defaultLoreBookIds: nextIds };
		await saveWorld(updated);
		const exp = serializePrettyToml(updated as unknown as Record<string, unknown>);
		if (exp.ok) setTomlText(exp.value);
		setStatus(`Updated linked LoreBooks for "${updated.name}" (${nextIds.length} linked).`);
	};

	const items: Array<{ id: string; name: string; raw: unknown }> = tab === "worlds"
		? worlds.map(w => ({ id: w.id, name: w.name, raw: w }))
		: tab === "characters"
			? characters.map(c => ({ id: c.id, name: c.name, raw: c }))
			: tab === "entities"
				? entities.map(e => ({ id: e.id, name: `${e.name} (${e.role})`, raw: e }))
				: tab === "lore"
					? loreBooks.map(b => ({ id: b.id, name: b.name, raw: b }))
					: rulePacks.map(p => ({
							id: p.id,
							name: `${p.name} [${p.enabled ? "ON" : "OFF"}]`,
							raw: p,
						}));

	const loadIntoEditor = (id: string, raw: unknown) => {
		setSelectedId(id);
		setStatus(null);
		setWizardHistory([]);
		if (tab === "rulepacks") {
			const exp = exportRulePackToml(raw as RulePack);
			setTomlText(exp.ok ? exp.value : "");
		} else {
			const exp = serializePrettyToml(raw as Record<string, unknown>);
			setTomlText(exp.ok ? exp.value : "");
		}
	};

	const handleNew = async () => {
		if (tab === "worlds") {
			const next: WorldTemplate = {
				...SAMPLE_WORLD,
				id: createId("world"),
				name: "New World",
			};
			await saveWorld(next);
			loadIntoEditor(next.id, next);
		} else if (tab === "characters") {
			const next: CharacterTemplate = {
				...SAMPLE_CHARACTER,
				id: createId("char"),
				name: "New Character",
			};
			await saveCharacter(next);
			loadIntoEditor(next.id, next);
		} else if (tab === "entities") {
			const next: EntitySoul = {
				...SAMPLE_DIRECTOR_ENTITY,
				id: createId("ent"),
				name: "New Entity",
			};
			await saveEntity(next);
			loadIntoEditor(next.id, next);
		} else if (tab === "lore") {
			const next: LoreBook = { ...SAMPLE_LORE, id: createId("lore"), name: "New Lore Book" };
			await saveLoreBook(next);
			loadIntoEditor(next.id, next);
		} else {
			const next: RulePack = {
				...SAMPLE_RULEPACK,
				id: createId("pack"),
				name: "New Rule-Pack",
			};
			await saveRulePack(next);
			loadIntoEditor(next.id, next);
		}
	};

	const handleSaveToml = async (source = tomlText) => {
		setStatus(null);
		if (tab === "rulepacks") {
			const parsed = importRulePackToml(source);
			if (!parsed.ok) {
				setStatus(parsed.error.kind === "invalid" ? parsed.error.issues.map(i => `${i.path}: ${i.message}`).join(" | ") : "Invalid Rule-Pack.");
				return;
			}
			await saveRulePack(parsed.value);
			setSelectedId(parsed.value.id);
			setStatus(`Saved Rule-Pack "${parsed.value.name}".`);
			return;
		}

		const parsed = parseToml(source);
		if (!parsed.ok) {
			setStatus(parsed.error.kind === "invalid" ? parsed.error.issues[0]?.message ?? "Invalid TOML." : "Invalid TOML.");
			return;
		}
		const obj = parsed.value;
		const id = typeof obj.id === "string" && obj.id ? obj.id : selectedId || createId(tab);
		obj.id = id;

		if (tab === "worlds") await saveWorld(obj as unknown as WorldTemplate);
		else if (tab === "characters") await saveCharacter(obj as unknown as CharacterTemplate);
		else if (tab === "entities") await saveEntity(obj as unknown as EntitySoul);
		else await saveLoreBook(obj as unknown as LoreBook);

		setSelectedId(id);
		setStatus(`Saved ${tab} TOML (${id}).`);
	};

	const handleDelete = async (id: string) => {
		if (tab === "worlds") await deleteWorld(id);
		else if (tab === "characters") await deleteCharacter(id);
		else if (tab === "entities") await deleteEntity(id);
		else if (tab === "lore") await deleteLoreBook(id);
		else await deleteRulePack(id);
		if (selectedId === id) {
			setSelectedId("");
			setTomlText("");
		}
	};

	const handleWizardSend = async () => {
		if (!wizardInput.trim() || !tomlText.trim() || wizardBusy) return;
		const prompt = wizardInput.trim();
		setWizardInput("");
		setWizardBusy(true);
		const res = await runWizardTurn({
			assetKind,
			target: `${assetKind}:${selectedId || "draft"}`,
			currentToml: tomlText,
			userPrompt: prompt,
			history: wizardHistory,
			client: llmClient,
			llmSettings,
			promptAddenda,
		});
		setWizardBusy(false);
		if (res.ok) {
			setWizardHistory(prev => [
				...prev,
				{ id: createId("wu"), role: "user", content: prompt, proposals: [] },
				res.value,
			]);
		} else {
			setStatus(res.error.kind === "llm" ? res.error.message : "Wizard request failed.");
		}
	};

	const handleAcceptProposal = async (proposal: WizardProposal) => {
		const res = acceptWizardProposal(proposal);
		if (!res.ok) {
			setStatus(res.error.kind === "invalid" ? res.error.issues.map(i => i.message).join(" | ") : "Proposal TOML invalid.");
			return;
		}
		setTomlText(res.value);
		await handleSaveToml(res.value);
	};

	const handleV2FileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
		const file = e.target.files?.[0];
		if (!file) return;
		setV2Result(null);

		if (file.name.toLowerCase().endsWith(".zip")) {
			const buf = await file.arrayBuffer();
			const res = await importV2PackZip(buf);
			if (!res.ok) {
				setV2Result(res.error.kind === "invalid" ? res.error.issues.map(i => i.message).join(" | ") : "Failed to unpack ZIP.");
				return;
			}
			const summary = await importV2Bundle(res.value, v2Policy);
			setV2Result(summary);
		} else {
			const text = await file.text();
			const res = importV2Text(text, file.name);
			if (!res.ok) {
				setV2Result(res.error.kind === "invalid" ? res.error.issues.map(i => i.message).join(" | ") : "Failed to parse file.");
				return;
			}
			const summary = await importV2Bundle(res.value, v2Policy);
			setV2Result(summary);
		}
		e.target.value = "";
	};

	const handleV2PasteImport = async () => {
		if (!v2Paste.trim()) return;
		const res = importV2Text(v2Paste, "pasted.toml");
		if (!res.ok) {
			setV2Result(res.error.kind === "invalid" ? res.error.issues.map(i => i.message).join(" | ") : "Failed to parse pasted content.");
			return;
		}
		const summary = await importV2Bundle(res.value, v2Policy);
		setV2Result(summary);
		setV2Paste("");
	};

	return (
		<div className={styles.view}>
			<div className={styles.subNav}>
				{(["worlds", "characters", "entities", "lore", "rulepacks"] as LibraryTab[]).map(t => (
					<button
						key={t}
						type="button"
						className={tab === t ? "bare-btn-primary" : ""}
						onClick={() => {
							setTab(t);
							setSelectedId("");
							setTomlText("");
							setWizardHistory([]);
							setStatus(null);
						}}
					>
						{t.toUpperCase()}
					</button>
				))}
				<div className={styles.rightActions}>
					<button type="button" onClick={() => setV2ModalOpen(true)}>
						Import v2 Pack (Temp)
					</button>
					<button type="button" onClick={() => void handleNew()}>+ New</button>
					<button
						type="button"
						className={wizardOpen ? "bare-btn-primary" : ""}
						onClick={() => setWizardOpen(prev => !prev)}
					>
						Asset Wizard
					</button>
				</div>
			</div>

			{status && <div className={styles.status}>{status}</div>}

			<div className={styles.split}>
				<aside className={styles.listCol}>
					{items.map(item => (
						<div
							key={item.id}
							className={`${styles.listItem} ${selectedId === item.id ? styles.listActive : ""}`}
						>
							<button
								type="button"
								className={styles.selectBtn}
								onClick={() => loadIntoEditor(item.id, item.raw)}
							>
								{item.name}
							</button>
							<button
								type="button"
								className={styles.delBtn}
								onClick={() => void handleDelete(item.id)}
								title="Delete asset"
							>
								x
							</button>
						</div>
					))}
				</aside>

				<section className={styles.editorCol}>
					{selectedWorld && (
						<div className={styles.linkBar}>
							<span className={styles.linkTitle}>
								Linked Default Lore Books for
								{selectedWorld.name}
								:
							</span>
							<div className={styles.linkChecks}>
								{loreBooks.length === 0
									? <span className={styles.hint}>No LoreBooks yet.</span>
									: loreBooks.map(book => (
											<label key={book.id} className={styles.linkItem}>
												<input
													type="checkbox"
													checked={(selectedWorld.defaultLoreBookIds ?? []).includes(book.id)}
													onChange={() => void handleToggleWorldLoreLink(book.id)}
												/>
												<span>{book.name}</span>
											</label>
										))}
							</div>
						</div>
					)}
					<div className={styles.editorHead}>
						<span>
							TOML Document · Schema:
							<strong>{assetKind}</strong>
							{" "}
							(
							{selectedId || "select an asset"}
							)
						</span>
						<button
							type="button"
							className="bare-btn-primary"
							disabled={!tomlText.trim()}
							onClick={() => void handleSaveToml()}
						>
							Validate &amp; Save TOML
						</button>
					</div>
					<textarea
						className={styles.tomlArea}
						rows={22}
						value={tomlText}
						placeholder="Select an item on the left (prose fields render as multiline TOML)..."
						onChange={e => setTomlText(e.target.value)}
					/>
				</section>

				{wizardOpen && (
					<aside className={styles.wizardCol}>
						<h3>
							Asset Wizard · Schema-Aware (
							{assetKind}
							)
						</h3>
						<div className={styles.wizardLog}>
							{wizardHistory.map(msg => (
								<div key={msg.id} className={styles.wizMsg}>
									<strong>
										{msg.role}
										:
									</strong>
									{" "}
									{msg.content}
									{msg.proposals.map(prop => (
										<div key={prop.id} className={styles.propCard}>
											<div className={styles.propHead}>
												<span>
													{prop.toolName}
													{" "}
													(+
													{prop.addedLines}
													/-
													{prop.removedLines}
													)
												</span>
												<button
													type="button"
													onClick={() => void handleAcceptProposal(prop)}
												>
													Apply
												</button>
											</div>
											<pre className={styles.diffPre}>{prop.diff}</pre>
										</div>
									))}
								</div>
							))}
						</div>
						<div className={styles.wizRow}>
							<input
								type="text"
								className={styles.wizInput}
								placeholder={`Ask Wizard to edit this ${assetKind} TOML...`}
								value={wizardInput}
								onChange={e => setWizardInput(e.target.value)}
								onKeyDown={e => e.key === "Enter" && void handleWizardSend()}
							/>
							<button
								type="button"
								className="bare-btn-primary"
								disabled={wizardBusy}
								onClick={() => void handleWizardSend()}
							>
								{wizardBusy ? "..." : "Run"}
							</button>
						</div>
					</aside>
				)}
			</div>

			<BareModal
				open={v2ModalOpen}
				title="Temporary v2 Pack & Rule-Pack Loader"
				onClose={() => setV2ModalOpen(false)}
			>
				<p className={styles.hint}>
					Upload a legacy v2
					{" "}
					<code>.zip</code>
					{" "}
					(
					<code>sloppy-pub-pack</code>
					) or a
					{" "}
					<code>.toml</code>
					{" "}
					/
					{" "}
					<code>.pack</code>
					{" "}
					/
					{" "}
					<code>.json</code>
					{" "}
					file containing v2 Worlds, Characters, LoreBooks, or Rule-Packs, or paste
					TOML/JSON below.
				</p>

				<div className={styles.wizRow}>
					<label>
						Collision policy:
						{" "}
						<select
							value={v2Policy}
							onChange={e => setV2Policy(e.target.value as CollisionPolicy)}
						>
							<option value="overwrite">Overwrite existing</option>
							<option value="skip">Skip duplicates</option>
							<option value="rename">Rename &amp; new ID</option>
						</select>
					</label>
					<input
						type="file"
						accept=".zip,.toml,.pack,.json"
						onChange={e => void handleV2FileUpload(e)}
					/>
				</div>

				<textarea
					rows={10}
					className={styles.tomlArea}
					placeholder="Or paste v2 Rule-Pack / World / Character / Lore TOML or JSON here..."
					value={v2Paste}
					onChange={e => setV2Paste(e.target.value)}
				/>

				<div className={styles.wizRow}>
					<button
						type="button"
						className="bare-btn-primary"
						disabled={!v2Paste.trim()}
						onClick={() => void handleV2PasteImport()}
					>
						Import Pasted v2 Content
					</button>
				</div>

				{v2Result && <div className={styles.status}>{v2Result}</div>}
			</BareModal>
		</div>
	);
}
