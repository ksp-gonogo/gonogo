import {
  type GimbalSwings,
  gimbalAuthority,
  steeredEngine,
  steeredThrust,
} from "./gimbal";
import { cross, type Vec3 } from "./math";
import { parachuteHopCraft } from "./test/fixtures";
import type { PartGimbal } from "./types";

const NOSE: Vec3 = [0, 1, 0];
const A: Vec3 = [1, 0, 0];
const B: Vec3 = [0, 0, 1];
const sine = (degrees: number) => Math.sin((degrees * Math.PI) / 180);

/** A 100 kN engine pushing up the nose, its pivot `height` metres from the centre of mass, on `gimbal`. */
const engineOn = (gimbal: Partial<PartGimbal>, height = -2) => {
  const part = parachuteHopCraft().craft.parts.find((p) => p.engine);
  if (!part?.engine) throw new Error("the craft has no engine");
  return steeredEngine(
    {
      ...part,
      position: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      engine: {
        ...part.engine,
        thrustDirection: NOSE,
        gimbalPosition: [0, height, 0],
        gimbal: {
          axisX: A,
          axisY: B,
          rangeX: { positive: 4, negative: 4 },
          rangeY: { positive: 4, negative: 4 },
          limiter: 1,
          locked: false,
          ...gimbal,
        },
      },
    },
    100,
    [0, 0, 0],
    NOSE,
    A,
    B,
  );
};

/** The torque about the centre of mass a full control about `turn` gives at once. */
const torque = (engine: ReturnType<typeof engineOn>, turn: Vec3) =>
  cross(engine.arm, steeredThrust(engine, turn, {}, 0.02));

describe("an engine's gimbal", () => {
  it.each([
    -2, 2,
  ])("turns the craft the way it is asked, with its pivot %i m from the centre of mass", (height) => {
    const engine = engineOn({}, height);
    expect(torque(engine, A)[0]).toBeCloseTo(200 * sine(4), 0);
    expect(torque(engine, B)[2]).toBeCloseTo(200 * sine(4), 0);
    expect(gimbalAuthority(engine, A)).toBeCloseTo(200 * sine(4), 6);
  });

  it("gives nothing while it is locked", () => {
    const engine = engineOn({ locked: true });
    expect(gimbalAuthority(engine, A)).toBe(0);
    expect(steeredThrust(engine, A, {}, 0.02)).toEqual([0, 100, 0]);
  });

  it("swings its limiter's share of its range", () => {
    expect(gimbalAuthority(engineOn({ limiter: 0.5 }), A)).toBeCloseTo(
      200 * sine(2),
      6,
    );
  });

  it("swings a different way each side and about each axis where its ranges differ", () => {
    const engine = engineOn({
      rangeX: { positive: 6, negative: 2 },
      rangeY: { positive: 0, negative: 0 },
    });
    /* The pivot is behind the centre of mass, so a turn about an axis swings the nozzle the other way about it. */
    expect(torque(engine, A)[0]).toBeCloseTo(200 * sine(2), 0);
    expect(torque(engine, [-1, 0, 0])[0]).toBeCloseTo(-200 * sine(6), 0);
    expect(gimbalAuthority(engine, A)).toBeCloseTo(
      100 * (sine(2) + sine(6)),
      6,
    );
    expect(gimbalAuthority(engine, B)).toBe(0);
  });

  it("closes the game's share of the swing each step when it takes time to answer", () => {
    const engine = engineOn({ responseSpeed: 10 });
    const swings: GimbalSwings = {};
    const reached = [1, 2, 3].map(() => {
      steeredThrust(engine, A, swings, 0.02);
      return Math.abs(swings[engine.id][0]) / sine(4);
    });
    expect(reached[0]).toBeCloseTo(0.2, 6);
    expect(reached[1]).toBeCloseTo(0.36, 6);
    expect(reached[2]).toBeCloseTo(0.488, 6);
  });
});
