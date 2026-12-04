import { loadBodyPlaces, type PredictionSystem } from "@ksp-gonogo/prediction";
import { TelemetryClient, TelemetryProvider } from "@ksp-gonogo/sitrep-client";
import { PerfBudget } from "@ksp-gonogo/sitrep-sdk";
import { getPathSource } from "@ksp-gonogo/sitrep-sdk/spine";
import { StubTransport } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlanningPredictionFeeder } from "./PlanningPredictionFeeder";

type Sent = Parameters<StubTransport["send"]>[0];

const BODY_COUNT = 16;
const SPAN = 10 * 365 * 24 * 3_600;

/* Orbits from a fraction of the span to a dozen of them in it, so the grids run from a few dozen instants to well over a thousand, as the stock system's do. */
const system: NonNullable<PredictionSystem> = {
  ut: 0,
  bodies: [
    { name: "Sun", index: 0, radius: 1, mu: 1.1723328e18 },
    ...Array.from({ length: BODY_COUNT }, (_, i) => {
      const period = SPAN / (0.2 + i * 0.5);
      const sma = ((period / (2 * Math.PI)) ** 2 * 1.1723328e18) ** (1 / 3);
      return {
        name: `Body ${i + 1}`,
        index: i + 1,
        parent: "Sun",
        radius: 1,
        mu: 1,
        orbit: {
          sma,
          ecc: 0,
          inc: 0,
          lan: 0,
          argPe: 0,
          meanAnomalyAtEpoch: 0,
          epoch: 0,
        },
      };
    }),
  ],
};

/** The list a command's arguments carry under `key`. */
function listIn(args: unknown, key: string): unknown[] {
  const list: unknown =
    typeof args === "object" && args !== null
      ? Reflect.get(args, key)
      : undefined;
  if (!Array.isArray(list)) throw new Error(`the command carries no ${key}`);
  return list;
}

class MeteredGame extends StubTransport {
  readonly sent: { at: number; bytes: number }[] = [];

  override send(message: Sent): void {
    if (message.type === "command-request")
      this.sent.push({ at: Date.now(), bytes: JSON.stringify(message).length });
    super.send(message);
  }
}

function mostBytesInOneSecond(sent: readonly { at: number; bytes: number }[]) {
  return Math.max(
    ...sent.map(({ at }) =>
      sent
        .filter((s) => s.at >= at && s.at < at + 1_000)
        .reduce((sum, s) => sum + s.bytes, 0),
    ),
  );
}

describe("what entering Planning sends the game to place every body", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stays inside the stream's bytes-sent budget for 16 bodies, and still places each one both ways", async () => {
    vi.useFakeTimers();
    const budget = PerfBudget.getAll().find(
      (b) => b.name === "Sitrep stream bytes sent/sec",
    );
    if (!budget) throw new Error("the bytes-sent budget is not there");

    const game = new MeteredGame();
    game.setCommandHandler((_command, args) => {
      const states = listIn(args, "uts").map((_, i) => ({
        ut: i,
        x: i,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
      }));
      const accurate =
        Reflect.get(Object(args), "alsoAccurate") === true
          ? { solved: true, states: states.map((s) => ({ ...s, x: -s.x })) }
          : undefined;
      return { solved: true, states, ...(accurate ? { accurate } : {}) };
    });
    const client = new TelemetryClient(game);
    client.setDelaySource(() => 0);
    render(
      <TelemetryProvider client={client}>
        <PlanningPredictionFeeder />
      </TelemetryProvider>,
    );
    const source = getPathSource();
    if (!source) throw new Error("nothing to ask");

    let placed: ReturnType<typeof loadBodyPlaces> | undefined;
    await act(async () => {
      placed = loadBodyPlaces(system, source, SPAN);
      await vi.advanceTimersByTimeAsync(60_000);
    });
    const places = await placed;

    const worst = mostBytesInOneSecond(game.sent);
    expect(worst).toBeLessThan(budget.threshold);

    expect(Object.keys(places?.bodies ?? {})).toHaveLength(BODY_COUNT);
    expect(Object.keys(places?.analyticBodies ?? {})).toHaveLength(BODY_COUNT);
    expect(places?.bodies["Body 1"][1].pos[0]).toBe(-1);
    expect(places?.analyticBodies["Body 1"][1].pos[0]).toBe(1);
  });
});
