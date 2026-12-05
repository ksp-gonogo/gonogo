import { logger } from "@ksp-gonogo/logger";
import { TelemetryClient, TelemetryProvider } from "@ksp-gonogo/sitrep-client";
import { getPathSource } from "@ksp-gonogo/sitrep-sdk/spine";
import { StubTransport } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GAME_ASKS_PER_SECOND,
  PlanningPredictionFeeder,
} from "./PlanningPredictionFeeder";

/** A stream the test closes and opens. */
class SwitchedTransport extends StubTransport {
  private readonly heard = new Set<(status: StubTransport["status"]) => void>();

  onStatusChange(
    listener: (status: StubTransport["status"]) => void,
  ): () => void {
    this.heard.add(listener);
    return () => this.heard.delete(listener);
  }

  turn(status: StubTransport["status"]): void {
    Object.defineProperty(this, "status", { value: status, writable: true });
    for (const listener of this.heard) listener(status);
  }
}

describe("the paths the game is asked for", () => {
  it("says an unanswered ask for the bodies is worth asking again", async () => {
    const transport = new StubTransport();
    transport.setCommandHandler(() => {
      throw { code: "peerDisconnected", message: "the link dropped" };
    });
    const client = new TelemetryClient(transport);
    client.setDelaySource(() => 0);
    render(
      <TelemetryProvider client={client}>
        <PlanningPredictionFeeder />
      </TelemetryProvider>,
    );

    const answer = await act(async () =>
      getPathSource()?.bodies({
        bodyIndex: 2,
        centreBodyIndex: 1,
        uts: [0],
        answer: "analytic",
      }),
    );

    expect(answer).toMatchObject({ kind: "refused", stillWorking: true });
  });

  it("says a refusal that asking again cannot change is not worth asking again, and logs it once", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const transport = new StubTransport();
    transport.setCommandHandler(() => {
      throw { code: "invalidEnvelope", message: "args do not fit" };
    });
    const client = new TelemetryClient(transport);
    client.setDelaySource(() => 0);
    render(
      <TelemetryProvider client={client}>
        <PlanningPredictionFeeder />
      </TelemetryProvider>,
    );

    const answers = await act(async () =>
      Promise.all(
        [0, 1, 2].map((bodyIndex) =>
          getPathSource()?.bodies({
            bodyIndex,
            centreBodyIndex: 1,
            uts: [0],
            answer: "analytic",
          }),
        ),
      ),
    );

    for (const answer of answers)
      expect(answer).toMatchObject({ kind: "refused", stillWorking: false });
    const refusals = warn.mock.calls.filter(([m]) =>
      String(m).includes("refused a read"),
    );
    expect(refusals).toHaveLength(1);
    warn.mockRestore();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends two whole loads of the bodies over two seconds, not in one", async () => {
    vi.useFakeTimers();
    /* Past the second the ask above was sent in, which counts against the same rate. */
    vi.setSystemTime(Date.now() + 60_000);
    const transport = new StubTransport();
    let asked = 0;
    transport.setCommandHandler(() => {
      asked++;
      return { success: true, payload: { solved: false, refusal: "no" } };
    });
    const client = new TelemetryClient(transport);
    client.setDelaySource(() => 0);
    render(
      <TelemetryProvider client={client}>
        <PlanningPredictionFeeder />
      </TelemetryProvider>,
    );

    await act(async () => {
      for (let i = 0; i < GAME_ASKS_PER_SECOND * 2; i++)
        void getPathSource()?.bodies({
          bodyIndex: i,
          centreBodyIndex: 0,
          uts: [0],
          answer: "analytic",
        });
      await vi.advanceTimersByTimeAsync(900);
    });
    expect(asked).toBe(GAME_ASKS_PER_SECOND);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(asked).toBe(GAME_ASKS_PER_SECOND * 2);
  });

  it("holds an ask while there is no connection to the game, and sends it once when there is", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 120_000);
    const transport = new SwitchedTransport();
    let asked = 0;
    transport.setCommandHandler(() => {
      asked++;
      return { success: true, payload: { solved: false, refusal: "no" } };
    });
    const client = new TelemetryClient(transport);
    client.setDelaySource(() => 0);
    render(
      <TelemetryProvider client={client}>
        <PlanningPredictionFeeder />
      </TelemetryProvider>,
    );
    await act(async () => transport.turn("disconnected"));

    let answer: unknown;
    await act(async () => {
      void getPathSource()
        ?.bodies({
          bodyIndex: 2,
          centreBodyIndex: 1,
          uts: [0],
          answer: "analytic",
        })
        .then((a) => {
          answer = a;
        });
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(asked).toBe(0);
    expect(answer).toBeUndefined();

    await act(async () => {
      transport.turn("connected");
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(asked).toBe(1);
    expect(answer).toMatchObject({ kind: "refused" });
  });
});
