import { describe, expect, it } from "vitest";
import { SolarSystem } from "./conic";
import {
  type CoastAsk,
  type CoastSource,
  FlightPaths,
  type PathedState,
  PathReader,
  type PathStart,
  SteppedPath,
  Unread,
} from "./flightPaths";
import type { PilotState } from "./providers";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import { readThrough } from "./transfer";

const UT = 1_000;

function flying() {
  const asked: CoastAsk[] = [];
  const source: CoastSource = {
    paths: (asks) => {
      asked.push(...asks);
      return keplerPaths.paths(asks);
    },
  };
  const paths = new FlightPaths(
    source,
    new SolarSystem("Kerbin", stockSystem(UT).bodies, UT),
  );
  const state = {
    askPath: (from, until, points) => paths.coast(from, until, false, points),
  } as PathedState & PilotState;
  return { asked, state };
}

/* A high elliptical orbit about Kerbin, read over two of its turns. */
const start: PathStart = {
  t: 0,
  body: "Kerbin",
  pos: [700_000, 0, 0],
  vel: [0, 3_100, 50],
};
const UNTIL = 60_000;

describe("a path read a stretch at a time", () => {
  it("reads at every instant what the whole path reads there", async () => {
    const whole = flying();
    const reader = new PathReader(start);
    await reader.at(whole.state, UNTIL);
    const stepped = flying();
    const path = new SteppedPath(start, UNTIL, stepped.state);
    await path.readTo(0);
    const instants = Array.from({ length: 997 }, (_, i) => (i * UNTIL) / 900);
    const read = await readThrough(
      Object.assign((at: number) => path.at(at), {
        readTo: (to: number) => path.readTo(to),
      }),
      (along) => instants.map((at) => along(at)),
    );
    expect(read).toEqual(instants.map((at) => reader.heldAt(at)));
  });

  it("asks only for the points a search reads through", async () => {
    const whole = flying();
    await new PathReader(start).at(whole.state, UNTIL);
    const stepped = flying();
    const path = new SteppedPath(start, UNTIL, stepped.state);
    await path.readTo(0);
    expect(() => path.at(UNTIL / 2)).toThrow(Unread);
    path.at(UNTIL / 20);

    expect(whole.asked.map((a) => a.maxPoints)).toEqual([1_024]);
    expect(stepped.asked).toHaveLength(1);
    expect(stepped.asked[0]).toMatchObject({
      maxPoints: 1_024,
      toUt: whole.asked[0].toUt,
      firstPoint: 0,
      lastPoint: 191,
    });
  });
});
