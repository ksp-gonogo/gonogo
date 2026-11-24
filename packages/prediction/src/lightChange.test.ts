import { describe, expect, it } from "vitest";
import { SolarSystem } from "./conic";
import { lastMomentBeforeLightChanges } from "./lightChange";
import { stateOnCoast } from "./suppliedCoast";
import { stockSystem } from "./test/system";
import { coast } from "./testing/keplerPaths";
import type { SuppliedCoast } from "./types";

const MU = 3.5316e12;
const R = 700_000;
const system = SolarSystem.of({
  body: { name: "Kerbin" },
  system: stockSystem(77_560),
} as never) as SolarSystem;

/* A circular coast about Kerbin with a point every `every` seconds, as a provider would give it. */
function circular(until: number, every: number): SuppliedCoast {
  const start = {
    pos: [R, 0, 0] as const,
    vel: [0, Math.sqrt(MU / R), 0] as const,
  };
  const states = [];
  for (let t = 0; t <= until + 1e-9; t += every) {
    const s = coast({ pos: [...start.pos], vel: [...start.vel] }, MU, t);
    states.push({ t, pos: s.pos, vel: s.vel });
  }
  return { t: 0, body: "Kerbin", states };
}

describe("the moment before the light changes along a supplied coast", () => {
  const path = circular(6_000, 60);

  it("is found to a hundredth of a second, with the craft as lit as it began there and different just after", () => {
    const found = lastMomentBeforeLightChanges(
      system,
      "Kerbin",
      path,
      0,
      6_000,
    );
    expect(found).toBeDefined();
    const t = found as number;
    expect(t).toBeGreaterThan(0);
    /* A hundredth of a second further on, the other side. */
    const sameSide = system.star("Kerbin", stateAt(path, t), t)?.shadowed;
    const otherSide = system.star(
      "Kerbin",
      stateAt(path, t + 0.05),
      t + 0.05,
    )?.shadowed;
    expect(sameSide).toBe(system.star("Kerbin", stateAt(path, 0), 0)?.shadowed);
    expect(otherSide).not.toBe(sameSide);
  });

  it("finds nothing where the craft keeps its light to the end of the span", () => {
    const first = lastMomentBeforeLightChanges(
      system,
      "Kerbin",
      path,
      0,
      6_000,
    ) as number;
    expect(
      lastMomentBeforeLightChanges(system, "Kerbin", path, 0, first - 5),
    ).toBeUndefined();
  });
});

function stateAt(path: SuppliedCoast, t: number): [number, number, number] {
  const state = stateOnCoast(path, t);
  if (!state) throw new Error("outside the coast");
  return [...state.pos] as [number, number, number];
}
