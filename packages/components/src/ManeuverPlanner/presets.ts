export type PresetId =
  | "circularize-apo"
  | "circularize-peri"
  | "custom-apo"
  | "custom-peri"
  | "custom-ut"
  | "hohmann-to-altitude"
  | "hohmann-rendezvous-target"
  | "match-inclination"
  | "match-target-inclination"
  | "match-target-plane"
  | "transfer-to-body";

/** Whether the preset plans against the in-game target as well as the craft's own orbit. */
export function usesTarget(preset: PresetId): boolean {
  return (
    preset === "hohmann-rendezvous-target" ||
    preset === "match-target-inclination" ||
    preset === "match-target-plane"
  );
}

export interface ManeuverPlannerConfig {
  defaultPreset?: PresetId;
  /** Default standoff distance (m) for hohmann-rendezvous-target. */
  defaultStandoffMeters?: number;
  /** The body transfer-to-body opens on, by name. */
  defaultTransferBody?: string;
}

// An orbit value KSP has not computed yet can arrive as null or NaN; it counts as not arrived.
export function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/** Whether the preset plans a transfer to another body picked in the planner itself. */
export function usesBodyTransfer(preset: PresetId): boolean {
  return preset === "transfer-to-body";
}

/** Whether the preset projects a burn from where the craft is at the burn instant, which the propagation provider's path says. */
export function usesBurnPath(preset: PresetId): boolean {
  return awaitsBurnPath(preset) || preset === "hohmann-rendezvous-target";
}

/** Whether the preset plans nothing until the propagation provider has answered the craft's path. */
export function awaitsBurnPath(preset: PresetId): boolean {
  return (
    preset === "custom-ut" ||
    preset === "match-inclination" ||
    preset === "match-target-inclination" ||
    preset === "match-target-plane"
  );
}

export const PRESETS: Array<{
  id: PresetId;
  label: string;
  description: string;
  needsCustomInput: boolean;
}> = [
  {
    id: "circularize-apo",
    label: "Circularise at Apoapsis",
    description: "Prograde burn at apo to flatten eccentricity.",
    needsCustomInput: false,
  },
  {
    id: "circularize-peri",
    label: "Circularise at Periapsis",
    description: "Brake at peri to flatten eccentricity.",
    needsCustomInput: false,
  },
  {
    id: "custom-apo",
    label: "Custom burn at Apoapsis",
    description: "Set your own prograde / normal / radial ΔV at next apo.",
    needsCustomInput: true,
  },
  {
    id: "custom-peri",
    label: "Custom burn at Periapsis",
    description: "Set your own prograde / normal / radial ΔV at next peri.",
    needsCustomInput: true,
  },
  {
    id: "custom-ut",
    label: "Custom burn at UT",
    description:
      "Schedule a ΔV at an arbitrary time from now. Projection reflects real flight-path angle at the burn point.",
    needsCustomInput: true,
  },
  {
    id: "hohmann-to-altitude",
    label: "Hohmann to altitude",
    description:
      "Two-burn transfer to a circular orbit at the given altitude. Burn 1 at the closer apsis, or at apoapsis when the path meets the surface or the air; burn 2 half a transfer period later.",
    needsCustomInput: true,
  },
  {
    id: "hohmann-rendezvous-target",
    label: "Hohmann rendezvous (target)",
    description:
      "Two- or three-burn rendezvous with the selected target. Auto-prepends a plane match if mismatch > 0.5°. Rendezvous radius = target periapsis. Standoff offsets the meeting point along-track on the target's orbit.",
    needsCustomInput: true,
  },
  {
    id: "match-inclination",
    label: "Match inclination",
    description:
      "Rotate the orbital plane to a target inclination at the next AN / DN.",
    needsCustomInput: true,
  },
  {
    id: "match-target-inclination",
    label: "Match target inclination",
    description:
      "Rotate to match the current target's inclination. Needs a target selected in-game.",
    needsCustomInput: false,
  },
  {
    id: "match-target-plane",
    label: "Match target plane",
    description:
      "Full plane match (both inclination and LAN) at the relative-plane intersection. Needs a target.",
    needsCustomInput: false,
  },
  {
    id: "transfer-to-body",
    label: "Transfer to body",
    description: "",
    needsCustomInput: true,
  },
];
