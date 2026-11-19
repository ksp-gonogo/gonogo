import { stockAero } from "./aero/stock";
import { createPredictionClient, type WorkerLike } from "./client";
import { predict } from "./predict";
import type { AeroModel } from "./providers";
import { recordedCraft } from "./test/fixtures";
import type { PredictionInput } from "./types";
import {
  createRequestHandler,
  type WorkerRequest,
  type WorkerResponse,
} from "./worker";

const input = (): PredictionInput => ({
  ...recordedCraft(),
  plan: {
    steps: [
      {
        id: "up",
        kind: "launch",
        inputs: { heading: 90, clearAltitude: 2_000 },
      },
    ],
  },
});

describe("choosing the aero model", () => {
  it("flies the stock model, and says so, for aerodynamics no model is registered for", async () => {
    const base = input();
    const prediction = await predict({
      ...base,
      craft: { ...base.craft, aerodynamics: "other" },
    });
    expect(prediction?.aeroModel).toBe("stock");
    expect(prediction?.gaps).toContain("aerodynamics-differ");
  });

  it("flies the model registered for the craft's aerodynamics", async () => {
    let configured = 0;
    const other: AeroModel = {
      id: "other",
      configure: (parts) => {
        configured += 1;
        return stockAero.configure(parts);
      },
    };
    const base = input();
    const prediction = await predict(
      { ...base, craft: { ...base.craft, aerodynamics: "other" } },
      { aeroModels: [other] },
    );
    expect(prediction?.aeroModel).toBe("other");
    expect(prediction?.gaps).not.toContain("aerodynamics-differ");
    expect(configured).toBeGreaterThanOrEqual(9);
  });

  it("ends a run where the aero model has no answer", async () => {
    const silent: AeroModel = {
      id: "other",
      configure: () => ({ loads: () => undefined }),
    };
    const base = input();
    const prediction = await predict(
      { ...base, craft: { ...base.craft, aerodynamics: "other" } },
      { aeroModels: [silent] },
    );
    const run = prediction?.runs[4];
    expect(run?.outcome.kind).toBe("flying");
    expect(run?.error).toBe("the aero model has no answer for this flight");
  });
});

describe("the worker", () => {
  it("answers a request with progress for each run and then the prediction", async () => {
    const answers: WorkerResponse[] = [];
    const done = new Promise<void>((resolve) => {
      const handle = createRequestHandler((response) => {
        answers.push(response);
        if (response.type !== "progress") resolve();
      });
      handle({ type: "predict", id: 7, input: input() });
    });
    await done;
    expect(answers.filter((a) => a.type === "progress")).toHaveLength(9);
    const last = answers[answers.length - 1];
    expect(last.type).toBe("result");
    expect(last.id).toBe(7);
    if (last.type === "result") expect(last.prediction.runs).toHaveLength(9);
  });

  it("gives a cancelled request no result", async () => {
    const answers: WorkerResponse[] = [];
    const settled = new Promise<void>((resolve) => {
      const handle = createRequestHandler((response) => {
        answers.push(response);
        if (response.type === "result" && response.id === 2) resolve();
      });
      handle({ type: "predict", id: 1, input: input() });
      handle({ type: "cancel", id: 1 });
      handle({ type: "predict", id: 2, input: input() });
    });
    await settled;
    expect(answers.some((a) => a.id === 1)).toBe(false);
  });

  it("reports a provider module it cannot load", async () => {
    const answer = await new Promise<WorkerResponse>((resolve) => {
      createRequestHandler(resolve)({
        type: "predict",
        id: 3,
        input: input(),
        pilot: {
          url: "data:text/javascript,export const a = 1",
          export: "pilot",
        },
      });
    });
    expect(answer.type).toBe("error");
    if (answer.type === "error") expect(answer.message).toContain("pilot");
  });
});

describe("the client", () => {
  /** A worker in the same thread, with messages delivered on a later tick as a real one delivers them. */
  function fakeWorker(): WorkerLike & { terminated: boolean } {
    const listeners: Array<(event: { data: WorkerResponse }) => void> = [];
    const handle = createRequestHandler((data) =>
      setTimeout(() => {
        for (const l of listeners) l({ data });
      }, 0),
    );
    return {
      terminated: false,
      postMessage: (message: WorkerRequest) =>
        setTimeout(() => handle(message), 0),
      addEventListener: (_type, listener) => {
        listeners.push(listener);
      },
      terminate() {
        this.terminated = true;
      },
    };
  }

  it("resolves with the worker's prediction and reports progress", async () => {
    const client = createPredictionClient(fakeWorker());
    const progress: number[] = [];
    const prediction = await client.predict({
      input: input(),
      onProgress: (done) => progress.push(done),
    });
    expect(prediction?.runs).toHaveLength(9);
    expect(progress).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("answers an older request with nothing once a newer one is made", async () => {
    const client = createPredictionClient(fakeWorker());
    const older = client.predict({ input: input() });
    const newer = client.predict({ input: input() });
    expect(await older).toBeUndefined();
    expect((await newer)?.runs).toHaveLength(9);
  });

  it("ends the worker when disposed", async () => {
    const worker = fakeWorker();
    const client = createPredictionClient(worker);
    const pending = client.predict({ input: input() });
    client.dispose();
    expect(await pending).toBeUndefined();
    expect(worker.terminated).toBe(true);
  });
});
