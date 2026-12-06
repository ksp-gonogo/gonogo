import { TelemetryClient, TelemetryProvider } from "@ksp-gonogo/sitrep-client";
import { PerfBudget, value } from "@ksp-gonogo/sitrep-sdk";
import { getPathSource } from "@ksp-gonogo/sitrep-sdk/spine";
import { StubTransport } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GAME_ASKS_PER_SECOND,
  PlanningPredictionFeeder,
  useGameTerrainSource,
} from "./PlanningPredictionFeeder";

const BODIES = 32;
const PATH_CALLERS = 20;
/** Enough places for several terrain calls, which the game takes 256 at a time. */
const PLACES = 256 * 6;

type Sent = Parameters<StubTransport["send"]>[0];

/* A game that is behind: the first send of every read is never answered, so the client calls it lost and it is sent again. */
class SlowFirstGame extends StubTransport {
  readonly sentAt: number[] = [];
  private readonly seen = new Set<string>();

  override send(message: Sent): void {
    if (message.type === "command-request") {
      this.sentAt.push(Date.now());
      const ask = `${message.command} ${JSON.stringify(message.args)}`;
      const first = !this.seen.has(ask);
      this.seen.add(ask);
      if (first && message.command !== "system.terrain.heights") return;
    }
    super.send(message);
  }
}

function mostInOneSecond(times: readonly number[]): number {
  return Math.max(
    ...times.map(
      (from) => times.filter((t) => t >= from && t <= from + 1_000).length,
    ),
  );
}

/** The list a command's arguments carry under `key`. */
function listIn(args: unknown, key: string): unknown[] {
  const list: unknown =
    typeof args === "object" && args !== null
      ? Reflect.get(args, key)
      : undefined;
  if (!Array.isArray(list)) throw new Error(`the command carries no ${key}`);
  return list;
}

function isPlace(point: unknown): point is { latitude: number } {
  return (
    typeof point === "object" &&
    point !== null &&
    "latitude" in point &&
    typeof point.latitude === "number"
  );
}

describe("everything planning asks the game on a start", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stays within the command budget and answers every ask", async () => {
    vi.useFakeTimers();
    const budget = PerfBudget.getAll().find(
      (b) => b.name === "TelemetryClient command dispatch/sec",
    );
    if (!budget) throw new Error("the command dispatch budget is not there");
    const exceededBefore = budget.getExceedanceCount();

    const game = new SlowFirstGame();
    game.setCommandHandler((command, args) => {
      if (command === "system.terrain.heights") {
        const places = listIn(args, "points").filter(isPlace);
        return {
          success: true,
          payload: { heights: places.map((p) => p.latitude) },
        };
      }
      if (command === "system.trajectory.fromState") {
        return {
          paths: listIn(args, "seeds").map(() => ({
            solved: false,
            refusal: "no path",
          })),
        };
      }
      return { solved: true, states: [] };
    });
    const client = new TelemetryClient(game);
    client.setDelaySource(() => 0);
    const terrain: { current?: ReturnType<typeof useGameTerrainSource> } = {};
    function GroundAsker() {
      terrain.current = useGameTerrainSource();
      return null;
    }
    render(
      <TelemetryProvider client={client}>
        <PlanningPredictionFeeder />
        <GroundAsker />
      </TelemetryProvider>,
    );

    const source = getPathSource();
    if (!source || !terrain.current) throw new Error("nothing to ask");
    const ground = terrain.current;
    const bodyOrder: number[] = [];
    const pathOrder: number[] = [];
    let bodies: Promise<{ kind: string }[]> | undefined;
    let paths: Promise<unknown[]> | undefined;
    let heights: ReturnType<typeof ground.heights> | undefined;

    await act(async () => {
      bodies = Promise.all(
        Array.from({ length: BODIES }, async (_, i) => {
          const answer = await source.bodies({
            bodyIndex: i,
            centreBodyIndex: 0,
            uts: [0],
            answer: "analytic",
          });
          bodyOrder.push(i);
          return answer;
        }),
      );
      paths = Promise.all(
        Array.from({ length: PATH_CALLERS }, async (_, i) => {
          const ask = {
            bodyIndex: i,
            mu: 1,
            ut: 0,
            toUt: 1,
            pos: [1, 0, 0] as const,
            vel: [0, 1, 0] as const,
            maxPoints: 2,
          };
          const answer = await source.paths([
            { ...ask, pos: [...ask.pos], vel: [...ask.vel], analytic: true },
            { ...ask, pos: [...ask.pos], vel: [...ask.vel] },
          ]);
          pathOrder.push(i);
          return answer;
        }),
      );
      heights = ground.heights(
        "Kerbin",
        Array.from({ length: PLACES }, (_, i) => ({
          latitude: i / 100,
          longitude: 0,
        })),
      );
      /* Long enough for every lost read to be given up on and sent again. */
      await vi.advanceTimersByTimeAsync(180_000);
    });

    const bodyAnswers = (await bodies) ?? [];
    expect(bodyAnswers.map((a) => a.kind)).toEqual(
      Array(BODIES).fill("states"),
    );
    const pathAnswers = (await paths) ?? [];
    expect(pathAnswers).toHaveLength(PATH_CALLERS);
    expect(pathAnswers.every(Array.isArray)).toBe(true);
    expect(await heights).toEqual(
      Array.from({ length: PLACES }, (_, i) => Number(value("°", i / 100))),
    );
    expect(bodyOrder).toEqual(Array.from({ length: BODIES }, (_, i) => i));
    expect(pathOrder).toEqual(
      Array.from({ length: PATH_CALLERS }, (_, i) => i),
    );

    /* Each body read twice, the paths of every caller together in one request for each certification, read twice, and the ground once for each batch of places. */
    expect(game.sentAt).toHaveLength(BODIES * 2 + 2 * 2 + 6);
    expect(mostInOneSecond(game.sentAt)).toBeLessThanOrEqual(
      GAME_ASKS_PER_SECOND,
    );
    expect(budget.getExceedanceCount()).toBe(exceededBefore);
  });
});
