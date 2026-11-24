import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import {
  nextContactUt,
  noReachReasonOf,
  type PlannedContact,
  sendStatusFor,
} from "./commcastSendStatus";

describe("sendStatusFor", () => {
  it("has nothing to say about an addressee in contact", () => {
    expect(sendStatusFor([])).toBeUndefined();
  });

  it("calls an addressee off the roster out of contact with no return, likely lost", () => {
    expect(sendStatusFor(["Woomera Range"])).toEqual({
      contact: { kind: "none" },
      arrival: "likely-lost",
    });
  });

  it("says when the plan has the addressee back, and still calls the words likely lost", () => {
    const back = value("s", 2280);
    expect(sendStatusFor(["Jeb's Lander"], back)).toEqual({
      contact: { kind: "back-in", seconds: back },
      arrival: "likely-lost",
    });
  });
});

describe("sendStatusFor with a reason", () => {
  it("carries the reason the plan gives for the missing contact", () => {
    expect(sendStatusFor(["Jeb's Lander"], undefined, "unpowered")).toEqual({
      contact: { kind: "none", reason: "unpowered" },
      arrival: "likely-lost",
    });
  });
});

describe("noReachReasonOf", () => {
  const ut = (n: number) => value("ut", n);
  const plan: PlannedContact[] = [
    {
      a: "vessel:probe",
      b: "ground:ksc",
      horizonUt: ut(20_000),
      windows: [],
      noReachReason: "unpowered",
    },
    { a: "vessel:lander", b: "ground:ksc", horizonUt: ut(20_000), windows: [] },
  ];

  it("names the reason when the pair between this vantage and an addressee has one", () => {
    expect(noReachReasonOf(plan, "ground:ksc", ["vessel:probe"])).toBe(
      "unpowered",
    );
  });

  it("names none for a pair that has no reason, and for a pair the plan does not hold", () => {
    expect(
      noReachReasonOf(plan, "ground:ksc", ["vessel:lander"]),
    ).toBeUndefined();
    expect(
      noReachReasonOf(plan, "ground:ksc", ["vessel:other"]),
    ).toBeUndefined();
  });
});

describe("nextContactUt", () => {
  const ut = (n: number) => value("ut", n);
  const plan: PlannedContact[] = [
    {
      a: "ground:ksc",
      b: "vessel:probe",
      horizonUt: ut(20_000),
      windows: [
        { closeUt: ut(1_000) },
        { openUt: ut(3_280), closeUt: ut(4_000) },
        { openUt: ut(9_000) },
      ],
    },
  ];

  it("finds the next window to open, whichever end the pair was planned from", () => {
    expect(
      nextContactUt(plan, "ground:ksc", "vessel:probe", value("ut", 1_000)),
    ).toEqual(ut(3_280));
    expect(
      nextContactUt(plan, "vessel:probe", "ground:ksc", value("ut", 5_000)),
    ).toEqual(ut(9_000));
  });

  it("claims no return when a stretch the plan cannot say comes before the next window, since contact may come back within it", () => {
    const blind: PlannedContact[] = [
      { ...plan[0], notKnown: [{ fromUt: ut(2_000), toUt: ut(2_500) }] },
    ];
    expect(
      nextContactUt(blind, "ground:ksc", "vessel:probe", value("ut", 1_000)),
    ).toBeUndefined();
    expect(
      nextContactUt(blind, "ground:ksc", "vessel:probe", value("ut", 5_000)),
    ).toEqual(ut(9_000));
  });

  it("claims no return while the plan predicts contact now, since the roster has just said otherwise", () => {
    expect(
      nextContactUt(plan, "ground:ksc", "vessel:probe", value("ut", 500)),
    ).toBeUndefined();
    expect(
      nextContactUt(plan, "ground:ksc", "vessel:probe", value("ut", 9_500)),
    ).toBeUndefined();
  });

  it("claims no return for a pair the plan does not cover or one with no window left before its horizon", () => {
    expect(
      nextContactUt(plan, "ground:ksc", "vessel:other", value("ut", 1_000)),
    ).toBeUndefined();
    const closed: PlannedContact[] = [
      {
        a: "ground:ksc",
        b: "vessel:probe",
        horizonUt: ut(20_000),
        windows: [{ closeUt: ut(1_000) }],
      },
    ];
    expect(
      nextContactUt(closed, "ground:ksc", "vessel:probe", value("ut", 2_000)),
    ).toBeUndefined();
  });
});
