import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { spanOf } from "./span";

const MU = 3.5316e12;
const SMA = 700_000;
const PERIOD = 2 * Math.PI * Math.sqrt(SMA ** 3 / MU);

const orbit = (over: Record<string, unknown> = {}) =>
  ({
    sma: value("m", SMA),
    ecc: value("1", 0),
    mu: value("m³/s²", MU),
    patches: [],
    horizon: {},
    ...over,
  }) as never;

const base = {
  orbit: orbit(),
  baseUt: 1_000,
  throttle: 0,
  stages: [],
  resting: false,
  rotationPeriod: 21_600,
};

describe("how far ahead the live run flies", () => {
  it("is one turn of the orbit for a craft that is coasting", () => {
    const span = spanOf(base);
    expect(span).toMatchObject({ reason: "one orbit ahead" });
    if ("notKnown" in span) throw new Error(span.notKnown);
    expect(span.seconds).toBeCloseTo(PERIOD, 6);
  });

  it("adds the burn the held throttle gives the stages that remain", () => {
    const span = spanOf({
      ...base,
      throttle: 0.5,
      stages: [
        { stage: 1, burnTime: value("s", 40) },
        { stage: 0, burnTime: value("s", 20) },
      ] as never,
    });
    if ("notKnown" in span) throw new Error(span.notKnown);
    expect(span.seconds).toBeCloseTo(120 + PERIOD, 6);
    expect(span.reason).toBe(
      "the stages burn out and the craft goes one orbit ahead",
    );
  });

  it("is not known when a throttle is held and a stage's burn time is not read", () => {
    expect(
      spanOf({ ...base, throttle: 1, stages: [{ stage: 0 }] as never }),
    ).toHaveProperty("notKnown");
  });

  it("is one turn of the body for a craft at rest with nothing to lift it", () => {
    const span = spanOf({ ...base, resting: true });
    if ("notKnown" in span) throw new Error(span.notKnown);
    expect(span.seconds).toBe(21_600);
    expect(span.reason).toBe("one turn of the body");
  });

  it("follows the patch after an exit for an orbit that does not close", () => {
    const span = spanOf({
      ...base,
      orbit: orbit({
        ecc: value("1", 1.4),
        patches: [
          {},
          { startUt: value("ut", 5_000), period: value("s", 9_000) },
        ],
      }),
    });
    if ("notKnown" in span) throw new Error(span.notKnown);
    expect(span.seconds).toBe(4_000 + 9_000);
  });

  it("takes the provider's stated end when the next orbit does not close either", () => {
    const span = spanOf({
      ...base,
      orbit: orbit({
        ecc: value("1", 1.4),
        patches: [{}, { startUt: value("ut", 5_000) }],
        horizon: { untilUt: value("ut", 3_000) },
      }),
    });
    if ("notKnown" in span) throw new Error(span.notKnown);
    expect(span.seconds).toBe(2_000);
  });

  it("is not known for an open orbit with no end stated", () => {
    expect(
      spanOf({ ...base, orbit: orbit({ ecc: value("1", 1.4) }) }),
    ).toHaveProperty("notKnown");
  });

  it("is cut short where a command it cannot apply arrives", () => {
    const span = spanOf({
      ...base,
      capAt: {
        t: 30,
        reason:
          "autopilot.run reaches the craft and what it does is not modelled",
      },
    });
    expect(span).toMatchObject({
      seconds: 30,
      reason:
        "autopilot.run reaches the craft and what it does is not modelled",
    });
  });
});
