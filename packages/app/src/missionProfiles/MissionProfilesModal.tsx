import { useGameContext } from "@ksp-gonogo/core";
import { useModes, value } from "@ksp-gonogo/sitrep-sdk";
import {
  ActionMenu,
  Button,
  Card,
  EmptyState,
  FilterChip,
  Floating,
  Grid,
  IconButton,
  Inline,
  Input,
  LiveRegion,
  MoreIcon,
  SectionTitle,
  Select,
  Stack,
  Switch,
  Text,
  Tooltip,
  Unit,
} from "@ksp-gonogo/ui-kit";
import { useCallback, useId, useRef, useState } from "react";
import { enteredByScreen } from "../modes/screenModes";
import {
  useMissionProfiles,
  useMissionProfilesService,
} from "./MissionProfilesContext";
import {
  BINDABLE_SCENES,
  type BindableScene,
  type MissionProfile,
  SCENE_LABELS,
} from "./MissionProfilesService";
import type { ProfileDashboard } from "./ProfileDashboard";
import { ProfileInputSlot } from "./ProfileInputSlot";
import { useHistoryState } from "./useProfileDashboard";

interface MissionProfilesModalProps {
  /** The dashboard the layouts belong to: switched, copied and undone from here. */
  dashboard: ProfileDashboard;
  /** Closes the modal. */
  onClose?: () => void;
}

/**
 * Mission Profiles: named dashboards. Every change to the dashboard saves
 * into the current layout; a layout can be copied under a new name and
 * switched to later. Useful for "Launch → Orbit → Rendezvous" flows where the
 * optimal widget set changes sharply between mission phases.
 */
export function MissionProfilesModal({
  dashboard,
  onClose,
}: Readonly<MissionProfilesModalProps>) {
  const svc = useMissionProfilesService();
  const profiles = useMissionProfiles();
  const currentId = svc.getCurrentId();
  const { canUndo, canRedo } = useHistoryState(dashboard);
  const [newName, setNewName] = useState("");
  const [newBindings, setNewBindings] = useState<BindableScene[]>([]);
  const [newAutoSwitch, setNewAutoSwitch] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<MissionProfile | null>(
    null,
  );
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const allLayouts = useRef<HTMLHeadingElement>(null);
  const { scene } = useGameContext();
  const missingDefaults = dashboard.missingDefaults();

  const handleCreate = () => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    const auto = newBindings.length > 0 && newAutoSwitch;
    dashboard.createLayout(trimmed, undefined, newBindings, auto);
    setNewName("");
    setNewBindings([]);
    setNewAutoSwitch(false);
  };

  const handleAddDefaults = () => {
    const added = dashboard.addMissingDefaults(
      BINDABLE_SCENES.find((s) => s === scene),
    );
    setNotice(`Added ${added.map((p) => p.name).join(", ")}`);
    // The button goes once it has been pressed, so focus moves to the list it added to.
    allLayouts.current?.focus();
  };

  const toggleBindingFor = (profile: MissionProfile, scene: BindableScene) => {
    const current = profile.sceneBindings ?? [];
    const next = current.includes(scene)
      ? current.filter((s) => s !== scene)
      : [...current, scene];
    // When bindings clear out, auto-switch becomes meaningless, drop it.
    const nextAutoSwitch = next.length === 0 ? false : profile.autoSwitch;
    svc.update(profile.id, {
      sceneBindings: next,
      autoSwitch: nextAutoSwitch,
    });
  };

  const toggleAutoSwitchFor = (profile: MissionProfile) => {
    svc.update(profile.id, { autoSwitch: !profile.autoSwitch });
  };

  const handleLoad = (profile: MissionProfile) => {
    dashboard.switchTo(profile.id);
    onClose?.();
  };

  const handleDuplicate = (profile: MissionProfile) => {
    dashboard.duplicate(profile.id);
  };

  const handleDelete = (profile: MissionProfile) => {
    svc.remove(profile.id);
  };

  const handleRenameStart = (profile: MissionProfile) => {
    setRenamingId(profile.id);
    setRenameDraft(profile.name);
  };

  const handleRenameCommit = (profile: MissionProfile) => {
    const trimmed = renameDraft.trim();
    if (trimmed && trimmed !== profile.name) {
      svc.update(profile.id, { name: trimmed });
    }
    setRenamingId(null);
    setRenameDraft("");
  };

  // A row is either confirming a delete or showing its ordinary actions.
  function renderRowActions(p: MissionProfile): React.ReactNode {
    if (pendingDelete?.id === p.id) {
      return (
        <Inline gap="related" wrap>
          <Text size="sm" level="muted" role="alert">
            {p.id === currentId
              ? `Delete ${p.name}? The dashboard stays as it is.`
              : `Delete ${p.name}?`}
          </Text>
          <Button
            variant="ghost"
            type="button"
            onClick={() => setPendingDelete(null)}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            tone="nogo"
            type="button"
            onClick={() => {
              setPendingDelete(null);
              handleDelete(p);
            }}
          >
            Delete
          </Button>
        </Inline>
      );
    }
    return (
      <Inline gap="related">
        <Tooltip text="Make this the layout the dashboard shows and saves into">
          <Button
            type="button"
            disabled={p.id === currentId}
            onClick={() => handleLoad(p)}
          >
            Switch to
          </Button>
        </Tooltip>
        <LayoutMenu
          name={p.name}
          onSelect={(key) => {
            if (key === "duplicate") handleDuplicate(p);
            if (key === "rename") handleRenameStart(p);
            if (key === "delete") setPendingDelete(p);
          }}
        />
      </Inline>
    );
  }

  return (
    <Stack gap="section">
      <Stack as="section" gap="related-comfortable">
        <SectionTitle as="h3" $rule>
          Current layout
        </SectionTitle>
        <Inline gap="related" wrap>
          <Text weight="semibold">
            {profiles.find((p) => p.id === currentId)?.name ?? "No layout yet"}
          </Text>
          <Button
            type="button"
            variant="ghost"
            disabled={!canUndo}
            onClick={() => dashboard.undo()}
          >
            Undo
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={!canRedo}
            onClick={() => dashboard.redo()}
          >
            Redo
          </Button>
        </Inline>
        <Text size="sm" level="faint">
          Every change to the dashboard saves into the current layout.
        </Text>
        <SectionTitle as="h3" $rule>
          New layout
        </SectionTitle>
        <Grid cols="minmax(0, 1fr) max-content" gap="related" align="center">
          <Input
            type="text"
            value={newName}
            aria-label="Layout name"
            placeholder="e.g. Launch, Orbit, Rendezvous"
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleCreate();
            }}
          />
          <Button
            variant="primary"
            type="button"
            onClick={handleCreate}
            disabled={!newName.trim()}
          >
            Create layout
          </Button>
        </Grid>
        <Grid
          cols="fit-content(40%) minmax(0, 1fr)"
          gap="related"
          align="center"
          justify="start"
        >
          <Text size="sm" level="muted">
            Offer this layout when entering
          </Text>
          <SceneChips
            selected={newBindings}
            onToggle={(scene) =>
              setNewBindings((prev) =>
                prev.includes(scene)
                  ? prev.filter((s) => s !== scene)
                  : [...prev, scene],
              )
            }
          />
          <Text size="sm" level="muted">
            Switch automatically
          </Text>
          <Tooltip
            text={
              newBindings.length === 0
                ? "Pick at least one scene to enable auto-switch"
                : "Skip the prompt and load this layout immediately on a matching scene"
            }
            focusable
          >
            <Switch
              checked={newBindings.length > 0 && newAutoSwitch}
              disabled={newBindings.length === 0}
              onChange={(v) => setNewAutoSwitch(v)}
              aria-label="Switch automatically"
            />
          </Tooltip>
        </Grid>
      </Stack>

      <Stack as="section" gap="related-comfortable">
        <SectionTitle as="h3" $rule ref={allLayouts} tabIndex={-1}>
          All layouts
        </SectionTitle>
        {missingDefaults.length > 0 && (
          <Inline gap="related" wrap>
            <Button type="button" onClick={handleAddDefaults}>
              Add default layouts
            </Button>
            <Text size="sm" level="muted">
              {missingDefaults.map((t) => t.name).join(", ")}
            </Text>
          </Inline>
        )}
        <LiveRegion>
          {notice ? (
            <Text size="sm" tone="info">
              {notice}
            </Text>
          ) : null}
        </LiveRegion>
        {profiles.length === 0 ? (
          <EmptyState>No layouts yet for this screen</EmptyState>
        ) : (
          <Stack gap="related">
            {profiles.map((p) => (
              <Card
                key={p.id}
                title={
                  renamingId === p.id ? (
                    <Input
                      type="text"
                      value={renameDraft}
                      aria-label={`Rename ${p.name}`}
                      autoFocus
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onBlur={() => handleRenameCommit(p)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleRenameCommit(p);
                        if (e.key === "Escape") {
                          setRenamingId(null);
                          setRenameDraft("");
                        }
                      }}
                    />
                  ) : (
                    p.name
                  )
                }
                titleRight={
                  <Inline gap="related" wrap>
                    <Text size="sm" level="faint">
                      {p.id === currentId ? "Current · " : ""}
                      {p.draft ? "Unnamed · " : ""}
                      {p.items.length} widget
                      {p.items.length === 1 ? "" : "s"} ·{" "}
                      <Unit value={value("irl:s", ageSeconds(p.updatedAt))} />{" "}
                      ago
                    </Text>
                    {pendingDelete?.id === p.id ? null : renderRowActions(p)}
                  </Inline>
                }
                footer={
                  pendingDelete?.id === p.id ? renderRowActions(p) : undefined
                }
              >
                <Stack gap="related">
                  {/* Each setting's words in one column and its control in the next, so the controls line up on their left edges. */}
                  <Grid
                    cols="fit-content(40%) minmax(0, 1fr)"
                    gap="related"
                    align="center"
                    justify="start"
                  >
                    <ProfileInputSlot profile={p} onNotice={setNotice} />
                    <Text size="sm" level="muted">
                      Offered in
                    </Text>
                    <SceneChips
                      selected={p.sceneBindings ?? []}
                      onToggle={(scene) => toggleBindingFor(p, scene)}
                    />
                    <LayoutModeChoice
                      profile={p}
                      onChange={(entersMode) =>
                        svc.update(p.id, { entersMode })
                      }
                    />
                    <Text size="sm" level="muted">
                      Switch automatically
                    </Text>
                    <Tooltip
                      text={
                        (p.sceneBindings?.length ?? 0) === 0
                          ? "Tag at least one scene to enable auto-switch"
                          : "Skip the prompt and load this layout immediately on a matching scene"
                      }
                      focusable
                    >
                      <Switch
                        checked={Boolean(p.autoSwitch)}
                        disabled={(p.sceneBindings?.length ?? 0) === 0}
                        onChange={() => toggleAutoSwitchFor(p)}
                        aria-label="Switch automatically"
                      />
                    </Tooltip>
                    <LayoutModeSwitch
                      profile={p}
                      onChange={(entersMode) =>
                        svc.update(p.id, { entersMode })
                      }
                    />
                  </Grid>
                </Stack>
              </Card>
            ))}
          </Stack>
        )}
      </Stack>
    </Stack>
  );
}

/** A layout's less-used actions behind one button: Duplicate, Rename and Delete. */
function LayoutMenu({
  name,
  onSelect,
}: Readonly<{ name: string; onSelect: (key: string) => void }>) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const dismiss = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);
  const anchor = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    return rect ? { x: rect.right, y: rect.bottom } : null;
  }, []);
  return (
    <>
      <IconButton
        ref={triggerRef}
        type="button"
        aria-label={`${name} actions`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <MoreIcon />
      </IconButton>
      {open && (
        <Floating anchor={anchor}>
          <ActionMenu
            items={[
              { key: "duplicate", label: "Duplicate" },
              { key: "rename", label: "Rename" },
              { key: "delete", label: "Delete" },
            ]}
            aria-label={`${name} actions`}
            style={{ position: "static" }}
            onSelect={(key) => {
              setOpen(false);
              onSelect(key);
            }}
            onDismiss={dismiss}
          />
        </Floating>
      )}
    </>
  );
}

/** One chip per scene a layout can be offered in, ticked for the scenes it is. */
function SceneChips({
  selected,
  onToggle,
}: Readonly<{
  selected: readonly BindableScene[];
  onToggle: (scene: BindableScene) => void;
}>) {
  return (
    <Inline gap="related" wrap>
      {BINDABLE_SCENES.map((scene) => (
        <FilterChip
          key={scene}
          label={SCENE_LABELS[scene]}
          selected={selected.includes(scene)}
          onToggle={() => onToggle(scene)}
        />
      ))}
    </Inline>
  );
}

/**
 * How long ago a profile was written, in wall-clock seconds.
 *
 * The caller renders this as `irl:s` rather than `s`, because `updatedAt` is a
 * `Date.now()` stamp and so counts the operator's afternoon rather than
 * Kerbin's rotation. Laddered as game time it ran on a six-hour day, and a
 * profile saved yesterday read as "4d".
 */
function ageSeconds(ts: number): number {
  return Math.max(0, Math.round((Date.now() - ts) / 1000));
}

const SCENE_WORDS: Record<string, string> = {
  Editor: "the editor",
  Flight: "flight",
};

/** The scenes a mode can be entered in, as a phrase: "in the editor or in flight". */
const inScenes = (scenes: readonly string[]) =>
  scenes.map((scene) => `in ${SCENE_WORDS[scene] ?? scene}`).join(" or ");

/** The modes a layout can enter, in the order they are listed. */
function useLayoutModes() {
  return useModes()
    .filter(enteredByScreen)
    .filter((m) => m.screenEntry.layout);
}

/**
 * The layout's setting for entering a mode by itself, while one mode offers
 * itself to layouts: a switch named for that mode, as the words and the
 * control for two cells of the caller's grid. Draws nothing otherwise.
 */
function LayoutModeSwitch({
  profile,
  onChange,
}: Readonly<{
  profile: MissionProfile;
  onChange: (entersMode: string | undefined) => void;
}>) {
  const modes = useLayoutModes();
  if (modes.length !== 1) return null;
  const [mode] = modes;
  const on = profile.entersMode === mode.id;
  return (
    <>
      <Text size="sm" level="muted">
        Enter {mode.name}
      </Text>
      <Tooltip
        text={`Open ${mode.name} on this screen whenever this layout is in use ${inScenes(mode.screenEntry.scenes)}`}
        focusable
      >
        <Switch
          checked={on}
          onChange={() => onChange(on ? undefined : mode.id)}
          aria-label={`Enter ${mode.name}`}
        />
      </Tooltip>
    </>
  );
}

/**
 * The same setting while two or more modes offer themselves to layouts: one
 * choice of which mode, or none, as the words and the control for two cells
 * of the caller's grid. Draws nothing otherwise.
 */
function LayoutModeChoice({
  profile,
  onChange,
}: Readonly<{
  profile: MissionProfile;
  onChange: (entersMode: string | undefined) => void;
}>) {
  const id = useId();
  const modes = useLayoutModes();
  if (modes.length < 2) return null;
  return (
    <>
      <Text id={id} size="sm" level="muted">
        Enter mode
      </Text>
      <Select
        fit
        aria-labelledby={id}
        value={profile.entersMode ?? ""}
        onChange={(e) => onChange(e.target.value || undefined)}
      >
        <option value="">None</option>
        {modes.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </Select>
    </>
  );
}
