# Sloppy Pub v3 — Architecture & Product Specification

Sloppy Pub v3 is a local-first, self-improving roleplay engine for interactive narrative with OpenAI-compatible Large
Language Models (LLMs) such as `llama.cpp`. It targets consumer hardware constraints (24GB VRAM, 65K context window)
where KV-cache retention, low prefill latency, and cognitive offloading determine playability.

---

## 1. Design Philosophy & Five Interlocking Loops

Instead of static prompts, random dice rolls, or manual micromanagement, Sloppy Pub v3 operates five feedback loops that
keep prose grounded, persistent, and unhurried:

1. **Two-Phase Turn Self-Critique:** After every Phase 1 Story Pass, a KV-shared Phase 2 Director Pass audits the
   generated prose against character voices, epistemic witness rules, active Rule-Pack prohibitions, and the Cliché
   Banlist, then writes corrective acting orders for the next turn.
2. **Slow-Burn Story Pacing:** A dedicated Scene Arc and Emotional Inertia system makes narrative buildup, quiet
   moments, and character discovery genuinely rewarding so the story breathes instead of collapsing straight into
   premature payoffs.
3. **Behavioral User Profiling (`UserDossier`):** The Director observes explicit feedback (`<input from="ooc">`, Ask the
   Director, Green Room consensus, Author's Note) alongside implicit signals (`regenerate`, `editAndResend`, ignored
   hooks, Continue cadence, and rush impulses) to adapt pacing and tone.
4. **Cross-Session Entity Evolution (`EntitySoul`):** Memorable characters and Directors ascend into persistent global
   Entities that carry acting preferences, cross-session memory ledgers, and evolving meta-relationships across
   independent campaigns.
5. **External Rule-Pack Constraints (`RulePack`):** Domain-specific physical or social rules load at runtime from
   external `.toml` or `.pack` files. Pairwise numeric math resolves to one active narrative bracket per present pair in
   Zone 3 and optional negative `logit_bias` token suppression.

Narrative uncertainty comes from character agency, Emotional Inertia, Director pacing, and state-gated choices
(`gate="..."`) rather than dice rolls or skill checks.

---

## 2. Slow-Burn & Story Enjoyment Architecture

Standard LLM chat interfaces encourage rushing straight to climaxes because models comply in one turn and blank input
boxes make writing small talk feel like chores. Sloppy Pub v3 counters both causes through soft narrative friction and
rewarding buildup loops while never hard-locking player freedom.

### 2.1 Scene Arc & Pacing Modes

Every active scene tracks a 6-stage dramatic rhythm:

`establish -> complicate -> deepen -> pivot -> payoff -> aftermath`

Sessions configure one of three pacing modes (changeable mid-session in the drawer or Settings):

* `slow_burn` *(default)*: Targets 2 to 4 meaningful beats across `establish`, `complicate`, and `deepen` before priming
  a `payoff`.
* `steady`: Targets 1 to 2 buildup beats before escalating.
* `brisk`: Minimal narrative delay for fast action sequences.

### 2.2 Mask Layers & Earned Escalation (Emotional Inertia)

Each `CharacterInstance` starts guarded behind its Psychological Triad rather than immediately transparent:

1. **Layer 1 (`mask`):** Public armor (`personaMask`). Formal, deflective, or rehearsed behavior.
2. **Layer 2 (`cracks`):** Micro-tells, slips in cadence, and guarded honesty under pressure.
3. **Layer 3 (`shadow`):** Private desires, contradictions, and unguarded reactions (`shadowTruth`).
4. **Layer 4 (`wound`):** Deep vulnerability and formative lie (`coreWound`).

Mask Layers advance as earned emotional resonance crosses layer thresholds through bounded turn deltas
(`maxDeltaPerTurn`). When the player pushes directly for an intimate, confessional, or climactic payoff while a
character remains at Layer 1 or Layer 2, Zone 3 injects an **Emotional Inertia** directive. The character deflects,
tests intent, or encounters an in-world interruption rather than collapsing into instant compliance. Explicit
`<input from="ooc">` notes and Direct Control overrides remain honored at all times.

### 2.3 Character Discovery Log

Characters carry unlockable discovery entries across four slots: `habit`, `tell`, `secret`, and `soft_spot`. Locked
entries appear in the Cast drawer as `[ ??? ]` (or a subtle hint). When the player lingers in a scene, asks personal
questions, or observes carefully, Phase 2 emits `<discovery who="id" slot="tell">...</discovery>` to unlock the entry
permanently for that session and raise `payoffDepth`.

### 2.4 One-Click Pacing Actions

To remove blank-page friction during quiet stretches, the barebone composer provides four lightweight app-originated
triggers wrapped as `<input from="app" action="...">`:

* **`Linger` (`action="linger"`):** Holds major plot advancement for one turn and zooms into sensory texture,
  atmosphere, unspoken body language, and small talk in the active POI.
* **`Observe` (`action="observe"`):** Surfaces subtle cracks between a character's `personaMask` and `shadowTruth`, or
  reveals an overlooked detail or clue in the active POI.
* **`Interlude` (`action="interlude"`):** Generates a brief third-person cutaway vignette showing an off-screen NPC's
  thoughts or actions without leaking epistemic knowledge to the player character.
* **`Continue` (`action="continue"`):** Advances NPC agency and scene momentum naturally within the current Scene Arc
  stage without requiring filler player text.

### 2.5 Scene Hooks, Primed Payoffs & Aftermath Beats

* **Active Scene Hooks:** The Director maintains 1 to 3 spoiler-safe curiosities or simmering tensions visible in the
  Scene drawer (for example, *"Elena keeps glancing at the locked ledger drawer"*), giving the present moment active
  pull.
* **Payoff Priming (`payoffDepth`):** Every `linger`, `observe`, unlocked discovery, and ripened Chekhov's gun increases
  `payoffDepth`. When the scene enters `payoff`, Zone 3 supplies unlocked discoveries and fired setups so Phase 1 writes
  a callback-rich climax rather than a generic beat.
* **Aftermath Cooldown:** Following any `payoff`, the arc enters `aftermath`, guiding the next turn into quiet fallout,
  shifted routines, and visible consequences before starting a new arc.
* **Rush Impulse Counter-Steering:** `UserDossier` notes abrupt time-skips or repeated jump-ahead prompts. In
  `slow_burn` mode, the Director responds with **Complication-as-Pleasure** (introducing an intriguing interruption,
  atmospheric constraint, or character pushback) instead of lecturing the user.

---

## 3. Clean 6-Layer Architecture & Invariants

The codebase organizes into six strict acyclic layers under `src/`. A file in any layer may import only from earlier
layers or within its own layer, verified continuously by `src/boundaries.test.ts`:

`core` -> `storage` -> `domain` -> `llm` -> `engine` -> `ui`

### 3.1 Layer Responsibilities

* **`src/core/`**: Pure primitives with zero domain or browser coupling (`Result`, `Issue`, IDs, clock helpers,
  injectable seeded PRNG, RFC 6902 JSON patch and keyframe helpers, `smol-toml` and `jszip` codecs with import collision
  policies).
* **`src/storage/`**: Async `KvStore` interface backed by IndexedDB in browsers and an in-memory adapter in tests, plus
  typed `Repo<T>` and `sp:v3:` key namespaces.
* **`src/domain/`**: Pure, side-effect-free narrative systems:
    * `state.ts`: KV states, Range states (clamping, momentum decay, Band-Crossing alerts), Directed Relation edges,
      Relative State math (`ratio`, `delta`, `threshold`, `set|add|sub|mul|div`), and `<choice gate="...">` evaluation.
    * `rulepack.ts`: External `.toml`/`.pack` Rule-Pack schema, active scene pair resolver, Bracket-Crossing alerts, and
      dynamic `banned_tokens` extraction.
    * `world.ts`: `WorldTemplate`, Gregorian and custom calendars (`advanceWorldTime`, `partOfDay`), Points of Interest
      (POI) spatial graph, and off-screen world ticks.
    * `lore.ts`: Deterministic `LoreBook` activation (keywords, `/regex/`, `always`, `sticky`, `cooldown`, `requirePoi`,
      `requirePresent`, `maxLoreTokens`, and `LoreReason` diagnostics).
    * `cast.ts`: `CharacterTemplate` (Psychological Triad, Idiolect Matrix, mood-keyed `exampleDialogues`),
      `CharacterInstance` vessels, Mask Layer progression, Discovery Log, and `PlayerSetup`.
    * `entity.ts`: Global `EntitySoul` (actor and director personas, acting preferences, cross-session memory ledger,
      meta-relationships) and `UserDossier` behavioral profile.
    * `pacing.ts`: Scene Arc state machine, Emotional Inertia guard, Scene Hooks, Payoff Priming, and Rush Impulse
      tracking.
    * `director.ts`: Director state (thoughts, long/short goals, Chekhov's guns lifecycle, Approach Cards, Cliché
      Banlist, Stage Instructions, Guidance vs. Direct Control modes, spoiler redaction).
    * `session.ts`: Asset baking and sync policies (`locked | live | promote_on_end`), `quickLoad`, branching message
      tree, 16-turn keyframes and patches, state-gated choices, events with epistemic witnesses and rumors, Chapter
      Archive, Author's Note, and Markdown export.
    * `xml.ts`: Lenient streaming XML tokenizer, Phase 1 Story parser, Phase 2 Director/State parser, live streaming
      reflow filter, and visual-novel block splitter.
    * `reducer.ts`: Pure deterministic `applyTurn()` reducer producing updated runtime state, RFC 6902 patch, and
      per-turn consequence chips.
    * `samples.ts`: Built-in starter World, Triad Characters, LoreBook, Director Entity, and optional example Rule-Pack.
* **`src/llm/`**: Hierarchical scoped LLM settings (default `http://localhost:9931`, `model: "any"`), OpenAI-compatible
  SSE streaming client (`reasoning_content`, tool calls, merged `logit_bias`), and the Three-Zone 65K KV-Cache Prompt
  Assembler with 5 customizable profiles, macros, and Prompt Inspector diagnostics.
* **`src/engine/`**: Stateful orchestrators: Two-Phase KV-Shared turn pipeline, `SessionController`, Entity Ascension
  and Soul sync, Asset Wizard (tool-call diffs and TOML validation loop), and Feeling Lucky.
* **`src/ui/`**: React 19 views and a single Zustand application store wired to IndexedDB repositories and active
  controllers.

### 3.2 Key Architectural Invariants

1. **Pure Deterministic Reducer:** `applyTurn()` accepts pre-drawn Approach Cards and seeded RNG inputs so replaying any
   branch reproduces identical runtime state.
2. **Keyframes & RFC 6902 Patches:** Message tree nodes store compact RFC 6902 patches against their parent runtime
   state. Full keyframe snapshots save every 16 turns along a branch and at every compacted Chapter root.
3. **Stop, Partial Resume & Continue Semantics:**
    * `stop()` mid-stream commits non-empty streamed text as a `partial: true` assistant node using lenient tag
      recovery. Empty partials and network errors commit zero nodes.
    * `resumePartial(nodeId)` pre-fills the interrupted text, streams the remainder, re-parses the full text, re-reduces
      from the parent runtime, and clears `partial: true`.
    * `advanceTurn(action)` appends an `<input from="app" action="continue|linger|observe|interlude">` node at any
      completed leaf and runs the full Two-Phase pipeline.
4. **Steering Rebase:** Editing Director state, Pacing mode, or Author's Note updates future turns at the cursor without
   altering runtime history on sibling branches.

---

## 4. World, State, Relative Math, Rule-Packs & Lore

### 4.1 State Primitives & Relative Calculations

Dynamic conditions span World, POI, Character, and Player scopes:

* **Key-Value (`KvStateDef`):** Named string or enum values (for example, `weather = "rain"`).
* **Range (`RangeStateDef`):** Bounded numbers (`min`, `max`, `initial`, `maxDeltaPerTurn`, `restingValue`, `decayRate`)
  partitioned into sorted `RangeBand` intervals. Time advances drift temporary states toward `restingValue`. Crossing a
  band fires a Band-Crossing Event in Zone 3.
* **Directed Relationship Dossiers (`RelationEdge`):** Asymmetric dossiers (`sourceId -> targetId`) tracking signed
  numeric metrics (`trust`, `affection`, `respect`, `fear`, `tension`), `role`, `impression`, `behavioralStance`,
  `learnedTraits`, and timestamped `thoughts`. Present cast and NPCs act toward the player and one another directly from
  these dossiers, including spawned session NPCs (`isNpc: true`) that can also be exported to the global Character
  library (`npcToCharacterTemplate`) without modifying the active session.
* **Relative State Math:** Evaluates `ratio` (`source[a] / target[b]`, guarded against zero divisors), `delta`
  (`source[a] - target[b]`), and scalar `threshold` rules across present scene pairs (`presentChars`, `player`,
  `activePoi`, `world`). Absent characters are excluded. `<state>` and `<relation>` mutations support `set`, `add`,
  `sub`, `mul`, and `div` under clamping bounds.

### 4.2 External Rule-Pack Addon System

Specialized physical or social constraints load from local `.toml` or `.pack` files stored in user IndexedDB space
(`sp:v3:rulepack:<id>`):

* Each `RulePack` defines `id`, `name`, `version`, `enabled`, `target_pairs`
  (`char_to_player | char_to_char | entity_to_poi | entity_to_world`), `formula`, and ordered `[min, max)` `brackets[]`.
* Each bracket specifies `label`, `perspective_anchors`, `allowed_mechanics`, `strict_prohibitions`, and optional
  `banned_tokens`.
* **Zero Context Pollution:** Only the single bracket matching each active pair enters Zone 3. Inactive brackets never
  enter the prompt. Crossing into a new bracket fires a Bracket-Crossing Alert.
* **Sampler Suppression:** Active `banned_tokens` merge into Phase 1 `logit_bias` and append to the Director's active
  prohibition audit list.

### 4.3 World Calendars, POI Spatial Graph & Scoped Lore

* **World Time:** Decoupled from system time, supporting Gregorian or custom calendars (`advanceWorldTime`,
  `setWorldTime`, and `partOfDay` cues from `dawn` through `midnight`).
* **POI Graph:** Nodes track `id`, `name`, `description`, `atmosphere`, local states, `connectedPois` (with travel
  durations), `presentItems`, and `residentNpcs`. Zone 3 renders the active POI in full plus 1-line summaries of
  adjacent POIs. Large time advances trigger off-screen NPC movement and POI updates during Phase 2.
* **Scoped Lore:** `LoreEntry` records support whole-word keywords, `/regex/`, `priority`, `always` (Zone 1), `sticky`,
  `cooldown`, and `requirePoi` / `requirePresent` guards, packed into Zone 3 up to `maxLoreTokens` with `LoreReason`
  diagnostics.

---

## 5. Cast, Psychological Triad, Entity Souls & Green Room

* **Character Template:** Combines `summary`, `physical`, `skills`, `background`, `greeting`, the **Psychological
  Triad** (`personaMask`, `shadowTruth`, `coreWound`), the **Idiolect Matrix** (cadence, register, verbal tics, speaking
  habits, forbidden phrases, mood-categorized `exampleDialogues`), initial states/relations, and unlockable discovery
  definitions.
* **Character Vessel (`CharacterInstance`):** Tracks live states, relations, runtime `overrides`, `maskLayer` (`1` to
  `4`), `resonance`, unlocked `discoveries`, rolling `thoughts` (capped at 8, overflowing into `psychologicalShifts`),
  `coreMemories`, `emotions`, and `goals`.
* **Entity Souls (`EntitySoul`):** Global meta-actors (Actors and Directors) storing core archetype, acting preferences,
  cross-session memory ledger, structured `userDossier`, and `relationships` toward other Entities. `ascendToEntity()`
  extracts a Soul and its dossiers from session history; `bindEntityToVessel()` casts a Soul into a new world; Chapter
  Compaction and session end sync updated memories and dossiers back to the Soul.
* **The Green Room:** An out-of-character side-channel where the user, Director Entity, and cast Actor Entities talk as
  tabletop collaborators to discuss character motivation, pacing, and upcoming beats, writing consensus back to Stage
  Instructions and `UserDossier`.

---

## 6. Director System, Two-Phase Loop & XML Grammar

### 6.1 Director Modes & Spoiler Controls

* **Guidance Mode:** Steers via Stage Instructions, Chekhov's Guns (`planted -> ripe -> overdue -> fired | defused`),
  Approach Cards (`tame | lively | wild`), Cliché Banlist, and Scene Arc pacing.
* **Direct Control Mode:** Grants direct authority to mutate character states/thoughts, spawn `<npc>`s, cast global
  Entities, and create or update POIs.
* **Ask the Director:** Direct user feedback channel that immediately adjusts goals, pacing, `UserDossier`, and
  next-turn Stage Instructions.
* **Redaction (`redactDirector`):** Default hides unfired guns, Approach Cards, and secret instructions while revealing
  fired guns; Zero-Spoiler mode (`hideIntent: true`) hides Director thoughts and goals as well.

### 6.2 Two-Phase KV-Shared Turn Loop

1. **Phase 1 (Story Pass):** Receives Zones 1, 2, and 3 plus merged Rule-Pack `logit_bias` and outputs Story XML only:
   ```xml
   <narration>Rain ticks against the tall glass.</narration>
   <think who="elena" mask="composed" truth="uneasy">He noticed the ink on my cuff.</think>
   <say who="elena" emotion="guarded">The archive closed an hour ago.</say>
   <choice id="c1" gate="elena.trust>=30">Ask quietly about the ledger</choice>
   <choice id="c2" gate="player.renown - elena.rank >= 2">Invoke council authority</choice>
   ```
2. **Phase 2 (KV-Shared Director & Extraction Pass):** Appends the Phase 1 output plus a temporary
   `[DIRECTOR & STATE EXTRACTION PASS]` suffix onto the exact Phase 1 token sequence for near-zero prefill cost on
   `llama.cpp`. Outputs Director XML:
   ```xml
   <scene location="Archive Hall" poi="archive_hall" present="elena" />
   <time advance="20m" />
   <poi op="add|update" id="vault_stairs" connected="archive_hall" state="locked" summary="Narrow stone steps behind the stacks." />
   <state target="world|player|elena" key="tension" op="add">8</state>
   <relation from="elena" to="player" trust="+5" affection="+2" tension="-3" role="cautious ally" impression="Patient listener" stance="Speaks candidly when alone" learned="Notices ink stains">He is genuinely trying to help.</relation>
   <emotion who="elena" op="set">guarded</emotion>
   <override who="elena" field="personaMask">Drops her brisk tone when tea is poured.</override>
   <psych_shift who="elena">Realizes the player notices small inconsistencies.</psych_shift>
   <core_memory who="elena">The quiet standoff beside the rain-lit desk.</core_memory>
   <discovery who="elena" slot="tell">Turns her signet ring inward whenever she holds back a name.</discovery>
   <npc op="spawn" id="porter" name="Old Bram" />
   <event pinned="true" witnesses="elena,player" rumor="Elena claims the archive stayed empty.">Noticed fresh ink on Elena's cuff.</event>
   <quest id="q1" op="add|complete|fail" title="Trace the Missing Ledger" />
   <pacing stage="deepen" resonance="+10" rush="false" />
   <hook op="add|resolve" id="h1">Fresh ledger ink stains Elena's left cuff.</hook>
   <thought>Hold the vault reveal; let Elena test the player's patience first.</thought>
   <interpret request="req_id">User wants slow investigative banter.</interpret>
   <user_note op="add" category="preference|refusal|steering|pacing">Enjoys observational dialogue beats.</user_note>
   <goal op="add|update|achieve|abandon" id="g1" title="Crack Elena's public mask" progress="45" />
   <gun op="plant|plan|fire|defuse" id="footsteps" text="Night watch lantern sweep" min="2" max="4" />
   <ban_phrase>let out a breath she didn't know she was holding</ban_phrase>
   <instruction>Keep Elena at Mask Layer 1. Have her offer tea to stall rather than answering directly.</instruction>
   ```

The lenient XML parser never drops narrative text on malformed tags, filters incomplete or hidden tags during live SSE
streaming (`reflow`), and splits turns into typed `narration`, `speech`, `thought`, and `choices` blocks.

---

## 7. 65K KV-Cache Prompt Topology, LLM Client & Authoring Tools

### 7.1 Three-Zone Cache-First Prompt Topology

1. **Zone 1 — Immutable Prefix (Top | 0% Churn):** System rules (including `<input from="user|ooc|app">` provenance
   rules), World setting, permanent `always: true` Lore, base Character Triads and Idiolects, and compacted Chapter
   summaries. Zero dynamic values may enter Zone 1.
2. **Zone 2 — Append-Only History (Middle | 0% Churn until Compaction):** Chronological `<input from="user|ooc|app">`
   and Assistant messages. Never mutated turn-by-turn.
3. **Zone 3 — Dynamic State Tail (Depth 0 / Bottom | ~800–1,600 Tokens):** World time and part-of-day cues, active POI
   plus adjacent 1-line summaries, budget-capped scoped Lore, World and Player states, present Cast and Session NPC
   Relationship Dossiers (toward player and each other), Mask Layers, unlocked discoveries, mood-matched dialogue
   examples, active single-bracket Rule-Packs, epistemic witness and rumor warnings, Scene Arc stage + Emotional
   Inertia + active Scene Hooks + Payoff Priming callbacks, Author's Note, Director Stage Instructions, and Cliché
   Banlist.

### 7.2 Immutable Default Prompts, Scoped Settings, Pre-Game Phases & Authoring

* **Seven Hardcoded Prompt Profiles + Custom Addenda:** `session`, `director`, `direction`, `prep`, `green_room`,
  `wizard`, and `lucky`. Default prompts (including full Story and Director XML tag documentation) are hardcoded and
  read-only; user edits persist strictly as per-scope custom addenda appended after the default prompt.
* **Pre-Game Studio (Before Turn 1):** Newly created sessions begin in `pregame` phase until the player enters their
  first message or clicks `Enter Roleplay`:
    * **Direction Phase (`direction`):** Out-of-character planning chat with the Director Entity to set tone, goals,
      Chekhov's guns, hooks, and pacing preferences remembered across active play.
    * **Baked Feeling Lucky (`lucky`):** Modifies (`tweak`), twists (`surprise`), or rewrites (`rewrite`) a baked
      session's opening scene non-destructively before entering play.
    * **Preparation Phase (`prep`):** Pre-generates 1 to 16 atmospheric prologue messages chained cleanly forward with
      alternating app/assistant turns (strictly excluding player dialogue, thoughts, and actions) to establish mood
      after Direction.
    * **Session Branching & Copying (`cloneSessionAsBranch`):** Copies any session into a brand-new independent session
      (`copy_history`) or starts a clean `pregame` branch with a new manual or LLM-drafted baked opening prompt
      (`new_baked_prompt`) while optionally carrying over states, NPCs, POIs, and Relationship Dossiers.
    * **In-Place Message Editing:** Supports editing both assistant (`Story` / `Prologue`) and user/OOC turns in place
      without forced regeneration (`Save Edit` / `Save Only`), as well as branching `Save & Resend` on user messages.
* **Scoped LLM Settings:** Inherit from `default` (`http://localhost:9931`, `model: "any"`) across all seven scopes
  (`sampling`, `thinking`, and dynamic `logit_bias`).
* **Schema-Aware Asset Wizard (`src/engine/wizard.ts`):** Injects Sloppy Pub v3 architecture context and the exact
  field-by-field TOML schema for the active asset kind (`world`, `character`, `entity`, `lore`, `rulepack`), formats
  prose fields as multiline `"""..."""` TOML blocks for clean line diffs (`replace_lines`, `insert_lines`,
  `delete_lines`, `replace_asset`), and validates proposals via TOML parsing.
* **Feeling Lucky (`src/engine/lucky.ts`):** Supports both Quick Load prompt creation and Baked Session opening
  modifications, saving history under `sp:v3:lucky:history:`.

---

## 8. Barebone Minimal UI Specification

Sloppy Pub v3 preserves the stripped-down, text-first utility aesthetic of `chat-legacy` while unifying dark mode,
spacing, and semantic HTML controls:

* **Single Centered Reading Column:** Sticky flat top navigation (`Chat`, `Sessions`, `Library`, `Settings`), natural
  full-page scrolling without nested chat scroll traps, and a sticky flat bottom composer
  (`minmax(16px, 1fr) minmax(300px, 960px) minmax(16px, 1fr)`).
* **Flat Barebone Chrome:** Crisp `1px` borders, `0px` corners on buttons/inputs/choices, zero gradients, zero drop
  shadows, zero chat bubbles, and `NanumGothicCoding` default typography with a `Mono | Sans` toggle in Settings.
* **Signature 8px Role Side Bars:**
    * Assistant turns: 8px left bar (`#60baff`)
    * User IC turns: 8px right bar (`#ff60c7`)
    * System / App turns: 8px left and right amber bar (`#ffc760`)
    * User OOC turns: 8px right violet bar (`#a78bfa`)
    * Interlude vignettes: 8px left emerald bar (`#34d399`)
    * Hover state applies a 5% tint matching the bar color.
* **Unified Light & Dark Tokens:** Full CSS variable palette supporting `System`, `Light`, and `Dark` modes with clear
  `:focus-visible` rings, native `<dialog>` modals, and `<details>` collapsibles for `<think>` subtext, reasoning
  streams, and spoiler guards.
* **Diegetic In-Message Blocks:** Preserves `.m-doc`, `.m-scroll`, `.m-newspaper`, `.m-screen`, `.m-item-card`,
  `.m-callout`, `.m-badge`, and `.m-meter` classes so in-world letters, terminals, and dossiers render cleanly inside
  barebone turns.
* **Uncluttered Chat Canvas:** A 1-line scene strip shows session title, world time, active POI, and Scene Arc stage
  (`Deepen · Slow-Burn`). All rich inspectors (`Scene & POI`, `Cast` with Mask Layers and Discovery Log, `Director` with
  Ask the Director and `UserDossier`, `Rule-Packs`, and `Prompt & Chapters`) live inside one tabbed slide-over drawer.

---

## 9. Storage Schema & Portable IO

All persistent records store asynchronously in IndexedDB under `sp:v3:` keys:

* `sp:v3:asset:<world|character|lore|preset>:<id>`
* `sp:v3:rulepack:<id>`
* `sp:v3:entity:<id>`
* `sp:v3:dossier:user`
* `sp:v3:session:<id>:{meta|baked|tree|runtime|chapters}`
* `sp:v3:settings:<name>` and `sp:v3:profile:<name>`
* `sp:v3:lucky:history:<id>`

Every asset and Rule-Pack round-trips cleanly via TOML (`exportAssetToml` / `importAssetToml`) and `.zip` packs
(`manifest.toml`) with `overwrite`, `skip`, and `rename` collision policies. Any session branch or chapter archive
exports to clean Markdown with optional exclusion of `ooc` and `app` nodes.
