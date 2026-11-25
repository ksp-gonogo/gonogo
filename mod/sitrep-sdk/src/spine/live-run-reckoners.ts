import { CommsDelaySource, SasMode, type TopicPayload } from "../index";
import type { ModelledField, ReckonedBands, UncertaintyBand } from "../reading";
import { value } from "../unit-system/value";
import {
  LIVE_RUN_INPUT,
  type LiveRun,
  labScienceStore,
  liveRunNow,
  noteLiveRunAskedPast,
} from "./live-run";
import { CORE_RECKONER_OWNER, registerReckoner } from "./reckoners";
import { components, finite } from "./vector-parts";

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
 * a run from, so its modelled values are not known.
 */
function registerLiveOrbit(): void {
  registerReckoner("vessel.orbit", CORE_RECKONER_OWNER, {
    deps: [],
    reckon(point, _deps, frame) {
      if (frame.fromCatalog)
        return {
          declined: {
            reason: "model-inapplicable",
            input: "@trackingStation.catalog",
            note: "this orbit comes from the catalog, with no readings of the craft beside it for a live run to fly",
          },
        };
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
            reason: "input-absent",
            input: LIVE_RUN_INPUT,
            note: "the live run was not flown against this target",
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
 * `comms.delay.oneWaySeconds`, the one-way delay along the route home at the
 * instant shown, read off the live run's pass over the route: the length of
 * the route the contact plan has open at each sample, over the speed signals
 * travel at. A relay handover inside the run is a change in the figure at the
 * sample where the run finds the new route. Where no route is open, or the
 * route cannot be placed, the figure is not known and the reason is the run's.
 * Where no link home is open the delay is stated as null with no source, the
 * way the wire states no path.
 */
function registerLiveDelay(): void {
  registerReckoner("comms.delay", CORE_RECKONER_OWNER, {
    deps: [],
    reckon(_point, _deps, frame) {
      const answer = runFor(frame.reckonUt);
      if ("declined" in answer) return answer;
      const { run } = answer;
      const here = run.delayAt?.(frame.reckonUt);
      if (!here)
        return {
          declined: {
            reason: "input-absent",
            input: LIVE_RUN_INPUT,
            note: "the live run states no delay at this instant",
          },
        };
      if ("notKnown" in here)
        return {
          declined: {
            reason: "model-inapplicable",
            input: LIVE_RUN_INPUT,
            note: here.notKnown,
          },
        };
      return {
        gaps: "gaps" in here ? here.gaps : [],
        modelled: fields("oneWaySeconds", "source"),
        reckon: (ut) => {
          const at = run.delayAt?.(ut);
          /* No link home open is stated as the wire states it: no measurable path, a null delay. */
          if (at && "noRoute" in at)
            return { oneWaySeconds: null, source: CommsDelaySource.None };
          return {
            oneWaySeconds: value(
              "s",
              at && "oneWaySeconds" in at ? at.oneWaySeconds : Number.NaN,
            ),
            source: CommsDelaySource.SignalDelay,
          };
        },
      };
    },
  });
}

type Triple = readonly [number, number, number];

const along = (axis: Triple, v: Triple) =>
  axis[0] * v[0] + axis[1] * v[1] + axis[2] * v[2];

const triple = (v: Parameters<typeof components>[0]): Triple | undefined => {
  const out = components(v);
  return finite(out) ? out : undefined;
};

/**
 * `vessel.dock`'s position, velocity and distance between the two ports, in the
 * own port's axes, where both craft hold their attitude so neither port turns.
 *
 * Both craft hold with SAS in stability assist and apply no translation, the
 * target is loaded, and the scene axes stand still over the span, so the
 * ports keep their direction in them and only the line between the craft moves:
 * the reading's own figure, moved by how the live run moves the target between
 * the reading and the instant shown, turned into the port's axes. Any other
 * state of either craft is not known, with the one reason that applies.
 */
function registerLiveDock(): void {
  registerReckoner("vessel.dock", CORE_RECKONER_OWNER, {
    deps: [{ reading: "vessel.control" }],
    reckon(point, [control], frame) {
      const payload = point.payload;
      if (payload == null)
        return { declined: { reason: "input-absent", input: "@vessel.dock" } };
      const answer = runFor(frame.reckonUt);
      if ("declined" in answer) return answer;
      const { run } = answer;
      const own =
        control.state === "observed" || control.state === "held"
          ? control.value
          : undefined;
      if (own == null || own.sas == null || own.sasMode == null)
        return {
          declined: {
            reason: "input-absent",
            input: "@vessel.control",
            note: "the craft's SAS state is not known, so how it holds its attitude is not",
          },
        };
      if (
        own.translationX == null ||
        own.translationY == null ||
        own.translationZ == null
      )
        return {
          declined: {
            reason: "input-absent",
            input: "@vessel.control",
            note: "the craft's translation input is not known",
          },
        };
      if (
        !own.translationX.isZero() ||
        !own.translationY.isZero() ||
        !own.translationZ.isZero()
      )
        return {
          declined: {
            reason: "model-inapplicable",
            input: "@vessel.control",
            note: "the craft is being translated with RCS, which the model does not follow",
          },
        };
      if (!own.sas || own.sasMode !== SasMode.StabilityAssist)
        return {
          declined: {
            reason: "model-inapplicable",
            input: "@vessel.control",
            note: "the craft is not holding its attitude with SAS in stability assist, so the way its port faces over time is not modelled",
          },
        };
      if (payload.targetLoaded == null)
        return {
          declined: {
            reason: "input-absent",
            input: "targetLoaded",
            note: "the game did not say whether the target is loaded",
          },
        };
      if (!payload.targetLoaded)
        return {
          declined: {
            reason: "model-inapplicable",
            input: "targetLoaded",
            note: "the target is not loaded, so its attitude is not simulated",
          },
        };
      if (
        payload.targetSasOn == null ||
        payload.targetSasMode == null ||
        payload.targetTranslating == null
      )
        return {
          declined: {
            reason: "input-absent",
            input: "targetSasOn",
            note: "the game did not report how the target holds its attitude",
          },
        };
      if (payload.targetTranslating)
        return {
          declined: {
            reason: "model-inapplicable",
            input: "targetTranslating",
            note: "the target is being translated with RCS, which the model does not follow",
          },
        };
      if (
        !payload.targetSasOn ||
        payload.targetSasMode !== SasMode.StabilityAssist
      )
        return {
          declined: {
            reason: "model-inapplicable",
            input: "targetSasMode",
            note: "the target is not holding its attitude with SAS in stability assist, so the way its port faces over time is not modelled",
          },
        };
      const right = triple(payload.ownPortRight);
      const up = triple(payload.ownPortUp);
      const forward = triple(payload.ownPortForward);
      if (!right || !up || !forward)
        return {
          declined: {
            reason: "input-absent",
            input: "ownPortForward",
            note: "the game did not give the way the own port faces",
          },
        };
      const read = run.targetAt?.(point.validAt);
      const here = run.targetAt?.(frame.reckonUt);
      if (!read || !here)
        return {
          declined: {
            reason: "input-absent",
            input: LIVE_RUN_INPUT,
            note: "the live run does not place the target at both the reading and this instant",
          },
        };
      if (
        !read.relativePosition ||
        !read.relativeVelocity ||
        !here.relativePosition ||
        !here.relativeVelocity
      )
        return {
          declined: {
            reason: "model-inapplicable",
            input: LIVE_RUN_INPUT,
            note:
              run.targetEndReason ??
              "the live run does not state the target in the scene axes",
          },
        };
      if (!read.sceneStill || !here.sceneStill)
        return {
          declined: {
            reason: "model-inapplicable",
            input: LIVE_RUN_INPUT,
            note: "the scene axes turn with the body at this height, so a port holding its direction does not hold it in them",
          },
        };
      const p0 = triple(payload.relativePosition);
      const v0 = triple(payload.relativeVelocity);
      if (!p0 || !v0)
        return {
          declined: { reason: "input-absent", input: "relativePosition" },
        };
      const turned = (d: Triple): Triple => [
        along(right, d),
        along(up, d),
        along(forward, d),
      ];
      const readPosition = read.relativePosition;
      const readVelocity = read.relativeVelocity;
      const moved = (ut: number) => {
        const at = run.targetAt?.(ut);
        if (!at?.relativePosition || !at.relativeVelocity) return undefined;
        const dp = turned([
          at.relativePosition[0] - readPosition[0],
          at.relativePosition[1] - readPosition[1],
          at.relativePosition[2] - readPosition[2],
        ]);
        const dv = turned([
          at.relativeVelocity[0] - readVelocity[0],
          at.relativeVelocity[1] - readVelocity[1],
          at.relativeVelocity[2] - readVelocity[2],
        ]);
        return {
          position: [p0[0] + dp[0], p0[1] + dp[1], p0[2] + dp[2]] as const,
          velocity: [v0[0] + dv[0], v0[1] + dv[1], v0[2] + dv[2]] as const,
        };
      };
      return {
        modelled: fields("relativePosition", "relativeVelocity", "distance"),
        reckon: (ut) => {
          const at = moved(ut);
          if (!at) return payload;
          return {
            ...payload,
            relativePosition: vector(at.position),
            relativeVelocity: velocity(at.velocity),
            distance: value(
              "m",
              Math.hypot(at.position[0], at.position[1], at.position[2]),
            ),
          };
        },
      };
    },
  });
}

/**
 * `science.lab`'s stored science, read off the live run for each lab the run
 * drains. A lab the run holds no store for is exact as observed, and where no
 * lab is drained there is nothing to model.
 */
function registerLiveLab(): void {
  registerReckoner("science.lab", CORE_RECKONER_OWNER, {
    deps: [],
    reckon(point, _deps, frame) {
      const labs = point.payload;
      if (labs == null || labs.length === 0)
        return {
          declined: {
            reason: "model-inapplicable",
            note: "there is no lab to carry forward",
          },
        };
      const answer = runFor(frame.reckonUt);
      if ("declined" in answer) return answer;
      const { run } = answer;
      const modelled = new Set<number>();
      labs.forEach((lab, index) => {
        if (
          lab.partId != null &&
          run.storeAt?.(frame.reckonUt, labScienceStore(lab.partId)) !==
            undefined
        )
          modelled.add(index);
      });
      if (modelled.size === 0) {
        /* A lab that gives no converter reading is one nothing can be said of, which is not the same as one the run chose not to drain. */
        const unread = labs.some(
          (lab) => lab.scienceRatePerMit == null || lab.scienceYield == null,
        );
        return {
          declined: {
            reason: "model-inapplicable",
            input: LIVE_RUN_INPUT,
            note: unread
              ? "a lab here gives no stock converter to read, so what it makes is not modelled"
              : "the live run drains no lab, so every stored figure is exact as observed",
          },
        };
      }
      return {
        modelled: fields(...[...modelled].map((i) => `${i}.storedScience`)),
        reckon: (ut) =>
          labs.map((lab, index) => {
            const at =
              modelled.has(index) && lab.partId != null
                ? run.storeAt?.(ut, labScienceStore(lab.partId))
                : undefined;
            return at === undefined
              ? lab
              : { ...lab, storedScience: value("science", at) };
          }),
      };
    },
  });
}

/**
 * `vessel.orbit.truth`'s position and velocity, the craft's place about its
 * body on the game's non-rotating axes as the live run holds it at the instant
 * shown. Vectors in a frame turning with the body are not what the run holds.
 */
function registerLiveTruth(): void {
  registerReckoner("vessel.orbit.truth", CORE_RECKONER_OWNER, {
    deps: [],
    reckon(point, _deps, frame) {
      const payload = point.payload;
      if (payload == null)
        return {
          declined: { reason: "input-absent", input: "@vessel.orbit.truth" },
        };
      if (payload.frameRotating === true)
        return {
          declined: {
            reason: "model-inapplicable",
            input: "frameRotating",
            note: "these vectors are in a frame turning with the body, not the fixed axes the live run holds",
          },
        };
      const answer = runFor(frame.reckonUt);
      if ("declined" in answer) return answer;
      const { run } = answer;
      const here = run.stateAt(frame.reckonUt);
      if (!here?.position || !here.velocity)
        return {
          declined: {
            reason: "input-absent",
            input: LIVE_RUN_INPUT,
            note: "the live run states no place for the craft about its body at this instant",
          },
        };
      return {
        modelled: fields("position", "velocity"),
        reckon: (ut) => {
          const at = run.stateAt(ut);
          if (!at?.position || !at.velocity) return payload;
          return {
            ...payload,
            position: vector(at.position),
            velocity: velocity(at.velocity),
          };
        },
      };
    },
  });
}

/**
 * Registers the live run as the model of `vessel.flight` and `vessel.orbit`,
 * which are the Topics whose modelled values come from it.
 */
export function registerLiveRunReckoners(): void {
  registerLiveFlight();
  registerLiveOrbit();
  registerLiveTarget();
  registerLiveDock();
  registerLiveLab();
  registerLiveDelay();
  registerLiveTruth();
}
