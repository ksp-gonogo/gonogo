import { value } from "@ksp-gonogo/sitrep-sdk";
import { elementsFromState } from "@ksp-gonogo/sitrep-sdk/maths";
import { stockAero } from "../aero/stock";
import { elementsOf, type State, stateOn } from "../conic";
import type { CoastAnswer, CoastAsk, CoastSource } from "../flightPaths";
import { add, scale } from "../math";
import { planPilot } from "../pilot/planPilot";
import { simulate } from "../simulate";
import { inOrbit } from "../test/inOrbit";
import type { PlanStep } from "../types";
import { flyBurn, keplerCoast, keplerPaths } from "./keplerPaths";

const KERBIN_MU = 3_531_600_000_000;
const MUN_MU = 65_138_397_520.78069;

/*
 * The stand-in as it was when it worked out every point of an ask and then
 * kept the window, each point from a conic worked out afresh. The stand-in
 * now works out only the points it returns; this is what it must still equal.
 */
const MUN_ORBIT = elementsOf(
  {
    sma: 12_000_000,
    ecc: 0,
    inc: 0,
    lan: 0,
    argPe: 0,
    meanAnomalyAtEpoch: 1.70000004768372,
    epoch: 0,
  },
  KERBIN_MU,
);

function everyPointCoast(s: State, mu: number, dt: number): State {
  if (dt === 0) return s;
  return stateOn(
    elementsFromState({ position: s.pos, velocity: s.vel }, mu, 0),
    dt,
  );
}

function everyPointAbout(ask: CoastAsk, centre: number): CoastAnswer {
  const sign =
    ask.bodyIndex === 1 && centre === 2
      ? -1
      : ask.bodyIndex === 2 && centre === 1
        ? 1
        : 0;
  const own =
    sign === 0 ? undefined : everyPoint({ ...ask, centreBodyIndex: undefined });
  if (!own || own.kind === "refused")
    return (
      own ?? {
        kind: "refused",
        refusal:
          "The body table has no conic between the craft's body and the one asked about.",
        stillWorking: false,
      }
    );
  return {
    ...own,
    kind: "analytic",
    centreBodyIndex: centre,
    states: own.states.map((s) => {
      const mun = stateOn(MUN_ORBIT, s.ut);
      return {
        ut: s.ut,
        pos: add(s.pos, scale(mun.pos, sign)),
        vel: add(s.vel, scale(mun.vel, sign)),
      };
    }),
  };
}

function everyPoint(ask: CoastAsk): CoastAnswer {
  if (
    ask.centreBodyIndex !== undefined &&
    ask.centreBodyIndex !== ask.bodyIndex
  )
    return everyPointAbout(ask, ask.centreBodyIndex);
  const count = Math.max(2, ask.maxPoints);
  const start: State = { pos: ask.pos, vel: ask.vel };
  const from = ask.burn ? ask.ut : (ask.fromUt ?? ask.ut);
  const first =
    from === ask.ut ? start : everyPointCoast(start, ask.mu, from - ask.ut);
  const states = [{ ut: from, ...first }];
  let last = first;
  for (let i = 1; i < count; i++) {
    const ut = from + ((ask.toUt - from) * i) / (count - 1);
    last = ask.burn
      ? flyBurn(ask, states[i - 1].ut, last, ut)
      : everyPointCoast(start, ask.mu, ut - ask.ut);
    states.push({ ut, ...last });
  }
  return {
    kind: ask.burn ? "integrated" : "analytic",
    centreBodyIndex: ask.bodyIndex,
    states,
  };
}

function everyPointWindowed(ask: CoastAsk): CoastAnswer {
  const whole = everyPoint(ask);
  if (whole.kind === "refused") return whole;
  return {
    ...whole,
    states: whole.states.slice(
      ask.firstPoint ?? 0,
      ask.lastPoint === undefined ? undefined : ask.lastPoint + 1,
    ),
  };
}

const transfer: PlanStep = {
  id: "mun",
  kind: "transfer",
  inputs: { to: "Mun", arrivalPeriapsis: value("m", 15_000) },
};

/* A flight of the transfer test's plan, keeping every ask it puts to the stand-in. */
async function transferAsks(): Promise<CoastAsk[]> {
  const asks: CoastAsk[] = [];
  const recording: CoastSource = {
    paths: (batch) => {
      asks.push(...batch);
      return keplerPaths.paths(batch);
    },
  };
  const input = inOrbit([transfer]);
  await simulate(input, {
    paths: recording,
    aero: stockAero,
    pilot: planPilot(input.body, input.system),
  });
  return asks;
}

const lowOrbit: Pick<CoastAsk, "pos" | "vel"> = {
  pos: [700_000, 0, 0],
  vel: [0, Math.sqrt(KERBIN_MU / 700_000), 0],
};

/* Asks the flight may not put: each window edge, both frames between Kerbin and the Mun, a body with no conic between, and a burn read from its middle. */
const handAsks: CoastAsk[] = [
  {
    bodyIndex: 1,
    mu: KERBIN_MU,
    ut: 100,
    toUt: 4_000,
    maxPoints: 40,
    ...lowOrbit,
  },
  {
    bodyIndex: 1,
    mu: KERBIN_MU,
    ut: 100,
    fromUt: 700,
    toUt: 4_000,
    maxPoints: 40,
    firstPoint: 5,
    lastPoint: 12,
    ...lowOrbit,
  },
  {
    bodyIndex: 1,
    mu: KERBIN_MU,
    ut: 100,
    toUt: 4_000,
    maxPoints: 40,
    firstPoint: 39,
    ...lowOrbit,
  },
  {
    bodyIndex: 1,
    mu: KERBIN_MU,
    ut: 100,
    toUt: 4_000,
    maxPoints: 40,
    firstPoint: 50,
    lastPoint: 60,
    ...lowOrbit,
  },
  {
    bodyIndex: 1,
    mu: KERBIN_MU,
    ut: 100,
    toUt: 4_000,
    maxPoints: 1,
    ...lowOrbit,
  },
  {
    bodyIndex: 1,
    mu: KERBIN_MU,
    ut: 100,
    toUt: 4_000,
    maxPoints: 40,
    centreBodyIndex: 2,
    firstPoint: 3,
    lastPoint: 9,
    ...lowOrbit,
  },
  {
    bodyIndex: 2,
    mu: MUN_MU,
    ut: 100,
    toUt: 2_000,
    maxPoints: 30,
    centreBodyIndex: 1,
    pos: [300_000, 0, 0],
    vel: [0, 500, 0],
  },
  {
    bodyIndex: 1,
    mu: KERBIN_MU,
    ut: 100,
    toUt: 4_000,
    maxPoints: 40,
    centreBodyIndex: 3,
    ...lowOrbit,
  },
  {
    bodyIndex: 1,
    mu: KERBIN_MU,
    ut: 100,
    toUt: 160,
    maxPoints: 13,
    firstPoint: 4,
    lastPoint: 8,
    burn: [
      { ut: 110, force: [0, 20, 0], mass: 5, massFlow: 0.01 },
      { ut: 130, force: [0, 0, 0], mass: 4.8, massFlow: 0 },
    ],
    ...lowOrbit,
  },
];

describe("the stand-in Kepler provider", () => {
  it("returns, point for point, what it returned when it worked out every point of the ask", async () => {
    const flown = await transferAsks();
    /* The flight's asks reach every way the stand-in answers, or the comparison proves less than it claims. */
    expect(flown.some((a) => a.burn)).toBe(true);
    expect(flown.some((a) => a.firstPoint !== undefined)).toBe(true);
    expect(
      flown.some(
        (a) =>
          a.centreBodyIndex !== undefined && a.centreBodyIndex !== a.bodyIndex,
      ),
    ).toBe(true);
    const asks = [...handAsks, ...flown];
    expect(await keplerPaths.paths(asks)).toStrictEqual(
      asks.map(everyPointWindowed),
    );
  });

  it("reads a search's candidate coast at every time as it did when it worked out the conic for each", async () => {
    const muOf = (body: string) => (body === "Mun" ? MUN_MU : KERBIN_MU);
    const reader = keplerCoast(muOf);
    for (const [body, s] of [
      ["Kerbin", lowOrbit],
      ["Mun", { pos: [300_000, 0, 0], vel: [0, 500, 0] }],
    ] as const) {
      const at = await reader(body, s, 250, 90_000);
      for (const t of [250, 250.5, 400, 3_000, 90_000, -100])
        expect(at(t)).toStrictEqual(everyPointCoast(s, muOf(body), t - 250));
    }
  });
});
