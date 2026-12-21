import type { CoastAnswer, CoastAsk } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { joinStretches, pointsAsked } from "./joinStretches";

const ask = (over: Partial<CoastAsk> = {}): CoastAsk => ({
  bodyIndex: 1,
  mu: 3.5316e12,
  ut: 100,
  toUt: 4_000,
  pos: [700_000, 0, 0],
  vel: [0, 2_246, 0],
  maxPoints: 1_024,
  ...over,
});

const stretch = (firstPoint: number, lastPoint: number, ut = 100) =>
  ask({ firstPoint, lastPoint, ut });

/** A path whose points say which they are, cut to `count`. */
const path = (points: readonly number[]): CoastAnswer => ({
  kind: "analytic",
  centreBodyIndex: 1,
  states: points.map((ut) => ({ ut, pos: [0, 0, 0], vel: [0, 0, 0] })),
});

const points = (answer: CoastAnswer | undefined) =>
  answer && answer.kind !== "refused"
    ? answer.states.map((s) => s.ut)
    : undefined;

describe("joinStretches", () => {
  it("sends a path's start once for all the stretches read from it", () => {
    const { sent } = joinStretches([
      stretch(3, 6),
      stretch(0, 1, 200),
      stretch(40, 43),
      stretch(90, 90),
    ]);

    expect(sent.map((s) => s.stretches)).toEqual([
      [3, 6, 40, 43, 90, 90],
      undefined,
    ]);
    expect(sent.map((s) => s.ask.ut)).toEqual([100, 200]);
  });

  it("gives each ask the points of its own stretch", () => {
    const { answers } = joinStretches([
      stretch(3, 5),
      stretch(0, 1, 200),
      stretch(40, 41),
    ]);

    expect(
      answers([path([3, 4, 5, 40, 41]), path([0, 1])]).map(points),
    ).toEqual([
      [3, 4, 5],
      [0, 1],
      [40, 41],
    ]);
  });

  it("gives a stretch past a path's end the points there are", () => {
    const { answers } = joinStretches([
      stretch(3, 5),
      stretch(40, 42),
      stretch(50, 52),
    ]);

    expect(answers([path([3, 4, 5, 40])]).map(points)).toEqual([
      [3, 4, 5],
      [40],
      [],
    ]);
  });

  it("gives every stretch of a refused path its refusal", () => {
    const refused: CoastAnswer = {
      kind: "refused",
      refusal: "No.",
      stillWorking: false,
    };
    const { answers } = joinStretches([stretch(3, 5), stretch(40, 42)]);

    expect(answers([refused])).toEqual([refused, refused]);
    expect(answers([])).toEqual([undefined, undefined]);
  });

  it("sends apart what is not a rising run of stretches of one path", () => {
    const asks = [
      stretch(3, 6),
      stretch(6, 9),
      ask(),
      ask({ firstPoint: 12 }),
      { ...stretch(20, 22), analytic: true },
    ];

    expect(joinStretches(asks).sent).toEqual(asks.map((a) => ({ ask: a })));
  });
});

describe("pointsAsked", () => {
  it("is every point an ask allows when it names no stretch", () => {
    expect(pointsAsked({ ask: ask() })).toBe(1_024);
  });

  it("is the points from an ask's first to its last, and no more than it allows", () => {
    expect(pointsAsked({ ask: stretch(64, 255) })).toBe(192);
    expect(pointsAsked({ ask: stretch(1_000, 2_000) })).toBe(24);
  });

  it("is the points of every stretch of a joined ask", () => {
    const { sent } = joinStretches([stretch(0, 63), stretch(64, 255)]);
    expect(sent).toHaveLength(1);
    expect(pointsAsked(sent[0])).toBe(256);
  });
});
