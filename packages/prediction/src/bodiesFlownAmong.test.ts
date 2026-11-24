import { describe, expect, it } from "vitest";
import { SolarSystem } from "./conic";
import { loadEphemeris } from "./ephemeris";
import type { BodyAsk, PathSource } from "./flightPaths";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerSource } from "./testing/keplerPaths";
import type { PredictionInput } from "./types";

const UT = 77_560;
const OFF_THE_CONIC = 250_000;

const input = (): PredictionInput => ({
  ...munCraft(),
  system: stockSystem(UT),
  plan: { steps: [] },
});

/* A provider whose integrated bodies are off their conics, answering with the integrated place only to an ask that names it. */
const integrating: PathSource = {
  ...keplerSource,
  bodies: async (ask, listed) => {
    const answer = await keplerSource.bodies(ask, listed);
    const named = (ask as BodyAsk & { answer?: string }).answer;
    if (answer.kind !== "states" || named !== "accurate") return answer;
    return {
      kind: "states",
      states: answer.states.map((s) => ({
        ...s,
        pos: [s.pos[0] + OFF_THE_CONIC, s.pos[1], s.pos[2]],
      })),
    };
  },
};

describe("the bodies a flight flies among", () => {
  it("are where the provider's integration puts them, not on their conics", async () => {
    const system = stockSystem(UT);
    const onConic = new SolarSystem(
      "Kerbin",
      system.bodies,
      UT,
      await loadEphemeris(input(), keplerSource),
    ).stateAbout("Mun", 600);
    const flown = new SolarSystem(
      "Kerbin",
      system.bodies,
      UT,
      await loadEphemeris(input(), integrating),
    ).stateAbout("Mun", 600);
    const apart = Math.hypot(
      (flown?.pos[0] ?? 0) - (onConic?.pos[0] ?? 0),
      (flown?.pos[1] ?? 0) - (onConic?.pos[1] ?? 0),
      (flown?.pos[2] ?? 0) - (onConic?.pos[2] ?? 0),
    );
    expect(apart).toBeCloseTo(OFF_THE_CONIC, 0);
  });
});
