import { type ActionDefinition, registerComponent } from "@ksp-gonogo/core";
import { ManeuverPlannerComponent } from "./ManeuverPlannerView";
import type { ManeuverPlannerConfig } from "./presets";
import { useManeuverEssentials } from "./useManeuverEssentials";

const maneuverActions = [] as const satisfies readonly ActionDefinition[];

/**
 * The whole-widget append slot, drawn as a section after the preview and
 * conformance sections, for alternate transfer strategies such as a porkchop or an optimal-transfer
 * Uplink. Declaration-merged into `SlotRegistry` so the slot carries its exact
 * empty prop shape.
 */
export type ManeuverPlannerSectionsSlotProps = Record<string, never>;

registerComponent<ManeuverPlannerConfig>({
  id: "maneuver-planner",
  name: "Maneuver Planner",
  description: "Plan maneuver nodes with a preview of the new orbit.",
  tags: ["telemetry", "planning"],
  defaultSize: { w: 14, h: 22 },
  // Seven columns so the preset picker shows its longest label in full.
  minSize: { w: 7, h: 9 },
  commands: [
    "vessel.maneuver.add",
    "vessel.maneuver.update",
    "vessel.maneuver.remove",
  ],
  component: ManeuverPlannerComponent,
  tiny: {
    title: "MANEUVER",
    useEssentials: useManeuverEssentials,
  },
  augmentSlots: ["maneuver-planner.sections"],
  // Apsides, countdowns and period are solved from these elements, so are not declared.
  dataRequirements: [
    "vessel.orbit.sma",
    "vessel.orbit.ecc",
    "vessel.orbit.inc",
    "vessel.orbit.lan",
    "vessel.orbit.argPe",
    "vessel.flight.orbitalSpeed",
    "vessel.orbit.referenceBodyIndex",
    "trackingStation.bodies",
    "vessel.identity.parentBodyIndex",
    "ksp.activeVessel",
    "vessel.maneuver.nodes",
    "vessel.target",
    "vessel.propulsion",
    "system.frame",
    "dv.summary",
    "dv.stages",
    "vessel.structure",
    "vessel.parts",
    "vessel.flightModel",
  ],
  // The scene and career reads pick the craft whose applied plan the widget shows, not a ground control, so the pilot keeps the planner.
  seats: ["mission-control", "pilot"],
  // Read by the Flight Plan's section of this widget, to know the plan applied to the craft in flight.
  optionalChannels: [
    "career.mode",
    "editor.craft",
    "ksp.saves",
    "mode.state",
    "spaceCenter.scene",
    "spaceCenter.state",
  ],
  defaultConfig: { defaultPreset: "circularize-apo" },
  actions: maneuverActions,
  pushable: true,
});

export { ManeuverPlannerComponent };
