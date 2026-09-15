import { create } from "zustand";
import { type CollisionPolicy, resolveCollision } from "../core/codec";
import type { CharacterTemplate, PlayerSetup } from "../domain/cast";
import { createDefaultUserDossier, type EntitySoul, type UserDossier } from "../domain/entity";
import type { LoreBook } from "../domain/lore";
import type { PacingMode } from "../domain/pacing";
import type { RulePack } from "../domain/rulepack";
import { DEFAULT_PLAYER_SETUP, SAMPLE_CHARACTER, SAMPLE_DIRECTOR_ENTITY, SAMPLE_LORE, SAMPLE_RULEPACK, SAMPLE_WORLD } from "../domain/samples";
import { bakeSession, type BranchSessionOptions, cloneSessionAsBranch, quickLoadSession, type Session, type SyncPolicy } from "../domain/session";
import type { V2ImportBundle } from "../domain/v2_loader";
import type { WorldTemplate } from "../domain/world";
import { type ControllerState, createSessionController, type SessionController } from "../engine/controller";
import type { LuckyHistoryEntry } from "../engine/lucky";
import { createLlmClient } from "../llm/client";
import { createEmptyPromptAddenda, type PromptAddenda } from "../llm/prompt";
import { DEFAULT_LLM_SETTINGS, type LlmScope, type LlmSettings } from "../llm/settings";
import { createDefaultKvStore } from "../storage/kv";
import { createRepo, createSingletonStore, KEY_PREFIX } from "../storage/repo";

export type AppTab = "chat" | "sessions" | "library" | "settings";
export type ThemePref = "system" | "light" | "dark";
export type FontPref = "mono" | "sans";

export interface UiPrefs {
	theme: ThemePref;
	font: FontPref;
	spoilers: boolean;
	hideIntent: boolean;
	defaultPacing: PacingMode;
	player: PlayerSetup;
}

const DEFAULT_UI_PREFS: UiPrefs = {
	theme: "system",
	font: "mono",
	spoilers: false,
	hideIntent: false,
	defaultPacing: "slow_burn",
	player: DEFAULT_PLAYER_SETUP,
};

// Shared IndexedDB-backed repositories under sp:v3:
export const kvStore = createDefaultKvStore();
export const worldRepo = createRepo<WorldTemplate>(kvStore, KEY_PREFIX.world, "World");
export const characterRepo = createRepo<CharacterTemplate>(kvStore, KEY_PREFIX.character, "Character");
export const loreRepo = createRepo<LoreBook>(kvStore, KEY_PREFIX.lore, "LoreBook");
export const rulePackRepo = createRepo<RulePack>(kvStore, KEY_PREFIX.rulepack, "RulePack");
export const entityRepo = createRepo<EntitySoul>(kvStore, KEY_PREFIX.entity, "Entity");
export const sessionRepo = createRepo<Session>(kvStore, KEY_PREFIX.session, "Session");
export const luckyRepo = createRepo<LuckyHistoryEntry>(kvStore, KEY_PREFIX.lucky, "LuckyHistory");
export const dossierStore = createSingletonStore<UserDossier>(kvStore, `${KEY_PREFIX.dossier}user`, createDefaultUserDossier);
export const llmSettingsStore = createSingletonStore<LlmSettings>(kvStore, `${KEY_PREFIX.settings}llm`, () => DEFAULT_LLM_SETTINGS);
export const uiPrefsStore = createSingletonStore<UiPrefs>(kvStore, `${KEY_PREFIX.settings}ui`, () => DEFAULT_UI_PREFS);
export const promptAddendaStore = createSingletonStore<PromptAddenda>(
	kvStore,
	`${KEY_PREFIX.profile}addenda`,
	createEmptyPromptAddenda,
);

export const llmClient = createLlmClient();

interface AppStoreState {
	ready: boolean;
	activeTab: AppTab;
	isDrawerOpen: boolean;
	drawerTab: "scene" | "cast" | "director" | "rules" | "prompt";
	isGreenRoomOpen: boolean;
	activeSessionId: string | null;
	controller: SessionController | null;
	controllerState: ControllerState | null;
	worlds: WorldTemplate[];
	characters: CharacterTemplate[];
	loreBooks: LoreBook[];
	rulePacks: RulePack[];
	entities: EntitySoul[];
	sessions: Session[];
	luckyHistory: LuckyHistoryEntry[];
	dossier: UserDossier;
	llmSettings: LlmSettings;
	uiPrefs: UiPrefs;
	promptAddenda: PromptAddenda;

	init(): Promise<void>;

	refreshLibrary(): Promise<void>;

	setActiveTab(tab: AppTab): void;

	setDrawerOpen(open: boolean, tab?: AppStoreState["drawerTab"]): void;

	setGreenRoomOpen(open: boolean): void;

	selectSession(sessionId: string): Promise<void>;

	createBakedSession(input: {
		title?: string;
		worldId: string;
		characterIds: string[];
		loreBookIds: string[];
		rulePackIds: string[];
		directorEntityId?: string;
		syncPolicy: SyncPolicy;
		pacingMode: PacingMode;
		startingPrompt?: string;
	}): Promise<void>;

	createQuickSession(prompt: string, title?: string): Promise<void>;

	branchSession(sourceSessionId: string, options: BranchSessionOptions): Promise<Session | null>;

	deleteSession(sessionId: string): Promise<void>;

	saveLlmSettings(next: LlmSettings): Promise<void>;

	saveUiPrefs(next: UiPrefs): Promise<void>;

	savePromptAddendum(scope: LlmScope, text: string): Promise<void>;

	importV2Bundle(bundle: V2ImportBundle, policy: CollisionPolicy): Promise<string>;

	saveWorld(world: WorldTemplate): Promise<void>;

	deleteWorld(id: string): Promise<void>;

	saveCharacter(char: CharacterTemplate): Promise<void>;

	deleteCharacter(id: string): Promise<void>;

	saveLoreBook(book: LoreBook): Promise<void>;

	deleteLoreBook(id: string): Promise<void>;

	saveRulePack(pack: RulePack): Promise<void>;

	deleteRulePack(id: string): Promise<void>;

	saveEntity(entity: EntitySoul): Promise<void>;

	deleteEntity(id: string): Promise<void>;
}

let activeUnsub: (() => void) | null = null;

function applyDocumentPrefs(prefs: UiPrefs): void {
	if (typeof document === "undefined") return;
	const root = document.documentElement;
	if (prefs.theme === "system") {
		root.removeAttribute("data-theme");
	} else {
		root.setAttribute("data-theme", prefs.theme);
	}
	root.setAttribute("data-font", prefs.font);
}

export const useAppStore = create<AppStoreState>((set, get) => ({
	ready: false,
	activeTab: "chat",
	isDrawerOpen: false,
	drawerTab: "scene",
	isGreenRoomOpen: false,
	activeSessionId: null,
	controller: null,
	controllerState: null,
	worlds: [],
	characters: [],
	loreBooks: [],
	rulePacks: [],
	entities: [],
	sessions: [],
	luckyHistory: [],
	dossier: createDefaultUserDossier(),
	llmSettings: DEFAULT_LLM_SETTINGS,
	uiPrefs: DEFAULT_UI_PREFS,
	promptAddenda: createEmptyPromptAddenda(),

	async init() {
		if (get().ready) return;

		const [wRes, cRes, lRes, rRes, eRes, sRes, luckyRes, dRes, llmRes, uiRes, addRes] = await Promise.all([
			worldRepo.list(),
			characterRepo.list(),
			loreRepo.list(),
			rulePackRepo.list(),
			entityRepo.list(),
			sessionRepo.list(),
			luckyRepo.list(),
			dossierStore.load(),
			llmSettingsStore.load(),
			uiPrefsStore.load(),
			promptAddendaStore.load(),
		]);

		let worlds = wRes.ok ? wRes.value : [];
		let characters = cRes.ok ? cRes.value : [];
		let loreBooks = lRes.ok ? lRes.value : [];
		let rulePacks = rRes.ok ? rRes.value : [];
		let entities = eRes.ok ? eRes.value : [];
		let sessions = sRes.ok ? sRes.value : [];

		if (worlds.length === 0) {
			await worldRepo.save(SAMPLE_WORLD);
			await characterRepo.save(SAMPLE_CHARACTER);
			await loreRepo.save(SAMPLE_LORE);
			await rulePackRepo.save(SAMPLE_RULEPACK);
			await entityRepo.save(SAMPLE_DIRECTOR_ENTITY);

			worlds = [SAMPLE_WORLD];
			characters = [SAMPLE_CHARACTER];
			loreBooks = [SAMPLE_LORE];
			rulePacks = [SAMPLE_RULEPACK];
			entities = [SAMPLE_DIRECTOR_ENTITY];
		}

		if (sessions.length === 0) {
			const starter = bakeSession({
				title: "The Rain-Bound Archive",
				world: worlds[0]!,
				characters: characters.slice(0, 1),
				loreBooks,
				rulePacks: rulePacks.filter(p => p.enabled),
				player: uiRes.ok ? uiRes.value.player : DEFAULT_PLAYER_SETUP,
				directorEntity: entities.find(e => e.role === "director"),
				pacingMode: "slow_burn",
			});
			await sessionRepo.save(starter);
			sessions = [starter];
		}

		sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
		const uiPrefs = uiRes.ok ? uiRes.value : DEFAULT_UI_PREFS;
		applyDocumentPrefs(uiPrefs);

		set({
			ready: true,
			worlds,
			characters,
			loreBooks,
			rulePacks,
			entities,
			sessions,
			luckyHistory: luckyRes.ok ? luckyRes.value : [],
			dossier: dRes.ok ? dRes.value : createDefaultUserDossier(),
			llmSettings: llmRes.ok ? llmRes.value : DEFAULT_LLM_SETTINGS,
			uiPrefs,
			promptAddenda: addRes.ok ? { ...createEmptyPromptAddenda(), ...addRes.value } : createEmptyPromptAddenda(),
		});

		if (sessions[0]) {
			await get().selectSession(sessions[0].id);
		}
	},

	async refreshLibrary() {
		const [wRes, cRes, lRes, rRes, eRes, sRes, luckyRes, dRes] = await Promise.all([
			worldRepo.list(),
			characterRepo.list(),
			loreRepo.list(),
			rulePackRepo.list(),
			entityRepo.list(),
			sessionRepo.list(),
			luckyRepo.list(),
			dossierStore.load(),
		]);
		const sessions = sRes.ok ? sRes.value.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) : [];
		set({
			worlds: wRes.ok ? wRes.value : get().worlds,
			characters: cRes.ok ? cRes.value : get().characters,
			loreBooks: lRes.ok ? lRes.value : get().loreBooks,
			rulePacks: rRes.ok ? rRes.value : get().rulePacks,
			entities: eRes.ok ? eRes.value : get().entities,
			sessions,
			luckyHistory: luckyRes.ok ? luckyRes.value : get().luckyHistory,
			dossier: dRes.ok ? dRes.value : get().dossier,
		});
	},

	setActiveTab(tab) {
		set({ activeTab: tab });
	},

	setDrawerOpen(open, tab) {
		set(state => ({
			isDrawerOpen: open,
			drawerTab: tab ?? state.drawerTab,
		}));
	},

	setGreenRoomOpen(open) {
		set({ isGreenRoomOpen: open });
	},

	async selectSession(sessionId) {
		const loaded = await sessionRepo.get(sessionId);
		if (!loaded.ok) return;

		activeUnsub?.();
		const controller = createSessionController({
			session: loaded.value,
			client: llmClient,
			sessionRepo,
			dossierStore,
			entityRepo,
			luckyRepo,
			getSettings: () => get().llmSettings,
			getPromptAddenda: () => get().promptAddenda,
		});

		activeUnsub = controller.subscribe(() => {
			const nextCtrlState = controller.getState();
			set((prev) => {
				const updatedSessions = prev.sessions.map(s =>
					s.id === nextCtrlState.session.id ? nextCtrlState.session : s,
				);
				return {
					controllerState: nextCtrlState,
					sessions: updatedSessions,
				};
			});
			void dossierStore.load().then((res) => {
				if (res.ok) set({ dossier: res.value });
			});
		});

		set({
			activeSessionId: loaded.value.id,
			controller,
			controllerState: controller.getState(),
		});
	},

	async createBakedSession(input) {
		const state = get();
		const world = state.worlds.find(w => w.id === input.worldId) ?? state.worlds[0] ?? SAMPLE_WORLD;
		const characters = state.characters.filter(c => input.characterIds.includes(c.id));
		const loreBooks = state.loreBooks.filter(l => input.loreBookIds.includes(l.id));
		const rulePacks = state.rulePacks.filter(r => input.rulePackIds.includes(r.id));
		const directorEntity = state.entities.find(e => e.id === input.directorEntityId);

		const created = bakeSession({
			title: input.title || world.name,
			world,
			characters,
			loreBooks,
			rulePacks,
			player: state.uiPrefs.player,
			syncPolicy: input.syncPolicy,
			pacingMode: input.pacingMode,
			directorEntity,
			startingPrompt: input.startingPrompt,
		});

		await sessionRepo.save(created);
		await get().refreshLibrary();
		await get().selectSession(created.id);
		set({ activeTab: "chat" });
	},

	async createQuickSession(prompt, title) {
		const state = get();
		const created = quickLoadSession(prompt, {
			title: title || "Quick Story",
			playerName: state.uiPrefs.player.name,
			pacingMode: state.uiPrefs.defaultPacing,
			rulePacks: state.rulePacks.filter(p => p.enabled),
		});
		await sessionRepo.save(created);
		await get().refreshLibrary();
		await get().selectSession(created.id);
		set({ activeTab: "chat" });
	},

	async branchSession(sourceSessionId, options) {
		const loaded = await sessionRepo.get(sourceSessionId);
		const source = loaded.ok
			? loaded.value
			: get().sessions.find(s => s.id === sourceSessionId);
		if (!source) return null;

		const branched = cloneSessionAsBranch(source, options);
		await sessionRepo.save(branched);
		await get().refreshLibrary();
		await get().selectSession(branched.id);
		set({ activeTab: "chat" });
		return branched;
	},

	async deleteSession(sessionId) {
		await sessionRepo.delete(sessionId);
		await get().refreshLibrary();
		const remaining = get().sessions;
		if (get().activeSessionId === sessionId) {
			if (remaining[0]) {
				await get().selectSession(remaining[0].id);
			} else {
				activeUnsub?.();
				set({ activeSessionId: null, controller: null, controllerState: null });
			}
		}
	},

	async saveLlmSettings(next) {
		await llmSettingsStore.save(next);
		set({ llmSettings: next });
	},

	async saveUiPrefs(next) {
		await uiPrefsStore.save(next);
		applyDocumentPrefs(next);
		set({ uiPrefs: next });
	},

	async savePromptAddendum(scope, text) {
		const next: PromptAddenda = { ...get().promptAddenda, [scope]: text };
		await promptAddendaStore.save(next);
		set({ promptAddenda: next });
	},

	async importV2Bundle(bundle, policy) {
		const state = get();
		let wCount = 0;
		let cCount = 0;
		let lCount = 0;
		let rCount = 0;
		let skipped = 0;

		for (const world of bundle.worlds) {
			const res = resolveCollision(world, state.worlds, policy, "world");
			if (res.action === "skip") {
				skipped += 1;
				continue;
			}
			await worldRepo.save({ ...world, id: res.id, name: res.name });
			wCount += 1;
		}
		for (const char of bundle.characters) {
			const res = resolveCollision(char, state.characters, policy, "char");
			if (res.action === "skip") {
				skipped += 1;
				continue;
			}
			await characterRepo.save({ ...char, id: res.id, name: res.name });
			cCount += 1;
		}
		for (const lore of bundle.loreBooks) {
			const res = resolveCollision(lore, state.loreBooks, policy, "lore");
			if (res.action === "skip") {
				skipped += 1;
				continue;
			}
			await loreRepo.save({ ...lore, id: res.id, name: res.name });
			lCount += 1;
		}
		for (const pack of bundle.rulePacks) {
			const res = resolveCollision(pack, state.rulePacks, policy, "pack");
			if (res.action === "skip") {
				skipped += 1;
				continue;
			}
			await rulePackRepo.save({ ...pack, id: res.id, name: res.name });
			rCount += 1;
		}

		await get().refreshLibrary();
		return `Imported: ${wCount} worlds, ${cCount} characters, ${lCount} lore books, ${rCount} rule-packs${skipped > 0 ? ` (${skipped} skipped)` : ""}.`;
	},

	async saveWorld(world) {
		await worldRepo.save(world);
		await get().refreshLibrary();
	},

	async deleteWorld(id) {
		await worldRepo.delete(id);
		await get().refreshLibrary();
	},

	async saveCharacter(char) {
		await characterRepo.save(char);
		await get().refreshLibrary();
	},

	async deleteCharacter(id) {
		await characterRepo.delete(id);
		await get().refreshLibrary();
	},

	async saveLoreBook(book) {
		await loreRepo.save(book);
		await get().refreshLibrary();
	},

	async deleteLoreBook(id) {
		await loreRepo.delete(id);
		await get().refreshLibrary();
	},

	async saveRulePack(pack) {
		await rulePackRepo.save(pack);
		await get().refreshLibrary();
	},

	async deleteRulePack(id) {
		await rulePackRepo.delete(id);
		await get().refreshLibrary();
	},

	async saveEntity(entity) {
		await entityRepo.save(entity);
		await get().refreshLibrary();
	},

	async deleteEntity(id) {
		await entityRepo.delete(id);
		await get().refreshLibrary();
	},
}));
