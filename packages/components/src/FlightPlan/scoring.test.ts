import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import type { FlightPlan, PlanStep } from "./plan";
import {
  currentStepIndex,
  dvInHand,
  type PlanLive,
  type PlanProgress,
  scorePlan,
  stepReached,
  type WaitSides,
  waitSides,
} from "./scoring";

const plan: FlightPlan = {
  id: "mun-east",
  name: "Mun landing, east",
  reserve: 0.1,
  steps: [
    {
      id: "s1",
      kind: "launch",
      inputs: { heading: value("°", 90) },
    },
    {
      id: "s2",
      kind: "reach-orbit",
      inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
      needsDv: value("m/s", 3_400),
      script: { name: "ascent.ks", cpu: "main" },
    },
    {
      id: "s3",
      kind: "transfer",
      inputs: { to: "Mun" },
      needsDv: value("m/s", 860),
    },
    {
      id: "s4",
      kind: "land",
      inputs: { on: "Mun" },
      needsDv: value("m/s", 890),
    },
  ],
};

interface LiveNumbers {
  missionTime?: number;
  altitude?: number;
  apoapsis?: number;
  periapsis?: number;
  body?: string;
  landed?: boolean;
  dvLeft?: number;
  /** Defaults to `dvLeft`: the two agree out of the air. */
  dvVacuum?: number;
  firedAt?: Map<number, number>;
}

const BASE: LiveNumbers = {
  missionTime: 112,
  altitude: 41_600,
  apoapsis: 62_000,
  periapsis: -410_000,
  body: "Kerbin",
  landed: false,
  dvLeft: 3_920,
};

/** The live flight from plain SI numbers; a key given as `undefined` stays unknown. */
const live = (over: LiveNumbers = {}): PlanLive => {
  const n = { ...BASE, ...over };
  const m = (x: number | undefined) =>
    x === undefined ? undefined : value("m", x);
  return {
    missionTime:
      n.missionTime === undefined ? undefined : value("s", n.missionTime),
    altitude: m(n.altitude),
    apoapsis: m(n.apoapsis),
    periapsis: m(n.periapsis),
    body: n.body,
    landed: n.landed,
    dvLeft: n.dvLeft === undefined ? undefined : value("m/s", n.dvLeft),
    dvVacuum: (() => {
      const vac = "dvVacuum" in over ? over.dvVacuum : n.dvLeft;
      return vac === undefined ? undefined : value("m/s", vac);
    })(),
    firedAt: new Map(
      [...(n.firedAt ?? new Map())].map(([g, t]) => [g, value("s", t)]),
    ),
  };
};

/** The burns the plan's Reach orbit step would take from the craft's path, each of `dv` m/s. */
const burning = (...dv: number[]): PlanLive["reachBurns"] =>
  new Map([
    [
      "s2",
      dv.map((v) => ({
        moment: "apoapsis" as const,
        prograde: value("m/s", v),
        after: value("s", 0),
      })),
    ],
  ]);

const progressAt = (vacuumDvAtLaunch: number): PlanProgress => ({
  doneAt: new Map([["s1", value("s", 58)]]),
  vacuumDvAtLaunch: value("m/s", vacuumDvAtLaunch),
});
const progress = progressAt(5_620);

describe("scorePlan", () => {
  it("scores the remaining steps against the Δv left and holds the reserve", () => {
    const scored = scorePlan(plan, live(), progress);
    expect(scored.current).toBe(1);
    expect(scored.steps.map((s) => s.status.kind)).toEqual([
      "done",
      "current",
      "met",
      "marginal",
    ]);
    expect(scored.need?.equals(1_700 + 860 + 890)).toBe(true);
    expect(scored.margin?.equals(470)).toBe(true);
    expect(scored.reserve?.equals(515)).toBe(true);
    expect(scored.state).toEqual({ kind: "marginal" });
  });

  it("names the first step the Δv left cannot reach", () => {
    const scored = scorePlan(
      plan,
      live({ dvLeft: 2_100 }),
      progressAt(2_100 + 1_700),
    );
    const s3 = scored.steps[2]?.status;
    expect(s3?.kind === "short" && s3.by.equals(460)).toBe(true);
    const s4 = scored.steps[3]?.status;
    expect(s4?.kind === "short" && s4.by.equals(890)).toBe(true);
    expect(scored.state).toEqual({ kind: "fails-at", step: 3 });
  });

  describe("a plan that starts with a take-off", () => {
    const takeoff: FlightPlan = {
      id: "takeoff",
      name: "Take off",
      reserve: 0.1,
      steps: [{ id: "t1", kind: "take-off", inputs: {} }],
    };
    const state = (met: number, of: number) =>
      scorePlan(
        takeoff,
        live({ dvLeft: 33_000 }),
        progress,
        new Map([["t1", { met, of }]]),
        true,
      );

    it("is on plan when every run gets off the ground, whatever the Δv says", () => {
      expect(state(9, 9).steps[0]?.status).toEqual({ kind: "met" });
      expect(state(9, 9).state).toEqual({ kind: "on-plan" });
    });

    it("is marginal when some runs do not, and expected to fail when fewer than half do", () => {
      expect(state(6, 9).state).toEqual({ kind: "marginal" });
      expect(state(2, 9).state).toEqual({ kind: "fails-at", step: 1 });
    });

    it("has no result before a prediction has flown it", () => {
      const scored = scorePlan(
        takeoff,
        live({ dvLeft: 33_000 }),
        progress,
        undefined,
        true,
      );
      expect(scored.steps[0]?.status.kind).toBe("unscored");
    });
  });

  it("names the step that has failed over any expected to, before it or after", () => {
    const failing = (id: string, dvLeft: number) => {
      const progress = progressAt(2_100 + 1_700);
      return scorePlan(plan, live({ dvLeft }), {
        ...progress,
        doneAt: new Map([...progress.doneAt].filter(([k]) => k !== id)),
        failedAt: new Map([[id, value("s", 1)]]),
      }).state;
    };
    const ids = plan.steps.map((s) => s.id);
    expect(failing(ids[0], 2_100)).toEqual({ kind: "failed-at", step: 1 });
    expect(failing(ids[0], 1)).toEqual({ kind: "failed-at", step: 1 });
    expect(failing(ids[3], 1)).toEqual({ kind: "failed-at", step: 4 });
  });

  it("marks a step likely to fail when under half the runs met it", () => {
    const scored = scorePlan(
      plan,
      live({ dvLeft: 5_620 }),
      progress,
      new Map([["s3", { met: 3, of: 9 }]]),
    );
    expect(scored.steps[2]?.status).toEqual({
      kind: "likely-to-fail",
      met: 3,
      of: 9,
    });
    expect(scored.state).toEqual({ kind: "fails-at", step: 3 });
  });

  it("marks a Transfer step whose runs so far never met it as not met, whatever the Δv says", () => {
    const scored = scorePlan(
      plan,
      live({ dvLeft: 5_620 }),
      progress,
      new Map([["s3", { met: 0, of: 1 }]]),
    );
    expect(scored.steps[2]?.status).toEqual({
      kind: "likely-to-fail",
      met: 0,
      of: 1,
    });
    expect(scored.state).toEqual({ kind: "fails-at", step: 3 });
  });

  it("gives a step the Δv reads as met no verdict while a prediction has flown no run of it", () => {
    const scored = scorePlan(
      plan,
      live({ dvLeft: 5_620 }),
      progress,
      new Map(),
    );
    expect(scored.steps[2]?.status).toEqual({ kind: "unscored" });
  });

  it("gives no verdict, pass or fail, to a step whose result rests on a resource the prediction does not know", () => {
    const scored = scorePlan(
      plan,
      live({ dvLeft: 5_620 }),
      progress,
      new Map([["s3", { met: 0, of: 9, unknown: true as const }]]),
    );
    expect(scored.steps[2]?.status).toEqual({ kind: "unscored" });
    expect(scored.steps[2]?.unknown).toBe(true);
    expect(scored.state).toEqual({ kind: "unknown" });
  });

  it("gives no verdict to a step the run did not reach because an earlier step is not known", () => {
    const scored = scorePlan(
      plan,
      live({ dvLeft: 5_620 }),
      progress,
      new Map([
        ["s3", { met: 0, of: 9, unknown: true as const }],
        ["s4", { met: 0, of: 9 }],
      ]),
    );
    expect(scored.steps[3]?.status).toEqual({ kind: "unscored" });
    expect(scored.steps[3]?.unknown).toBe(true);
    expect(scored.steps[3]?.behindUnknown).toBe(3);
    expect(scored.steps[2]?.behindUnknown).toBeUndefined();
    expect(scored.state).toEqual({ kind: "unknown" });
  });

  it("reads a plan whose run ended before a step as not known, never on plan", () => {
    const flown = new Map([
      ["s1", { met: 9, of: 9 }],
      ["s2", { met: 9, of: 9 }],
    ]);
    const scored = scorePlan(
      plan,
      live({ dvLeft: 5_620 }),
      progress,
      flown,
      true,
      true,
    );
    expect(scored.state).toEqual({ kind: "unknown" });
    expect(
      scorePlan(plan, live({ dvLeft: 5_620 }), progress, flown, true, false)
        .state,
    ).not.toEqual({ kind: "unknown" });
  });

  it("lets a failure before the step the run never flew stand", () => {
    const scored = scorePlan(
      plan,
      live({ dvLeft: 5_620 }),
      progress,
      new Map([
        ["s1", { met: 9, of: 9 }],
        ["s2", { met: 0, of: 9 }],
      ]),
      true,
      true,
    );
    expect(scored.state).toEqual({ kind: "fails-at", step: 2 });
  });

  it("fails at the step being flown, not a later short step, and says by how much it is short", () => {
    /* 2,063 m/s of the 3,400 m/s to orbit spent and 922 m/s left: 415 m/s short of orbit, and every step after it short too. */
    const scored = scorePlan(
      plan,
      live({ dvLeft: 922, dvVacuum: 922 }),
      progressAt(2_985),
    );
    expect(scored.current).toBe(1);
    expect(scored.state).toEqual({ kind: "fails-at", step: 2 });
    expect(scored.steps[1].short?.equals(415)).toBe(true);
    expect(scored.steps[0].short).toBeUndefined();
  });

  it("still fails a step that is short in m/s whatever else is not known", () => {
    const scored = scorePlan(
      plan,
      live({ dvLeft: 100 }),
      progress,
      new Map([["s3", { met: 9, of: 9, unknown: true as const }]]),
      true,
    );
    expect(scored.state.kind).toBe("fails-at");
  });

  it("gives no verdict to a step the main run did not reach before a provider refused it", () => {
    const scored = scorePlan(
      plan,
      live({ dvLeft: 3_000 }),
      { doneAt: new Map(), vacuumDvAtLaunch: undefined },
      new Map([
        ["s1", { met: 9, of: 9 }],
        ["s2", { met: 0, of: 9 }],
        ["s3", { met: 0, of: 9 }],
      ]),
      true,
      false,
      new Set(["s1"]),
    );
    expect(scored.steps.map((s) => s.status.kind)).toEqual([
      "unscored",
      "unscored",
      "unscored",
      "unscored",
    ]);
    expect(scored.steps[1]?.runs).toBeUndefined();
    expect(scored.state).toEqual({ kind: "on-plan" });
  });

  it("judges a step the main run reached before a provider refused it by that run alone", () => {
    const scored = scorePlan(
      plan,
      live({ dvLeft: 5_620 }),
      { doneAt: new Map(), vacuumDvAtLaunch: undefined },
      new Map([["s2", { met: 0, of: 9 }]]),
      true,
      false,
      new Set(["s1", "s2"]),
    );
    expect(scored.steps[1]?.status).toEqual({ kind: "met" });
    expect(scored.steps[1]?.runs).toMatchObject({ met: 1, of: 1 });
  });

  describe("a plan with a step the flight has got to and cannot tell the end of", () => {
    const watched: FlightPlan = {
      ...plan,
      steps: [
        { id: "hand", kind: "manual", inputs: {} },
        { id: "rest", kind: "wait", inputs: {} },
      ],
    };
    const state = (done: string[], notKnown: string[]) =>
      scorePlan(watched, live(), {
        doneAt: new Map(done.map((id) => [id, value("s", 60)])),
        notKnown: new Set(notKnown),
        vacuumDvAtLaunch: undefined,
      }).state;

    it("reads not known, though the step needs no Δv", () => {
      expect(state([], ["hand"])).toEqual({ kind: "unknown" });
      expect(state(["rest"], ["hand"])).toEqual({ kind: "unknown" });
    });

    it("marks each such step not done as not known, so its row says so, and the step after it current", () => {
      const scored = scorePlan(watched, live(), {
        doneAt: new Map(),
        notKnown: new Set(["hand"]),
        vacuumDvAtLaunch: undefined,
      });
      expect(scored.steps[0]?.endNotKnown).toBe(true);
      expect(scored.steps[1]?.endNotKnown).toBeUndefined();
      expect(scored.steps[1]?.status).toEqual({ kind: "current" });
    });

    it("reads on plan with every such step done since, or none", () => {
      expect(state(["hand"], ["hand"])).toEqual({ kind: "on-plan" });
      expect(state([], [])).toEqual({ kind: "on-plan" });
    });
  });

  describe("a step with no Δv of its own", () => {
    const launch: FlightPlan = {
      id: "launch",
      name: "Launch",
      reserve: 0.1,
      steps: [{ id: "l1", kind: "launch", inputs: {} }],
    };
    const state = (met: number, of: number) =>
      scorePlan(
        launch,
        live({ dvLeft: 33_000 }),
        progress,
        new Map([["l1", { met, of }]]),
        true,
      );

    it("is expected to fail when fewer than half the runs got through it", () => {
      expect(state(0, 9).steps[0]?.status).toEqual({
        kind: "likely-to-fail",
        met: 0,
        of: 9,
      });
      expect(state(0, 9).state).toEqual({ kind: "fails-at", step: 1 });
    });

    const cut = (met: number, of: number, cutRuns: number) =>
      scorePlan(
        launch,
        live({}),
        progress,
        new Map([["l1", { met, of, cut: cutRuns }]]),
        true,
      );

    it("reads as a run that was cut where the runs short of it ran out of time", () => {
      expect(cut(0, 1, 1).steps[0]?.status).toEqual({
        kind: "run-cut",
        met: 0,
        of: 1,
        cut: 1,
      });
      expect(cut(0, 1, 1).state).toEqual({ kind: "run-cut" });
    });

    it("is still expected to fail where half or more of the runs failed it outright", () => {
      expect(cut(1, 9, 2).steps[0]?.status.kind).toBe("likely-to-fail");
      expect(cut(1, 9, 4).steps[0]?.status.kind).toBe("run-cut");
    });

    it("keeps no result where half or more got through it, as before", () => {
      expect(state(9, 9).steps[0]?.status.kind).toBe("unscored");
      expect(state(5, 9).steps[0]?.status.kind).toBe("unscored");
    });
  });

  /*
   * A Kerbal X climbing, as the Deck read it off the wire: 4458 m/s at sea
   * level and 6762 in vacuum on the pad, then at 10 km 6061 and 6459, at 32 km
   * 5120 and 5127. The Δv at the craft's air pressure rises through the climb,
   * so spent has to come from the fall in vacuum Δv.
   */
  describe("in flight, through the climb", () => {
    const climbing = progressAt(6_762);

    it("subtracts the vacuum Δv spent by 10 km from the current step", () => {
      const scored = scorePlan(
        plan,
        live({ dvLeft: 6_061, dvVacuum: 6_459 }),
        climbing,
      );
      expect(scored.need?.equals(3_400 - 303 + 860 + 890)).toBe(true);
      expect(scored.left?.equals(6_459)).toBe(true);
      expect(scored.margin?.equals(6_459 - 4_847)).toBe(true);
      expect(scored.state.kind).not.toBe("fails-at");
    });

    it("leaves a margin at 32 km, not a failure at step 4", () => {
      const scored = scorePlan(
        plan,
        live({ dvLeft: 5_120, dvVacuum: 5_127 }),
        climbing,
      );
      expect(scored.need?.equals(3_400 - 1_635 + 860 + 890)).toBe(true);
      expect(scored.margin?.equals(5_127 - 3_515)).toBe(true);
      expect(scored.steps[3]?.status.kind).toBe("met");
      expect(scored.state).toEqual({ kind: "on-plan" });
    });

    it("takes the step's whole need without a vacuum reading", () => {
      const scored = scorePlan(
        plan,
        live({ dvLeft: 5_120, dvVacuum: undefined }),
        climbing,
      );
      expect(scored.need?.equals(3_400 + 860 + 890)).toBe(true);
    });
  });

  it("fails at the step being flown when the craft cannot finish it, and never reads on plan with a negative margin", () => {
    /* 3,400 m/s needed through step 2, 1,963 m/s spent, 922 m/s left. */
    const twoSteps = { ...plan, steps: plan.steps.slice(0, 2) };
    const scored = scorePlan(
      twoSteps,
      live({ dvLeft: 922, dvVacuum: 1_022 }),
      progressAt(2_985),
    );
    expect(scored.current).toBe(1);
    expect(scored.margin?.isNegative()).toBe(true);
    expect(scored.state).toEqual({ kind: "fails-at", step: 2 });
  });

  it("fails at the step being flown, not a later short step, and says by how much it is short", () => {
    /* 2,063 m/s of the 3,400 m/s to orbit spent and 922 m/s left: 415 m/s short of orbit, and every step after it short too. */
    const scored = scorePlan(
      plan,
      live({ dvLeft: 922, dvVacuum: 922 }),
      progressAt(2_985),
    );
    expect(scored.current).toBe(1);
    expect(scored.state).toEqual({ kind: "fails-at", step: 2 });
    expect(scored.steps[1].short?.equals(415)).toBe(true);
    expect(scored.steps[0].short).toBeUndefined();
  });

  it("counts the Δv left in vacuum terms on the pad and through the climb", () => {
    const pad = live({
      missionTime: undefined,
      dvLeft: 1_493,
      dvVacuum: 2_985,
    });
    expect(dvInHand(pad)?.equals(2_985)).toBe(true);
    const low = scorePlan(
      plan,
      live({ dvLeft: 700, dvVacuum: 2_400 }),
      progressAt(2_985),
    );
    expect(low.left?.equals(2_400)).toBe(true);
    expect(
      dvInHand(live({ dvLeft: 700, dvVacuum: undefined }))?.equals(700),
    ).toBe(true);
  });

  it("counts Δv spent in a step with no need of its own against the step after", () => {
    /* Launch needs nothing of its own; 781 m/s of the 3,400 m/s to orbit is spent while it is flown. */
    const twoSteps = { ...plan, steps: plan.steps.slice(0, 2) };
    const launching = {
      doneAt: new Map(),
      vacuumDvAtLaunch: value("m/s", 2_985),
    };
    const scored = scorePlan(
      twoSteps,
      live({ dvLeft: 700, dvVacuum: 2_204 }),
      launching,
    );
    expect(scored.current).toBe(0);
    expect(scored.need?.equals(3_400 - 781)).toBe(true);
    expect(scored.margin?.equals(-415)).toBe(true);
  });

  describe("a Transfer step that placed its node", () => {
    /* In orbit of Kerbin, with the transfer being flown; the pad Δv is not known, so each step needs its whole Δv. */
    const transferring: PlanProgress = {
      doneAt: new Map([
        ["s1", value("s", 58)],
        ["s2", value("s", 600)],
      ]),
      vacuumDvAtLaunch: undefined,
    };
    const placed = (inputs: PlanStep["inputs"]): FlightPlan => ({
      ...plan,
      steps: plan.steps.map((s) =>
        s.id === "s3" ? { ...s, inputs: { ...s.inputs, ...inputs } } : s,
      ),
    });
    /* The node was placed with 1900 m/s in hand, its burn centred on 2700 s. */
    const node = {
      node: "node-7",
      at: value("s", 2_700),
      dvAtNode: value("m/s", 1_900),
    };
    const at = (missionTime: number, dvLeft: number) =>
      live({ missionTime, dvLeft, periapsis: 80_000 });

    it("needs its whole Δv before the burn", () => {
      const scored = scorePlan(placed(node), at(2_600, 1_900), transferring);
      expect(scored.current).toBe(2);
      expect(scored.need?.equals(860 + 890)).toBe(true);
    });

    it("still needs the rest halfway through the burn, past the node's time", () => {
      const scored = scorePlan(placed(node), at(2_701, 1_470), transferring);
      expect(scored.current).toBe(2);
      expect(scored.need?.equals(430 + 890)).toBe(true);
    });

    it("needs only what the burn left short once it is flown, and stays the step being flown", () => {
      const scored = scorePlan(placed(node), at(2_900, 1_052), transferring);
      expect(scored.current).toBe(2);
      expect(scored.steps[2]?.status.kind).toBe("current");
      expect(scored.need?.equals(12 + 890)).toBe(true);
    });

    it("needs its whole Δv with no node, whatever was spent", () => {
      const scored = scorePlan(
        placed({ at: node.at, dvAtNode: node.dvAtNode }),
        at(2_900, 1_052),
        transferring,
      );
      expect(scored.need?.equals(860 + 890)).toBe(true);
    });

    it("needs what its node last had left once the node is gone", () => {
      const scored = scorePlan(
        placed({ dvNodeLeft: value("m/s", 7.1), dvFlown: value("m/s", 842) }),
        at(2_960, 1_058),
        transferring,
      );
      expect(scored.current).toBe(2);
      expect(scored.need?.equals(7.1 + 890)).toBe(true);
    });

    it("needs what its flown burn left once the node is gone, where the game gave no remainder", () => {
      const scored = scorePlan(
        placed({ dvFlown: value("m/s", 842) }),
        at(2_960, 1_058),
        transferring,
      );
      expect(scored.current).toBe(2);
      expect(scored.need?.equals(18 + 890)).toBe(true);
    });

    it("counts a correction node's burn on top of the one flown before it", () => {
      const scored = scorePlan(
        placed({
          dvFlown: value("m/s", 842),
          node: "node-8",
          at: value("s", 3_200),
          dvAtNode: value("m/s", 1_058),
        }),
        at(3_210, 1_050),
        transferring,
      );
      expect(scored.need?.equals(10 + 890)).toBe(true);
    });

    it("counts the burn from the pad's Δv where that is known, as every step does", () => {
      const fromPad: PlanProgress = {
        ...transferring,
        vacuumDvAtLaunch: value("m/s", 5_300),
      };
      /* 3400 m/s spent on the ascent and 430 of the transfer's. */
      const scored = scorePlan(placed(node), at(2_701, 1_470), fromPad);
      expect(scored.need?.equals(430 + 890)).toBe(true);
    });

    describe("while the game lists its node", () => {
      /* The burn as the game's node has it left, 848.9 m/s before it against the step's own 860. */
      const listed = (
        missionTime: number,
        dvLeft: number,
        nodeLeft: number,
      ) => ({
        ...at(missionTime, dvLeft),
        nodesLeft: new Map([["node-7", value("m/s", nodeLeft)]]),
      });
      const fromPad: PlanProgress = {
        ...transferring,
        vacuumDvAtLaunch: value("m/s", 5_300),
      };

      it("needs what the node has left before the burn", () => {
        const scored = scorePlan(
          placed(node),
          listed(2_600, 1_900, 848.9),
          transferring,
        );
        expect(scored.need?.equals(848.9 + 890)).toBe(true);
      });

      it("needs what the node has left after a burn that fell short, whatever Δv it spent", () => {
        const scored = scorePlan(
          placed(node),
          listed(2_900, 1_058, 7.7),
          transferring,
        );
        expect(scored.current).toBe(2);
        expect(scored.need?.equals(7.7 + 890)).toBe(true);
      });

      it("needs nothing once the node has nothing left", () => {
        const scored = scorePlan(
          placed(node),
          listed(2_950, 1_050, 0),
          transferring,
        );
        expect(scored.need?.equals(890)).toBe(true);
      });

      it("needs what the node has left where the pad's Δv is known", () => {
        const scored = scorePlan(
          placed(node),
          listed(2_900, 1_058, 7.7),
          fromPad,
        );
        expect(scored.need?.equals(7.7 + 890)).toBe(true);
      });
    });
  });

  it("leaves Δv figures unknown while the Δv left is unknown", () => {
    const scored = scorePlan(plan, live({ dvLeft: undefined }), progress);
    expect(scored.need).toBeUndefined();
    expect(scored.margin).toBeUndefined();
    expect(scored.steps[2]?.status.kind).toBe("unscored");
  });
});

describe("scorePlan before flight, with a prediction", () => {
  const onPad: PlanProgress = {
    doneAt: new Map(),
    vacuumDvAtLaunch: undefined,
  };
  const flew = new Map([
    ["s1", { met: 96, of: 96 }],
    ["s2", { met: 96, of: 96 }],
  ]);

  it("leaves a step none of the runs flew unscored, where its Δv alone read as met", () => {
    const pad = live({ dvLeft: 9_000 });
    const budget = scorePlan(plan, pad, onPad, undefined, true);
    expect(budget.steps[2]?.status.kind).toBe("met");
    const predicted = scorePlan(plan, pad, onPad, flew, true);
    expect(predicted.steps[1]?.status.kind).toBe("met");
    expect(predicted.steps[2]?.status.kind).toBe("unscored");
    expect(predicted.steps[3]?.status.kind).toBe("unscored");
  });

  it("still names the m/s a step the runs did not fly is short by", () => {
    const predicted = scorePlan(
      plan,
      live({ dvLeft: 5_030 }),
      onPad,
      flew,
      true,
    );
    expect(predicted.steps[3]?.status.kind).toBe("short");
    expect(predicted.state).toEqual({ kind: "fails-at", step: 4 });
  });
});

describe("scorePlan with a step only a prediction can cost", () => {
  const onPad: PlanProgress = {
    doneAt: new Map(),
    vacuumDvAtLaunch: undefined,
  };
  const without = (id: string): FlightPlan => ({
    ...plan,
    steps: plan.steps.map(({ needsDv, ...s }) =>
      s.id === id || needsDv === undefined ? s : { ...s, needsDv },
    ),
  });

  it.each([
    ["reach orbit", "s2"],
    ["transfer", "s3"],
    ["land", "s4"],
  ])("gives no Need while the %s step has no figure", (_, id) => {
    const scored = scorePlan(
      without(id),
      live({ dvLeft: 9_000 }),
      onPad,
      undefined,
      true,
    );
    expect(scored.need).toBeUndefined();
    expect(scored.margin).toBeUndefined();
    expect(scored.state).toEqual({ kind: "unknown" });
  });

  it("still judges the steps ahead of the one with no figure", () => {
    const scored = scorePlan(
      without("s3"),
      live({ dvLeft: 9_000 }),
      onPad,
      undefined,
      true,
    );
    expect(scored.steps.map((s) => s.status.kind)).toEqual([
      "unscored",
      "met",
      "unscored",
      "unscored",
    ]);
  });

  it("counts a reach orbit step as the circularise burn of the path the craft is on", () => {
    const scored = scorePlan(
      without("s2"),
      { ...live(), reachBurns: burning(750) },
      {
        ...onPad,
        doneAt: new Map([["s1", value("s", 40)]]),
      },
    );
    expect(scored.need?.in("m/s")).toBeCloseTo(750 + 860 + 890, 3);
  });

  it("counts every burn a reach orbit step takes, a retrograde one by its size", () => {
    const scored = scorePlan(
      without("s2"),
      { ...live(), reachBurns: burning(1_125, 90, -60) },
      { ...onPad, doneAt: new Map([["s1", value("s", 40)]]) },
    );
    expect(scored.need?.in("m/s")).toBeCloseTo(1_275 + 860 + 890, 3);
  });

  it("counts what the listed nodes of a reach orbit step have left", () => {
    const steps = without("s2").steps.map((s) =>
      s.id === "s2" ? { ...s, inputs: { ...s.inputs, nodes: "a b c" } } : s,
    );
    const scored = scorePlan(
      { ...without("s2"), steps },
      {
        ...live(),
        reachBurns: burning(2_000),
        nodesLeft: new Map([
          ["b", value("m/s", 90)],
          ["c", value("m/s", 80)],
        ]),
      },
      { ...onPad, doneAt: new Map([["s1", value("s", 40)]]) },
    );
    expect(scored.need?.in("m/s")).toBeCloseTo(170 + 860 + 890, 3);
  });

  it("counts every burn of a reach orbit step where not all of them have a node", () => {
    const steps = without("s2").steps.map((s) =>
      s.id === "s2" ? { ...s, inputs: { ...s.inputs, nodes: "a" } } : s,
    );
    const scored = scorePlan(
      { ...without("s2"), steps },
      {
        ...live(),
        reachBurns: burning(1_125, 90, -60),
        nodesLeft: new Map([["a", value("m/s", 1_125)]]),
      },
      { ...onPad, doneAt: new Map([["s1", value("s", 40)]]) },
    );
    expect(scored.need?.in("m/s")).toBeCloseTo(1_275 + 860 + 890, 3);
  });

  it("takes the reserve from the same figures as the Need", () => {
    const scored = scorePlan(
      without("s2"),
      { ...live(), reachBurns: burning(750) },
      {
        ...onPad,
        doneAt: new Map([["s1", value("s", 40)]]),
      },
    );
    expect(scored.reserve?.in("m/s")).toBeCloseTo((750 + 860 + 890) / 10, 3);
  });

  it("gives no reserve while it gives no Need", () => {
    const scored = scorePlan(
      without("s3"),
      live({ dvLeft: 9_000 }),
      onPad,
      undefined,
      true,
    );
    expect(scored.reserve).toBeUndefined();
  });
});

describe("stepReached", () => {
  it.each([
    [
      "is met by an orbit within a twentieth of its altitude",
      83_000,
      77_000,
      true,
    ],
    [
      "is not met by an orbit whose apoapsis is far above it",
      300_000,
      79_000,
      false,
    ],
  ])("%s", (_, apoapsis, periapsis, held) => {
    const step = plan.steps[1] as PlanStep;
    expect(stepReached(step, live({ apoapsis, periapsis }))).toBe(held);
  });

  it("reaches orbit at 95% of the target periapsis over the named body", () => {
    const step = plan.steps[1];
    if (!step) throw new Error("fixture");
    expect(stepReached(step, live({ periapsis: 76_000 }))).toBe(true);
    expect(stepReached(step, live({ periapsis: 75_000 }))).toBe(false);
    expect(stepReached(step, live({ periapsis: 80_000, body: "Mun" }))).toBe(
      false,
    );
  });

  it("does not reach orbit with its periapsis in the air, however near the target", () => {
    const step = {
      ...plan.steps[1],
      inputs: { body: "Kerbin", periapsis: value("m", 72_000) },
    };
    if (!step.id) throw new Error("fixture");
    const over = (periapsis: number): PlanLive => ({
      ...live({ periapsis }),
      atmosphereTop: value("m", 70_000),
    });
    // 69 km is within 95% of 72 km, and inside Kerbin's air.
    expect(stepReached(step as PlanStep, over(69_000))).toBe(false);
    expect(stepReached(step as PlanStep, over(70_000))).toBe(false);
    expect(stepReached(step as PlanStep, over(70_500))).toBe(true);
    // A body with no air, or one whose air is not known, leaves the target as the only test.
    expect(stepReached(step as PlanStep, live({ periapsis: 69_000 }))).toBe(
      true,
    );
  });

  it("does not reach orbit on a path that does not close, such as a pass of the Mun", () => {
    const step = {
      ...plan.steps[1],
      inputs: { body: "Mun", periapsis: value("m", 10_000) },
    } as PlanStep;
    const pass = live({ body: "Mun", periapsis: 9_800, apoapsis: undefined });
    expect(stepReached(step, pass)).toBe(false);
    const captured = live({ body: "Mun", periapsis: 9_800, apoapsis: 10_400 });
    expect(stepReached(step, captured)).toBe(true);
  });

  it("lands only when landed or splashed on the named body", () => {
    const step = plan.steps[3];
    if (!step) throw new Error("fixture");
    expect(stepReached(step, live({ body: "Mun", landed: true }))).toBe(true);
    expect(stepReached(step, live({ body: "Kerbin", landed: true }))).toBe(
      false,
    );
  });

  it("does not land a craft watched from the pad until it has flown", () => {
    const step = plan.steps[3];
    if (!step) throw new Error("fixture");
    const touching = { body: "Mun", landed: true };
    expect(stepReached(step, { ...live(touching), airborne: false })).toBe(
      false,
    );
    expect(stepReached(step, { ...live(touching), airborne: true })).toBe(true);
  });

  it("reaches a pinned step of a contributed kind once the flight is judged", () => {
    const boot: PlanStep = {
      id: "boot",
      kind: "kos.boot-file",
      inputs: {},
      pinned: "kos",
    };
    expect(stepReached(boot, live())).toBe(true);
    expect(stepReached({ ...boot, pinned: undefined }, live())).toBe(undefined);
  });

  it("counts a plan as flown once its pinned step and the steps after it are done", () => {
    const boot: PlanStep = {
      id: "boot",
      kind: "kos.boot-file",
      inputs: {},
      pinned: "kos",
    };
    const up = plan.steps[0];
    if (!up) throw new Error("fixture");
    const flown: FlightPlan = { ...plan, steps: [boot, up] };
    const reached = [boot, up].filter(
      (s) => stepReached(s, live({ altitude: 12_000 })) === true,
    );
    expect(reached.map((s) => s.id)).toEqual(["boot", "s1"]);
    expect(
      currentStepIndex(flown, {
        doneAt: new Map(reached.map((s) => [s.id, value("s", 60)])),
        vacuumDvAtLaunch: undefined,
      }),
    ).toBeUndefined();
  });

  describe("an altitude Wait", () => {
    const waitFor = (direction: string): PlanStep => ({
      id: "w",
      kind: "wait",
      inputs: { until: "altitude", altitude: value("m", 5_000), direction },
    });
    /* Flies the altitudes in turn and answers whether the step was reached at each. */
    const fly = (step: PlanStep, altitudes: number[]) => {
      let sides: WaitSides | undefined;
      return altitudes.map((altitude) => {
        const now = live({ altitude });
        sides = waitSides(step, now, sides);
        return stepReached(step, now, undefined, sides);
      });
    };

    it("ends at the first crossing either way", () => {
      expect(fly(waitFor("either"), [1_000, 4_000, 5_200])).toEqual([
        false,
        false,
        true,
      ]);
      expect(fly(waitFor("either"), [6_000, 4_900])).toEqual([false, true]);
    });

    it("ends rising only once the craft comes up through the altitude", () => {
      expect(fly(waitFor("rising"), [6_000, 4_000, 5_500])).toEqual([
        false,
        false,
        true,
      ]);
    });

    it("ends falling only once the craft comes down through the altitude", () => {
      expect(fly(waitFor("falling"), [1_000, 5_700, 4_800])).toEqual([
        false,
        false,
        true,
      ]);
    });

    it("is not known while the altitude is not", () => {
      const step = waitFor("either");
      const now = live({ altitude: undefined });
      expect(stepReached(step, now, undefined, waitSides(step, now, 0))).toBe(
        undefined,
      );
    });
  });

  it("leaves a step unscored whose Δv need arrived as null instead of throwing", () => {
    const withNull: FlightPlan = {
      ...plan,
      steps: plan.steps.map((s, i) =>
        i === 2 ? Object.assign({}, s, { needsDv: null }) : s,
      ),
    };
    const scored = scorePlan(withNull, live(), progress, undefined, true);
    expect(scored.steps[2]?.status.kind).toBe("unscored");
  });
});

describe("scorePlan with Reach orbit unmet on a path that never gets there", () => {
  const ascent: FlightPlan = {
    id: "ascent",
    name: "Ascent",
    reserve: 0.1,
    steps: [
      {
        id: "s1",
        kind: "launch",
        inputs: { heading: value("°", 90) },
        needsDv: value("m/s", 2_000),
      },
      {
        id: "s2",
        kind: "reach-orbit",
        inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
        needsDv: value("m/s", 1_251),
      },
    ],
  };
  /* Launched with 4,620 m/s, 1,067 left: a tumbling burn spent more than the plan allowed. */
  const suborbital = live({
    apoapsis: 94_000,
    periapsis: -425_000,
    dvLeft: 1_067,
  });
  const flown = progressAt(4_620);

  it("has no need, margin or reserve, since the step has not ended and its burn cannot be worked out", () => {
    const scored = scorePlan(ascent, suborbital, flown);
    expect(scored.steps[1]?.status.kind).toBe("current");
    expect(scored.need).toBeUndefined();
    expect(scored.margin).toBeUndefined();
    expect(scored.reserve).toBeUndefined();
  });

  it("counts the burn to the orbit once the path gets above the air", () => {
    const withBurn = scorePlan(
      ascent,
      { ...suborbital, reachBurns: burning(750) },
      flown,
    );
    expect(withBurn.need?.equals(750)).toBe(true);
  });
});
