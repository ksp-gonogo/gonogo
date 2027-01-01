import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { chuteSafeSpeeds } from "./chuteSafe";
import { LiveCraft } from "./liveCraft";
import { predict } from "./predict";
import { parachuteHopCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type {
  ChuteSafeSpeed,
  PartParachute,
  PredictionBody,
  PredictionCraft,
  StatedChute,
} from "./types";

type Rule = NonNullable<PartParachute["safeDeploy"]>;

/** The game's figures for a main parachute such as the Mk16. */
const MAIN: Rule = {
  maxTemperature: 650,
  safeShare: 0.95,
  machBase: 1,
  machScalar: 1.75,
  machPower: 1.5,
  automatic: 0,
};
const DROGUE: Rule = { ...MAIN, maxTemperature: 1_600, machBase: 0.25 };

const POD = "2650158732";
const CHUTE = "2992951665";

/** Kerbin with the multipliers a stock save heats it by. */
function kerbin(): PredictionBody {
  const { body } = parachuteHopCraft();
  if (!body.atmosphere) throw new Error("the fixture's body has no air");
  return {
    ...body,
    atmosphere: {
      ...body.atmosphere,
      convectionMultiplier: 1,
      shockTemperatureMultiplier: 1,
      reentryHeatScale: 1,
    },
  };
}

/** The fixture's pod and its parachute, falling at 1900 m/s over the ground from 45 km. */
async function entry(
  parachute: (own: PartParachute) => PartParachute | undefined,
  chute: StatedChute = "armed",
) {
  const hop = parachuteHopCraft();
  const body = kerbin();
  const craft: PredictionCraft = {
    ...hop.craft,
    parts: hop.craft.parts
      .filter((p) => p.id === POD || p.id === CHUTE)
      .map((p) =>
        p.parachute ? { ...p, parachute: parachute(p.parachute) } : p,
      ),
  };
  const r = body.radius + 45_000;
  const ground = ((2 * Math.PI) / body.rotationPeriod) * r;
  const answer = await predict(
    {
      ...hop,
      craft,
      body,
      system: stockSystem(0),
      plan: { steps: [] },
      start: {
        position: [r, 0, 0],
        velocity: [-120, ground + 1_900, 0],
        stage: 0,
        chutes: { [CHUTE]: chute },
        throttle: 0,
        hold: { changes: [] },
      },
    },
    { paths: keplerPaths, aero: stockAero, batches: 0, maxTime: 2_500 },
  );
  const run = answer?.runs[answer.centre];
  if (!run) throw new Error("cancelled");
  return run;
}

/** The boundary's speed at a height, drawn straight between the two heights it is stated at either side. */
function boundaryAt(speeds: readonly ChuteSafeSpeed[], altitude: number) {
  const above = speeds.findIndex((s) => s.altitude > altitude);
  const a = speeds[above - 1];
  const b = speeds[above];
  const share = (altitude - a.altitude) / (b.altitude - a.altitude);
  return a.speed + (b.speed - a.speed) * share;
}

describe("the speeds a parachute is safe to open at", () => {
  it.each([
    900, 1_100, 1_300,
  ])("has a parachute held for safety open on the boundary, for one good to %d K", async (maxTemperature) => {
    const run = await entry((own) => ({
      ...own,
      safeDeploy: { ...MAIN, maxTemperature },
    }));
    const opening = run.parachutes?.[0];
    if (!opening || !run.chuteSafe)
      throw new Error(
        `no opening or boundary: the flight ended ${JSON.stringify(run.outcome)}`,
      );
    /* Held for safety, where the air alone would have let it open higher up. */
    const thickEnough = run.samples.find(
      (s) => s.t < opening.t - 2 && s.flight.altitudeAsl < 19_000,
    );
    expect(thickEnough).toBeDefined();
    const edge = boundaryAt(run.chuteSafe, opening.altitude);
    expect(Math.abs(opening.speed - edge)).toBeLessThan(edge * 0.02);
  });

  it("is held to the parachute that must be slowest", () => {
    const body = kerbin();
    const main = chuteSafeSpeeds([MAIN], body, 1);
    expect(main).toBeDefined();
    expect(chuteSafeSpeeds([MAIN, DROGUE], body, 1)).toEqual(main);
    const drogue = chuteSafeSpeeds([DROGUE], body, 1);
    expect(drogue?.[0].speed).toBeGreaterThan((main?.[0].speed ?? 0) * 1.2);
  });

  it("is not stated for a craft with no parachute, with its only one open, or with one whose rule is not known", async () => {
    expect((await entry(() => undefined)).chuteSafe).toBeUndefined();
    expect(
      (await entry((own) => ({ ...own, safeDeploy: MAIN }), "open")).chuteSafe,
    ).toBeUndefined();
    expect(
      (await entry((own) => ({ ...own, safeDeploy: undefined }))).chuteSafe,
    ).toBeUndefined();
  });

  it("is stated for the parachutes still closed while another is open", async () => {
    const DROGUE_ID = "drogue";
    const hop = parachuteHopCraft();
    const own = hop.craft.parts.find((p) => p.id === CHUTE);
    if (!own?.parachute) throw new Error("the fixture has no parachute");
    const both = new LiveCraft({
      ...hop.craft,
      parts: [
        { ...own, parachute: { ...own.parachute, safeDeploy: MAIN } },
        {
          ...own,
          id: DROGUE_ID,
          parachute: { ...own.parachute, safeDeploy: DROGUE },
        },
      ],
    });
    both.resumeAt(0, { [CHUTE]: "stowed", [DROGUE_ID]: "open" });
    expect(both.unopenedChutes()).toEqual([{ partId: CHUTE, rule: MAIN }]);
    both.resumeAt(0, { [CHUTE]: "open", [DROGUE_ID]: "open" });
    expect(both.unopenedChutes()).toEqual([]);
  });

  it("is not stated for a parachute set to open at any risk, or on a body with no air or no heating figures", () => {
    const body = kerbin();
    expect(
      chuteSafeSpeeds([{ ...MAIN, automatic: 2 }], body, 1),
    ).toBeUndefined();
    expect(
      chuteSafeSpeeds([MAIN], { ...body, atmosphere: undefined }, 1),
    ).toBeUndefined();
    const unheated = body.atmosphere && {
      ...body.atmosphere,
      shockTemperatureMultiplier: undefined,
    };
    expect(
      chuteSafeSpeeds([MAIN], { ...body, atmosphere: unheated }, 1),
    ).toBeUndefined();
  });

  it("names the part that comes nearest its limit, with how near", async () => {
    const run = await entry((own) => ({ ...own, safeDeploy: MAIN }));
    const thermal = run.samples.filter((s) => s.thermal);
    if (thermal.length === 0) {
      expect(run.peakHeat).toBeUndefined();
      return;
    }
    const most = Math.max(
      ...thermal.map((s) =>
        Math.max(
          s.thermal?.maxSkinTempRatio ?? 0,
          s.thermal?.maxInternalTempRatio ?? 0,
        ),
      ),
    );
    expect(run.peakHeat?.share).toBeCloseTo(most, 9);
  });
});
