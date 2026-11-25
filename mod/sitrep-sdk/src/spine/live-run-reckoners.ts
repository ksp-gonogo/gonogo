import type { TopicPayload } from "../index";
import type { ModelledField, ReckonedBands, UncertaintyBand } from "../reading";
import type { Value } from "../unit-system";
import { value } from "../unit-system/value";
import {
  LIVE_RUN_INPUT,
  type LiveRun,
  liveRunNow,
  noteLiveRunAskedPast,
} from "./live-run";
import {
  CORE_RECKONER_OWNER,
  type ElectedReckoner,
  registerReckoner,
} from "./reckoners";

const fields = (...paths: string[]): readonly ModelledField[] => [
  { path: "", basis: "live-run" },
  ...paths.map((path) => ({ path, basis: "live-run" as const })),
];

/** A band about `centre` of the largest difference seen at this lead or shorter, or none before one has been measured. */
function measured(
  unit: "m",
  centre: number,
  half: number | undefined,
): UncertaintyBand<"m"> | undefined;
function measured(
  unit: "m/s",
  centre: number,
  half: number | undefined,
): UncertaintyBand<"m/s"> | undefined;
function measured(
  unit: "rad",
  centre: number,
  half: number | undefined,
): UncertaintyBand<"rad"> | undefined;
function measured(
  unit: "m" | "m/s" | "rad",
  centre: number,
  half: number | undefined,
): UncertaintyBand | undefined {
  if (half === undefined) return undefined;
  return {
    value: value(unit, centre),
    lo: value(unit, centre - half),
    hi: value(unit, centre + half),
    kind: "measured",
  };
}

type Answer =
  | { run: LiveRun }
  | {
      declined: {
        reason: "input-absent" | "beyond-horizon" | "model-inapplicable";
        input?: string;
        resolvesByWaiting?: boolean;
        note: string;
      };
    };

/** The run that stands, or why the modelled values are not known at `at`. */
function runFor(at: number): Answer {
  const run = liveRunNow();
  if (!run)
    return {
      declined: {
        reason: "input-absent",
        input: LIVE_RUN_INPUT,
        note: "no live run has been flown from the latest readings yet",
      },
    };
  if (run.notKnown !== undefined)
    return {
      declined: {
        reason: "model-inapplicable",
        input: LIVE_RUN_INPUT,
        note: `the live run could not be flown: ${run.notKnown}`,
      },
    };
  if (at > run.endUt) {
    noteLiveRunAskedPast(at);
    return {
      declined: {
        reason: "beyond-horizon",
        input: LIVE_RUN_INPUT,
        ...(run.endsForWantOfTime ? { resolvesByWaiting: true } : {}),
        note: `the live run ends here: ${run.endReason}`,
      },
    };
  }
  return { run };
}

/**
 * `vessel.flight` altitude and orbital speed, read off the live run at the
 * instant shown.
 */
function registerLiveFlight(): void {
  registerReckoner("vessel.flight", CORE_RECKONER_OWNER, {
    deps: [],
    reckon(_point, _deps, frame) {
      const answer = runFor(frame.reckonUt);
      if ("declined" in answer) return answer;
      const { run } = answer;
      if (!run.stateAt(frame.reckonUt))
        return {
          declined: {
            reason: "input-absent",
            input: LIVE_RUN_INPUT,
            note: "the live run does not cover this instant",
          },
        };
      const at = (ut: number) => run.stateAt(ut);
      return {
        gaps: run.gaps,
        modelled: fields("altitudeAsl", "orbitalSpeed"),
        reckon: (ut) => ({
          altitudeAsl: value("m", at(ut)?.altitudeAsl ?? Number.NaN),
          orbitalSpeed: value("m/s", at(ut)?.orbitalSpeed ?? Number.NaN),
        }),
        bandAt: (ut): ReckonedBands | undefined => {
          const state = at(ut);
          const spread = run.spreadAt(ut);
          if (!state || !spread) return undefined;
          return {
            altitudeAsl: measured("m", state.altitudeAsl, spread.altitudeAsl),
            orbitalSpeed: measured(
              "m/s",
              state.orbitalSpeed,
              spread.orbitalSpeed,
            ),
          };
        },
      };
    },
  });
}

/**
 * `vessel.orbit`, the elements the live run holds at the instant shown, so a
 * change of the body the craft is about comes with the run's own elements. A
 * catalog entry carried forward has no readings of the craft beside it to fly
 * a run from, so it goes to `catalog`, the conic of the entry's own orbit.
 */
function registerLiveOrbit(
  catalog: ElectedReckoner["definition"] | undefined,
): void {
  registerReckoner("vessel.orbit", CORE_RECKONER_OWNER, {
    deps: catalog?.deps ?? [],
    window: catalog?.window,
    reckon(point, deps, frame) {
      if (frame.fromCatalog && catalog)
        return catalog.reckon(
          point as never,
          deps as never,
          frame as never,
        ) as never;
      const answer = runFor(frame.reckonUt);
      if ("declined" in answer) return answer;
      if (point.payload == null)
        return { declined: { reason: "input-absent", input: "@vessel.orbit" } };
      const observed = point.payload as TopicPayload<"vessel.orbit">;
      const { run } = answer;
      if (!run.stateAt(frame.reckonUt))
        return {
          declined: {
            reason: "input-absent",
            input: LIVE_RUN_INPUT,
            note: "the live run does not cover this instant",
          },
        };
      return {
        gaps: run.gaps,
        modelled: fields(
          "meanAnomalyAtEpoch",
          "epoch",
          "referenceBodyIndex",
          "sma",
          "ecc",
          "inc",
          "lan",
          "argPe",
          "mu",
        ),
        reckon: (ut) => {
          const s = run.stateAt(ut);
          if (!s) return observed;
          return {
            ...observed,
            referenceBodyIndex: s.referenceBodyIndex,
            sma: value("m", s.sma),
            ecc: value("1", s.ecc),
            inc: value("°", s.inc),
            lan: value("°", s.lan),
            argPe: value("°", s.argPe),
            meanAnomalyAtEpoch: value("rad", s.meanAnomalyAtEpoch),
            epoch: value("ut", ut),
            mu: value("m³/s²", s.mu),
          };
        },
        bandAt: (ut): ReckonedBands | undefined => {
          const s = run.stateAt(ut);
          const spread = run.spreadAt(ut);
          if (!s || !spread) return undefined;
          return {
            meanAnomalyAtEpoch: measured(
              "rad",
              s.meanAnomalyAtEpoch,
              spread.meanAnomalyAtEpoch,
            ),
          };
        },
      };
    },
  });
}

const vector = (v: readonly [number, number, number]) => ({
  x: value("m", v[0]),
  y: value("m", v[1]),
  z: value("m", v[2]),
});
const velocity = (v: readonly [number, number, number]) => ({
  x: value("m/s", v[0]),
  y: value("m/s", v[1]),
  z: value("m/s", v[2]),
});

/**
 * `vessel.target`'s position and velocity relative to the craft, read off the
 * live run's placement of the target in the craft's orbit frame and, where the
 * run can state the game's scene axes, in those.
 */
function registerLiveTarget(): void {
  registerReckoner("vessel.target", CORE_RECKONER_OWNER, {
    deps: [],
    reckon(point, _deps, frame) {
      const answer = runFor(frame.reckonUt);
      if ("declined" in answer) return answer;
      const { run } = answer;
      const payload = point.payload;
      if (payload == null)
        return {
          declined: { reason: "input-absent", input: "@vessel.target" },
        };
      const id = payload.vesselId ?? String(payload.bodyIndex);
      if (run.targetNotKnown !== undefined)
        return {
          declined: {
            reason: "model-inapplicable",
            input: LIVE_RUN_INPUT,
            note: `the live run could not place the target: ${run.targetNotKnown}`,
          },
        };
      const placed = run.targetAt?.(frame.reckonUt);
      if (!placed || placed.id !== id)
        return {
          declined: {
            reason: run.targetEndReason ? "beyond-horizon" : "input-absent",
            input: LIVE_RUN_INPUT,
            note: run.targetEndReason
              ? `the live run's target figures end here: ${run.targetEndReason}`
              : "the live run was not flown against this target",
          },
        };
      const scene = placed.relativePosition !== undefined;
      return {
        modelled: fields(
          "orbitRelativePosition",
          "orbitRelativeVelocity",
          ...(scene ? ["relativePosition", "relativeVelocity"] : []),
        ),
        reckon: (ut) => {
          const at = run.targetAt?.(ut) ?? placed;
          return {
            orbitRelativePosition: vector(at.orbitRelativePosition),
            orbitRelativeVelocity: velocity(at.orbitRelativeVelocity),
            ...(at.relativePosition && at.relativeVelocity
              ? {
                  relativePosition: vector(at.relativePosition),
                  relativeVelocity: velocity(at.relativeVelocity),
                }
              : {}),
          };
        },
      };
    },
  });
}

/**
 * Registers the live run as the model of `vessel.flight` and `vessel.orbit`,
 * which are the Topics whose modelled values come from it. `catalog` is the
 * model of an orbit only the catalog holds.
 */
export function registerLiveRunReckoners(
  catalog?: ElectedReckoner["definition"],
): void {
  registerLiveFlight();
  registerLiveOrbit(catalog);
  registerLiveTarget();
}
