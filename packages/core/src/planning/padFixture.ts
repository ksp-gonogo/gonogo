import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type EditorLaunch,
  type EditorParts,
  type EditorPhysics,
  PropagationHorizonKind,
  TrajectoryKind,
  type WireOf,
} from "@ksp-gonogo/sitrep-sdk";
import type { FlightWire } from "./flightFixture";

/** The game time a recorded craft stood on the launch pad at, and the flight Topics the game sent of it then. */
export interface PadWire {
  ut: number;
  wire: Omit<FlightWire, "vessel.maneuver" | "vessel.identity"> & {
    "vessel.identity": Readonly<Record<string, unknown>>;
    "vessel.maneuver": { nodes: readonly []; planner: string };
    "vessel.control": unknown;
  };
}

/**
 * A craft standing on the launch pad before its first stage is fired, as a
 * real game streamed it: its identity, its orbit, its stage and its throttle
 * are the recording's. The recording holds no parts, so the craft is
 * `editor`'s, whole, which stages as the recorded craft did.
 */
export function padWire(editor: {
  parts: WireOf<EditorParts>;
  physics: WireOf<EditorPhysics>;
  launch: WireOf<EditorLaunch>;
}): PadWire {
  const pad = JSON.parse(
    readFileSync(
      join(
        process.cwd(),
        "../prediction/src/__fixtures__/pad-prelaunch.frames.json",
      ),
      "utf8",
    ),
  );
  const meta = { source: `vessel:${pad["vessel.identity"].vesselId}` };
  return {
    ut: pad.ut,
    wire: {
      "vessel.orbit": {
        ...pad["vessel.orbit"],
        timeToAp: null,
        timeToPe: null,
        encounter: null,
        patches: [],
        horizon: {
          kind: PropagationHorizonKind.Unbounded,
          trajectoryKind: TrajectoryKind.Analytic,
        },
        meta,
      },
      "vessel.parts": { parts: editor.parts.parts, meta },
      "vessel.flightModel": {
        rootPartId: editor.physics.rootPartId,
        aerodynamics: "stock",
        parts: editor.physics.parts,
        bodyName: "Kerbin",
        atmosphere: editor.launch.atmosphere ?? null,
        meta,
      },
      "vessel.structure": { ...pad["vessel.structure"], meta },
      "vessel.identity": { ...pad["vessel.identity"], meta },
      "vessel.maneuver": { nodes: [], planner: "stock" },
      "vessel.control": pad["vessel.control"],
      "vessel.flight": { ...pad["vessel.flight"], meta },
    },
  };
}
