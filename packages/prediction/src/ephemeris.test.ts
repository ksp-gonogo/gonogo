import { afterEach, describe, expect, it, vi } from "vitest";
import { SolarSystem } from "./conic";
import { loadEphemeris, loadOrientations } from "./ephemeris";
import type { BodyAsk, PathSource } from "./flightPaths";
import { PathRefused } from "./flightPaths";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerSource } from "./testing/keplerPaths";
import type { PredictionInput } from "./types";

const UT = 77_560;
const input = (): PredictionInput => ({
  ...munCraft(),
  system: stockSystem(UT),
  plan: { steps: [] },
});

/* The stand-in with its accurate answer moved 1,000 m along +X, so the two tables can be told apart. */
const shifted: PathSource = {
  ...keplerSource,
  bodies: async (ask, listed) => {
    const answer = await keplerSource.bodies(ask, listed);
    if (answer.kind !== "states" || ask.answer === "analytic") return answer;
    return {
      kind: "states",
      states: answer.states.map((s) => ({
        ...s,
        pos: [s.pos[0] + 1_000, s.pos[1], s.pos[2]],
      })),
    };
  },
};

describe("the bodies a flight is told about", () => {
  it("lists a body about its orbit's own parameter where it states one", async () => {
    const stock = stockSystem(UT);
    const kerbin = stock.bodies.find((b) => b.name === "Kerbin");
    const own = (kerbin?.mu ?? 0) * 1.02;
    const listed = new Map<number, number | undefined>();
    await loadEphemeris(
      {
        ...input(),
        system: {
          ...stock,
          bodies: stock.bodies.map((b) =>
            b.name === "Mun" && b.orbit
              ? { ...b, orbit: { ...b.orbit, mu: own } }
              : b,
          ),
        },
      },
      {
        ...keplerSource,
        bodies: (ask, body) => {
          listed.set(ask.bodyIndex, body?.parentMu);
          return keplerSource.bodies(ask, body);
        },
      },
    );
    const index = (name: string) =>
      stock.bodies.find((b) => b.name === name)?.index as number;
    expect(listed.get(index("Mun"))).toBe(own);
    expect(listed.get(index("Kerbin"))).toBe(
      stock.bodies.find((b) => b.name === "Sun")?.mu,
    );
  });

  it("asks the provider for its accurate answer and its analytic one by name", async () => {
    const asked: BodyAsk["answer"][] = [];
    await loadEphemeris(input(), {
      ...keplerSource,
      bodies: (ask, listed) => {
        asked.push(ask.answer);
        return keplerSource.bodies(ask, listed);
      },
    });
    expect(asked.filter((a) => a === "accurate").length).toBeGreaterThan(0);
    expect(asked.filter((a) => a === "analytic")).toHaveLength(
      asked.filter((a) => a === "accurate").length,
    );
  });

  it("flies among the accurate places and searches on the analytic ones", async () => {
    const ephemeris = await loadEphemeris(input(), shifted);
    const system = stockSystem(UT);
    const flying = new SolarSystem("Kerbin", system.bodies, UT, ephemeris);
    const flown = flying.stateAbout("Mun", 600);
    const searched = flying.forSearch().stateAbout("Mun", 600);
    expect(flown && searched).toBeTruthy();
    const apart = Math.hypot(
      (flown?.pos[0] ?? 0) - (searched?.pos[0] ?? 0),
      (flown?.pos[1] ?? 0) - (searched?.pos[1] ?? 0),
      (flown?.pos[2] ?? 0) - (searched?.pos[2] ?? 0),
    );
    expect(apart).toBeCloseTo(1_000, 3);
  });

  it("asks again while the provider is still working", async () => {
    let asks = 0;
    const ephemeris = await loadEphemeris(input(), {
      ...keplerSource,
      bodies: async (ask, listed) => {
        if (ask.answer === "accurate" && asks++ === 0)
          return {
            kind: "refused",
            refusal: "Catching up.",
            stillWorking: true,
          };
        return keplerSource.bodies(ask, listed);
      },
    });
    expect(asks).toBeGreaterThan(1);
    expect(Object.keys(ephemeris.bodies).length).toBeGreaterThan(0);
  });

  it("ends in the provider's words when it refuses the accurate table, with no analytic stand-in", async () => {
    const words = "Orbit Lab's build is not available to integrate this.";
    await expect(
      loadEphemeris(input(), {
        ...keplerSource,
        bodies: async (ask, listed) =>
          ask.answer === "accurate"
            ? { kind: "refused", refusal: words }
            : keplerSource.bodies(ask, listed),
      }),
    ).rejects.toThrow(new PathRefused(words));
  });
});

describe("the other craft a flight is told about", () => {
  const orbit = {
    sma: 700_000,
    ecc: 0.01,
    inc: 0,
    lan: 0,
    argPe: 0,
    meanAnomalyAtEpoch: 0,
    epoch: UT,
  };
  it("places every craft it can, and leaves out one no path can be worked out for rather than failing the flight", async () => {
    const ephemeris = await loadEphemeris(
      {
        ...input(),
        vessels: [
          { name: "vessel:up", about: "Kerbin", orbit },
          {
            name: "vessel:down",
            about: "Kerbin",
            orbit: { ...orbit, sma: 0, ecc: 1 },
          },
        ],
      },
      keplerSource,
    );
    expect(Object.keys(ephemeris.vessels ?? {})).toEqual(["vessel:up"]);
  });
});

describe("the provider's orientation of the bodies", () => {
  it("is asked once for each body, for every instant given", async () => {
    const asks: BodyAsk[] = [];
    const system = input().system as NonNullable<PredictionInput["system"]>;
    const answer = await loadOrientations(
      system,
      {
        ...keplerSource,
        bodies: (ask, listed) => {
          asks.push(ask);
          return keplerSource.bodies(ask, listed);
        },
      },
      { Kerbin: [UT, UT + 5, UT + 10], Mun: [UT + 5] },
    );
    expect(asks.map((a) => a.uts.length).sort()).toEqual([1, 3]);
    expect(asks.every((a) => a.answer === "accurate")).toBe(true);
    expect(answer.Kerbin.map((s) => s.ut)).toEqual([UT, UT + 5, UT + 10]);
  });

  it("leaves out a body the provider does not turn", async () => {
    const system = input().system as NonNullable<PredictionInput["system"]>;
    const answer = await loadOrientations(
      system,
      {
        ...keplerSource,
        bodies: () =>
          Promise.resolve({
            kind: "states" as const,
            states: [{ ut: UT, pos: [0, 0, 0], vel: [0, 0, 0] }],
          }),
      },
      { Kerbin: [UT] },
    );
    expect(answer.Kerbin).toBeUndefined();
  });

  describe("when the game's answer is lost each time", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /* Each ask takes as long as a lost read is waited on before it is called lost: the send, its late wait, and the send again. */
    const losing = (asks: BodyAsk[]): PathSource => ({
      ...keplerSource,
      bodies: async (ask) => {
        asks.push(ask);
        await new Promise((resolve) => setTimeout(resolve, 260_000));
        return {
          kind: "refused",
          refusal: "The game did not answer where the bodies are.",
          stillWorking: true,
        };
      },
    });

    it("gives up within five minutes by the clock, however long each ask takes", async () => {
      vi.useFakeTimers();
      const asks: BodyAsk[] = [];
      const system = input().system as NonNullable<PredictionInput["system"]>;
      const answer = loadOrientations(system, losing(asks), { Kerbin: [UT] });
      await vi.advanceTimersByTimeAsync(3_600_000);
      expect(await answer).toEqual({});
      expect(asks.length).toBeLessThanOrEqual(2);
    });

    it("is not asked again once the signal is aborted", async () => {
      vi.useFakeTimers();
      const asks: BodyAsk[] = [];
      const system = input().system as NonNullable<PredictionInput["system"]>;
      const stop = new AbortController();
      const answer = loadOrientations(
        system,
        losing(asks),
        { Kerbin: [UT] },
        stop.signal,
      );
      await vi.advanceTimersByTimeAsync(1_000);
      expect(asks).toHaveLength(1);
      stop.abort();
      await vi.advanceTimersByTimeAsync(3_600_000);
      expect(await answer).toEqual({});
      expect(asks).toHaveLength(1);
    });
  });
});

describe("how far ahead the provider's tables of the bodies reach", () => {
  it("is the span the provider was asked for, and nothing where it was asked for none", async () => {
    const system = stockSystem(UT);
    expect(new SolarSystem("Kerbin", system.bodies, UT).reach()).toBe(
      Number.POSITIVE_INFINITY,
    );
    const ephemeris = await loadEphemeris(input(), keplerSource, 4_000);
    const reach = new SolarSystem(
      "Kerbin",
      system.bodies,
      UT,
      ephemeris,
    ).reach();
    expect(Number.isFinite(reach)).toBe(true);
    expect(reach).toBeGreaterThanOrEqual(4_000 - 1);
    expect(reach).toBeLessThan(4_000 + 3_600);
  });
});
