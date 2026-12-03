import { describe, expect, it } from "vitest";
import type { Pilot, PilotCommand, PilotRun, PilotState } from "../providers";
import type { PlanStep } from "../types";
import { handOver } from "./handOver";

const step = (id: string, kind: string): PlanStep => ({
  id,
  kind,
  inputs: {},
});

/** A pilot that covers the steps of the given kinds, flies for `ticks` asks and then finishes. */
function scripted(
  id: string,
  kinds: readonly string[],
  ticks: number,
  log: string[],
): Pilot {
  return {
    id,
    begin(plan, _hand, flying) {
      const covers = new Set(
        plan.filter((s) => kinds.includes(s.kind)).map((s) => s.id),
      );
      let asked = 0;
      const run = {
        reached: new Map<string, number>(),
        covers,
        events: [],
        error: undefined,
        get finished() {
          return asked >= ticks;
        },
        step(state: PilotState): PilotCommand {
          asked += 1;
          log.push(`${id}@${state.t}${flying ? " flying" : ""}`);
          if (asked >= ticks)
            for (const c of covers) run.reached.set(c, state.t);
          return { throttle: id === "lead" ? 1 : 0.5 };
        },
      } satisfies PilotRun;
      return run;
    },
  };
}

const at = (t: number) => ({ t }) as PilotState;

describe("handOver", () => {
  it("asks the lead until it finishes, then the second from flight over the plan the lead left", () => {
    const log: string[] = [];
    const plan = [step("a", "ascent"), step("b", "transfer")];
    const lead = scripted("lead", ["ascent"], 2, log);
    const rest: Pilot = {
      id: "rest",
      begin(steps, _hand, flying) {
        log.push(`begin rest ${steps.map((s) => s.id).join(",")} ${flying}`);
        return scripted("rest", ["transfer"], 1, log).begin(
          steps,
          undefined,
          flying,
        );
      },
    };
    const run = handOver(lead, rest).begin(plan);
    expect([...run.covers].sort()).toEqual(["a", "b"]);
    expect(run.finished).toBe(false);
    run.step(at(0));
    run.step(at(1));
    run.step(at(2));
    expect(log).toEqual([
      "begin rest b true",
      "lead@0",
      "lead@1",
      "rest@2 flying",
    ]);
    expect(run.finished).toBe(true);
    expect([...run.reached]).toEqual([
      ["a", 1],
      ["b", 2],
    ]);
  });

  it("leaves a plan the lead covers nothing of to the second pilot, from the pad", () => {
    const log: string[] = [];
    const lead = scripted("lead", ["ascent"], 1, log);
    const rest = scripted("rest", ["transfer"], 1, log);
    const run = handOver(lead, rest).begin([step("b", "transfer")]);
    run.step(at(0));
    expect(log).toEqual(["rest@0"]);
  });

  it("keeps the events of a lead that covers nothing, beside the second pilot's own", () => {
    const lead: Pilot = {
      id: "lead",
      begin: () => ({
        reached: new Map(),
        covers: new Set(),
        events: [{ t: 0, kind: "note", text: "why", step: "b" }],
        error: undefined,
        finished: true,
        step: () => ({ throttle: 0 }),
      }),
    };
    const rest = scripted("rest", ["transfer"], 1, []);
    const run = handOver(lead, rest).begin([step("b", "transfer")]);
    expect(run.events).toEqual([
      { t: 0, kind: "note", text: "why", step: "b" },
    ]);
    expect(run.covers.has("b")).toBe(true);
  });

  it("ends the run with the lead's error and never asks the second", () => {
    const log: string[] = [];
    const failing: Pilot = {
      id: "lead",
      begin: () => ({
        reached: new Map(),
        covers: new Set(["a"]),
        events: [],
        finished: false,
        error: "Autopilot 9.9 is not modelled",
        step: () => ({ throttle: 0 }),
      }),
    };
    const rest = scripted("rest", ["transfer"], 1, log);
    const run = handOver(failing, rest).begin([
      step("a", "ascent"),
      step("b", "transfer"),
    ]);
    expect(run.error).toBe("Autopilot 9.9 is not modelled");
    expect(run.finished).toBe(false);
  });

  it("flies a step the lead covers in the middle of the plan, with core's own before and after it", () => {
    const log: string[] = [];
    const plan = [
      step("a", "ascent"),
      step("k", "script"),
      step("b", "transfer"),
    ];
    const lead = scripted("lead", ["script"], 1, log);
    const begun: string[] = [];
    const core: Pilot = {
      id: "core",
      begin(steps, _hand, flying) {
        begun.push(`${steps.map((s) => s.id).join(",")} ${flying}`);
        return scripted("core", ["ascent", "transfer"], 1, log).begin(
          steps,
          undefined,
          flying,
        );
      },
    };
    const run = handOver(lead, core).begin(plan);
    expect(begun).toEqual(["a false", "b true"]);
    run.step(at(0));
    run.step(at(1));
    run.step(at(2));
    expect(log).toEqual(["core@0", "lead@1", "core@2 flying"]);
    expect(run.finished).toBe(true);
    expect([...run.reached].sort()).toEqual([
      ["a", 0],
      ["b", 2],
      ["k", 1],
    ]);
  });

  it("asks a pilot that flies alongside through core's steps too, and flies the controls it does not leave", () => {
    const plan = [step("boot", "boot"), step("a", "ascent")];
    const lead: Pilot = {
      id: "script",
      alongside: true,
      begin: () => ({
        reached: new Map([["boot", 0]]),
        covers: new Set(["boot"]),
        events: [],
        finished: false,
        error: undefined,
        step: () => ({ throttle: 0.3, leaves: ["attitude"], stage: 1 }),
      }),
    };
    const core: Pilot = {
      id: "core",
      begin: () => ({
        reached: new Map(),
        covers: new Set(["a"]),
        events: [],
        finished: false,
        error: undefined,
        step: () => ({
          throttle: 1,
          attitude: { kind: "heading", heading: 90, pitch: 80 },
        }),
      }),
    };
    const run = handOver(lead, core).begin(plan);
    expect(run.step(at(0))).toEqual({
      throttle: 0.3,
      attitude: { kind: "heading", heading: 90, pitch: 80 },
      stage: 1,
    });
  });

  it("carries what both pilots do to the craft's devices and groups", () => {
    const run = (covers: string, c: PilotCommand): PilotRun => ({
      reached: new Map(covers === "boot" ? [["boot", 0]] : []),
      covers: new Set([covers]),
      events: [],
      finished: false,
      error: undefined,
      step: () => c,
    });
    const lead: Pilot = {
      id: "script",
      alongside: true,
      begin: () =>
        run("boot", {
          throttle: 0,
          leaves: ["throttle", "attitude"],
          switches: [{ id: "lamp", on: true }],
          ownSwitches: [{ id: "scanner", on: false }],
          groups: [{ group: 15, on: true }],
          partActions: [{ partId: "41", label: "Start RADAR Scan" }],
          unknown: ["panel"],
        }),
    };
    const core: Pilot = {
      id: "core",
      begin: () =>
        run("a", {
          throttle: 1,
          switches: [{ id: "heater", on: false }],
          ownSwitches: [{ id: "drill", on: false }],
          groups: [{ group: 2, on: false }],
          partActions: [{ partId: "42", label: "Lamp Off", on: false }],
          unknown: ["drill"],
        }),
    };
    expect(
      handOver(lead, core)
        .begin([step("a", "ascent")])
        .step(at(0)),
    ).toMatchObject({
      switches: [
        { id: "lamp", on: true },
        { id: "heater", on: false },
      ],
      ownSwitches: [
        { id: "scanner", on: false },
        { id: "drill", on: false },
      ],
      groups: [
        { group: 15, on: true },
        { group: 2, on: false },
      ],
      partActions: [
        { partId: "41", label: "Start RADAR Scan" },
        { partId: "42", label: "Lamp Off", on: false },
      ],
      unknown: ["panel", "drill"],
    });
  });

  it("tells the lead which of its steps the plan is in, and nothing through core's", () => {
    const seen: (string | undefined)[] = [];
    const lead: Pilot = {
      id: "script",
      alongside: true,
      begin: () => {
        const reached = new Map<string, number>();
        return {
          reached,
          covers: new Set(["k"]),
          events: [],
          finished: false,
          error: undefined,
          step: (state: PilotState) => {
            seen.push(state.step);
            if (state.t >= 1) reached.set("k", state.t);
            return { throttle: 0, leaves: ["throttle", "attitude"] };
          },
        };
      },
    };
    const core = scripted("core", ["ascent"], 1, []);
    const run = handOver(lead, core).begin([
      step("a", "ascent"),
      step("k", "script"),
    ]);
    run.step(at(0));
    run.step(at(1));
    expect(seen).toEqual([undefined, "k"]);
  });

  it("begins core's steps from the pad after steps a pilot flying alongside covers", () => {
    const begun: boolean[] = [];
    const lead: Pilot = {
      id: "script",
      alongside: true,
      begin: () => ({
        reached: new Map([["boot", 0]]),
        covers: new Set(["boot"]),
        events: [],
        finished: false,
        error: undefined,
        step: () => ({ throttle: 0 }),
      }),
    };
    const core: Pilot = {
      id: "core",
      begin: (_steps, _hand, flying) => {
        begun.push(!!flying);
        return scripted("core", ["ascent"], 1, []).begin(_steps);
      },
    };
    handOver(lead, core).begin([step("boot", "boot"), step("a", "ascent")]);
    expect(begun).toEqual([false]);
  });
});
