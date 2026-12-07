import type { CoastAnswer, CoastAsk, PathSource } from "@ksp-gonogo/prediction";
import { describe, expect, it } from "vitest";
import {
  askedOnce,
  heightsOnce,
  MOST_ANSWERS_KEPT,
  setSharedAskLimitMs,
} from "./gameAsks";
import type { TerrainSource } from "./planningRun";

const ask = (n: number): CoastAsk => ({
  bodyIndex: 1,
  mu: 3.5316e12,
  ut: n,
  toUt: n + 3_600,
  pos: [700_000, 0, 0],
  vel: [0, 2_246, 0],
  maxPoints: 181,
});

const path = (n: number): CoastAnswer => ({
  kind: "analytic",
  centreBodyIndex: 1,
  states: [{ ut: n, pos: [700_000, 0, 0], vel: [0, 2_246, 0] }],
});

type Answers = readonly (CoastAnswer | undefined)[] | undefined;

/* A game that answers each request only when the test says so. */
function heldGame() {
  const requests: {
    asks: readonly CoastAsk[];
    answer: (answers: Answers) => void;
  }[] = [];
  const source: PathSource = {
    paths: (asks) =>
      new Promise<Answers>((answer) => {
        requests.push({ asks, answer });
      }),
    bodies: () => Promise.reject(new Error("not asked in these tests")),
  };
  /* The request is made a turn after the ask, so the test waits for it. */
  const sent = async (count: number) => {
    for (let turns = 0; requests.length < count && turns < 20; turns++)
      await Promise.resolve();
    expect(requests).toHaveLength(count);
  };
  return { source, requests, sent };
}

describe("a path asked of the game only once", () => {
  it("is still answered when a search fills the kept answers while the rest of its request is on its way", async () => {
    const game = heldGame();
    const once = askedOnce(game.source);

    const first = once.paths([ask(0)]);
    await game.sent(1);
    game.requests[0].answer([path(0)]);
    expect(await first).toEqual([path(0)]);

    /* The first answer is held, and is asked again along with a path not yet asked. */
    const again = once.paths([ask(0), ask(-1)]);
    await game.sent(2);
    expect(game.requests[1].asks).toEqual([ask(-1)]);

    /* Meanwhile the other flights of a transfer search are answered more paths than are kept. */
    const others = Array.from({ length: MOST_ANSWERS_KEPT }, (_, i) => i + 1);
    const search = once.paths(others.map(ask));
    await game.sent(3);
    game.requests[2].answer(others.map(path));
    await search;

    game.requests[1].answer([path(-1)]);
    expect(await again).toEqual([path(0), path(-1)]);
  });

  it("gives the refusal of an ask it shared, when that ask is refused while its own request is on its way", async () => {
    const game = heldGame();
    const once = askedOnce(game.source);
    const working: CoastAnswer = {
      kind: "refused",
      refusal: "Still working on this path.",
      stillWorking: true,
    };

    const first = once.paths([ask(0)]);
    await game.sent(1);
    const shared = once.paths([ask(0), ask(1)]);
    await game.sent(2);
    expect(game.requests[1].asks).toEqual([ask(1)]);

    game.requests[0].answer([working]);
    expect(await first).toEqual([working]);
    game.requests[1].answer([path(1)]);
    expect(await shared).toEqual([working, path(1)]);
  });
});

describe("a height asked of the game only once", () => {
  it("is still answered when other places fill the kept answers while the rest of its request is on its way", async () => {
    const requests: { count: number; answer: (heights: number[]) => void }[] =
      [];
    const source: TerrainSource = {
      label: "terrain",
      heights: (_body, points) =>
        new Promise<number[]>((answer) => {
          requests.push({ count: points.length, answer });
        }),
    };
    const sent = async (count: number) => {
      for (let turns = 0; requests.length < count && turns < 20; turns++)
        await Promise.resolve();
      expect(requests).toHaveLength(count);
    };
    const once = heightsOnce(source);
    const place = (n: number) => ({ latitude: 0, longitude: n });

    const first = once.heights("Mun", [place(0)]);
    await sent(1);
    requests[0].answer([100]);
    expect(await first).toEqual([100]);

    const again = once.heights("Mun", [place(0), place(-1)]);
    await sent(2);

    const others = Array.from({ length: MOST_ANSWERS_KEPT }, (_, i) => i + 1);
    const filling = once.heights("Mun", others.map(place));
    await sent(3);
    requests[2].answer(others.map(() => 5));
    await filling;

    requests[1].answer([200]);
    expect(await again).toEqual([100, 200]);
  });
});

describe("a body's places asked of the game only once", () => {
  it("sends an ask again once the one still on its way has waited past the limit", async () => {
    setSharedAskLimitMs(20);
    try {
      let sent = 0;
      const source: PathSource = {
        paths: async () => [],
        bodies: () => {
          sent += 1;
          return sent === 1
            ? new Promise(() => {})
            : Promise.resolve({ kind: "states", states: [] });
        },
      };
      const once = askedOnce(source);
      const ask = {
        bodyIndex: 1,
        centreBodyIndex: 0,
        uts: [0],
        answer: "accurate",
      } as const;
      void once.bodies(ask);
      void once.bodies(ask);
      expect(sent).toBe(1);
      await new Promise((r) => setTimeout(r, 50));
      await once.bodies(ask);
      expect(sent).toBe(2);
    } finally {
      setSharedAskLimitMs(undefined);
    }
  });
});
