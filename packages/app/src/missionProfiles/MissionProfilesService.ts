import type { Screen } from "@ksp-gonogo/core";
import { safeRandomUuid } from "@ksp-gonogo/core";
import { LocalStorageStore } from "@ksp-gonogo/data";
import type { InputBinding } from "@ksp-gonogo/serial";
import type { Layout } from "react-grid-layout";
import type { DashboardItem } from "../components/Dashboard";
import { PLANNING_TEMPLATE, snapshotOf } from "./layoutTemplates";

/**
 * Named dashboards: "Launch", "Orbit", "Rendezvous", etc.: scoped per-screen
 * (main vs station). A profile bundles the items + the layout. The dashboard
 * always belongs to one profile, the current one, and every change to it is
 * written straight into that profile; switching profiles swaps the whole
 * state in a single tick via `useDashboardState.replaceState`.
 *
 * Storage is partitioned by screen so main and station have independent
 * profile libraries.
 */

/**
 * KSP scene names a profile can bind to. Stored as plain strings so
 * the wire's scene values flow through unchanged. Transient scenes
 * (MainMenu, Loading, Unknown) are intentionally absent, the binding
 * model only ever switches *to* a profile when entering a tagged scene,
 * never away because of one, so there's no use case for binding to a
 * transient.
 */
export const BINDABLE_SCENES = [
  "SpaceCenter",
  "Editor",
  "Flight",
  "TrackingStation",
] as const;

export type BindableScene = (typeof BINDABLE_SCENES)[number];

/** The name a player knows each bindable scene by. */
export const SCENE_LABELS: Record<BindableScene, string> = {
  SpaceCenter: "Space Center",
  Editor: "Editor",
  Flight: "Flight",
  TrackingStation: "Tracking Station",
};

/** The scene as a phrase for a sentence ("Now in flight"). */
export const SCENE_PHRASES: Record<BindableScene, string> = {
  SpaceCenter: "at the Space Center",
  Editor: "in the Editor",
  Flight: "in flight",
  TrackingStation: "at the Tracking Station",
};

export interface MissionProfile {
  id: string;
  name: string;
  /** Which screen this profile was captured from. */
  screen: Screen;
  items: DashboardItem[];
  layout: Layout;
  /**
   * Scenes that should prompt the user to load this profile. Empty /
   * absent = profile is purely manual. Multiple entries are allowed
   * (one profile can serve multiple scenes); when several profiles
   * are tagged for the same scene, the most recently updated wins.
   */
  sceneBindings?: BindableScene[];
  /**
   * When true, a matching scene transition loads this profile
   * immediately instead of showing the "Switch to X?" prompt. Only
   * meaningful when `sceneBindings` is non-empty.
   */
  autoSwitch?: boolean;
  /**
   * The mode this screen enters by itself whenever this layout is the current
   * one in a scene that mode can be entered in, as it does when the mode's
   * button is pressed. Only a mode that offers itself to layouts is named here.
   */
  entersMode?: string;
  /**
   * The input that switches to this profile when pressed: a keyboard key, a
   * gamepad button or a serial device input. At most one profile per screen
   * holds a given input.
   */
  inputBinding?: InputBinding;
  /**
   * True for the one unnamed layout created by the first change made with no
   * profile current. It keeps being autosaved; renaming it makes it an
   * ordinary profile.
   */
  draft?: boolean;
  /** ms: lets the UI sort by recency and detect "did I change this?". */
  updatedAt: number;
}

/** What an unnamed autosaved layout is called until it is renamed. */
export const DRAFT_NAME = "Untitled layout";

/** What 1.0 called an unnamed layout, alone or at the start of a duplicate's name. A stored one reads as {@link DRAFT_NAME}. */
const ONE_OH_DRAFT_NAME = /^Unsaved layout(?=( copy)*$)/;

/** The name given to a screen's base dashboard when it is migrated into a profile. */
const MIGRATED_BASE_NAME = "Layout";

/** Bumped when stored layouts need bringing forward; see `migrate`. */
const SCHEMA_VERSION = 3;

/** The name and scenes of the Space Center layout that "Add default layouts" made in 1.0. */
const ONE_OH_SPACE_CENTRE = {
  name: "Space Center",
  scenes: ["SpaceCenter", "TrackingStation", "Editor"],
} as const;

type Listener = () => void;

function storageKeyFor(screen: Screen): string {
  return `gonogo.missionProfiles.${screen}`;
}

function currentKeyFor(screen: Screen): string {
  return `gonogo.missionProfiles.current.${screen}`;
}

function schemaKeyFor(screen: Screen): string {
  return `gonogo.missionProfiles.schema.${screen}`;
}

function migratedKeyFor(screen: Screen): string {
  return `gonogo.missionProfiles.migrated.${screen}`;
}

/** The dashboard slots each screen used before profiles held the working layout. */
function legacyKeysFor(screen: Screen): Array<{
  key: string;
  scene: BindableScene | null;
}> {
  return [
    { key: `gonogo:dashboard:${screen}`, scene: null },
    ...BINDABLE_SCENES.map((scene) => ({
      key: `gonogo:dashboard:${screen}:${scene}`,
      scene,
    })),
  ];
}

function readLegacyDashboard(
  storage: Storage,
  key: string,
): { items: DashboardItem[]; layout: Layout } | null {
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const { items, layout } = parsed as {
      items?: unknown;
      layout?: unknown;
    };
    return {
      items: Array.isArray(items)
        ? items.filter(
            (it): it is DashboardItem =>
              typeof it === "object" &&
              it !== null &&
              typeof it.i === "string" &&
              typeof it.componentId === "string",
          )
        : [],
      layout: Array.isArray(layout) ? layout : [],
    };
  } catch {
    return null;
  }
}

function generateId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return safeRandomUuid();
  }
  return `mp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export class MissionProfilesService {
  private profiles: MissionProfile[] = [];
  private listeners = new Set<Listener>();
  private store: LocalStorageStore<MissionProfile[]>;
  private currentStore: LocalStorageStore<string | null>;
  private schemaStore: LocalStorageStore<number>;
  private migratedStore: LocalStorageStore<Record<string, string>>;
  private screen: Screen;
  private storage: Storage;
  private currentId: string | null = null;

  constructor(screen: Screen, storage: Storage = globalThis.localStorage) {
    this.screen = screen;
    this.storage = storage;
    this.store = new LocalStorageStore<MissionProfile[]>({
      key: storageKeyFor(screen),
      defaults: [],
      storage,
    });
    this.currentStore = new LocalStorageStore<string | null>({
      key: currentKeyFor(screen),
      defaults: null,
      storage,
    });
    this.schemaStore = new LocalStorageStore<number>({
      key: schemaKeyFor(screen),
      defaults: 0,
      storage,
    });
    this.migratedStore = new LocalStorageStore<Record<string, string>>({
      key: migratedKeyFor(screen),
      defaults: {},
      storage,
    });
    this.load();
    this.migrate();
    globalThis.addEventListener?.("storage", this.onStorage);
  }

  /** Stops listening for another tab's writes. */
  dispose(): void {
    globalThis.removeEventListener?.("storage", this.onStorage);
  }

  /** The profile the dashboard belongs to, or null when none is current. */
  getCurrentId(): string | null {
    return this.currentId;
  }

  getCurrent(): MissionProfile | undefined {
    return this.currentId ? this.get(this.currentId) : undefined;
  }

  /** Makes a profile the one the dashboard belongs to; null leaves none current. */
  setCurrent(id: string | null): void {
    const next = id !== null && this.get(id) ? id : null;
    if (next === this.currentId) return;
    this.currentId = next;
    this.currentStore.set(next);
    this.emit();
  }

  list(): readonly MissionProfile[] {
    return [...this.profiles].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get(id: string): MissionProfile | undefined {
    return this.profiles.find((p) => p.id === id);
  }

  save(
    name: string,
    items: DashboardItem[],
    layout: Layout,
    sceneBindings: BindableScene[] = [],
    autoSwitch = false,
    entersMode?: string,
  ): MissionProfile {
    const trimmed = name.trim() || "Untitled profile";
    const profile: MissionProfile = {
      id: generateId(),
      name: trimmed,
      screen: this.screen,
      items,
      layout,
      sceneBindings: sceneBindings.length > 0 ? [...sceneBindings] : undefined,
      autoSwitch: autoSwitch || undefined,
      entersMode: entersMode || undefined,
      updatedAt: Date.now(),
    };
    this.profiles.push(profile);
    this.persist();
    this.emit();
    return profile;
  }

  /**
   * Writes the dashboard into a profile as the autosave does: unlike `update`
   * it never renames and leaves the unnamed flag as it is. A write that only
   * records the grid settling keeps `updatedAt`, so it does not change which
   * profile a scene prefers.
   */
  writeContent(
    id: string,
    items: DashboardItem[],
    layout: Layout,
    { touch = true }: { touch?: boolean } = {},
  ): void {
    const idx = this.profiles.findIndex((p) => p.id === id);
    if (idx < 0) return;
    this.profiles[idx] = {
      ...this.profiles[idx],
      items,
      layout,
      updatedAt: touch ? Date.now() : this.profiles[idx].updatedAt,
    };
    this.persist();
    this.emit();
  }

  /**
   * Creates the one unnamed layout and makes it current. A previous unnamed
   * layout is kept as an ordinary profile rather than dropped, so there is
   * never more than one flagged at a time.
   */
  createDraft(items: DashboardItem[], layout: Layout): MissionProfile {
    this.profiles = this.profiles.map((p) =>
      p.draft ? { ...p, draft: undefined } : p,
    );
    const draft: MissionProfile = {
      id: generateId(),
      name: DRAFT_NAME,
      screen: this.screen,
      items,
      layout,
      draft: true,
      updatedAt: Date.now(),
    };
    this.profiles.push(draft);
    this.currentId = draft.id;
    this.persist();
    this.currentStore.set(draft.id);
    this.emit();
    return draft;
  }

  update(
    id: string,
    patch: Partial<
      Pick<
        MissionProfile,
        | "name"
        | "items"
        | "layout"
        | "sceneBindings"
        | "autoSwitch"
        | "entersMode"
      >
    >,
  ): void {
    const idx = this.profiles.findIndex((p) => p.id === id);
    if (idx < 0) return;
    const next = {
      ...this.profiles[idx],
      ...patch,
      name: patch.name?.trim() || this.profiles[idx].name,
      updatedAt: Date.now(),
    };
    // Normalise empty arrays back to undefined so storage stays tidy.
    if (Array.isArray(next.sceneBindings) && next.sceneBindings.length === 0) {
      next.sceneBindings = undefined;
    }
    if (next.autoSwitch !== true) next.autoSwitch = undefined;
    if (!next.entersMode) next.entersMode = undefined;
    if (patch.name?.trim()) next.draft = undefined;
    this.profiles[idx] = next;
    this.persist();
    this.emit();
  }

  /**
   * Binds an input to a profile, or clears it with null. An input already
   * bound to another profile moves here; that profile is returned so the
   * caller can say so.
   */
  bindInput(
    id: string,
    binding: InputBinding | null,
  ): { movedFrom: MissionProfile | null } {
    let movedFrom: MissionProfile | null = null;
    if (!this.get(id)) return { movedFrom };
    this.profiles = this.profiles.map((p) => {
      if (p.id === id) {
        return { ...p, inputBinding: binding ?? undefined };
      }
      const held = p.inputBinding;
      if (
        binding &&
        held?.deviceId === binding.deviceId &&
        held.inputId === binding.inputId
      ) {
        movedFrom = p;
        return { ...p, inputBinding: undefined };
      }
      return p;
    });
    this.persist();
    this.emit();
    return { movedFrom };
  }

  /**
   * Profile that should prompt for the given scene, or undefined.
   * When multiple profiles are tagged for the same scene we resolve to
   * the most recently updated: `list()` already returns newest-first,
   * so the first match in that ordering wins.
   */
  findForScene(scene: string): MissionProfile | undefined {
    return this.list().find((p) =>
      p.sceneBindings?.includes(scene as BindableScene),
    );
  }

  remove(id: string): void {
    const before = this.profiles.length;
    this.profiles = this.profiles.filter((p) => p.id !== id);
    if (this.profiles.length !== before) {
      this.persist();
      if (this.currentId === id) {
        this.currentId = null;
        this.currentStore.set(null);
      }
      this.emit();
    }
  }

  subscribe(cb: Listener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /**
   * Another tab of this screen wrote the profile list. Folds it into this
   * tab's list per profile, the newer `updatedAt` winning, so a layout saved
   * in either tab survives the other's next write. A profile held only here
   * is kept and written back, since a removal in the other tab cannot be told
   * from a profile this tab has just made.
   */
  private onStorage = (event: Event): void => {
    const { key, storageArea } = event as StorageEvent;
    if (key !== null && key !== storageKeyFor(this.screen)) return;
    if (storageArea && storageArea !== this.storage) return;
    const remote = this.readStored();
    const merged = [...this.profiles];
    let changed = false;
    let remoteBehind = false;
    for (const theirs of remote) {
      const idx = merged.findIndex((p) => p.id === theirs.id);
      if (idx < 0) {
        merged.push(theirs);
        changed = true;
        continue;
      }
      const ours = merged[idx];
      if (theirs.updatedAt > ours.updatedAt) {
        merged[idx] = theirs;
        changed = true;
        continue;
      }
      if (theirs.updatedAt < ours.updatedAt) remoteBehind = true;
    }
    if (merged.some((p) => !remote.some((r) => r.id === p.id))) {
      remoteBehind = true;
    }
    this.profiles = merged;
    if (remoteBehind) this.persist();
    if (changed) this.emit();
  };

  private load(): void {
    this.profiles = this.readStored();
    const current = this.currentStore.get();
    this.currentId =
      typeof current === "string" && this.get(current) ? current : null;
  }

  private readStored(): MissionProfile[] {
    const stored = this.store.get();
    if (!Array.isArray(stored)) return [];
    return stored
      .filter(
        (p): p is MissionProfile =>
          typeof p?.id === "string" && typeof p?.name === "string",
      )
      .map((saved) => {
        const p = {
          ...saved,
          name: saved.name.replace(ONE_OH_DRAFT_NAME, DRAFT_NAME),
          items: Array.isArray(saved.items)
            ? saved.items.filter(
                (it): it is DashboardItem =>
                  typeof it?.i === "string" &&
                  typeof it?.componentId === "string",
              )
            : [],
          layout: Array.isArray(saved.layout) ? saved.layout : [],
          updatedAt: Number.isFinite(saved.updatedAt) ? saved.updatedAt : 0,
        };
        const held = p.inputBinding;
        if (
          held &&
          (typeof held.deviceId !== "string" ||
            typeof held.inputId !== "string")
        ) {
          p.inputBinding = undefined;
        }
        // Drop unknown scene names quietly: `kc.scene` could in theory
        // emit values we haven't seen yet, but a tagged binding for an
        // unknown scene would never resolve, so it's noise.
        if (!Array.isArray(p.sceneBindings)) {
          return { ...p, sceneBindings: undefined };
        }
        if (Array.isArray(p.sceneBindings)) {
          const filtered = p.sceneBindings.filter((s): s is BindableScene =>
            (BINDABLE_SCENES as readonly string[]).includes(s),
          );
          return {
            ...p,
            sceneBindings: filtered.length > 0 ? filtered : undefined,
          };
        }
        return p;
      });
  }

  /**
   * Brings an older store forward, once per schema bump and whenever an old
   * per-scene dashboard slot is found (a restored backup can bring one back).
   * A Space Center layout still named and bound as 1.0 made it hands the Editor
   * to a Planning layout.
   * Each slot becomes an ordinary profile: a scene's slot is named after the
   * scene and bound to it with auto-switch, so a scene keeps the arrangement
   * it had without a prompt, and the screen's base slot becomes the current
   * profile. Kept unnamed layouts stop being flagged, so the flag marks only
   * the one the autosave is writing.
   */
  private migrate(): void {
    let changed = false;
    const schema = this.schemaStore.get();
    if (schema < SCHEMA_VERSION) {
      if (schema < 2) {
        this.profiles = this.profiles.map((p) =>
          p.draft ? { ...p, draft: undefined } : p,
        );
      }
      this.giveEditorToPlanning();
      this.schemaStore.set(SCHEMA_VERSION);
      changed = true;
    }

    const migrated = this.migratedStore.get() ?? {};
    const found = legacyKeysFor(this.screen).flatMap(({ key, scene }) => {
      const dashboard = readLegacyDashboard(this.storage, key);
      return dashboard ? [{ key, scene, dashboard }] : [];
    });
    const rawOf = (key: string) => {
      try {
        return this.storage.getItem(key) ?? "";
      } catch {
        return "";
      }
    };
    const pending = found.filter(({ key }) => migrated[key] !== rawOf(key));
    for (const { scene, dashboard } of pending.sort(
      (a, b) => Number(a.scene === null) - Number(b.scene === null),
    )) {
      if (scene) this.migrateSceneSlot(scene, dashboard);
      else this.migrateBaseSlot(dashboard);
      changed = true;
    }
    if (changed) this.persist();
    // The store swallows a refused write, so the slots go only once the converted profiles read back.
    if (found.length > 0 && !this.isPersisted()) return;
    /*
     * The converted slots' contents are recorded before any is removed: a slot
     * whose removal fails is skipped on the next load instead of converted
     * again, while a slot with different contents (a restored backup) is not.
     */
    const stillHeld: Record<string, string> = {};
    for (const { key } of found) stillHeld[key] = rawOf(key);
    if (found.length > 0) this.migratedStore.set(stillHeld);
    for (const { key } of found) {
      try {
        this.storage.removeItem(key);
        delete stillHeld[key];
      } catch {
        // storage unavailable: the slot is converted either way.
      }
    }
    if (found.length > 0) this.migratedStore.set(stillHeld);
  }

  /*
   * While the Space Center layout claims the Editor, arriving there from the
   * Space Center finds the layout already current and nothing follows. A
   * renamed or rebound one is the operator's own arrangement and keeps its
   * scenes, as does an Editor layout of their own, which then needs no
   * Planning one beside it.
   */
  private giveEditorToPlanning(): void {
    const { name, scenes } = ONE_OH_SPACE_CENTRE;
    const old = this.profiles.find(
      (p) =>
        p.name === name &&
        p.sceneBindings?.length === scenes.length &&
        scenes.every((s) => p.sceneBindings?.includes(s)),
    );
    if (!old) return;
    this.profiles = this.profiles.map((p) =>
      p === old
        ? { ...p, sceneBindings: scenes.filter((s) => s !== "Editor") }
        : p,
    );
    if (this.findForScene("Editor")) return;
    this.profiles.push({
      id: generateId(),
      name: PLANNING_TEMPLATE.name,
      screen: this.screen,
      ...snapshotOf(PLANNING_TEMPLATE),
      sceneBindings: [...PLANNING_TEMPLATE.scenes],
      autoSwitch: old.autoSwitch,
      entersMode: PLANNING_TEMPLATE.entersMode,
      updatedAt: Date.now(),
    });
  }

  private migrateSceneSlot(
    scene: BindableScene,
    dashboard: { items: DashboardItem[]; layout: Layout },
  ): void {
    const alreadyBound = this.profiles.some((p) =>
      p.sceneBindings?.includes(scene),
    );
    this.profiles.push({
      id: generateId(),
      name: `${SCENE_LABELS[scene]} layout`,
      screen: this.screen,
      items: dashboard.items,
      layout: dashboard.layout,
      sceneBindings: alreadyBound ? undefined : [scene],
      autoSwitch: alreadyBound ? undefined : true,
      updatedAt: Date.now(),
    });
  }

  private migrateBaseSlot(dashboard: {
    items: DashboardItem[];
    layout: Layout;
  }): void {
    if (dashboard.items.length === 0) return;
    const base: MissionProfile = {
      id: generateId(),
      name: MIGRATED_BASE_NAME,
      screen: this.screen,
      items: dashboard.items,
      layout: dashboard.layout,
      updatedAt: Date.now(),
    };
    this.profiles.push(base);
    if (this.currentId) return;
    this.currentId = base.id;
    this.currentStore.set(base.id);
  }

  private isPersisted(): boolean {
    const saved = this.store.get();
    return (
      Array.isArray(saved) &&
      this.profiles.every((p) => saved.some((s) => s?.id === p.id))
    );
  }

  private persist(): void {
    this.store.set(this.profiles);
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }
}
