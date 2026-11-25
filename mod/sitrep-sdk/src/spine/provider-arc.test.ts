import { describe, expect, it } from "vitest";
import { PathSpacing } from "../__generated__/contract";
import {
  type OrbitElements,
  PropagationHorizonKindLike,
  TrajectoryKindLike,
} from "./kepler";
import {
  answeredArc,
  arcAsk,
  arcFromAnswer,
  arcHeldTo,
  arcKey,
} from "./provider-arc";

const MU = 3.5316e12;
const ELEMENTS: OrbitElements = {
  sma: 900_000,
  ecc: 0.3,
  inc: 0.2,
  lan: 0.4,
  argPe: 0.6,
  meanAnomalyAtEpoch: 1.1,
  epoch: 100,
  mu: MU,
};
const PERIOD = 2 * Math.PI * Math.sqrt(900_000 ** 3 / MU);
const UNBOUNDED = {
  kind: PropagationHorizonKindLike.Unbounded,
  trajectoryKind: TrajectoryKindLike.Analytic,
};

describe("arcAsk", () => {
  it("seeds at the elements' own epoch and asks for points from the view instant, even along the orbit", () => {
    const asked = arcAsk(ELEMENTS, UNBOUNDED, 500, 128, 1);
    if (asked === null) throw new Error("no ask");
    expect(asked.ask.ut).toBe(100);
    expect(asked.ask.fromUt).toBe(500);
    expect(asked.ask.toUt).toBeCloseTo(500 + PERIOD * 1.25, 6);
    expect(asked.ask.spacing).toBe(PathSpacing.EvenAnomaly);
    expect(asked.ask.analytic).toBe(true);
    expect(asked.ask.bodyIndex).toBe(1);
  });

  it("asks nothing past the horizon the provider named", () => {
    const horizon = {
      kind: PropagationHorizonKindLike.Until,
      trajectoryKind: TrajectoryKindLike.Integrated,
      untilUt: 900,
    };
    expect(arcAsk(ELEMENTS, horizon, 500, 128, 1)?.ask.toUt).toBe(900);
  });

  it("has no ask without a body to ask about", () => {
    expect(arcAsk(ELEMENTS, UNBOUNDED, 500, 128, undefined)).toBeNull();
  });

  it("keys the same curve the same when its epoch moves along it", () => {
    const n = Math.sqrt(MU / 900_000 ** 3);
    const later = {
      ...ELEMENTS,
      epoch: 400,
      meanAnomalyAtEpoch: ELEMENTS.meanAnomalyAtEpoch + n * 300,
    };
    expect(arcKey(later, 1)).toBe(arcKey(ELEMENTS, 1));
  });
});

describe("arcFromAnswer", () => {
  const states = Array.from({ length: 11 }, (_, i) => ({
    ut: 400 + i * 100,
    pos: [i, 0, 0] as const,
    vel: [0, 1, 0] as const,
  }));
  const held = answeredArc("k", {
    kind: "analytic",
    centreBodyIndex: 1,
    states,
  });

  it("cuts from the last answered point at or before the view to the first at or past the end", () => {
    if (held.kind !== "path") throw new Error("not a path");
    const arc = arcFromAnswer(held, 550, { toUt: 1050, farEnd: "revolution" });
    expect(arc?.points.map((p) => p.ut)).toEqual([
      500, 600, 700, 800, 900, 1000, 1100,
    ]);
  });

  it("has nothing when the answer starts after the view instant", () => {
    if (held.kind !== "path") throw new Error("not a path");
    expect(
      arcFromAnswer(held, 350, { toUt: 900, farEnd: "revolution" }),
    ).toBeNull();
  });

  it("draws what a held answer still has from the view instant, to its own last point and no further", () => {
    if (held.kind !== "path") throw new Error("not a path");
    const span = { toUt: 2000, farEnd: "revolution" } as const;
    expect(arcFromAnswer(held, 550, span)).toBeNull();
    const arc = arcHeldTo(held, 550, span);
    expect(arc?.points.map((p) => p.ut)).toEqual([
      500, 600, 700, 800, 900, 1000, 1100, 1200, 1300, 1400,
    ]);
    expect(arc?.toUt).toBe(1400);
    expect(arc?.farEnd).toBe("horizon");
    expect(arcHeldTo(held, 350, span)).toBeNull();
    expect(arcHeldTo(held, 1400, span)).toBeNull();
  });

  it("carries the provider's own words on a refusal", () => {
    const refused = answeredArc("k", {
      kind: "refused",
      refusal: "Not this far.",
      stillWorking: true,
    });
    if (refused.kind !== "declined") throw new Error("not declined");
    expect(refused.declined.note).toBe("Not this far.");
    expect(refused.declined.resolvesByWaiting).toBe(true);
  });

  it("holds a refusal that says where the provider holds from as a refusal waiting will not resolve", () => {
    const refused = answeredArc("k", {
      kind: "refused",
      refusal: "Nothing is held that early.",
      stillWorking: false,
      knownFromUt: 500,
    });
    if (refused.kind !== "declined") throw new Error("not declined");
    expect(refused.declined.note).toBe("Nothing is held that early.");
    expect(refused.declined.resolvesByWaiting).toBeUndefined();
  });
});
