import { askedOnce } from "@ksp-gonogo/core/test";
import {
  createPredictionClient,
  type PredictionInput,
  type WorkerLike,
} from "@ksp-gonogo/prediction";
import type { WorkerResponse } from "@ksp-gonogo/prediction/worker";
import { TelemetryClient, TelemetryProvider } from "@ksp-gonogo/sitrep-client";
import type { CoastAsk } from "@ksp-gonogo/sitrep-sdk";
import { getPathSource } from "@ksp-gonogo/sitrep-sdk/spine";
import { StubTransport } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import kerbalX from "../../../prediction/src/__fixtures__/kerbal-x-mun.input.json";
import { PlanningPredictionFeeder } from "./PlanningPredictionFeeder";

const ask = (ut: number, maxPoints: number): CoastAsk => ({
  bodyIndex: 1,
  mu: 3_531_600_000_000,
  ut,
  toUt: ut + 1_900,
  pos: [700_000, 0, 0],
  vel: [0, 2_246, 0],
  maxPoints,
});

/* Points enough that one path's reply fills several seconds of the reply budget, so the request behind it waits. */
const HUGE = 100_000;

/** A worker that asks for nothing until told to, so a test chooses what each prediction asks. */
function askingWorker() {
  let listener: (event: { data: WorkerResponse }) => void = () => {};
  let id = 0;
  let asked = 0;
  const worker: WorkerLike = {
    postMessage: (message) => {
      if (message.type === "predict") id = message.id;
    },
    addEventListener: (_type, l) => {
      listener = l;
    },
    terminate: () => {},
  };
  return {
    worker,
    asks: (asks: CoastAsk[]) =>
      listener({ data: { type: "paths-ask", id, ask: ++asked, asks } }),
  };
}

describe("the paths a superseded prediction was still waiting to ask", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("are not sent, and the newer prediction's are not held behind them", async () => {
    vi.useFakeTimers();
    const game = new StubTransport();
    const sent: number[] = [];
    game.setCommandHandler((_command, args) => {
      const { seeds }: { seeds: { ut: number }[] } = JSON.parse(
        JSON.stringify(args),
      );
      sent.push(...seeds.map((s) => s.ut));
      return { paths: seeds.map(() => ({ solved: false, refusal: "none" })) };
    });
    const telemetry = new TelemetryClient(game);
    telemetry.setDelaySource(() => 0);
    render(
      <TelemetryProvider client={telemetry}>
        <PlanningPredictionFeeder />
      </TelemetryProvider>,
    );
    const source = getPathSource();
    if (!source) throw new Error("nothing to ask");

    const input: PredictionInput = {
      ...JSON.parse(JSON.stringify(kerbalX)),
      plan: { steps: [] },
    };
    const prediction = askingWorker();
    const client = createPredictionClient(prediction.worker);
    const request = {
      input,
      paths: askedOnce(source),
    };
    const wait = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });

    void client.predict(request);
    prediction.asks([ask(1, HUGE)]);
    await wait(100);
    prediction.asks([ask(2, HUGE)]);
    await wait(100);
    expect(sent).toEqual([1]);

    void client.predict(request);
    prediction.asks([ask(3, 64)]);
    /* The first request's reply was asked for and still counts against the budget; the second's never was. */
    await wait(4_000);
    expect(sent).toEqual([1, 3]);

    client.dispose();
  });
});
