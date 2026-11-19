import { evaluate, makeCurve } from "./curve";

describe("curve", () => {
  it("smooths keys written without slopes the way the game does", () => {
    /*
     * The Swivel's specific impulse curve. At 7.49 km over Kerbin (0.2878
     * atm) a recorded flight showed 201.02 kN of its 215 kN, which is an Isp
     * of 299.2 s. A straight line between the keys gives 299.9 s.
     */
    const isp = makeCurve([
      { x: 0, y: 320 },
      { x: 1, y: 250 },
      { x: 6, y: 0.001 },
    ]);
    expect(evaluate(isp, 0.2878)).toBeCloseTo(299.26, 1);
    expect((215 * evaluate(isp, 0.2878)) / 320).toBeCloseTo(201.02, 0);
  });

  it("holds the end key's value beyond either end", () => {
    const c = makeCurve([
      { x: 0.3, y: 0.167, in: 0, out: 0 },
      { x: 0.8, y: 0.167, in: 0, out: -0.39 },
    ]);
    expect(evaluate(c, 0)).toBe(0.167);
    expect(evaluate(c, 5)).toBe(0.167);
  });

  it("follows the slopes a key is written with", () => {
    const c = makeCurve([
      { x: 0, y: 0, in: 0, out: 2 },
      { x: 1, y: 0, in: -2, out: 0 },
    ]);
    expect(evaluate(c, 0.5)).toBeCloseTo(0.5, 9);
  });
});
