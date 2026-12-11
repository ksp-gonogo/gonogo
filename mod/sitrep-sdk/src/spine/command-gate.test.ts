import { describe, expect, it } from "vitest";
import type { CommandGateReport } from "../__generated__/contract";
import { GateOutcome } from "../__generated__/contract";
import { CommandErrorCode } from "../__generated__/error-codes";
import { mergeGateReports, selectCommandGate } from "./command-gate";

function report(
  ...gates: {
    command: string;
    outcome: GateOutcome;
    errorCode?: CommandErrorCode;
    detail?: string;
  }[]
): CommandGateReport {
  return {
    gates: gates.map((g) => ({
      command: g.command,
      verdict: {
        outcome: g.outcome,
        errorCode: g.errorCode ?? CommandErrorCode.ModeUnavailable,
        detail: g.detail ?? "",
      },
      itemSets: [],
    })),
    channels: [],
  };
}

/** A per-item gate: the command abstains, and the one item a call would be refused for carries its own verdict. */
function perItem(command: string, refusedItem: string): CommandGateReport {
  return {
    gates: [
      {
        command,
        verdict: { outcome: GateOutcome.Abstain, detail: "" },
        itemSets: [
          {
            argument: "facilityId",
            items: [
              {
                value: refusedItem,
                verdict: {
                  outcome: GateOutcome.Fail,
                  errorCode: CommandErrorCode.InsufficientFunds,
                  detail: "short of funds",
                },
              },
            ],
          },
        ],
      },
    ],
    channels: [],
  };
}

describe("selectCommandGate per item", () => {
  const gates = perItem("career.facility.upgrade", "LaunchPad");

  it("blocks the call naming the refused item, with that item's reason", () => {
    expect(
      selectCommandGate(gates, "career.facility.upgrade", {
        facilityId: "LaunchPad",
      }),
    ).toMatchObject({
      blocked: true,
      errorCode: CommandErrorCode.InsufficientFunds,
      detail: "short of funds",
    });
  });

  it("leaves every other item live, on the command's own Abstain", () => {
    for (const args of [
      { facilityId: "VehicleAssemblyBuilding" },
      undefined,
      {},
    ]) {
      expect(
        selectCommandGate(gates, "career.facility.upgrade", args),
      ).toMatchObject({ blocked: false, undetermined: false });
    }
  });

  it("blocks on either argument of a call that names two, each from its own set", () => {
    const launch: CommandGateReport = {
      gates: [
        {
          command: "ksp.launch",
          verdict: { outcome: GateOutcome.Abstain, detail: "" },
          itemSets: [
            {
              argument: "site",
              items: [
                {
                  value: "LaunchPad",
                  verdict: {
                    outcome: GateOutcome.Fail,
                    errorCode: CommandErrorCode.SiteOccupied,
                    detail: "pad occupied",
                  },
                },
              ],
            },
            {
              argument: "shipName",
              items: [
                {
                  value: "Unrolled",
                  verdict: {
                    outcome: GateOutcome.Fail,
                    errorCode: CommandErrorCode.WrongState,
                    detail: "not rolled out",
                  },
                },
              ],
            },
          ],
        },
      ],
      channels: [],
    };

    expect(
      selectCommandGate(launch, "ksp.launch", {
        site: "LaunchPad",
        shipName: "Ok",
      }),
    ).toMatchObject({ blocked: true, detail: "pad occupied" });
    expect(
      selectCommandGate(launch, "ksp.launch", {
        site: "Runway",
        shipName: "Unrolled",
      }),
    ).toMatchObject({ blocked: true, detail: "not rolled out" });
    expect(
      selectCommandGate(launch, "ksp.launch", {
        site: "Runway",
        shipName: "Ok",
      }),
    ).toMatchObject({ blocked: false });
  });

  it("reads a gate that publishes no item sets as the command's own verdict", () => {
    // Parsed off the wire, as the client meets it.
    const older: CommandGateReport = JSON.parse(
      `{"gates":[{"command":"career.facility.upgrade","verdict":{"outcome":${GateOutcome.Abstain},"detail":""}}]}`,
    );
    expect(
      selectCommandGate(older, "career.facility.upgrade", {
        facilityId: "LaunchPad",
      }),
    ).toMatchObject({ blocked: false });
  });
});

describe("selectCommandGate", () => {
  it("blocks on a Fail and carries the game's own words", () => {
    const gate = selectCommandGate(
      report({
        command: "flight.launch",
        outcome: GateOutcome.Fail,
        errorCode: CommandErrorCode.SiteOccupied,
        detail: "Launch Pad is occupied",
      }),
      "flight.launch",
    );

    expect(gate).toEqual({
      command: "flight.launch",
      blocked: true,
      undetermined: false,
      errorCode: CommandErrorCode.SiteOccupied,
      breach: undefined,
      detail: "Launch Pad is occupied",
    });
  });

  it("reads an Advise as advice that does not block, with the mod's reason", () => {
    const gate = selectCommandGate(
      report({
        command: "ksp.launch",
        outcome: GateOutcome.Advise,
        errorCode: CommandErrorCode.NotClearToProceed,
        detail: "Jebediah Kerman has no proficiency training for the Mk1 Pod",
      }),
      "ksp.launch",
    );

    expect(gate).toEqual({
      command: "ksp.launch",
      blocked: false,
      undetermined: false,
      advisory: true,
      errorCode: CommandErrorCode.NotClearToProceed,
      breach: undefined,
      detail: "Jebediah Kerman has no proficiency training for the Mk1 Pod",
    });
  });

  it("does not block on a Pass, and does not mark it undetermined either", () => {
    const gate = selectCommandGate(
      report({ command: "flight.launch", outcome: GateOutcome.Pass }),
      "flight.launch",
    );

    expect(gate?.blocked).toBe(false);
    // Both, because they are different renderings. `undetermined` leaves the
    // control live but tags it as unjudged, which is what a facility gate in a
    // sandbox save used to produce and what the mod stopped producing when it
    // learned that sandbox has no tiers rather than unreadable ones. A control
    // that PASSED must be an ordinary live one, with nothing said about it.
    expect(gate?.undetermined).toBe(false);
  });

  it("does NOT block on an Unknown: an absent authority is not the game saying no", () => {
    // The case that forces the distinction, and the detail below is the mod's
    // own sentence for it: a career save is still loading, so
    // `ScenarioUpgradeableFacilities.Instance` is not there yet and every
    // facility gate answers Unknown until it is. Collapsing that into `blocked`
    // would black out working controls and explain it in the game's own voice,
    // as a fact about a building rather than about a scene. Unknown still
    // refuses at DISPATCH, which is a rule about acting, not a licence to render
    // a false certainty in advance.
    //
    // A SANDBOX save produces the same null and no longer produces this outcome:
    // sandbox has no facility tiers, so the gates answer max there. That is why
    // the distinction is about whether an authority EXISTS, not about whether a
    // read succeeded.
    const gate = selectCommandGate(
      report({
        command: "career.tech.unlock",
        outcome: GateOutcome.Unknown,
        detail: "the facilities scenario is not loaded",
      }),
      "career.tech.unlock",
    );

    expect(gate?.blocked).toBe(false);
    expect(gate?.undetermined).toBe(true);
    // Still says why, for a diagnostic surface: the point is not to lose the information, it is not to draw it as a refusal.
    expect(gate?.detail).toBe("the facilities scenario is not loaded");
  });

  it("tells an evaluated no apart from an unevaluable gate", () => {
    const both = report(
      {
        command: "a.fail",
        outcome: GateOutcome.Fail,
        detail: "Launch Pad is occupied",
      },
      {
        command: "b.unknown",
        outcome: GateOutcome.Unknown,
        detail: "the facilities scenario is not loaded",
      },
    );

    expect(selectCommandGate(both, "a.fail")).toMatchObject({
      blocked: true,
      undetermined: false,
    });
    expect(selectCommandGate(both, "b.unknown")).toMatchObject({
      blocked: false,
      undetermined: true,
    });
  });

  it("does not block on an Abstain: the answer depends on the arguments", () => {
    const gate = selectCommandGate(
      report({ command: "flight.launch", outcome: GateOutcome.Abstain }),
      "flight.launch",
    );

    expect(gate?.blocked).toBe(false);
    expect(gate?.undetermined).toBe(false);
  });

  it("answers undefined for a command with no entry, so an ungated control is untouched", () => {
    expect(
      selectCommandGate(
        report({ command: "flight.launch", outcome: GateOutcome.Fail }),
        "career.crew.hire",
      ),
    ).toBeUndefined();
  });

  it("answers undefined with no report at all, so a disconnected client degrades to the old behaviour", () => {
    expect(selectCommandGate(undefined, "flight.launch")).toBeUndefined();
  });

  it("carries the command id, since a reason with no subject names no control", () => {
    const gate = selectCommandGate(
      report({ command: "career.crew.hire", outcome: GateOutcome.Fail }),
      "career.crew.hire",
    );

    expect(gate?.command).toBe("career.crew.hire");
  });

  it("reports an empty detail as absent rather than as an empty sentence", () => {
    // The composer falls through to its own general wording on `undefined`; an empty string would win the `??` and leave the reason blank.
    const gate = selectCommandGate(
      report({
        command: "flight.launch",
        outcome: GateOutcome.Fail,
        detail: "",
      }),
      "flight.launch",
    );

    expect(gate?.detail).toBeUndefined();
  });
});

describe("selectCommandGate for an item named by two arguments", () => {
  const gates: CommandGateReport = {
    gates: [
      {
        command: "science.experiment.deploy",
        verdict: { outcome: GateOutcome.Abstain, detail: "" },
        itemSets: [
          {
            argument: "partId+experimentId",
            items: [
              {
                value: "77\u001fbarometerScan",
                verdict: {
                  outcome: GateOutcome.Fail,
                  errorCode: CommandErrorCode.WrongState,
                  detail: "the experiment has already been run",
                },
              },
            ],
          },
        ],
      },
    ],
    channels: [],
  };

  it("blocks the call naming that part and that experiment, and no other experiment of the part", () => {
    expect(
      selectCommandGate(gates, "science.experiment.deploy", {
        partId: "77",
        experimentId: "barometerScan",
      }),
    ).toMatchObject({
      blocked: true,
      detail: "the experiment has already been run",
    });
    expect(
      selectCommandGate(gates, "science.experiment.deploy", {
        partId: "77",
        experimentId: "temperatureScan",
      }),
    ).toMatchObject({ blocked: false });
  });

  it("leaves a call that names only one of the two on the command's own verdict", () => {
    expect(
      selectCommandGate(gates, "science.experiment.deploy", { partId: "77" }),
    ).toMatchObject({ blocked: false });
  });
});

describe("a gate report the mod has withdrawn", () => {
  // The wire says a report is gone with a null payload, which is what the new active vessel's report is while it has none.
  const withdrawn = null;

  it("merges as no report, whichever of the three is withdrawn", () => {
    const live = report({ command: "a.b", outcome: GateOutcome.Pass });
    expect(mergeGateReports(withdrawn, withdrawn, withdrawn)).toBeUndefined();
    expect(mergeGateReports(live, withdrawn, withdrawn)).toBe(live);
    expect(mergeGateReports(withdrawn, live, withdrawn)).toBe(live);
    expect(
      selectCommandGate(mergeGateReports(withdrawn), "a.b"),
    ).toBeUndefined();
  });
});
