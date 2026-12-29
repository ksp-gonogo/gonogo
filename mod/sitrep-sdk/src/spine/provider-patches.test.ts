import { describe, expect, it } from "vitest";
import {
  type OrbitPatch,
  PathSpacing,
  TransitionType,
} from "../__generated__/contract";
import { type WireOf, wrapTypePayload } from "../wrap-units";
import { deriveCelestialFacts } from "./celestial-facts";
import {
  answeredPatches,
  legsStillHeld,
  patchChainAsks,
} from "./provider-patches";

const FACTS = deriveCelestialFacts([
  { index: 0, name: "Kerbin", gravParameter: { magnitude: 3.5316e12 } },
  { index: 1, name: "Mun", gravParameter: { magnitude: 6.5138e10 } },
  { index: 2, name: "Sun", gravParameter: { magnitude: 1.1723e18 } },
] as never);

function patch(overrides: Partial<WireOf<OrbitPatch>> = {}): OrbitPatch {
  return wrapTypePayload<OrbitPatch>("OrbitPatch", {
    startUt: 0,
    endUt: 100,
    patchStartTransition: TransitionType.Initial,
    patchEndTransition: TransitionType.Final,
    peA: 1_000_000,
    apA: 1_000_000,
    inc: 0,
    ecc: 0,
    epoch: 0,
    period: 100,
    argPe: 0,
    sma: 1_000_000,
    lan: 0,
    meanAnomalyAtEpoch: 0,
    referenceBody: "Kerbin",
    semiLatusRectum: 1_000_000,
    semiMinorAxis: 1_000_000,
    closestEncounterBody: null,
    ...overrides,
  });
}

describe("patchChainAsks", () => {
  it("asks for each live patch across its window, seeded at its own epoch, its points even along it", () => {
    const asked = patchChainAsks(
      [patch({ startUt: 20, endUt: 100 })],
      FACTS,
      50,
      64,
    );
    expect(asked.asks).toHaveLength(1);
    const [ask] = asked.asks;
    expect(ask.ut).toBe(0);
    expect(ask.fromUt).toBe(20);
    expect(ask.toUt).toBe(100);
    expect(ask.maxPoints).toBe(65);
    expect(ask.spacing).toBe(PathSpacing.EvenAnomaly);
    expect(ask.bodyIndex).toBe(0);
    // A closed patch with no gravitational parameter is carried by its period.
    expect(ask.mu).toBeCloseTo((4 * Math.PI ** 2 * 1e18) / 100 ** 2, 0);
  });

  it("asks nothing for a patch that has ended, or one about a body the catalogue does not list", () => {
    const asked = patchChainAsks(
      [
        patch({ endUt: 40 }),
        patch({ referenceBody: "Duna", startUt: 40, endUt: 200 }),
      ],
      FACTS,
      50,
      64,
    );
    expect(asked.asks).toHaveLength(0);
  });

  it("keys the same chain the same whatever instant it is asked at", () => {
    const chain = [patch()];
    expect(patchChainAsks(chain, FACTS, 10, 64).key).toBe(
      patchChainAsks(chain, FACTS, 60, 64).key,
    );
  });

  it("files each answer under its own patch, and none under a refused one", () => {
    const asked = patchChainAsks([patch(), patch()], FACTS, 0, 8);
    const states = [
      { ut: 0, pos: [1, 0, 0] as const, vel: [0, 1, 0] as const },
      { ut: 1, pos: [0, 1, 0] as const, vel: [-1, 0, 0] as const },
    ];
    const answered = answeredPatches(asked, [
      { kind: "refused", refusal: "No.", stillWorking: false },
      { kind: "analytic", centreBodyIndex: 0, states },
    ]);
    expect(answered.has(0)).toBe(false);
    expect(answered.get(1)).toBe(states);
  });
});

describe("legsStillHeld", () => {
  it("keeps the legs up to the first about another body, and none past it", () => {
    const through = (...bodies: string[]) =>
      patchChainAsks(
        bodies.map((referenceBody) => patch({ referenceBody })),
        FACTS,
        0,
        8,
      );
    const was = through("Kerbin", "Mun", "Kerbin");
    const states = [
      { ut: 0, pos: [1, 0, 0] as const, vel: [0, 1, 0] as const },
      { ut: 1, pos: [0, 1, 0] as const, vel: [-1, 0, 0] as const },
    ];
    const held = new Map([0, 1, 2].map((n) => [n, states]));
    const kept = (...bodies: string[]) => [
      ...legsStillHeld(was, held, through(...bodies)).keys(),
    ];
    expect(kept("Kerbin", "Mun", "Kerbin")).toEqual([0, 1, 2]);
    expect(kept("Kerbin", "Sun", "Kerbin")).toEqual([0]);
    expect(kept("Kerbin")).toEqual([0]);
    expect(kept("Mun", "Kerbin")).toEqual([]);
  });
});
