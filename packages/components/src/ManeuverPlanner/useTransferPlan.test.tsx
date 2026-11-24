import type { PathSource } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import type { CelestialBody, OrbitElements } from "@ksp-gonogo/sitrep-client";
import { act, renderHook } from "@ksp-gonogo/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TransferContext } from "./transferPlan";
import { useTransferPlan } from "./useTransferPlan";

const NOW = 1_000_000;
const KERBIN_MU = 3.5316e12;

const circle = (
  sma: number,
  meanAnomalyAtEpoch: number,
): Pick<
  CelestialBody,
  | "semiMajorAxis"
  | "eccentricity"
  | "inclination"
  | "lan"
  | "argumentOfPeriapsis"
  | "meanAnomalyAtEpoch"
  | "epoch"
> => ({
  semiMajorAxis: sma,
  eccentricity: 0,
  inclination: 0,
  lan: 0,
  argumentOfPeriapsis: 0,
  meanAnomalyAtEpoch,
  epoch: 0,
});

const KERBIN = {
  index: 1,
  name: "Kerbin",
  referenceBody: "Kerbol",
  radius: 600_000,
  gravParameter: KERBIN_MU,
  soi: 84_159_286,
  ...circle(13_599_840_256, 3.14),
} as CelestialBody;

const MUN = {
  index: 2,
  name: "Mun",
  referenceBody: "Kerbin",
  radius: 200_000,
  gravParameter: 6.5138398e10,
  soi: 2_429_559,
  ...circle(12_000_000, 1.7),
} as CelestialBody;

const MINMUS = {
  index: 3,
  name: "Minmus",
  referenceBody: "Kerbin",
  radius: 60_000,
  gravParameter: 1.7658e9,
  soi: 2_247_428,
  ...circle(47_000_000, 0.9),
} as CelestialBody;

const BODIES = [KERBIN, MUN, MINMUS];

const PARKED: OrbitElements = {
  sma: 700_000,
  ecc: 0,
  inc: 0,
  lan: 0,
  argPe: 0,
  meanAnomalyAtEpoch: 0.4,
  epoch: NOW,
  mu: KERBIN_MU,
};

/** The two-body source, answering where the bodies are only after `ms`. */
function slowSource(ms: number): PathSource & { searches: number } {
  const source = {
    ...keplerSource,
    searches: 0,
    bodies: async (...args: Parameters<PathSource["bodies"]>) => {
      source.searches++;
      await new Promise((resolve) => setTimeout(resolve, ms));
      return keplerSource.bodies(...args);
    },
  };
  return source;
}

interface Flight {
  craft: OrbitElements;
  target: CelestialBody;
  periapsisAltitude: number;
}

/** A planner whose view clock passes a whole second at a time, handing the search a new context each time as the panel does. */
function fly(source: PathSource) {
  let seconds = 0;
  const flight: Flight = {
    craft: PARKED,
    target: MUN,
    periapsisAltitude: 100_000,
  };
  const context = (): TransferContext => ({
    craft: { ...flight.craft },
    craftBody: KERBIN,
    target: flight.target,
    bodies: BODIES,
    periapsisAltitude: flight.periapsisAltitude,
    nowUt: NOW + seconds,
  });
  const hook = renderHook((ctx) => useTransferPlan(ctx, source), {
    initialProps: context(),
  });
  const kinds: string[] = [];
  const pass = async (n: number) => {
    for (let i = 0; i < n; i++) {
      await act(() => vi.advanceTimersByTimeAsync(1000));
      seconds++;
      hook.rerender(context());
      kinds.push(hook.result.current.kind);
    }
  };
  const plan = () => {
    const held = hook.result.current;
    if (held.kind !== "plan") throw new Error(`no plan, but ${held.kind}`);
    return held.plan;
  };
  const change = (over: Partial<Flight>) => {
    Object.assign(flight, over);
    hook.rerender(context());
  };
  return { hook, pass, plan, change, kinds, now: () => NOW + seconds };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a transfer search against a slow provider", () => {
  it.each([
    900, 5000,
  ])("settles and stays settled when the answer takes %i ms", async (ms) => {
    const source = slowSource(ms);
    const { pass, plan, kinds } = fly(source);
    await pass(60);
    const first = kinds.indexOf("plan");
    expect(first).toBeGreaterThanOrEqual(0);
    expect(first).toBeLessThanOrEqual(Math.ceil(ms / 1000) + 2);
    expect(kinds.slice(first).every((k) => k === "plan")).toBe(true);
    expect(plan().transfer?.target).toBe("Mun");
    expect(source.searches).toBe(1);
  });

  it("shows an answer that arrives minutes late, with its burn still ahead", async () => {
    const { pass, plan, now } = fly(slowSource(150_000));
    await pass(400);
    expect(plan().ut.magnitude).toBeGreaterThan(now());
  });

  it("asks again once the planned burn is about to pass", async () => {
    const source = slowSource(900);
    const { pass, plan, now } = fly(source);
    await pass(10);
    const burn = plan().ut.magnitude;
    await pass(Math.ceil(burn - now()) + 10);
    expect(source.searches).toBe(2);
    expect(plan().ut.magnitude).toBeGreaterThan(now());
  });

  it("keeps the answer, and asks no more, through numeric noise in the orbit", async () => {
    const source = slowSource(900);
    const { pass, change, kinds } = fly(source);
    await pass(5);
    for (let i = 0; i < 30; i++) {
      change({
        craft: {
          ...PARKED,
          sma: PARKED.sma + (i % 2),
          ecc: 0.000001 * (i % 3),
          argPe: i,
        },
      });
      await pass(1);
    }
    expect(kinds.slice(4).every((k) => k === "plan")).toBe(true);
    expect(source.searches).toBe(1);
  });

  it("keeps showing the plan after a small burn until the search of the new orbit answers", async () => {
    const source = slowSource(5000);
    const { pass, plan, change, kinds } = fly(source);
    await pass(10);
    const before = plan();
    // About 1 m/s prograde.
    change({ craft: { ...PARKED, sma: PARKED.sma + 600 } });
    expect(plan()).toBe(before);
    await pass(3);
    expect(plan()).toBe(before);
    await pass(12);
    expect(plan()).not.toBe(before);
    expect(kinds.slice(8).every((k) => k === "plan")).toBe(true);
    expect(source.searches).toBe(2);
  });

  it("searches a drifting orbit one at a time, resting as long as the last search took", async () => {
    const source = slowSource(20_000);
    const { pass, change, kinds } = fly(source);
    await pass(25);
    for (let i = 1; i <= 200; i++) {
      change({ craft: { ...PARKED, sma: PARKED.sma + i * 5 } });
      await pass(1);
    }
    expect(kinds.slice(22).every((k) => k === "plan")).toBe(true);
    expect(source.searches).toBeGreaterThanOrEqual(4);
    expect(source.searches).toBeLessThanOrEqual(7);
  });

  it("keeps the plan it shows when the search behind it is refused", async () => {
    let refuse = false;
    const { pass, plan, change } = fly({
      ...keplerSource,
      bodies: async (...args) =>
        refuse
          ? { kind: "refused", refusal: "The game did not answer." }
          : keplerSource.bodies(...args),
    });
    await pass(3);
    const before = plan();
    refuse = true;
    change({ craft: { ...PARKED, sma: PARKED.sma + 600 } });
    await pass(20);
    expect(plan()).toBe(before);
  });

  it.each([
    ["the orbit", { craft: { ...PARKED, sma: 750_000 } }, "Mun"],
    ["the plane", { craft: { ...PARKED, inc: 0.05 } }, "Mun"],
    ["the target", { target: MINMUS }, "Minmus"],
    ["the periapsis", { periapsisAltitude: 300_000 }, "Mun"],
  ] as const)("drops the search in flight and settles on the new one when %s changes", async (_what, over, target) => {
    const source = slowSource(5000);
    const { pass, plan, change, hook } = fly(source);
    await pass(3);
    change(over);
    expect(hook.result.current.kind).toBe("waiting");
    // The first search answers inside this stretch and the second does not.
    await pass(4);
    expect(hook.result.current.kind).toBe("waiting");
    await pass(5);
    expect(plan().transfer?.target).toBe(target);
    expect(source.searches).toBe(2);
  });

  it("never shows a settled answer for an orbit the craft has left", async () => {
    const { pass, change, hook } = fly(slowSource(900));
    await pass(5);
    expect(hook.result.current.kind).toBe("plan");
    change({ craft: { ...PARKED, sma: 750_000 } });
    expect(hook.result.current.kind).toBe("waiting");
  });

  it("asks again for a refusal that more time might lift", async () => {
    let refuse = true;
    const { pass, hook } = fly({
      ...keplerSource,
      bodies: async (...args) =>
        refuse
          ? { kind: "refused", refusal: "The game did not answer." }
          : keplerSource.bodies(...args),
    });
    await pass(3);
    expect(hook.result.current.kind).toBe("refused");
    refuse = false;
    await pass(10);
    expect(hook.result.current.kind).toBe("plan");
  });
});
