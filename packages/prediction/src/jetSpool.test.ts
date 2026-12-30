import { LiveCraft } from "./liveCraft";
import { recordedCraft } from "./test/fixtures";
import { RAPIER_JET, withRapier } from "./test/rapier";

/*
 * The take-off run of a craft with two `RAPIER` engines, as the game streamed it
 * at full throttle: seconds from the first sample with thrust, the air's density
 * in kg/m³, the Mach number, and the thrust of both engines in kN.
 */
const RECORDED: readonly [number, number, number, number][] = [
  [0.0, 1.14692, 0.0031, 17.28],
  [1.04, 1.14692, 0.0098, 50.95],
  [2.08, 1.14692, 0.0229, 78.23],
  [3.12, 1.14692, 0.0413, 100.14],
  [4.16, 1.14693, 0.0639, 117.48],
  [5.2, 1.14694, 0.0895, 131.02],
  [6.24, 1.14695, 0.1176, 141.62],
  [7.28, 1.14696, 0.1473, 150.28],
  [8.32, 1.14698, 0.1785, 158.09],
  [9.36, 1.147, 0.211, 166.18],
  [10.4, 1.14702, 0.245, 174.85],
  [11.44, 1.14704, 0.2802, 184.31],
  [12.48, 1.14705, 0.3169, 194.85],
  [13.52, 1.14707, 0.3552, 206.71],
  [14.56, 1.14709, 0.3937, 219.72],
  [15.6, 1.14715, 0.4286, 232.55],
];
/** Seconds the engines had been building thrust at the first sample, which the stream does not say: the start that fits the samples best. */
const BUILDING_FOR = 0.46;

const jet = () => {
  const live = new LiveCraft(withRapier(recordedCraft().craft));
  live.fireStage();
  return live;
};
const thrust = (live: LiveCraft, density: number, mach: number) =>
  live
    .burns(1, 1, { density, mach })
    .reduce((sum, burn) => sum + burn.thrust, 0);

describe("how a jet's thrust builds", () => {
  it("follows the thrust the game recorded along a take-off run", () => {
    const live = jet();
    let at = -BUILDING_FOR;
    for (const [t, density, mach, recorded] of RECORDED) {
      live.spool(1, t - at);
      at = t;
      expect(Math.abs(2 * thrust(live, density, mach) - recorded)).toBeLessThan(
        0.3,
      );
    }
  });

  it("closes the same share of what is left each second, up and down, whatever the step", () => {
    const share = (rate: number) => (1 - rate * 0.02) ** 50;
    for (const step of [0.02, 0.1, 1]) {
      const live = jet();
      const run = (throttle: number, seconds: number) => {
        for (let i = 0; i < Math.round(seconds / step); i++)
          live.spool(throttle, step);
        return thrust(live, 1.225, 0) / 105;
      };
      expect(run(1, 1)).toBeCloseTo(1 - share(0.2), 6);
      expect(run(1, 1)).toBeCloseTo(1 - share(0.2) ** 2, 6);
      expect(run(1, 60)).toBe(1);
      expect(RAPIER_JET.decelerationSpeed).toBe(0.35);
      expect(run(0, 1)).toBeCloseTo(share(0.35), 6);
      expect(run(0, 60)).toBe(0);
    }
  });
});
