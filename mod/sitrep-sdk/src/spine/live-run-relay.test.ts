import { describe, expect, it } from "vitest";
import { type SampleColumns, stateAtColumns } from "./live-run-relay";

const MUN_MU = 65_138_397_520.78;
const SMA = 260_000;
const MEAN_MOTION = Math.sqrt(MUN_MU / SMA ** 3);

/**
 * Two samples 20 s apart of a craft on an orbit near a circle, as a run gives
 * them: the craft moves on by the mean motion, while the low point each
 * sample counts its anomaly from lies 40 degrees further round in the second.
 */
function nearCircle(): SampleColumns {
  const lowPoint = [80, 120];
  const longitude = [200, 200 + (MEAN_MOTION * 20 * 180) / Math.PI];
  return {
    t: [0, 20],
    body: [2, 2],
    altitudeAsl: [60_000, 60_001],
    orbitalSpeed: [500.5, 500.5],
    sma: [SMA, SMA],
    ecc: [0.0002, 0.0002],
    inc: [0, 0],
    lan: [0, 0],
    argPe: lowPoint,
    meanAnomalyAtEpoch: longitude.map(
      (at, i) => (((at - lowPoint[i]) * Math.PI) / 180) % (2 * Math.PI),
    ),
    mu: [MUN_MU, MUN_MU],
  };
}

/** Degrees round the orbit the state's own elements put the craft, from the reference direction. */
const longitudeOf = (s: {
  lan: number;
  argPe: number;
  meanAnomalyAtEpoch: number;
}) => s.lan + s.argPe + (s.meanAnomalyAtEpoch * 180) / Math.PI;

describe("stateAtColumns", () => {
  it("puts the craft between two samples where its own elements say, when the samples count the anomaly from different low points", () => {
    const state = stateAtColumns(nearCircle(), 10);
    expect(state).toBeDefined();
    if (!state) return;
    const expected = 200 + (MEAN_MOTION * 10 * 180) / Math.PI;
    expect(longitudeOf(state)).toBeCloseTo(expected, 6);
  });

  it("gives each sample's own anomaly at the sample", () => {
    const columns = nearCircle();
    expect(stateAtColumns(columns, 0)?.meanAnomalyAtEpoch).toBeCloseTo(
      columns.meanAnomalyAtEpoch[0],
      12,
    );
    expect(stateAtColumns(columns, 20)?.meanAnomalyAtEpoch).toBeCloseTo(
      columns.meanAnomalyAtEpoch[1],
      12,
    );
  });

  describe("between two samples half a minute apart on an orbit that is not a circle", () => {
    const RADIUS = 200_000;
    const ECC = 0.054;
    const BIG = 263_700;
    const motion = Math.sqrt(MUN_MU / BIG ** 3);

    /** Where the craft is in its orbit's plane, and how fast, `t` seconds on from 55 degrees of mean anomaly before its low point. */
    function craftAt(t: number) {
      const mean = (-55 * Math.PI) / 180 + motion * t;
      let e = mean;
      for (let k = 0; k < 30; k++)
        e -= (e - ECC * Math.sin(e) - mean) / (1 - ECC * Math.cos(e));
      const r = BIG * (1 - ECC * Math.cos(e));
      const rate = Math.sqrt(MUN_MU * BIG) / r;
      const pos = [
        BIG * (Math.cos(e) - ECC),
        BIG * Math.sqrt(1 - ECC ** 2) * Math.sin(e),
      ];
      const vel = [
        -rate * Math.sin(e),
        rate * Math.sqrt(1 - ECC ** 2) * Math.cos(e),
      ];
      return { pos, vel, r, speed: Math.hypot(vel[0], vel[1]) };
    }

    function eccentric(): SampleColumns {
      const at = [craftAt(0), craftAt(30)];
      return {
        ...nearCircle(),
        t: [0, 30],
        altitudeAsl: at.map((s) => s.r - RADIUS),
        orbitalSpeed: at.map((s) => s.speed),
        place: {
          px: at.map((s) => s.pos[0]),
          py: at.map((s) => s.pos[1]),
          pz: [0, 0],
          vx: at.map((s) => s.vel[0]),
          vy: at.map((s) => s.vel[1]),
          vz: [0, 0],
        },
      };
    }

    it("gives the craft's height and speed a second on to within a millimetre and a millimetre a second", () => {
      const state = stateAtColumns(eccentric(), 1.04);
      const truth = craftAt(1.04);
      expect(state).toBeDefined();
      if (!state) return;
      expect(Math.abs(state.altitudeAsl - (truth.r - RADIUS))).toBeLessThan(
        0.001,
      );
      expect(Math.abs(state.orbitalSpeed - truth.speed)).toBeLessThan(0.001);
    });

    it("gives each sample's own height and speed at the sample", () => {
      const columns = eccentric();
      expect(stateAtColumns(columns, 0)?.altitudeAsl).toBeCloseTo(
        columns.altitudeAsl[0],
        6,
      );
      expect(stateAtColumns(columns, 30)?.orbitalSpeed).toBeCloseTo(
        columns.orbitalSpeed[1],
        9,
      );
    });
  });
});
