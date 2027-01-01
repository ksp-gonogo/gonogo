import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import type { CanopyAir } from "./chuteSafe";
import { LiveCraft } from "./liveCraft";
import { predict } from "./predict";
import { parachuteHopCraft, recordedCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PartParachute, PredictionCraft, StatedChute } from "./types";

type SafeDeploy = NonNullable<PartParachute["safeDeploy"]>;

/** The game's figures for a main parachute such as the Mk16. */
const MAIN: SafeDeploy = {
  maxTemperature: 650,
  safeShare: 0.95,
  machBase: 1,
  machScalar: 1.75,
  machPower: 1.5,
  automatic: 0,
};
/** The game's figures for the Mk25 drogue. */
const DROGUE: SafeDeploy = { ...MAIN, maxTemperature: 1_600, machBase: 0.25 };

/** Air a craft at Mach 1.3 heats to 798 K ahead of a main parachute and 549 K ahead of a drogue. */
const FAST: CanopyAir = {
  speed: 400,
  mach: 1.3,
  density: 0.4,
  externalTemperature: 400,
};
/** Air a craft at Mach 0.8 heats to 371 K ahead of a main parachute. */
const SLOW: CanopyAir = {
  speed: 250,
  mach: 0.8,
  density: 0.4,
  externalTemperature: 250,
};

/** The recorded craft with its parachute armed, the canopy given `rule`. */
function armed(rule: SafeDeploy | undefined): LiveCraft {
  const base = recordedCraft().craft;
  const craft: PredictionCraft = {
    ...base,
    parts: base.parts.map((part) =>
      part.parachute
        ? { ...part, parachute: { ...part.parachute, safeDeploy: rule } }
        : part,
    ),
  };
  const live = new LiveCraft(craft);
  live.fireStage();
  live.fireStage();
  return live;
}

const opens = (live: LiveCraft, air: CanopyAir) =>
  live.updateParachutes(0.5, 5_000, air).length > 0;

describe("an armed parachute and the game's safe-deploy rule", () => {
  it("stays shut while the air ahead of it is hotter than the game calls safe, and opens once it is not", () => {
    const live = armed(MAIN);
    expect(opens(live, FAST)).toBe(false);
    expect(opens(live, SLOW)).toBe(true);
  });

  it("opens a drogue in air too fast for a main parachute", () => {
    expect(opens(armed(DROGUE), FAST)).toBe(true);
  });

  it("opens at once where the player has set it to open at any risk", () => {
    expect(opens(armed({ ...MAIN, automatic: 2 }), FAST)).toBe(true);
  });

  it("opens on a climb as on a fall, since the game does not ask which way the craft goes", () => {
    expect(opens(armed(MAIN), SLOW)).toBe(true);
  });

  it("stays shut in vacuum-thin air heated past its limit only by the craft's speed", () => {
    const thin: CanopyAir = {
      ...FAST,
      density: 0.001,
      externalTemperature: 700,
    };
    expect(opens(armed(MAIN), thin)).toBe(false);
  });

  it("is held to 250 m/s where the game's figures for it are not known", () => {
    const live = armed(undefined);
    expect(opens(live, { ...SLOW, speed: 251 })).toBe(false);
    expect(opens(live, { ...SLOW, speed: 249 })).toBe(true);
    const unread = armed(MAIN);
    const cold = { ...FAST, externalTemperature: undefined };
    expect(opens(unread, cold)).toBe(false);
    expect(opens(unread, { ...cold, speed: 249 })).toBe(true);
  });
});

describe("a craft taken up in flight with its parachute already staged", () => {
  /** The fixture's pod and its parachute alone, falling at `speed` m/s over the ground from `altitude` metres. */
  async function falling(
    altitude: number,
    speed: number,
    sink: number,
    staged: { stage: number; chutes?: Record<string, StatedChute> } = {
      stage: 0,
    },
  ) {
    const hop = parachuteHopCraft();
    const keep = new Set(["2650158732", "2992951665"]);
    const r = 600_000 + altitude;
    const ground = ((2 * Math.PI) / hop.body.rotationPeriod) * r;
    const answer = await predict(
      {
        ...hop,
        craft: {
          ...hop.craft,
          parts: hop.craft.parts.filter((p) => keep.has(p.id)),
        },
        system: stockSystem(0),
        plan: { steps: [] },
        start: {
          position: [r, 0, 0],
          velocity: [0 - sink, ground + speed, 0],
          ...staged,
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

  it("keeps it shut while the craft is faster than a canopy may open at", async () => {
    const run = await falling(45_000, 1_900, 120);
    const fastest = Math.max(...run.samples.map((s) => s.flight.surfaceSpeed));
    expect(fastest).toBeGreaterThan(1_500);
    for (const mark of run.parachutes ?? [])
      expect(mark.speed).toBeLessThanOrEqual(250);
  });

  it("takes it as open where the craft is already slow enough", async () => {
    const run = await falling(3_000, 0, 60);
    expect(run.parachutes?.[0]).toMatchObject({ state: "semi-deployed" });
    expect(run.parachutes?.[0]?.t).toBeLessThan(1);
    expect(run.outcome).toMatchObject({ kind: "impact" });
  });

  it("comes down at the speed of the parachute's own state, whatever its stage", async () => {
    const touchdown = async (stage: number, state: StatedChute) => {
      const run = await falling(3_000, 0, 60, {
        stage,
        chutes: { "2992951665": state },
      });
      return run.outcome.kind === "impact" ? run.outcome.speed : Number.NaN;
    };
    /* Armed by hand with its stage still to fire */
    const byHand = await touchdown(2, "armed");
    expect(byHand).toBeLessThan(10);
    expect(await touchdown(2, "stowed")).toBeGreaterThan(5 * byHand);
    /* Cut after its stage fired */
    expect(await touchdown(0, "cut")).toBeGreaterThan(5 * byHand);
  });
});
