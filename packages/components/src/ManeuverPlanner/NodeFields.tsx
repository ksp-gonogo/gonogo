import {
  type ManeuverFrame,
  maneuverBasisLabels,
  type Value,
} from "@ksp-gonogo/sitrep-sdk";
import { UnitInput } from "@ksp-gonogo/ui-kit";
import type { ReactNode } from "react";

/** A node's time and Δv as they are being edited: the time a UT, or a time from lift-off in a Flight Plan step. */
export interface NodeDraft<Time extends "ut" | "s" = "ut"> {
  time: Value<Time>;
  prograde: Value<"m/s">;
  normal: Value<"m/s">;
  radial: Value<"m/s">;
}

/**
 * A node's time and its three Δv components as inputs, the Δv labelled from
 * the burn's own basis. The time is a UT, or a time from lift-off when the
 * draft's time is in seconds. Used by the Maneuver Planner's node editor and by the
 * Flight Plan's Maneuver step.
 */
export function NodeFields<Time extends "ut" | "s">({
  draft,
  onChange,
  frame,
  hint,
}: {
  draft: NodeDraft<Time>;
  onChange: (next: NodeDraft<Time>) => void;
  /** The basis the Δv is in. An unstated one gets neutral labels rather than stock's names. */
  frame?: ManeuverFrame | null;
  /** Drawn under the time, such as how long until the burn. */
  hint?: ReactNode;
}) {
  const [slot0, slot1, slot2] = maneuverBasisLabels(frame);
  return (
    <>
      <UnitInput
        label={draft.time.unit === "s" ? "At" : "UT"}
        unit={draft.time.unit}
        value={draft.time}
        onChange={(next) => onChange({ ...draft, time: next })}
      />
      {hint}
      {/* Labelled from the burn's own basis, so an unstated one is not given stock's names. */}
      <UnitInput
        label={slot2}
        unit="m/s"
        value={draft.prograde}
        onChange={(next) => onChange({ ...draft, prograde: next })}
      />
      <UnitInput
        label={slot1}
        unit="m/s"
        value={draft.normal}
        onChange={(next) => onChange({ ...draft, normal: next })}
      />
      <UnitInput
        label={slot0}
        unit="m/s"
        value={draft.radial}
        onChange={(next) => onChange({ ...draft, radial: next })}
      />
    </>
  );
}
