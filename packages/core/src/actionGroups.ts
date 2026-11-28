import type { VesselControl, VesselStructure } from "@ksp-gonogo/sitrep-sdk";
import type { ActionGroupStatePayload } from "@ksp-gonogo/sitrep-sdk/spine";
import { useMemo } from "react";
import { useTelemetry } from "./hooks/useTelemetry";
import { STOCK_CUSTOM_GROUP_COUNT } from "./stockActionGroups";
import type { ActionGroup } from "./types";

/**
 * The stock, non-custom action groups: the fixed singletons KSP has always
 * had, each with its own first-class `vessel.control` field and its own
 * dedicated command (`vessel.control.setGear`, ...).
 *
 * This is still a literal, and must stay one: the registry is deliberately
 * hybrid, static stock singletons (this array) + telemetry-derived customs
 * (`useActionGroups` below). Do not "simplify" it into a single
 * fully-derived list, that would be a regression, not a cleanup, because the
 * two halves are different kinds of thing:
 *
 *  - These eight are fixed stock concepts. No mod extends them: Action Groups
 *    Extended adds custom groups; it does not add a second SAS. Each already
 *    has a typed field on `vessel.control` and a dedicated command, so
 *    deriving them from a name-matched list would trade a typed read for a
 *    string match and invent a second source of truth for the same fact.
 *  - The custom groups are the extensible axis, and the only axis a backend
 *    varies: stock reports ten anonymous ones, AGX reports up to 250 the
 *    player names. Those cannot be hardcoded, so they derive from telemetry.
 *
 * Precision Control and Stage are in here too, neither is strictly an action
 * group (one is a flight-input mode, one is a staging command), but both are
 * toggle-shaped and the widget has always offered them.
 */
export const STOCK_ACTION_GROUPS = [
  {
    name: "SAS",
    toggle: "f.sas",
    description: "SAS state",
    provenance: "stock",
  },
  {
    name: "RCS",
    toggle: "f.rcs",
    description: "RCS state",
    provenance: "stock",
  },
  {
    name: "Light",
    toggle: "f.light",
    description: "Lights state",
    provenance: "stock",
  },
  {
    name: "Gear",
    toggle: "f.gear",
    description: "Gear state",
    provenance: "stock",
  },
  {
    name: "Brake",
    toggle: "f.brake",
    description: "Brakes state",
    provenance: "stock",
  },
  {
    name: "Abort",
    toggle: "f.abort",
    description: "Abort state",
    provenance: "stock",
  },
  {
    // No toggle key: a read-only indicator. The widget renders its pill
    // disabled rather than as a no-op clickable.
    name: "Precision Control",
    toggle: null,
    description: "Precision mode state",
    provenance: "stock",
  },
  {
    name: "Stage",
    toggle: "f.stage",
    description: "Activate next stage",
    provenance: "stock",
  },
] as const satisfies readonly ActionGroup[];

/**
 * Union of every stock action group name. Closed, because stock genuinely is,
 * this is what keeps `ActionGroupId` validating and autocompleting the names we
 * can know at compile time (see `ActionGroupId`).
 */
export type StockActionGroupId = (typeof STOCK_ACTION_GROUPS)[number]["name"];

/**
 * A configured action group's id.
 *
 * `(string & {})` is the standard widening idiom: it admits an arbitrary custom
 * id (an AGX group can be named anything, and is only known at runtime) while
 * keeping editor autocomplete and validation for every stock name, TypeScript
 * won't collapse the union to plain `string`. Deliberately not bare `string`:
 * that would silently weaken config validation for the eight names we do know
 * statically.
 */
export type ActionGroupId = StockActionGroupId | (string & {});

/**
 * The id a saved config addresses one group by: its index for a custom group,
 * its name for a stock singleton.
 *
 * A display name cannot serve as an identity on the custom half. Two AGX groups
 * may share one, and nothing stops a player naming theirs after a stock
 * singleton. Because the stock half is listed first, a name-keyed save for a
 * custom group called "Stage" resolves to the stock Stage, whose pill does not
 * toggle anything: it fires `vessel.control.stage` and drops a stage off the
 * vessel. Anything that writes `actionGroupId` goes through here.
 */
export function actionGroupIdOf(group: ActionGroup): ActionGroupId {
  return group.index !== undefined ? `AG${group.index}` : group.name;
}

/**
 * The live registry: the stock singletons above, then every custom group the
 * elected backend reported: named by the backend rather than by us.
 *
 * Under stock this yields 18 entries, AG1..AG10 among them, and those ten
 * arrive as telemetry carrying the mod's own labels rather than being
 * hardcoded here. Under a future AGX backend the same code
 * yields the player's 250 named groups with no change here, in the contract, or
 * in the widget, that is the whole point of the capability seam
 * (`mod/Sitrep.Host/ActionGroups/IActionGroupsBackend.cs`).
 *
 * Yields the stock half alone while `vessel.control` hasn't arrived or carries
 * no action-group data, degrading to "SAS/RCS/... work, customs pending" rather
 * than blanking the registry.
 */
export function useActionGroups(): ActionGroup[] {
  const control = useTelemetry("vessel.control");
  // A group's NAME does not decay. "AG1: Solar Panels" is still called that
  // whether the last frame arrived a second ago or an hour ago, so the registry
  // uses the last observed record on every arm that carries one, and a held
  // link degrades to the stock half only when nothing has EVER arrived.
  //
  // The group's VALUE is the part that is held, and it is read separately by
  // whatever renders a toggle: that read branches, this one does not need to.
  // `vessel.control` is declared unmodellable, so its reckoning is always
  // `"none"` and there is no model to consider here.
  const named =
    control.state === "observed" || control.state === "held"
      ? control.value
      : undefined;
  return useActionGroupsFrom(named);
}

/**
 * `useActionGroups` for a caller that has already read `vessel.control`, it
 * derives from the payload instead of opening a second subscription to the same
 * topic. `ActionGroup` needs the record anyway (for its own group's value), so
 * without this the widget would subscribe to `vessel.control` twice: once for
 * the value, once inside the registry hook. Same derivation, no duplicate read.
 */
export function useActionGroupsFrom(
  control: { actionGroups?: ActionGroupStatePayload[] | null } | undefined,
): ActionGroup[] {
  const named = control?.actionGroups;
  return useMemo(() => actionGroupsFrom(named), [named]);
}

/**
 * The registry as a plain function, for a caller with no render tree: an alarm
 * resolving its saved `onFire` group at fire time reads `vessel.control` off the
 * store directly and has nowhere to hang a hook.
 *
 * The hook above is a memo over this, so both see one registry rather than two
 * that agree by inspection.
 */
export function actionGroupsFrom(
  named: ActionGroupStatePayload[] | null | undefined,
): ActionGroup[] {
  return [
    ...STOCK_ACTION_GROUPS,
    ...(named ?? []).map((g) => customActionGroup(g.index, g.name, "reported")),
  ];
}

/**
 * Every group an operator can pick for a control: `groups` (the registry, as
 * {@link actionGroupsFrom} builds it) with each of a stock craft's ten custom
 * groups that no craft has reported yet added by index, and the group `id`
 * names when the list does not otherwise hold it. A picker built from this
 * always holds the group it is set to, so it never shows another group in its
 * place.
 */
export function pickableActionGroups(
  groups: ActionGroup[],
  id?: string,
): ActionGroup[] {
  const picks = [...groups];
  for (let index = 1; index <= STOCK_CUSTOM_GROUP_COUNT; index++) {
    if (!picks.some((g) => g.index === index)) {
      picks.push(customActionGroup(index, undefined, "assumed"));
    }
  }
  const stock = picks.filter((g) => g.index === undefined);
  const customs = picks
    .filter((g) => g.index !== undefined)
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const ordered = [...stock, ...customs];
  const current = resolveActionGroup(ordered, id);
  return current &&
    !ordered.some((g) => actionGroupIdOf(g) === actionGroupIdOf(current))
    ? [...ordered, current]
    : ordered;
}

/**
 * Builds a custom group's descriptor from its backend index (+ optional name).
 * The single place the `f.ag{n}` toggle convention is derived, keyed by index,
 * never by name, because `map-command.ts` bridges `f.ag{n}` to
 * `setActionGroup{group: n}` and two AGX groups may share a display name.
 *
 * The index is what makes a group addressable, so an entry that arrived
 * without a usable one gets an inert descriptor rather than a fabricated
 * command: interpolating a missing index yields `f.agundefined`, which is a
 * pill the operator can press and a string no backend can honour. The entry
 * is still listed, because the backend did report a group and dropping it
 * would hide that, it just cannot be fired.
 */
function customActionGroup(
  index: number,
  name: string | undefined,
  provenance: "reported" | "assumed",
): ActionGroup {
  if (!Number.isInteger(index)) {
    return {
      name: name ?? "Unidentified group",
      toggle: null,
      description: "Custom action group with no index",
      provenance,
    };
  }
  return {
    name: name ?? `AG${index}`,
    toggle: `f.ag${index}`,
    description: `Custom action group ${index}`,
    index,
    provenance,
  };
}

/**
 * Resolves one configured group id against the live registry.
 *
 * The fallback is the point. Because the custom half is telemetry-derived, a
 * widget configured for `AG1` finds nothing in the registry until the first
 * `vessel.control` sample lands: and rendering "No action group configured"
 * for a group the operator plainly did configure is a lie. It's also the state
 * a saved AGX group lands in after AGX is uninstalled.
 *
 * So an unresolved id degrades in the most useful way available:
 *  - `AG{n}` recovers stock's own convention, staying fully operable (the pill
 *    toggles; the value shows ": " until telemetry arrives).
 *  - anything else (an AGX name we can't map back to an index) becomes a
 *    read-only pill under its configured name, visibly present, honestly
 *    unknown, never silently mis-toggling some other group.
 *
 * Either way the descriptor is marked `provenance: "assumed"`, because
 * degrading gracefully and claiming the group exists are different things.
 * Without that mark a widget cannot tell a group the backend reported from
 * one this function invented out of the saved config, so it cannot caveat the
 * pill, and an `AG{n}` fabricated from nothing is otherwise byte-identical to
 * a reported one.
 *
 * Returns `undefined` only when nothing is configured at all, which is the
 * genuine "No action group configured" case.
 */
export function useActionGroup(
  id: string | undefined,
): ActionGroup | undefined {
  return resolveActionGroup(useActionGroups(), id);
}

/**
 * `useActionGroup` for a caller that has already read `vessel.control`; see
 * {@link useActionGroupsFrom} for why the duplicate subscription is worth
 * avoiding.
 */
export function useActionGroupFrom(
  control: { actionGroups?: ActionGroupStatePayload[] | null } | undefined,
  id: string | undefined,
): ActionGroup | undefined {
  return resolveActionGroup(useActionGroupsFrom(control), id);
}

/** The pure resolution shared by both hooks; see {@link useActionGroup}. */
function resolveActionGroup(
  groups: ActionGroup[],
  id: string | undefined,
): ActionGroup | undefined {
  if (!id) return undefined;
  // `AG{n}` addresses a custom group by INDEX, and the index is the identity,
  // so it is matched against the index rather than the name and is asked FIRST.
  // Both matter: a name lookup would let a player who called some other group
  // "AG5" answer for index 5, and asking it second would let the eight stock
  // singletons shadow any custom group a player named after one of them.
  const match = /^AG(\d+)$/.exec(id);
  if (match) {
    const index = Number(match[1]);
    return (
      groups.find((g) => g.index === index) ??
      customActionGroup(index, undefined, "assumed")
    );
  }
  const found = groups.find((g) => g.name === id);
  if (found) return found;
  return { name: id, toggle: null, description: id, provenance: "unknown" };
}

// ---------------------------------------------------------------------------
// The toggle-to-absolute bridge.
//
// A group's pill, and an alarm's `onFire`, both want the same thing: the
// command that sets this group, and the arguments that flip it. Both key off
// the group's own identity rather than off a name for it, which is what lets a
// headless caller resolve one from a saved `ActionGroupId` without a widget
// mounted. It lives here, beside the registry it keys into, because it was
// written inside the widget and the alarm host needed the same answer.
// ---------------------------------------------------------------------------

export const TOGGLE_INVALID: unique symbol = Symbol(
  "action-group-toggle-invalid",
);

/**
 * The mapped absolute-set command for one group's toggle, or `null` when the
 * group has no toggle (Precision Control) or is not recognised. Every toggle
 * this widget fires actuates the vessel, so all of them ride `useCommand` and
 * are subject to signal delay.
 *
 * An AGX custom (`group.index !== undefined`) always
 * resolves to the shared `setActionGroup` command regardless of name, Stage has
 * its own unconditional non-invert command, and the remaining stock singletons
 * each have a dedicated absolute-set command.
 *
 * The toggle-to-absolute bridge itself is built here off the group's already
 * known live `value`, which this widget reads anyway for the state pill, so no
 * separate current-value sample is needed.
 */
export function toggleCommandFor(group: ActionGroup): string | null {
  if (group.index !== undefined) return "vessel.control.setActionGroup";
  if (group.name === "Stage") return "vessel.control.stage";
  switch (group.name) {
    case "SAS":
      return "vessel.control.setSas";
    case "RCS":
      return "vessel.control.setRcs";
    case "Light":
      return "vessel.control.setLights";
    case "Gear":
      return "vessel.control.setGear";
    case "Brake":
      return "vessel.control.setBrakes";
    case "Abort":
      return "vessel.control.setAbort";
    default:
      return null; // Precision Control (read-only) or an unrecognized group.
  }
}

/**
 * Builds the wire args for `toggleCommandFor(group)`'s command, inverting
 * the group's own live `value`. Stage takes no args (its handler ignores
 * them, matching `map-command.ts`'s `f.stage` home) and needs no invert.
 * Every other group is `TOGGLE_INVALID` unless `value` is a real boolean:
 * an unresolved/held read must never be blindly inverted.
 */
export function buildToggleArgs(
  group: ActionGroup,
  value: unknown,
): unknown | typeof TOGGLE_INVALID {
  if (group.index !== undefined) {
    if (typeof value !== "boolean") return TOGGLE_INVALID;
    return { group: group.index, state: !value };
  }
  if (group.name === "Stage") return null;
  if (typeof value !== "boolean") return TOGGLE_INVALID;
  return { enabled: !value };
}

/**
 * The args that set a group to `state` outright, whatever it is now, or
 * `TOGGLE_INVALID` for a group with no on or off (Stage fires once).
 */
export function buildSetArgs(
  group: ActionGroup,
  state: boolean,
): unknown | typeof TOGGLE_INVALID {
  if (group.index !== undefined) return { group: group.index, state };
  if (group.name === "Stage") return TOGGLE_INVALID;
  return { enabled: state };
}

/**
 * Resolves one group's live value off the canonical payloads.
 *
 * A custom group carries an `index` and is found in `control.actionGroups` by
 * that index: never by array position (position stopped implying identity when
 * the wire shape became a named list) and never by name (two AGX groups may
 * share a display name).
 *
 * A stock singleton has no `index` and reads its own typed field. `Stage` is
 * the odd one out: it isn't a control input at all, so it comes off
 * `vessel.structure.currentStage` and is the only numeric readout here.
 *
 * `null` is a real answer and is passed through as one: a custom group's
 * `state` is three-valued, and `null` means the backend reported the group but
 * could not read it. A caller must not fold that into `false` (that is the
 * substitution the nullable state exists to prevent) nor into `undefined` (a
 * caller cannot then tell it from a group nobody reported at all).
 */
export function resolveGroupValue(
  group: ActionGroup | undefined,
  payload: VesselControl | VesselStructure | undefined,
): unknown {
  if (!group) return undefined;
  const control = payload as VesselControl | undefined;
  // The INDEX is asked before any name, here and in every other decider below.
  // A group carrying one is a custom group whatever the player called it, and
  // a name test that runs first hands "Stage" to the staging branch.
  if (group.index !== undefined) {
    return control?.actionGroups?.find((g) => g.index === group.index)?.state;
  }
  // Stage reads the OTHER topic; see ActionGroupComponent.
  if (group.name === "Stage") {
    return (payload as VesselStructure | undefined)?.currentStage;
  }
  switch (group.name) {
    case "SAS":
      return control?.sas;
    case "RCS":
      return control?.rcs;
    case "Light":
      return control?.lights;
    case "Gear":
      return control?.gear;
    case "Brake":
      return control?.brakes;
    case "Abort":
      return control?.abort;
    case "Precision Control":
      return control?.precisionControl;
    default:
      // A configured id that no longer exists, e.g. a saved AGX group after
      // AGX was uninstalled. Unknown, not false: the pill shows NULL_DISPLAY.
      return undefined;
  }
}
