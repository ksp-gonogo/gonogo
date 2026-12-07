import { TelemetryClient, TelemetryProvider } from "@ksp-gonogo/sitrep-client";
import { getPathSource } from "@ksp-gonogo/sitrep-sdk/spine";
import { StubTransport } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlanningPredictionFeeder } from "./PlanningPredictionFeeder";

type Sent = Parameters<StubTransport["send"]>[0];

/** How long the game works on one path request, and on one body ask. */
const PATH_MS = 500;
const BODY_MS = 10;

/* A game that runs its commands one at a time, in the order they arrive, as the mod's main thread does. */
class OneAtATimeGame extends StubTransport {
  private readonly queue: Sent[] = [];
  private busy = false;

  override send(message: Sent): void {
    if (message.type !== "command-request") {
      super.send(message);
      return;
    }
    this.queue.push(message);
    this.next();
  }

  private next(): void {
    if (this.busy) return;
    const message = this.queue.shift();
    if (!message || message.type !== "command-request") return;
    this.busy = true;
    const cost =
      message.command === "system.trajectory.fromState" ? PATH_MS : BODY_MS;
    setTimeout(() => {
      super.send(message);
      this.busy = false;
      this.next();
    }, cost);
  }
}

function seeds(args: unknown): unknown[] {
  const list: unknown =
    typeof args === "object" && args !== null
      ? Reflect.get(args, "seeds")
      : undefined;
  return Array.isArray(list) ? list : [];
}

describe("a body ask made while the paths of a long prediction are being asked", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is answered within a few path requests of being asked, not after the whole backlog", async () => {
    vi.useFakeTimers();
    const game = new OneAtATimeGame();
    game.setCommandHandler((command, args) => {
      if (command === "system.trajectory.fromState")
        return {
          paths: seeds(args).map(() => ({ solved: false, refusal: "no path" })),
        };
      return { solved: true, states: [] };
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

    /* Forty full requests of paths, twenty seconds of the game's work. */
    const startedAt = Date.now();
    let pathsDone = 0;
    let lastPathAt = 0;
    const ask = {
      bodyIndex: 1,
      mu: 1,
      ut: 0,
      toUt: 1,
      maxPoints: 2,
      analytic: true,
    };
    const paths = Array.from({ length: 40 * 128 }, () =>
      source.paths([{ ...ask, pos: [1, 0, 0], vel: [0, 1, 0] }]).then(() => {
        pathsDone += 1;
        lastPathAt = Date.now();
      }),
    );

    let bodyAskedAt = 0;
    let bodyAnsweredAt = 0;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
      bodyAskedAt = Date.now();
      void source
        .bodies({
          bodyIndex: 2,
          centreBodyIndex: 0,
          uts: [0],
          answer: "analytic",
        })
        .then(() => {
          bodyAnsweredAt = Date.now();
        });
      await vi.advanceTimersByTimeAsync(60_000);
    });
    await Promise.all(paths);

    expect(pathsDone).toBe(40 * 128);
    expect(bodyAnsweredAt).toBeGreaterThan(0);
    /* At most the path requests already out ahead of it, and its own turn. */
    expect(bodyAnsweredAt - bodyAskedAt).toBeLessThanOrEqual(3 * PATH_MS);
    expect(bodyAnsweredAt).toBeLessThan(lastPathAt);
    /* The game's own work and no more: forty requests, none sent twice. */
    expect(lastPathAt - startedAt).toBeLessThanOrEqual(40 * PATH_MS + 1_100);
    expect(
      game.sentCommands.filter(
        (c) => c.command === "system.trajectory.fromState",
      ),
    ).toHaveLength(40);
  });
});
