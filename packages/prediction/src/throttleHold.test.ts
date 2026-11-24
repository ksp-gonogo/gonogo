import type {
  PredictionControlRule,
  PredictionModel,
} from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import type { Pilot } from "./providers";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PredictionInput } from "./types";

const KERBIN_MU = 3_531_600_000_000;
const RADIUS = 600_000 + 100_000;
const DECOUPLER = "3575096243";

const words = {
  locked: "No control",
  axialOnly: "Axial only",
  overLimit: "{mass} against {limit}",
  noUnits: "no units left",
  outOfRange: "out of range",
};

/* A rule no unit on the craft meets, so the craft is not controlled from the first step. */
const model = (rule: Partial<PredictionControlRule>): PredictionModel => ({
  id: "test.control",
  controlRules: [
    {
      id: "control",
      units: [{ partId: "not-on-the-craft", massLimit: 100 }],
      words,
      ...rule,
    },
  ],
});

/** The fixture craft's upper stage alone, in a circular 100 km orbit of Kerbin, holding `throttle`. */
function inOrbit(
  rule: Partial<PredictionControlRule>,
  throttle?: number,
): PredictionInput {
  const base = munCraft();
  const below = new Set<string>([DECOUPLER]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of base.craft.parts)
      if (p.parentId && below.has(p.parentId) && !below.has(p.id)) {
        below.add(p.id);
        grew = true;
      }
  }
  return {
    ...base,
    craft: {
      ...base.craft,
      parts: base.craft.parts.filter((p) => !below.has(p.id)),
    },
    system: stockSystem(77_560),
    start: {
      position: [RADIUS, 0, 0],
      velocity: [0, Math.sqrt(KERBIN_MU / RADIUS), 0],
      stage: 1,
      ...(throttle === undefined ? {} : { throttle }),
    },
    plan: { steps: [] },
    models: [model(rule)],
  };
}

/* A pilot that asks for full throttle for a minute. */
const fullThrottle: Pilot = {
  id: "full",
  flownByHand: false,
  begin: () => {
    let t = 0;
    return {
      covers: new Set<string>(),
      reached: new Map(),
      events: [],
      error: undefined,
      get finished() {
        return t > 60;
      },
      step: (s) => {
        t = s.t;
        return { throttle: 1 };
      },
    };
  },
};

const fly = (input: PredictionInput) =>
  simulate(input, { aero: stockAero, pilot: fullThrottle, paths: keplerPaths });

describe("a throttle the game holds while the craft is not controlled", () => {
  it("stays at the craft's own setting whatever the pilot asks", async () => {
    const run = await fly(inOrbit({ throttleHeld: true }, 0.4));
    expect(run.error).toBeUndefined();
    const flown = run.samples.filter((s) => s.t <= 60);
    expect(flown.length).toBeGreaterThan(1);
    for (const s of flown) expect(s.control.throttle).toBe(0.4);
  });

  it("is held, not read as full or cut, for a rule that sets both", async () => {
    const run = await fly(
      inOrbit({ throttleHeld: true, fullOrCutThrottle: true }, 0.4),
    );
    for (const s of run.samples.filter((s) => s.t <= 60))
      expect(s.control.throttle).toBe(0.4);
  });

  it("stops the run, and says why, when the craft's own setting is not known", async () => {
    const run = await fly(inOrbit({ throttleHeld: true }));
    expect(run.error).toBe("the throttle the game holds is not known");
  });

  it("leaves the pilot's throttle alone for a rule that does not hold it", async () => {
    const run = await fly(inOrbit({}, 0.4));
    const flown = run.samples.filter((s) => s.t > 0 && s.t <= 60);
    expect(flown.some((s) => s.control.throttle === 1)).toBe(true);
  });
});
