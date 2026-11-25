import { afterEach, describe, expect, it } from "vitest";
import { solve } from "./kepler";
import { buildElements, type WireOrbitElements } from "./kepler-reckoning";
import { type CoastAsk, type PathSource, setPathSource } from "./path-source";
import { ProviderOrbitSolver } from "./provider-orbit-solver";

const MU = 3.5316e12;
const orbit: WireOrbitElements & { referenceBodyIndex: number } = {
  sma: { magnitude: 2_000_000 },
  ecc: { magnitude: 0.3 },
  inc: { magnitude: 20 },
  lan: { magnitude: 40 },
  argPe: { magnitude: 60 },
  meanAnomalyAtEpoch: { magnitude: 0.7 },
  epoch: { magnitude: 100 },
  mu: { magnitude: MU },
  referenceBodyIndex: 1,
};
const at = (seconds: number) => ({ magnitude: seconds, unit: "ut" }) as never;

function provider() {
  const asks: CoastAsk[] = [];
  const source: PathSource = {
    paths: async (batch) => {
      asks.push(...batch);
      return batch.map((ask) => {
        const state = solve(buildElements(orbit), ask.toUt);
        return {
          kind: "analytic" as const,
          centreBodyIndex: ask.bodyIndex,
          states: [
            { ut: ask.ut, pos: ask.pos, vel: ask.vel },
            { ut: ask.toUt, pos: state.position, vel: state.velocity },
          ],
        };
      });
    },
    bodies: async () => {
      throw new Error("not asked");
    },
  };
  return { source, asks };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

afterEach(() => setPathSource(undefined));

describe("ProviderOrbitSolver", () => {
  it("gives nothing while the provider is asked, asks once, then gives the answer for that orbit and instant", async () => {
    const { source, asks } = provider();
    setPathSource(source);
    let answers = 0;
    const solver = new ProviderOrbitSolver(() => answers++);
    expect(solver.solve(orbit, at(1_900), 600_000)).toBeUndefined();
    expect(solver.solve(orbit, at(1_900), 600_000)).toBeUndefined();
    await settle();
    expect(asks).toHaveLength(1);
    expect(answers).toBe(1);
    expect(solver.solve(orbit, at(1_900), 600_000)?.period).toBeGreaterThan(0);
  });

  it("never gives an answer for another instant, and asks again", async () => {
    const { source, asks } = provider();
    setPathSource(source);
    const solver = new ProviderOrbitSolver(() => {});
    solver.solve(orbit, at(1_900), 600_000);
    await settle();
    expect(solver.solve(orbit, at(2_400), 600_000)).toBeUndefined();
    await settle();
    expect(asks).toHaveLength(2);
    expect(solver.solve(orbit, at(2_400), 600_000)).toBeDefined();
    // Back at the first instant the held answer is the second's, so it is asked for afresh.
    expect(solver.solve(orbit, at(1_900), 600_000)).toBeUndefined();
  });

  it("gives nothing where the provider refuses, and where there is no orbit or instant", async () => {
    const solver = new ProviderOrbitSolver(() => {});
    expect(solver.solve(undefined, at(1_900), 600_000)).toBeUndefined();
    expect(solver.solve(orbit, undefined, 600_000)).toBeUndefined();
    solver.solve(orbit, at(1_900), 600_000);
    await settle();
    expect(solver.solve(orbit, at(1_900), 600_000)).toBeUndefined();
  });
});
