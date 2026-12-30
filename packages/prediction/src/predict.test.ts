import { value } from "@ksp-gonogo/sitrep-sdk";
import { stockAero } from "./aero/stock";
import { createPredictionClient, type WorkerLike } from "./client";
import { flyRun, predict } from "./predict";
import type { AeroModel, Pilot } from "./providers";
import { recordedCraft } from "./test/fixtures";
import { inOrbit } from "./test/inOrbit";
import { keplerSource } from "./testing/keplerPaths";
import type { PlanStep, PredictionInput } from "./types";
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

/** The same craft and plan already in flight, for a test of how the drawn runs are flown that a pilot left on the pad would cut to its main run. */
const aloft = (): PredictionInput => inOrbit(input().plan.steps);

/** Seconds of flight each run is flown for in a test of how runs are asked for and answered, where how a flight ends proves nothing. */
const BRIEF = 12;

describe("choosing the aero model", () => {
  it("flies no model for aerodynamics no model is registered for, rather than the stock one", async () => {
    const base = input();
    await expect(
      predict(
        { ...base, craft: { ...base.craft, aerodynamics: "other" } },
        { batches: 0 },
      ),
    ).rejects.toThrow(/no aero model flies/);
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
      { aero: other, batches: 1, maxTime: BRIEF },
    );
    expect(prediction?.aeroModel).toBe("other");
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
    expect(
      (await predict(base, { batches: 0, maxTime: BRIEF }))?.gaps,
    ).not.toContain("parts-without-drag");
  });

  it("ends a run where the aero model has no answer", async () => {
    const silent: AeroModel = {
      id: "other",
      configure: () => ({ loads: () => undefined }),
    };
    const base = input();
    const prediction = await predict(
      { ...base, craft: { ...base.craft, aerodynamics: "other" } },
      { aero: silent, batches: 0 },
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
      handle({ type: "predict", id: 7, input: input(), maxTime: BRIEF });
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
    const main = answers.findIndex((a) => a.type === "partial");
    expect(
      answers.slice(0, main).every((a) => a.type !== "flown" || a.run === 0),
    ).toBe(true);
    expect(answers.filter((a) => a.type === "flown" && a.ended)).toHaveLength(
      17,
    );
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
      handle({ type: "predict", id: 1, input: input(), maxTime: BRIEF });
      handle({ type: "predict", id: 2, input: input(), maxTime: BRIEF });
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
        maxTime: BRIEF,
        pilot: {
          url: `data:text/javascript,${encodeURIComponent(linked)}`,
          export: "pilot",
        },
        relayed: true,
      });
      handle({ type: "predict", id: 2, input: input(), maxTime: BRIEF });
    });
    await settled;
    expect(answers.filter((a) => a.id === 1).map((a) => a.type)).toEqual([
      "pilot-send",
      "cancelled",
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
      handle({ type: "predict", id: 1, input: input(), maxTime: BRIEF });
      handle({ type: "cancel", id: 1 });
      handle({ type: "predict", id: 2, input: input(), maxTime: BRIEF });
    });
    await settled;
    expect(answers.filter((a) => a.id === 1).map((a) => a.type)).toEqual([
      "cancelled",
    ]);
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
  function fakeWorker(): WorkerLike & {
    terminated: boolean;
    ended: Promise<void>;
  } {
    const listeners: Array<(event: { data: WorkerResponse }) => void> = [];
    let end = () => {};
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    const handle = createRequestHandler(
      (data) =>
        setTimeout(() => {
          for (const l of listeners) l({ data });
        }, 0),
      { batches: 1 },
    );
    return {
      terminated: false,
      ended,
      postMessage: (message: WorkerRequest) =>
        setTimeout(() => handle(message), 0),
      addEventListener: (_type, listener) => {
        listeners.push(listener);
      },
      terminate() {
        this.terminated = true;
        end();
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
      maxTime: BRIEF,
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

  it("reports each run's seconds of flight as it flies, and once more when it has ended", async () => {
    const client = createPredictionClient(fakeWorker());
    const flown: [number, number, boolean][] = [];
    const prediction = await client.predict({
      input: input(),
      maxTime: BRIEF,
      onFlown: (run, seconds, ended) => flown.push([run, seconds, ended]),
    });
    const ends = flown.filter(([, , ended]) => ended);
    expect(ends.map(([run]) => run).sort((a, b) => a - b)).toEqual(
      prediction?.runs.map((r) => r.run ?? 0),
    );
    for (const [run, last] of ends) {
      const seconds = flown
        .filter(([n, , e]) => n === run && !e)
        .map(([, s]) => s);
      expect(seconds.length).toBeGreaterThan(1);
      expect(seconds).toEqual([...seconds].sort((a, b) => a - b));
      expect(seconds.at(-1)).toBe(last);
      expect(flown.filter(([n]) => n === run).at(-1)?.[2]).toBe(true);
    }
  });

  it("hands a linked pilot's messages to the relay, with a batch's runs asking together", async () => {
    /* A pilot that asks the page for its throttle at its first step, flies it for one step more and ends the run. */
    const source = `export const linked = {
      id: "linked",
      begin(plan, hand, flying, settings, link) {
        let command;
        return {
          reached: new Map(), covers: new Set(plan.map((s) => s.id)), events: [],
          finished: false, error: undefined,
          step(s) {
            if (command) {
              this.finished = true;
              return command;
            }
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
      input: aloft(),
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

  /* What Node reports as a rejection nothing handled, while `body` runs and for the turns after it. */
  async function unhandledDuring(body: () => Promise<unknown>) {
    const seen: unknown[] = [];
    const note = (reason: unknown) => seen.push(reason);
    const others = process.listeners("unhandledRejection");
    process.removeAllListeners("unhandledRejection");
    process.on("unhandledRejection", note);
    try {
      await body();
      await new Promise((r) => setTimeout(r, 5));
    } finally {
      process.off("unhandledRejection", note);
      for (const other of others) process.on("unhandledRejection", other);
    }
    return seen;
  }

  /* Asks the link at every step, so the runs of a batch stop at different moments once their answers stop coming. */
  const asking: Pilot = {
    id: "asking",
    begin: (plan, _hand, _flying, _settings, link) => ({
      reached: new Map(),
      covers: new Set(plan.map((s) => s.id)),
      events: [],
      finished: false,
      error: undefined,
      step: () => {
        if (!link) throw new Error("no link");
        return link.send({}).then(() => ({ throttle: 0 }));
      },
    }),
  };

  it("leaves no rejection unhandled when it is cancelled while a batch's runs stop at different moments", async () => {
    let cancelled = false;
    /* The main run asks alone, so more than one at once is a batch of drawn runs. */
    let asks = 0;
    const unhandled = await unhandledDuring(async () => {
      const answer = await predict(aloft(), {
        batches: 1,
        maxTime: BRIEF,
        pilot: asking,
        cancelled: () => cancelled,
        link: {
          send: async () => {
            const delay = asks++ * 4;
            if (asks > 1) cancelled = true;
            await new Promise((r) => setTimeout(r, delay));
            asks--;
            return {};
          },
        },
      });
      expect(answer).toBeUndefined();
    });
    expect(cancelled).toBe(true);
    expect(unhandled).toEqual([]);
  });

  it("fails with what a run threw, once, when the batch's other runs are still flying", async () => {
    let begun = 0;
    const unhandled = await unhandledDuring(async () => {
      await expect(
        predict(aloft(), {
          batches: 1,
          maxTime: BRIEF,
          pilot: {
            ...asking,
            begin: (...given) => {
              if (++begun === 3) throw new Error("the pilot would not start");
              return asking.begin(...given);
            },
          },
          link: {
            send: () => new Promise((r) => setTimeout(() => r({}), 2)),
          },
        }),
      ).rejects.toThrow("the pilot would not start");
    });
    expect(unhandled).toEqual([]);
  });

  /*
   * A pilot whose runs each hold a session outside the app, as a pilot that
   * flies in the game does: opened at the first step under a key of the run's
   * own, asked at every step after, and let go when the run is closed.
   */
  const SESSION_PILOT = `let next = 1;
    export const sessions = {
      id: "sessions",
      begin(plan, hand, flying, settings, link) {
        const key = settings + "-" + next++;
        let opened = false;
        let asks = 0;
        return {
          reached: new Map(), covers: new Set(plan.map((s) => s.id)), events: [],
          finished: false, error: undefined, cannotFollow: undefined,
          step(s) {
            if (!opened) {
              opened = true;
              return link.send({ op: "open", key }).then(
                () => ({ throttle: 0 }),
                (e) => { this.cannotFollow = e.message; return { throttle: 0 }; },
              );
            }
            if (++asks > 3) {
              this.finished = true;
              return { throttle: 0 };
            }
            return link.send({ op: "ask", key }).then(() => ({ throttle: 0 }));
          },
          close() {
            if (opened) link.send({ op: "close", key }).catch(() => {});
          },
        };
      },
    };`;

  /*
   * What holds the sessions: at most `limit` at once, each open and ask
   * answered a little later, and an open past the limit refused. The asks of
   * the pilot settings given to `hold` are left unanswered until the next
   * `hold` or `release`, so a test can act while those runs are certain to be
   * in flight. `until` resolves once a message has left the host as asked,
   * however slow the machine running the test is.
   */
  function sessionHost(limit: number) {
    const open = new Set<string>();
    const closed = new Set<string>();
    let held: string | undefined;
    const parked: (() => void)[] = [];
    const waiting: (() => void)[] = [];
    const changed = () => {
      for (const check of waiting.splice(0)) check();
    };
    const host = {
      open,
      opens: 0,
      refused: 0,
      until: (holds: () => boolean) =>
        new Promise<void>((resolve) => {
          const check = () => {
            if (holds()) resolve();
            else waiting.push(check);
          };
          check();
        }),
      /* The op of every message the relay was given, in order. */
      ops: [] as string[],
      hold: (settings: string) => {
        host.release();
        held = `${settings}-`;
      },
      release: () => {
        held = undefined;
        for (const answer of parked.splice(0)) answer();
      },
      relay: async (message: unknown): Promise<unknown> => {
        const field = (name: string): string =>
          typeof message === "object" && message !== null
            ? String(Reflect.get(message, name))
            : "";
        const op = field("op");
        const key = field("key");
        host.ops.push(op);
        if (op === "close") {
          closed.add(key);
          open.delete(key);
          changed();
          return {};
        }
        changed();
        await new Promise((r) => setTimeout(r, 2));
        if (op !== "open") {
          if (held !== undefined && key.startsWith(held))
            await new Promise<void>((r) => parked.push(r));
          return {};
        }
        /* A session closed before its open was answered is never held. */
        if (closed.has(key)) return {};
        if (open.size >= limit) {
          host.refused++;
          changed();
          throw new Error("every session is in use");
        }
        host.opens++;
        open.add(key);
        changed();
        return {};
      },
    };
    return host;
  }

  const sessionPilot = {
    url: `data:text/javascript,${encodeURIComponent(SESSION_PILOT)}`,
    export: "sessions",
  };

  it("closes every run of a prediction, so several made in quick succession lose no run to sessions left open", async () => {
    /* Room for the runs of one prediction in flight and a few more, and nowhere near the runs of six. */
    const host = sessionHost(12);
    const client = createPredictionClient(fakeWorker());
    const made: Promise<unknown>[] = [];
    let last: Awaited<ReturnType<typeof client.predict>>;
    for (let i = 0; i < 6; i++) {
      const asked = client.predict({
        input: aloft(),
        pilot: sessionPilot,
        pilotSettings: `p${i}`,
        relay: host.relay,
      });
      made.push(asked);
      if (i === 5) {
        host.release();
        last = await asked;
        break;
      }
      /* The next is made once a run of this one has opened, and before any can end. */
      const before = host.opens;
      host.hold(`p${i}`);
      await host.until(() => host.opens > before);
    }
    expect((await Promise.all(made)).slice(0, 5)).toEqual(
      Array.from({ length: 5 }, () => undefined),
    );
    expect(host.refused).toBe(0);
    expect(last?.runs).toHaveLength(9);
    expect(last?.runs.filter((r) => r.error !== undefined)).toEqual([]);
    /* The closes of the last runs are still on their way to the page when the prediction is answered. */
    await host.until(() => host.open.size === 0);
    expect(host.opens).toBeGreaterThan(9);
  });

  it("closes a run asked for in full that is still flying when the next prediction starts", async () => {
    const host = sessionHost(40);
    const client = createPredictionClient(fakeWorker());
    const request = {
      input: aloft(),
      pilot: sessionPilot,
      pilotSettings: "p",
      relay: host.relay,
    };
    await client.predict(request);
    await host.until(() => host.open.size === 0);
    host.hold("p");
    const full = client.full(1);
    await host.until(() => host.open.size === 1);
    /* As a pool does with its first worker, which goes on to its next batch while the run flies. */
    const asked = client.predict({ ...request, pilotSettings: "q" });
    host.release();
    const next = await asked;
    expect(next?.runs).toHaveLength(9);
    expect(await full).toBeUndefined();
    await host.until(() => host.open.size === 0);
    expect(host.refused).toBe(0);
  });

  /* A pilot whose answers stand for seconds of flight and are then reviewed over the link, for as long as the run flies. */
  const REVIEWED_PILOT = `let next = 1;
    export const reviewed = {
      id: "reviewed",
      begin(plan, hand, flying, settings, link) {
        const key = settings + "-" + next++;
        let opened = false;
        return {
          reached: new Map(), covers: new Set(plan.map((s) => s.id)), events: [],
          finished: false, error: undefined, cannotFollow: undefined,
          step() {
            if (opened) return { throttle: 0, ahead: 5 };
            opened = true;
            return link.send({ op: "open", key }).then(() => ({ throttle: 0, ahead: 5 }));
          },
          review() {
            return link.send({ op: "review", key }).then(() => ({ held: 1e9 }));
          },
          close() {
            if (opened) link.send({ op: "close", key }).catch(() => {});
          },
        };
      },
    };`;

  it("sends nothing but each run's close once a prediction is cancelled, however long its runs would have flown", async () => {
    const host = sessionHost(12);
    const client = createPredictionClient(fakeWorker());
    host.hold("p");
    void client.predict({
      input: input(),
      pilot: {
        url: `data:text/javascript,${encodeURIComponent(REVIEWED_PILOT)}`,
        export: "reviewed",
      },
      pilotSettings: "p",
      relay: host.relay,
    });
    await host.until(() => host.ops.includes("review"));
    const before = host.ops.length;
    client.cancel();
    host.release();
    await host.until(() => host.open.size === 0);
    /* Time for anything a run still flying would send. */
    await new Promise((r) => setTimeout(r, 50));
    const after = host.ops.slice(before);
    expect(after.length).toBeGreaterThan(0);
    expect(after.filter((op) => op !== "close")).toEqual([]);
  });

  it("closes the runs in flight when the client is disposed, and only then ends the worker", async () => {
    const host = sessionHost(12);
    const worker = fakeWorker();
    const client = createPredictionClient(worker);
    host.hold("p");
    void client.predict({
      input: input(),
      pilot: sessionPilot,
      pilotSettings: "p",
      relay: host.relay,
    });
    await host.until(() => host.open.size > 0);
    client.dispose();
    expect(worker.terminated).toBe(false);
    host.release();
    await worker.ended;
    expect([...host.open]).toEqual([]);
  });

  it("flies a run again in full when asked, during the prediction and after it, and answers the same object each time", async () => {
    const client = createPredictionClient(fakeWorker());
    expect(await client.full(1)).toBeUndefined();
    let early: Promise<unknown> | undefined;
    const prediction = await client.predict({
      input: input(),
      maxTime: BRIEF,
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
    const newer = client.predict({ input: input(), maxTime: BRIEF });
    expect(await owed).toBeUndefined();
    client.cancel();
    expect(await newer).toBeUndefined();
    expect(await client.full(1)).toBeUndefined();
  });

  it("answers a cancelled request with nothing", async () => {
    const client = createPredictionClient(fakeWorker());
    const pending = client.predict({ input: input(), maxTime: BRIEF });
    client.cancel();
    expect(await pending).toBeUndefined();
  });

  it("answers an older request with nothing once a newer one is made", async () => {
    const client = createPredictionClient(fakeWorker());
    const older = client.predict({ input: input(), maxTime: BRIEF });
    const newer = client.predict({ input: input(), maxTime: BRIEF });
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

describe("a drawn run's track", () => {
  /*
   * Each flight here begins in orbit. How the track is cut and where a coast
   * ends are decided on the coast, so no flight flies the climb to orbit.
   */
  const coast = (seconds: number): PlanStep => ({
    id: "wait",
    kind: "wait",
    inputs: { duration: value("s", seconds) },
  });
  const options = { paths: keplerSource, batches: 1 };
  const flown = async (steps: PlanStep[]) => {
    const i = inOrbit(steps);
    /* One drawn run is the one compared. */
    const prediction = await predict(i, {
      ...options,
      runs: [0, 1],
      asRunsEnd: true,
    });
    if (!prediction) throw new Error("cancelled");
    const whole = await flyRun(i, 1, options);
    if (!whole) throw new Error("no drawn run");
    return { prediction, whole };
  };

  it("is cut to at most 4,000 points, evenly in time from its first point to its last, on a flight that coasts for days", async () => {
    const { prediction, whole } = await flown([coast(43_200)]);
    const [main, drawn] = prediction.runs;
    expect(main.track.length).toBeGreaterThan(4_000);
    expect(whole.track.length).toBeGreaterThan(4_000);
    expect(drawn.track.length).toBeLessThanOrEqual(4_000);
    expect(drawn.track[0]).toEqual(whole.track[0]);
    expect(drawn.track.at(-1)).toEqual(whole.track.at(-1));
    /* Every point kept is one the run flew, and none is further from the last kept than its share of the flight and one step of the track. */
    const flownAt = new Set(whole.track.map((p) => p.t));
    expect(drawn.track.every((p) => flownAt.has(p.t))).toBe(true);
    const span = (whole.track.at(-1)?.t ?? 0) - whole.track[0].t;
    const step = Math.max(
      ...whole.track.slice(1).map((p, i) => p.t - whole.track[i].t),
    );
    const gaps = drawn.track.slice(1).map((p, i) => p.t - drawn.track[i].t);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(span / 3_998 + step);
  });

  it("ends a days-long coast where the same run flown again in full does, for every drawn run, whatever moment each begins its coast at", async () => {
    /* A short burn first, which each drawn run ends at a moment of its own. */
    const i = inOrbit([
      {
        id: "node-1",
        kind: "burn",
        inputs: {
          at: value("s", 60),
          prograde: value("m/s", 35),
          normal: value("m/s", 0),
          radial: value("m/s", 0),
        },
      },
      coast(64_800),
    ]);
    /* Of drawn runs 1 and 3, one begins its coast in the first half of a second and the other does not. */
    const prediction = await predict(i, {
      ...options,
      runs: [1, 3],
      asRunsEnd: true,
    });
    const drawn = prediction?.runs ?? [];
    expect(drawn.map((r) => r.run)).toEqual([1, 3]);
    /* A full recording stops at its samples as well as at the points of its track, and a coast that begins in the first half of a second has a sample due before its next point. */
    const outOfStep = new Set<boolean>();
    for (const run of drawn) {
      const whole = await flyRun(i, run.run, options);
      expect(whole?.track.length).toBeGreaterThan(4_000);
      const begins = whole?.coasts?.at(-1)?.t ?? 0;
      const into = begins - Math.floor(begins);
      outOfStep.add(into > 0.01 && into < 0.5);
      const flownAt = new Map(whole?.track.map((p) => [p.t, p]));
      expect(run.track.map((p) => flownAt.get(p.t))).toEqual(run.track);
      expect(run.outcome).toEqual(whole?.outcome);
    }
    expect([...outOfStep].sort()).toEqual([false, true]);
  });

  it("is the whole track the run flew on a flight short enough", async () => {
    const { prediction, whole } = await flown([coast(3_000)]);
    expect(whole.track.length).toBeLessThan(4_000);
    expect(prediction.runs[1].track).toEqual(whole.track);
  });
});

describe("drawn runs flown together", () => {
  /* A flight that asks the provider for its path again and again: a short burn in orbit and a coast of hours after it. */
  const coasting = (): PredictionInput =>
    inOrbit([
      {
        id: "node-1",
        kind: "burn",
        inputs: {
          at: value("s", 60),
          prograde: value("m/s", 35),
          normal: value("m/s", 0),
          radial: value("m/s", 0),
        },
      },
      { id: "wait", kind: "wait", inputs: { duration: value("s", 20_000) } },
    ]);
  const SHARE = Array.from({ length: 16 }, (_, i) => i + 1);

  /** Flies the share with `how`, counting the requests its provider is sent and how many of them were out when the first run ended. */
  const flown = async (how: { atOnce?: number; askAfter?: number }) => {
    let requests = 0;
    let atFirst: number | undefined;
    const prediction = await predict(coasting(), {
      paths: {
        paths: (asks) => {
          requests += 1;
          return keplerSource.paths(asks);
        },
      },
      batches: 2,
      runs: SHARE,
      asRunsEnd: true,
      ...how,
      onPartial: () => {
        atFirst ??= requests;
      },
    });
    return { runs: prediction?.runs, requests, atFirst: atFirst ?? requests };
  };

  it("flies every run the same a batch at a time, a whole share at once, and a share begun two runs at a time", async () => {
    const batched = await flown({});
    const share = await flown({ atOnce: SHARE.length });
    const begun = await flown({ atOnce: SHARE.length, askAfter: 2 });
    expect(batched.runs).toHaveLength(SHARE.length);
    expect(share.runs).toEqual(batched.runs);
    expect(begun.runs).toEqual(batched.runs);
    /* A share whose runs all begin before any asks sends the provider fewer requests than its batches do. */
    expect(share.requests).toBeLessThan(batched.requests);
    /* Begun two at a time, its first run has ended before most of the share's requests are sent. */
    expect(share.atFirst).toBeGreaterThan(share.requests * 0.5);
    expect(begun.atFirst).toBeLessThan(begun.requests * 0.5);
  });

  it("stops a whole share within a run or two of a cancel, where the runs compute without asking the provider anything", async () => {
    let cancelled = false;
    let ended = 0;
    setTimeout(() => {
      cancelled = true;
    }, 0);
    const prediction = await predict(aloft(), {
      batches: 8,
      runs: Array.from({ length: 64 }, (_, i) => i + 1),
      asRunsEnd: true,
      atOnce: 64,
      maxTime: 240,
      cancelled: () => cancelled,
      onProgress: (done) => {
        ended = done;
      },
    });
    expect(prediction).toBeUndefined();
    expect(ended).toBeLessThan(16);
  });

  it("has no answer when it is cancelled after every run of a share has started", async () => {
    /* Cancelled at each moment from the first look to one past the last run's start. */
    for (const looks of [1, 2, 3, 5, 8]) {
      let asked = 0;
      const prediction = await predict(aloft(), {
        batches: 1,
        runs: [1, 2, 3, 4],
        asRunsEnd: true,
        atOnce: 4,
        maxTime: 240,
        cancelled: () => ++asked > looks,
      });
      expect(prediction).toBeUndefined();
    }
  });
});

describe("a main run that never leaves the pad", () => {
  const grounded = (): PredictionInput => ({
    ...recordedCraft(),
    plan: {
      steps: [
        {
          id: "hold",
          kind: "wait",
          inputs: { until: "time elapsed", duration: value("s", 5) },
        },
      ],
    },
  });

  it("is flown alone, as every draw rests on the pad the same", async () => {
    const progress: [number, number][] = [];
    const prediction = await predict(grounded(), {
      batches: 2,
      maxTime: BRIEF,
      onProgress: (done, of) => progress.push([done, of]),
    });
    expect(prediction?.planned).toBe(1);
    expect(prediction?.runs.map((r) => r.run)).toEqual([0]);
    expect(progress).toEqual([[1, 17]]);
  });

  it("is followed by its drawn runs when its engine burns and cannot lift it", async () => {
    const base = input();
    const heavy: PredictionInput = {
      ...base,
      craft: {
        ...base.craft,
        parts: base.craft.parts.map((p) => ({
          ...p,
          dryMass: p.dryMass * 100,
        })),
      },
    };
    const prediction = await predict(heavy, { batches: 1, maxTime: BRIEF });
    expect(prediction?.runs[0]?.apex.altitude).toBeLessThan(
      (prediction?.runs[0]?.track[0]?.altitude ?? 0) + 1,
    );
    expect(prediction?.planned).toBe(9);
  });

  it("is followed by its drawn runs once the craft lifts off", async () => {
    const prediction = await predict(input(), { batches: 1, maxTime: BRIEF });
    expect(prediction?.planned).toBe(9);
    expect(prediction?.runs).toHaveLength(9);
  });
});
