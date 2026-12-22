import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import type { PlanStep } from "./plan";
import { burnSteps, reachBurns } from "./reachBurns";
import type { PlanLive } from "./scoring";

const MU = 3.5316e12;
const RADIUS = 600_000;
const AIR = 70_000;
/** Deep inside the body, where a suborbital path has its periapsis. */
const UNDER = -500_000;

const step: PlanStep = {
  id: "orbit",
  kind: "reach-orbit",
  inputs: { body: "Kerbin", periapsis: value("m", 200_000) },
};

/** The craft on the path with these apsis altitudes, climbing to its apoapsis. */
const on = (
  ap: number,
  pe: number,
  over: Partial<PlanLive> = {},
  times = { timeToAp: 60, timeToPe: 700 },
) => ({
  live: {
    body: "Kerbin",
    landed: false,
    apoapsis: value("m", ap),
    periapsis: value("m", pe),
    atmosphereTop: value("m", AIR),
    ...over,
  },
  orbit: {
    sma: RADIUS + (ap + pe) / 2,
    ecc: (ap - pe) / (2 * RADIUS + ap + pe),
    mu: MU,
    ...times,
  },
  radius: RADIUS,
});

/** The speed at altitude `at` on the orbit whose apsides are at altitudes `a` and `b`. */
const speed = (at: number, a: number, b: number): number =>
  Math.sqrt(MU * (2 / (RADIUS + at) - 1 / (RADIUS + (a + b) / 2)));
const circle = (at: number): number => speed(at, at, at);
const halfPeriod = (a: number, b: number): number =>
  Math.PI * Math.sqrt((RADIUS + (a + b) / 2) ** 3 / MU);

const burnsFor = (flight: ReturnType<typeof on>, steps = [step]) =>
  reachBurns(steps, flight.live, flight.orbit, flight.radius)
    .get("orbit")
    ?.map((b) => ({
      moment: b.moment,
      prograde: Math.round(b.prograde.in("m/s").valueOf()),
      after: Math.round(b.after.in("s").valueOf()),
    }));

const burn = (moment: string, prograde: number, after: number) => ({
  moment,
  prograde: Math.round(prograde),
  after: Math.round(after),
});

describe("reachBurns", () => {
  it("circularises a suborbital path whose apoapsis is at the step's altitude", () => {
    expect(burnsFor(on(200_000, UNDER))).toEqual([
      burn("apoapsis", circle(200_000) - speed(200_000, 200_000, UNDER), 0),
    ]);
  });

  it("takes a suborbital path below the altitude up with a transfer from its apoapsis", () => {
    expect(burnsFor(on(80_000, UNDER))).toEqual([
      burn(
        "apoapsis",
        speed(80_000, 80_000, 200_000) - speed(80_000, 80_000, UNDER),
        0,
      ),
      burn(
        "apoapsis",
        circle(200_000) - speed(200_000, 80_000, 200_000),
        halfPeriod(80_000, 200_000),
      ),
    ]);
  });

  it("takes a suborbital path above the altitude down with a transfer from its apoapsis", () => {
    expect(burnsFor(on(300_000, UNDER))).toEqual([
      burn(
        "apoapsis",
        speed(300_000, 300_000, 200_000) - speed(300_000, 300_000, UNDER),
        0,
      ),
      burn(
        "periapsis",
        circle(200_000) - speed(200_000, 300_000, 200_000),
        halfPeriod(300_000, 200_000),
      ),
    ]);
  });

  it("starts at apoapsis where the lowest point is in the air", () => {
    expect(burnsFor(on(80_000, 40_000))?.map((b) => b.moment)).toEqual([
      "apoapsis",
      "apoapsis",
    ]);
  });

  it("takes an orbit below the altitude up with the two burns of a transfer", () => {
    expect(burnsFor(on(100_000, 100_000))).toEqual([
      burn("periapsis", speed(100_000, 100_000, 200_000) - circle(100_000), 0),
      burn(
        "apoapsis",
        circle(200_000) - speed(200_000, 100_000, 200_000),
        halfPeriod(100_000, 200_000),
      ),
    ]);
  });

  it("takes an orbit above the altitude down with the two burns of a transfer", () => {
    expect(burnsFor(on(300_000, 300_000))).toEqual([
      burn("apoapsis", speed(300_000, 300_000, 200_000) - circle(300_000), 0),
      burn(
        "periapsis",
        circle(200_000) - speed(200_000, 300_000, 200_000),
        halfPeriod(300_000, 200_000),
      ),
    ]);
  });

  it("burns once where one burn of the transfer would be of nothing", () => {
    expect(burnsFor(on(200_000, 100_000))).toEqual([
      burn("apoapsis", circle(200_000) - speed(200_000, 200_000, 100_000), 0),
    ]);
  });

  it("starts at periapsis to raise an orbit whose lowest point clears the air", () => {
    expect(burnsFor(on(100_000, 80_000))?.map((b) => b.moment)).toEqual([
      "periapsis",
      "apoapsis",
    ]);
  });

  it.each([
    ["a path that stays in the air", on(60_000, UNDER)],
    ["an orbit the step already asked for", on(202_000, 196_000)],
    ["a craft on the ground", on(200_000, UNDER, { landed: true })],
    ["another body", on(200_000, UNDER, { body: "Mun" })],
    [
      "a path that meets the ground before its apoapsis",
      on(200_000, UNDER, {}, { timeToAp: 1_500, timeToPe: 700 }),
    ],
  ])("gives no burn for %s", (_, flight) => {
    expect(burnsFor(flight)).toBeUndefined();
  });

  it("gives no burn for a step of another kind", () => {
    expect(
      burnsFor(on(80_000, UNDER), [{ ...step, kind: "transfer" }]),
    ).toBeUndefined();
  });

  it("gives no burn for an altitude inside the air", () => {
    expect(
      burnsFor(on(100_000, 100_000), [
        { ...step, inputs: { body: "Kerbin", periapsis: value("m", 50_000) } },
      ]),
    ).toBeUndefined();
  });
});

describe("burnSteps", () => {
  const burns = [
    {
      moment: "apoapsis" as const,
      prograde: value("m/s", 1124.6),
      after: value("s", 0),
    },
    {
      moment: "periapsis" as const,
      prograde: value("m/s", 90.2),
      after: value("s", 1_000),
    },
  ];
  const flown = (moment: string, prograde: number) => ({
    moment,
    prograde: value("m/s", prograde),
    normal: value("m/s", 0),
    radial: value("m/s", 0),
  });

  it("flies each burn as a step of its own, the last keeping the step's id", () => {
    expect(burnSteps(step, burns)).toEqual([
      { id: "orbit~1", kind: "burn", inputs: flown("apoapsis", 1125) },
      { id: "orbit", kind: "burn", inputs: flown("periapsis", 90) },
    ]);
  });

  it("names the nodes the step has in the game, the burns left being the last of them", () => {
    expect(
      burnSteps(
        { ...step, inputs: { ...step.inputs, nodes: "n1 n2 n3" } },
        burns,
      ).map((s) => s.inputs.node),
    ).toEqual(["n2", "n3"]);
  });

  it("makes the same burns of a step once a run's figures are written to it", () => {
    expect(
      burnSteps({ ...step, needsDv: value("m/s", 900), flown: true }, burns),
    ).toEqual(burnSteps(step, burns));
  });
});
