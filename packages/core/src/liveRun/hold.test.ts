import { SasMode, SpeedDisplayMode, value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { type HoldReadings, liveHoldOf } from "./hold";

const BASE = 1_000;

const control = (over: Record<string, unknown> = {}) =>
  ({
    sas: true,
    sasMode: SasMode.Prograde,
    speedMode: SpeedDisplayMode.Orbit,
    throttle: value("ratio", 0.5),
    flyByWire: false,
    pitch: value("1", 0),
    yaw: value("1", 0),
    roll: value("1", 0),
    ...over,
  }) as HoldReadings["control"];

const attitude = {
  heading: value("°", 90),
  pitch: value("°", 10),
  roll: value("°", 0),
} as never;

function entry(command: string, over: Record<string, unknown> = {}) {
  return {
    id: command,
    clientRequestId: "",
    command,
    label: "",
    topic: "",
    vantage: "",
    dispatchedAt: value("ut", BASE - 5),
    oneWaySeconds: value("s", 10),
    craft: "vessel:ship",
    predictedArrivalUt: value("ut", BASE + 5),
    ...over,
  } as never;
}

const read = (over: Partial<HoldReadings> = {}) =>
  liveHoldOf({
    control: control(),
    attitude,
    pending: [],
    baseUt: BASE,
    craft: "vessel:ship",
    ...over,
  });

describe("the controls a live run holds", () => {
  it("holds the throttle and the pointing the reading states", () => {
    const answer = read();
    if ("notKnown" in answer) throw new Error(answer.notKnown);
    expect(answer.throttle).toBe(0.5);
    expect(answer.hold.attitude).toEqual({ kind: "prograde", frame: "orbit" });
    expect(answer.hold.changes).toEqual([]);
  });

  it("holds the pointing SAS stability assist has, from the craft's own", () => {
    const answer = read({
      control: control({ sasMode: SasMode.StabilityAssist }),
    });
    if ("notKnown" in answer) throw new Error(answer.notKnown);
    expect(answer.hold.attitude).toEqual({
      kind: "heading",
      heading: 90,
      pitch: 10,
    });
    expect(answer.hold.steady).toBe(true);
  });

  it("says stability assist follows no direction where it arrives on the way, and a direction SAS follows does", () => {
    const answer = read({
      pending: [
        entry("vessel.control.setSasMode", {
          commandedValue: SasMode.StabilityAssist,
        }),
        entry("vessel.control.setSasMode", {
          commandedValue: SasMode.Prograde,
          predictedArrivalUt: value("ut", BASE + 9),
        }),
      ],
    });
    if ("notKnown" in answer) throw new Error(answer.notKnown);
    expect(answer.hold.steady).toBeUndefined();
    expect(answer.hold.changes).toEqual([
      {
        t: 5,
        attitude: { kind: "heading", heading: 90, pitch: 10 },
        steady: true,
      },
      { t: 9, attitude: { kind: "prograde", frame: "orbit" } },
    ]);
  });

  it("holds SAS's pointing while SAS deflects the controls to keep it", () => {
    const answer = read({
      control: control({ pitch: value("1", 0.07), roll: value("1", -1) }),
    });
    if ("notKnown" in answer) throw new Error(answer.notKnown);
    expect(answer.hold.attitude).toMatchObject({ kind: "prograde" });
  });

  it("gives the craft no pointing with SAS off", () => {
    const answer = read({ control: control({ sas: false }) });
    if ("notKnown" in answer) throw new Error(answer.notKnown);
    expect(answer.hold.attitude).toBeUndefined();
  });

  it("points prograde in the frame the navball's speed mode names", () => {
    const surface = read({
      control: control({ speedMode: SpeedDisplayMode.Surface }),
    });
    if ("notKnown" in surface) throw new Error(surface.notKnown);
    expect(surface.hold.attitude).toEqual({
      kind: "prograde",
      frame: "surface",
    });
  });

  it("states what the navball shows, which the game switches as the craft descends", () => {
    const shown = (speedMode: SpeedDisplayMode) => {
      const answer = read({ control: control({ speedMode }) });
      return "notKnown" in answer ? answer.notKnown : answer.hold.navball;
    };
    expect(shown(SpeedDisplayMode.Orbit)).toBe("orbit");
    expect(shown(SpeedDisplayMode.Surface)).toBe("surface");
  });

  it.each([
    ["the throttle is not read", { control: control({ throttle: undefined }) }],
    ["a fly-by-wire override", { control: control({ flyByWire: true }) }],
    ["whether SAS is on", { control: control({ sas: null }) }],
    ["SAS target mode", { control: control({ sasMode: SasMode.Target }) }],
    ["the SAS mode is not read", { control: control({ sasMode: null }) }],
    [
      "the speed mode is not read",
      { control: control({ speedMode: undefined }) },
    ],
    [
      "the speed mode is the target's",
      { control: control({ speedMode: SpeedDisplayMode.Target }) },
    ],
    ["the craft's pointing is not read", { attitude: undefined }],
  ] as const)("is not known when %s", (_name, over) => {
    expect(read(over as Partial<HoldReadings>)).toHaveProperty("notKnown");
  });

  it("takes the stick as released: a deflected stick holds the same as a centred one", () => {
    const centred = read({});
    const deflected = read({
      control: control({
        pitch: value("1", 0.2),
        yaw: value("1", -0.4),
        roll: value("1", 1),
      }),
    });
    expect(deflected).toEqual(centred);
    expect(deflected).not.toHaveProperty("notKnown");
  });

  it("stops where SAS is turned on with its mode not read", () => {
    const answer = read({
      control: control({ sas: false, sasMode: null }),
      pending: [
        entry("vessel.control.setSas", {
          commandedValue: 1,
          predictedArrivalUt: value("ut", BASE + 20),
        }),
      ],
    });
    if ("notKnown" in answer) throw new Error(answer.notKnown);
    expect(answer.hold.changes).toEqual([]);
    expect(answer.cap?.t).toBe(20);
  });

  it("applies each command in flight at the time it reaches the craft", () => {
    const answer = read({
      pending: [
        entry("vessel.control.setThrottle", {
          commandedValue: 1,
          predictedArrivalUt: value("ut", BASE + 30),
        }),
        entry("vessel.control.stage", {
          predictedArrivalUt: value("ut", BASE + 12),
        }),
        entry("vessel.control.setSasMode", {
          commandedValue: SasMode.Retrograde,
          predictedArrivalUt: value("ut", BASE + 20),
        }),
      ],
    });
    if ("notKnown" in answer) throw new Error(answer.notKnown);
    expect(answer.hold.changes).toEqual([
      { t: 12, stage: 1 },
      { t: 20, attitude: { kind: "retrograde", frame: "orbit" } },
      { t: 30, throttle: 1 },
    ]);
    expect(answer.cap).toBeUndefined();
  });

  it("falls back to the send time and delay when the queue states no arrival", () => {
    const answer = read({
      pending: [
        entry("vessel.control.setThrottle", {
          commandedValue: 0,
          predictedArrivalUt: null,
        }),
      ],
    });
    if ("notKnown" in answer) throw new Error(answer.notKnown);
    expect(answer.hold.changes).toEqual([{ t: 5, throttle: 0 }]);
  });

  it("leaves out a command that reached the craft before the readings", () => {
    const answer = read({
      pending: [
        entry("vessel.control.stage", {
          predictedArrivalUt: value("ut", BASE - 1),
        }),
      ],
    });
    if ("notKnown" in answer) throw new Error(answer.notKnown);
    expect(answer.hold.changes).toEqual([]);
  });

  it("ends the run where a command arrives that it cannot apply, and names it", () => {
    const answer = read({
      pending: [
        entry("vessel.control.setActionGroup", {
          predictedArrivalUt: value("ut", BASE + 40),
        }),
        entry("autopilot.run", { predictedArrivalUt: value("ut", BASE + 25) }),
        entry("vessel.control.setLights", {
          predictedArrivalUt: value("ut", BASE + 1),
        }),
      ],
    });
    if ("notKnown" in answer) throw new Error(answer.notKnown);
    expect(answer.cap).toEqual({
      t: 25,
      reason:
        "autopilot.run reaches the craft and what it does is not modelled",
    });
  });

  it("leaves out a command addressed to another craft", () => {
    const answer = read({
      pending: [
        entry("vessel.control.setThrottle", {
          commandedValue: 1,
          craft: "vessel:other",
        }),
      ],
    });
    if ("notKnown" in answer) throw new Error(answer.notKnown);
    expect(answer.hold.changes).toEqual([]);
    expect(answer.cap).toBeUndefined();
  });

  it("ends the run where a command arrives that names no craft, and never applies it", () => {
    const answer = read({
      pending: [
        entry("vessel.control.setThrottle", {
          commandedValue: 1,
          craft: null,
          predictedArrivalUt: value("ut", BASE + 7),
        }),
      ],
    });
    if ("notKnown" in answer) throw new Error(answer.notKnown);
    expect(answer.hold.changes).toEqual([]);
    expect(answer.cap).toEqual({
      t: 7,
      reason:
        "a throttle change is on its way and the queue does not say which craft it is for",
    });
  });

  it("ends the run at once for a command whose arrival is not known", () => {
    const answer = read({
      pending: [
        entry("vessel.control.stage", {
          predictedArrivalUt: null,
          oneWaySeconds: null,
        }),
      ],
    });
    if ("notKnown" in answer) throw new Error(answer.notKnown);
    expect(answer.cap?.t).toBe(0);
  });

  it("ends the run where a SAS mode it cannot point to arrives", () => {
    const answer = read({
      pending: [
        entry("vessel.control.setSasMode", {
          commandedValue: SasMode.Normal,
          predictedArrivalUt: value("ut", BASE + 9),
        }),
      ],
    });
    if ("notKnown" in answer) throw new Error(answer.notKnown);
    expect(answer.cap).toEqual({
      t: 9,
      reason: "SAS normal mode is not modelled",
    });
  });
});
