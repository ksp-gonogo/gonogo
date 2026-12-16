import { afterEach, describe, expect, it, vi } from "vitest";
import { SolarSystem } from "./conic";
import {
  type CoastAnswer,
  type CoastAsk,
  type CoastSource,
  FlightPaths,
  rememberedPaths,
} from "./flightPaths";
import { stockSystem } from "./test/system";

const ask = (ut: number): CoastAsk => ({
  bodyIndex: 1,
  mu: 3.5316e12,
  ut,
  toUt: ut + 3_600,
  pos: [700_000, 0, 0],
  vel: [0, 2_246, 0],
  maxPoints: 181,
});

const path: CoastAnswer = { kind: "analytic", centreBodyIndex: 1, states: [] };

describe("a source that remembers its answers", () => {
  it("asks a question once however often it is put, and each new question once", async () => {
    const sent: number[][] = [];
    const source = rememberedPaths({
      paths: async (asks) => {
        sent.push(asks.map((a) => a.ut));
        return asks.map(() => path);
      },
    });

    expect(await source.paths([ask(10)])).toEqual([path]);
    expect(await source.paths([ask(10), ask(20), ask(10)])).toEqual([
      path,
      path,
      path,
    ]);
    expect(sent).toEqual([[10], [20]]);
  });

  it("asks again after a refusal and after no answer", async () => {
    const replies: (CoastAnswer | undefined)[] = [
      { kind: "refused", refusal: "Still working.", stillWorking: true },
      undefined,
      path,
    ];
    let asked = 0;
    const source = rememberedPaths({
      paths: async () => [replies[asked++]],
    });

    expect((await source.paths([ask(10)]))?.[0]?.kind).toBe("refused");
    expect((await source.paths([ask(10)]))?.[0]).toBeUndefined();
    expect(await source.paths([ask(10)])).toEqual([path]);
    expect(await source.paths([ask(10)])).toEqual([path]);
    expect(asked).toBe(3);
  });
});

describe("a path whose answer is lost each time", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const UT = 77_560;
  const system = new SolarSystem("Kerbin", stockSystem(UT).bodies, UT);
  const from = {
    t: 0,
    body: "Kerbin",
    pos: [700_000, 0, 0] as const,
    vel: [0, 2_246, 0] as const,
  };
  /* Each ask takes as long as a lost read is waited on before it is called lost. */
  const losing = (asked: CoastAsk[]): CoastSource => ({
    paths: async (asks) => {
      asked.push(...asks);
      await new Promise((resolve) => setTimeout(resolve, 60_000));
      return asks.map(() => ({
        kind: "refused" as const,
        refusal: "The game did not answer where the craft goes.",
        stillWorking: true,
      }));
    },
  });

  it("is given up on within two minutes by the clock, however long each ask takes", async () => {
    vi.useFakeTimers();
    const asked: CoastAsk[] = [];
    const answer = new FlightPaths(losing(asked), system).coast(
      { ...from, pos: [...from.pos], vel: [...from.vel] },
      3_600,
    );
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect((await answer).kind).toBe("refused");
    expect(asked.length).toBeLessThanOrEqual(3);
  });

  it("is not asked for again once the flight asking is stopped", async () => {
    vi.useFakeTimers();
    const asked: CoastAsk[] = [];
    let stopped = false;
    const answer = new FlightPaths(
      losing(asked),
      system,
      undefined,
      () => stopped,
    ).coast({ ...from, pos: [...from.pos], vel: [...from.vel] }, 3_600);
    await vi.advanceTimersByTimeAsync(1_000);
    stopped = true;
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect((await answer).kind).toBe("refused");
    expect(asked).toHaveLength(1);
  });
});
