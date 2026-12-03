import { stockAero } from "./aero/stock";
import { planPilot } from "./pilot/planPilot";
import type { Pilot, PilotCommand } from "./providers";
import { simulate } from "./simulate";
import { munCraft, twoStageCraft } from "./test/fixtures";
import { plane } from "./test/plane";
import { remoteOf } from "./test/remotePilot";
import { stockSystem } from "./test/system";
import { twoStagePilot } from "./test/twoStagePilot";
import { keplerPaths } from "./testing/keplerPaths";

const input = () => ({ ...twoStageCraft(), plan: { steps: [] } });

describe("a pilot whose answers are reviewed after the prediction flies ahead", () => {
  it("flies exactly the run the same pilot flies when asked every step", async () => {
    const asked = await simulate(input(), {
      aero: stockAero,
      pilot: twoStagePilot,
    });
    for (const ahead of [0.5, 3, 30]) {
      const remote = remoteOf(twoStagePilot, ahead);
      const windowed = await simulate(input(), {
        aero: stockAero,
        pilot: remote.pilot,
      });
      expect(windowed).toEqual(asked);
    }
  });

  it("flies a take-off from a runway exactly as when asked every step", async () => {
    const craft = plane();
    const pilot = planPilot(craft.body, craft.system);
    const asked = await simulate(plane(), { aero: stockAero, pilot });
    expect(asked.takeoff?.rotated).toBe(true);
    for (const ahead of [0.5, 3, 30]) {
      const remote = remoteOf(pilot, ahead);
      const windowed = await simulate(plane(), {
        aero: stockAero,
        pilot: remote.pilot,
      });
      expect(windowed).toEqual(asked);
    }
  });

  it("is asked for far fewer reviews than the run has steps", async () => {
    const remote = remoteOf(twoStagePilot, 30);
    const run = await simulate(input(), {
      aero: stockAero,
      pilot: remote.pilot,
    });
    const steps = run.outcome.t / 0.02;
    expect(remote.runs[0].reviews).toBeGreaterThan(0);
    expect(remote.runs[0].reviews).toBeLessThan(steps / 50);
  });

  it("is shown every tick of a coast, and lights on the tick it asks to", async () => {
    const shown: number[] = [];
    const lightAt = 30.34;
    const script: Pilot = {
      id: "script",
      begin: () => ({
        covers: new Set<string>(),
        reached: new Map(),
        events: [],
        error: undefined,
        get finished() {
          return (shown.at(-1) ?? 0) > 40;
        },
        step: (s) => {
          shown.push(s.t);
          if (s.t < lightAt - 1e-6) return { throttle: 0 };
          return { throttle: 1 };
        },
      }),
    };
    const base = munCraft();
    const run = await simulate(
      {
        ...base,
        system: stockSystem(77_560),
        start: {
          position: [700_000, 0, 0],
          velocity: [0, Math.sqrt(3_531_600_000_000 / 700_000), 0],
          stage: 1,
        },
        plan: { steps: [] },
      },
      {
        aero: stockAero,
        paths: keplerPaths,
        pilot: remoteOf(script, 3).pilot,
        sampleInterval: 0.02,
      },
    );
    const gaps = shown.slice(1).map((t, i) => t - shown[i]);
    expect(Math.max(...gaps)).toBeLessThan(0.021);
    /* The last sample at the mass the coast began with is the moment the burn starts. */
    const whole = run.samples[0].propulsion.totalMass;
    const unburnt = run.samples.filter((s) => s.propulsion.totalMass === whole);
    expect(unburnt.at(-1)?.t).toBeCloseTo(lightAt, 6);
  });
});

describe("a pilot whose link fails part way through a run", () => {
  /* `twoStagePilot` flown three seconds at a time, with `fail` given each run to break as it is made. */
  const failing = (
    fail: (run: ReturnType<typeof remoteOf>["runs"][0]) => void,
  ) => {
    const remote = remoteOf(twoStagePilot, 3);
    const pilot: Pilot = {
      id: "failing",
      begin(...given) {
        const run = remote.pilot.begin(...given);
        fail(remote.runs[remote.runs.length - 1]);
        return run;
      },
    };
    return { pilot, remote };
  };

  it("ends the run at the review that could not be had, with why, and flies nothing after it", async () => {
    const reviewedAt: number[] = [];
    let last = 0;
    const { pilot, remote } = failing((run) => {
      const step = run.step.bind(run);
      const review = run.review.bind(run);
      run.step = (state) => {
        last = state.t;
        return step(state);
      };
      run.review = () => {
        reviewedAt.push(last);
        if (reviewedAt.length === 3)
          return Promise.reject(new Error("the pilot did not answer"));
        return review();
      };
    });
    const run = await simulate(input(), { aero: stockAero, pilot });
    expect(reviewedAt).toHaveLength(3);
    expect(remote.runs[0].reviews).toBe(2);
    expect(run.error).toBe("the pilot did not answer");
    expect(run.outcome.kind).toBe("flying");
    const failedAt = reviewedAt[2];
    /* The review is asked for at the step after the last the pilot answered. */
    const end = failedAt + 0.02 + 1e-9;
    expect(run.outcome.t).toBeLessThanOrEqual(end);
    expect(Math.max(...run.samples.map((s) => s.t))).toBeLessThanOrEqual(end);
    expect(Math.max(...run.track.map((p) => p.t))).toBeLessThanOrEqual(end);
  });

  it("ends the run at the answer that could not be had, with why, and flies nothing after it", async () => {
    let asked = 0;
    let failedAt = 0;
    const { pilot } = failing((run) => {
      const step = run.step.bind(run);
      run.step = (state) => {
        if (++asked !== 200) return step(state);
        failedAt = state.t;
        return Promise.reject<PilotCommand>(
          new Error("the pilot did not answer"),
        );
      };
    });
    const run = await simulate(input(), { aero: stockAero, pilot });
    expect(asked).toBe(200);
    expect(run.error).toBe("the pilot did not answer");
    expect(run.outcome).toEqual({ kind: "flying", t: failedAt });
    expect(Math.max(...run.samples.map((s) => s.t))).toBeLessThanOrEqual(
      failedAt,
    );
    expect(Math.max(...run.track.map((p) => p.t))).toBeLessThanOrEqual(
      failedAt,
    );
  });
});
