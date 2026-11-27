import { describe, expect, it } from "vitest";
import {
  type CoastAnswer,
  type CoastAsk,
  rememberedPaths,
} from "./flightPaths";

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
