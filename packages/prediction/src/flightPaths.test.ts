import { afterEach, describe, expect, it, vi } from "vitest";
import { SolarSystem } from "./conic";
import {
  batchedPaths,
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

describe("a source that joins the asks of one tick", () => {
  const source = (sent: CoastAsk[][]) =>
    batchedPaths({
      paths: async (asks) => {
        sent.push([...asks]);
        return asks.map((a) => ({ ...path, centreBodyIndex: a.ut }));
      },
    });

  it("starts a new request for asks that would take one past 2,000 points, and answers each ask with its own", async () => {
    const sent: CoastAsk[][] = [];
    const joined = source(sent);
    const whole = (ut: number) => ({ ...ask(ut), maxPoints: 1_024 });
    const answers = await Promise.all([
      joined.paths([ask(1)]),
      joined.paths([whole(2)]),
      joined.paths([whole(3), ask(4)]),
      joined.paths([ask(5)]),
    ]);
    expect(sent.map((asks) => asks.map((a) => a.ut))).toEqual([
      [1, 2],
      [3, 4, 5],
    ]);
    expect(
      answers.map((a) =>
        a?.map((x) => (x?.kind === "analytic" ? x.centreBodyIndex : undefined)),
      ),
    ).toEqual([[1], [2], [3, 4], [5]]);
  });

  it("counts only the points an ask names", async () => {
    const sent: CoastAsk[][] = [];
    const joined = source(sent);
    await Promise.all(
      Array.from({ length: 8 }, (_, n) =>
        joined.paths([
          { ...ask(n), maxPoints: 1_024, firstPoint: 100, lastPoint: 103 },
        ]),
      ),
    );
    expect(sent).toHaveLength(1);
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
