import { describe, expect, it } from "vitest";
import { describeControl } from "./signalVerdict";

describe("the control state in words", () => {
  it("says the grade, and who is in control where the game says", () => {
    const labelled = [
      "None",
      "Probe",
      "Kerbal",
      "Partial",
      "Full",
      "ProbeNone",
      "ProbePartial",
      "ProbeFull",
      "KerbalNone",
      "KerbalPartial",
      "KerbalFull",
      "Unknown",
    ].map((name) => describeControl(name, undefined).label);

    expect(labelled).toEqual([
      "None",
      "Probe core",
      "Crew",
      "Partial",
      "Full",
      "None (probe core)",
      "Partial (probe core)",
      "Full (probe core)",
      "None (crew)",
      "Partial (crew)",
      "Full (crew)",
      "Unknown",
    ]);
  });
});
