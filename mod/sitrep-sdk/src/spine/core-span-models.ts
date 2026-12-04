import { magnitudeOr } from "../magnitude";
import {
  currentAtReckonTime,
  type ModelledField,
  type ReckonerFrame,
  type ReckoningDecline,
} from "../reading";
import type { TimelinePoint } from "../timeline";
import { value } from "../unit-system/value";
import type { Vec3Of } from "../value";
import {
  advanceByVelocity,
  buildElements,
  keplerAdmissibility,
  loadedCoastEvidence,
  magnitude,
} from "./kepler-reckoning";
import { registerSpanModel } from "./span-models";
import { spanPlace } from "./span-paths";
import { components, finite } from "./vector-parts";

/**
 * How far a relative position carried by its last observed velocity is
 * trusted, in seconds.
 *
 * Relative motion between an orbiting pair is curved, so the error of a
 * straight line grows as the square of the elapsed time: in the lowest orbit
 * above Kerbin's air it is under 2% of the separation at thirty seconds and the
 * whole separation by four minutes. A burn by either craft is not bounded at
 * all.
 */
const LINEAR_HORIZON_SECONDS = 30;

/** Seconds from the sample to the instant asked for, or the reason a straight line does not reach it. */
function elapsedOrDecline(
  point: TimelinePoint<unknown>,
  frame: ReckonerFrame,
): number | ReckoningDecline {
  if (currentAtReckonTime(frame)) {
    return {
      reason: "model-inapplicable",
      note: "the observation is current, so there is no gap to carry it across",
    };
  }
  const dt = frame.reckonUt - point.validAt;
  if (!Number.isFinite(dt)) {
    return {
      reason: "model-inapplicable",
      note: "the view time is not a number",
    };
  }
  if (dt > LINEAR_HORIZON_SECONDS) {
    return {
      reason: "beyond-horizon",
      input: "relativeVelocity",
      note: `cannot model more than ${LINEAR_HORIZON_SECONDS} seconds past the last observation`,
    };
  }
  return dt;
}

function metres(v: readonly [number, number, number]): Vec3Of<"m"> {
  return { x: value("m", v[0]), y: value("m", v[1]), z: value("m", v[2]) };
}

function movedFields(
  basis: ModelledField["basis"],
  ...paths: string[]
): readonly ModelledField[] {
  return [{ path: "", basis }, ...paths.map((path) => ({ path, basis }))];
}

/** `vessel.target`'s relative position, carried in a straight line at the sample's own relative velocity. */
export const linearTargetModel = registerSpanModel("vessel.target", {
  deps: [],
  reckon(point, _resolved, frame) {
    const payload = point.payload;
    if (payload?.relativeVelocity == null) {
      return {
        declined: { reason: "input-absent", input: "relativeVelocity" },
      };
    }
    if (payload.relativePosition == null) {
      return {
        declined: {
          reason: "model-inapplicable",
          note: "no relative position was observed, so there is nothing to advance",
        },
      };
    }
    const dt = elapsedOrDecline(point, frame);
    if (typeof dt !== "number") return { declined: dt };
    const p = components(payload.relativePosition);
    const v = components(payload.relativeVelocity);
    if (!finite(p) || !finite(v)) {
      return {
        declined: { reason: "input-absent", input: "relativeVelocity" },
      };
    }
    return {
      modelled: movedFields("linear-dead-reckoning", "relativePosition"),
      reckon: (at) => ({
        relativePosition: metres(advanceByVelocity(p, v, at - point.validAt)),
      }),
    };
  },
});

/** `vessel.dock`'s relative position and distance, carried in a straight line at the sample's own relative velocity. */
export const linearDockModel = registerSpanModel("vessel.dock", {
  deps: [],
  reckon(point, _resolved, frame) {
    const payload = point.payload;
    if (payload == null) {
      return {
        declined: { reason: "input-absent", input: "relativePosition" },
      };
    }
    const dt = elapsedOrDecline(point, frame);
    if (typeof dt !== "number") return { declined: dt };
    const p = components(payload.relativePosition);
    const v = components(payload.relativeVelocity);
    if (!finite(p) || !finite(v)) {
      return {
        declined: { reason: "input-absent", input: "relativeVelocity" },
      };
    }
    return {
      modelled: movedFields(
        "linear-dead-reckoning",
        "relativePosition",
        "distance",
      ),
      reckon: (at) => {
        const advanced = advanceByVelocity(p, v, at - point.validAt);
        return {
          relativePosition: metres(advanced),
          distance: value("m", magnitude(advanced)),
        };
      },
    };
  },
});

/** The radius of the body with this index in metres, which is sea level measured from its centre, or `NaN` where the bodies name no such body or it has no radius. */
export function seaLevelRadius(
  bodies:
    | {
        readonly bodies: readonly {
          readonly index: number;
          readonly radius?: Parameters<typeof magnitudeOr>[0];
        }[];
      }
    | null
    | undefined,
  bodyIndex: number,
): number {
  return magnitudeOr(
    bodies?.bodies.find((b) => b.index === bodyIndex)?.radius,
    Number.NaN,
  );
}

/**
 * `vessel.flight`'s altitude and orbital speed between two recorded samples, for
 * a craft coasting above the air, from where the elected propagation provider
 * places it on its orbit. Declines wherever the orbit is not the whole
 * account of the motion: under thrust, in atmosphere, or past the end of the
 * patch.
 */
export const conicFlightModel = registerSpanModel("vessel.flight", {
  deps: [
    "vessel.orbit",
    "trackingStation.bodies",
    { reading: "vessel.propulsion" },
    { reading: "system.uplink.pending" },
  ],
  reckon(_point, [orbitPoint, bodiesPoint, thrust, pending], { reckonUt }) {
    const bodies = bodiesPoint?.payload ?? undefined;
    if (orbitPoint?.payload == null) {
      return { declined: { reason: "input-absent", input: "@vessel.orbit" } };
    }
    const orbit = orbitPoint.payload;
    const admissible = keplerAdmissibility(
      orbitPoint,
      bodies,
      reckonUt,
      loadedCoastEvidence(thrust, pending),
    );
    if ("declined" in admissible) return admissible;
    const seaLevel = seaLevelRadius(bodies, orbit.referenceBodyIndex);
    if (!Number.isFinite(seaLevel)) {
      return {
        declined: {
          reason: "input-absent",
          input: "@trackingStation.bodies",
          note: "the reference body publishes no radius, so there is no sea level to measure from",
        },
      };
    }
    const elements = buildElements(orbit);
    const body = orbit.referenceBodyIndex;
    if (body == null) {
      return {
        declined: {
          reason: "input-absent",
          input: "@vessel.orbit#referenceBodyIndex",
          note: "the body the orbit is about is not named",
        },
      };
    }
    const here = spanPlace(elements, body, reckonUt);
    if ("declined" in here) return here;
    return {
      modelled: movedFields(
        "kepler-propagation",
        "altitudeAsl",
        "orbitalSpeed",
      ),
      reckon: (at) => {
        const state = spanPlace(elements, body, at);
        const known = !("declined" in state);
        return {
          altitudeAsl: value(
            "m",
            known ? magnitude(state.position) - seaLevel : Number.NaN,
          ),
          orbitalSpeed: value(
            "m/s",
            known ? magnitude(state.velocity) : Number.NaN,
          ),
        };
      },
    };
  },
});
