import { magnitudeOr } from "../magnitude";
import {
  currentAtReckonTime,
  type ModelledField,
  type ReckonerDefinition,
  type ReckonerFrame,
  type ReckoningDecline,
} from "../reading";
import { magnitude } from "../spine/kepler-reckoning";
import { components, finite } from "../spine/vector-parts";
import type { TimelinePoint } from "../timeline";
import type { TopicPayload } from "../topics";
import type { Value } from "../unit-system";
import { value } from "../unit-system/value";
import type { Vec3Of } from "../value";

/** `position` moved at `velocity` for `dt` seconds, all as plain numbers. */
function advanceByVelocity(
  position: readonly [number, number, number],
  velocity: readonly [number, number, number],
  dt: number,
): [number, number, number] {
  return [
    position[0] + velocity[0] * dt,
    position[1] + velocity[1] * dt,
    position[2] + velocity[2] * dt,
  ];
}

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
export const linearTargetModel: ReckonerDefinition<
  TopicPayload<"vessel.target">,
  { relativePosition: Vec3Of<"m"> }
> = {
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
};

/** `vessel.dock`'s relative position and distance, carried in a straight line at the sample's own relative velocity. */
export const linearDockModel: ReckonerDefinition<
  TopicPayload<"vessel.dock">,
  { relativePosition: Vec3Of<"m">; distance: Value<"m"> }
> = {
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
};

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
