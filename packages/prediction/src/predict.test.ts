import { value } from "@ksp-gonogo/sitrep-sdk";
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
        inputs: { heading: value("°", 90), clearAltitude: value("m", 2_000) },
      },
    ],
  },
});

describe("choosing the aero model", () => {
  it("flies the stock model, and says so, for aerodynamics no model is registered for", async () => {
    const base = input();
    const prediction = await predict(
      { ...base, craft: { ...base.craft, aerodynamics: "other" } },
      { batches: 0 },
    );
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
      { aeroModels: [other], batches: 1 },
    );
    expect(prediction?.aeroModel).toBe("other");
    expect(prediction?.gaps).not.toContain("aerodynamics-differ");
    expect(configured).toBeGreaterThanOrEqual(9);
  });

  it("says so when a part comes with no drag figures, and flies it with none", async () => {
    const base = input();
    const prediction = await predict(
      {
        ...base,
        craft: {
          ...base.craft,
          parts: base.craft.parts.map((p) =>
            p.name === "fuelTank.long" ? { ...p, dragCube: undefined } : p,
          ),
        },
      },
      { batches: 0 },
    );
    expect(prediction?.gaps).toContain("parts-without-drag");
    expect(prediction?.runs[0].outcome.kind).toBe("impact");
    expect((await predict(base, { batches: 0 }))?.gaps).not.toContain(
      "parts-without-drag",
    );
  });

  it("ends a run where the aero model has no answer", async () => {
    const silent: AeroModel = {
      id: "other",
      configure: () => ({ loads: () => undefined }),
    };
    const base = input();
    const prediction = await predict(
      { ...base, craft: { ...base.craft, aerodynamics: "other" } },
      { aeroModels: [silent], batches: 0 },
    );
    const run = prediction?.runs[0];
    expect(run?.outcome.kind).toBe("flying");
    expect(run?.error).toBe("the aero model has no answer for this flight");
  });
});

describe("the worker", () => {
  it("answers a request with progress for each run, the main run, each batch, and then the end", async () => {
    const answers: WorkerResponse[] = [];
    const done = new Promise<void>((resolve) => {
      const handle = createRequestHandler(
        (response) => {
          answers.push(response);
          if (response.type === "result" || response.type === "error")
            resolve();
        },
        { batches: 2 },
      );
      handle({ type: "predict", id: 7, input: input() });
    });
    await done;
    expect(answers.filter((a) => a.type === "progress")).toHaveLength(17);
    const partials = answers.flatMap((a) => (a.type === "partial" ? [a] : []));
    expect(partials.map((p) => p.runs.map((r) => r.run))).toEqual([
      [0],
      [1, 2, 3, 4, 5, 6, 7, 8],
      [9, 10, 11, 12, 13, 14, 15, 16],
    ]);
    expect(partials.map((p) => p.prediction.planned)).toEqual([17, 17, 17]);
    /* The main run answers before any drawn run is flown. */
    expect(answers[1].type).toBe("partial");
    expect(answers[answers.length - 1]).toEqual({ type: "result", id: 7 });
  });

  it("stops a request that is cancelled while it flies", async () => {
    const answers: WorkerResponse[] = [];
    let handle: (request: WorkerRequest) => void = () => {};
    const settled = new Promise<void>((resolve) => {
      handle = createRequestHandler(
        (response) => {
          answers.push(response);
          if (response.type === "partial" && response.id === 1)
            handle({ type: "cancel", id: 1 });
          if (response.type === "result" && response.id === 2) resolve();
        },
        { batches: 1 },
      );
      handle({ type: "predict", id: 1, input: input() });
      handle({ type: "predict", id: 2, input: input() });
    });
    await settled;
    const first = answers.filter((a) => a.id === 1);
    expect(first.some((a) => a.type === "result")).toBe(false);
    expect(first.filter((a) => a.type === "progress")).toHaveLength(1);
  });

  it("starts the next request when one is cancelled while its pilot waits on a message the page will not answer", async () => {
    const linked = `export const pilot = {
      id: "linked",
      begin: (plan, hand, flying, settings, link) => ({
        covers: new Set(plan.map((s) => s.id)), reached: new Map(), events: [], finished: false,
        step: () => link.send({}).then(() => ({ throttle: 0 })),
      }),
    };`;
    const answers: WorkerResponse[] = [];
    let handle: (request: WorkerRequest) => void = () => {};
    const settled = new Promise<void>((resolve) => {
      handle = createRequestHandler(
        (response) => {
          answers.push(response);
          if (response.type === "pilot-send" && response.id === 1)
            handle({ type: "cancel", id: 1 });
          if (response.type === "result" && response.id === 2) resolve();
        },
        { batches: 0 },
      );
      handle({
        type: "predict",
        id: 1,
        input: input(),
        pilot: {
          url: `data:text/javascript,${encodeURIComponent(linked)}`,
          export: "pilot",
        },
        relayed: true,
      });
      handle({ type: "predict", id: 2, input: input() });
    });
    await settled;
    expect(answers.filter((a) => a.id === 1).map((a) => a.type)).toEqual([
      "pilot-send",
    ]);
  });

  it("gives a cancelled request no result", async () => {
    const answers: WorkerResponse[] = [];
    const settled = new Promise<void>((resolve) => {
      const handle = createRequestHandler(
        (response) => {
          answers.push(response);
          if (response.type === "result" && response.id === 2) resolve();
        },
        { batches: 0 },
      );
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
    const handle = createRequestHandler(
      (data) =>
        setTimeout(() => {
          for (const l of listeners) l({ data });
        }, 0),
      { batches: 1 },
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

  it("resolves with the worker's prediction, reporting progress and the prediction as it grows", async () => {
    const client = createPredictionClient(fakeWorker());
    const progress: number[] = [];
    const grown: number[] = [];
    const mains = new Set<unknown>();
    const prediction = await client.predict({
      input: input(),
      onProgress: (done) => progress.push(done),
      onPartial: (p) => {
        grown.push(p.runs.length);
        mains.add(p.runs[0]).add(p.runs[0].samples);
      },
    });
    /* The main run and its samples are the same objects in every publish and in the answer. */
    expect(mains.size).toBe(2);
    expect(mains.has(prediction?.runs[0])).toBe(true);
    expect(prediction?.runs).toHaveLength(9);
    expect(prediction?.runs.map((r) => r.weight)).toEqual([
      0, 1, 1, 1, 1, 1, 1, 1, 1,
    ]);
    expect(progress).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(grown).toEqual([1, 9]);
  });

  it("hands a linked pilot's messages to the relay, with a batch's runs asking together", async () => {
    /* A pilot that asks the page for its throttle at its first step and flies that throughout. */
    const source = `export const linked = {
      id: "linked",
      begin(plan, hand, flying, settings, link) {
        let command;
        return {
          reached: new Map(), covers: new Set(plan.map((s) => s.id)), events: [],
          finished: false, error: undefined,
          step(s) {
            if (command) return command;
            return link.send({ t: s.t }).then((a) => (command = a));
          },
        };
      },
    };`;
    let inFlight = 0;
    let most = 0;
    const asked: unknown[] = [];
    const client = createPredictionClient(fakeWorker());
    const prediction = await client.predict({
      input: input(),
      pilot: {
        url: `data:text/javascript,${encodeURIComponent(source)}`,
        export: "linked",
      },
      relay: async (message) => {
        asked.push(message);
        most = Math.max(most, ++inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        return { throttle: 0 };
      },
    });
    expect(prediction?.runs).toHaveLength(9);
    expect(asked).toEqual(Array.from({ length: 9 }, () => ({ t: 0 })));
    expect(most).toBe(8);
  });

  it("flies a run again in full when asked, during the prediction and after it, and answers the same object each time", async () => {
    const client = createPredictionClient(fakeWorker());
    expect(await client.full(1)).toBeUndefined();
    let early: Promise<unknown> | undefined;
    const prediction = await client.predict({
      input: input(),
      onPartial: (p) => {
        if (p.runs.length === 1) early = client.full(5);
      },
    });
    const during = await early;
    const after = await client.full(5);
    expect(after).toBe(during);
    expect(after?.run).toBe(5);
    expect(after?.samples.length).toBeGreaterThan(0);
    expect(after?.track).toEqual(prediction?.runs[5].track);
    expect(after?.outcome).toEqual(prediction?.runs[5].outcome);
    expect((await client.full(0))?.samples).toEqual(
      prediction?.runs[0].samples,
    );
    expect(await client.full(9)).toBeUndefined();
    /* A newer prediction answers what the older one still owed with nothing. */
    const owed = client.full(6);
    const newer = client.predict({ input: input() });
    expect(await owed).toBeUndefined();
    client.cancel();
    expect(await newer).toBeUndefined();
    expect(await client.full(1)).toBeUndefined();
  });

  it("answers a cancelled request with nothing", async () => {
    const client = createPredictionClient(fakeWorker());
    const pending = client.predict({ input: input() });
    client.cancel();
    expect(await pending).toBeUndefined();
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
