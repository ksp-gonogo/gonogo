import { TelemetryClient, TelemetryProvider } from "@ksp-gonogo/sitrep-client";
import { getPathSource } from "@ksp-gonogo/sitrep-sdk/spine";
import { StubTransport } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GAME_ASKS_PER_SECOND,
  PlanningPredictionFeeder,
} from "./PlanningPredictionFeeder";

describe("the paths the game is asked for", () => {
  it("says an unanswered ask for the bodies is worth asking again", async () => {
    const transport = new StubTransport();
    transport.setCommandHandler(() => {
      throw new Error("the link dropped");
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
});
