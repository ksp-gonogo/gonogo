import { hohmannToRadius } from "@ksp-gonogo/core";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { holdFreeStart } from "./freeStart";

const MU = 3.5316e12;
const PERIOD = 1958;
const NOW = 90_000;

function sequence(timeToPe: number) {
  const plan = hohmannToRadius(
    {
      sma: 700_000,
      eccentricity: 0.0001,
      ApR: 700_070,
      PeR: 699_930,
      timeToAp: value("s", (timeToPe + PERIOD / 2) % PERIOD),
      timeToPe: value("s", timeToPe),
    },
    MU,
    value("ut", NOW),
    900_000,
  );
  if (!plan) throw new Error("no plan");
  return plan;
}

const starts = (s: ReturnType<typeof sequence>) =>
  s.burns.map((b) => b.ut.valueOf());

describe("holdFreeStart", () => {
  it("moves both burns to the held start, keeping the time between them", () => {
    const live = sequence(1803);
    const held = holdFreeStart(live, NOW + 1697, NOW, PERIOD);
    const gap = starts(live)[1] - starts(live)[0];
    expect(starts(held)).toEqual([NOW + 1697, NOW + 1697 + gap]);
    expect(held.totalDeltaV).toBe(live.totalDeltaV);
  });

  it("carries a start that has passed on by whole periods", () => {
    const held = holdFreeStart(sequence(500), NOW - 10, NOW, PERIOD);
    expect(starts(held)[0]).toBe(NOW - 10 + PERIOD);
  });

  it("carries a start more than a period ahead back to within one period of now", () => {
    const held = holdFreeStart(
      sequence(500),
      NOW + 700 + 40 * PERIOD,
      NOW,
      PERIOD,
    );
    expect(starts(held)[0]).toBe(NOW + 700);
  });

  it("leaves the sequence alone with no period to carry it by", () => {
    const live = sequence(500);
    expect(holdFreeStart(live, NOW - 10, NOW, Number.NaN)).toBe(live);
  });
});
