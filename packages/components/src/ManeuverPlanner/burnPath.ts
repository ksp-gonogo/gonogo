import { type BurnStateAt, burnStateOf } from "@ksp-gonogo/core";
import {
  type AnsweredState,
  CRAFT_ANSWERS_PER_ORBIT,
  CraftPath,
  type PathSource,
  Unanswered,
} from "@ksp-gonogo/prediction";
import { PerfBudget } from "@ksp-gonogo/sitrep-sdk";

/** Asks of the provider per second for the path a burn is projected from. */
export const BURN_PATH_BUDGET = new PerfBudget({
  name: "Burn path asks/sec",
  threshold: 6,
  windowMs: 1000,
  unit: "asks",
});

/** The craft's orbit at one instant, as the planner's own inputs carry it. */
export interface BurnPathSeed {
  ut: number;
  mu: number;
  /** The body the craft orbits, by its index in the game. */
  orbitedIndex: number;
  sma: number;
  ecc: number;
  /** Degrees. */
  inclination: number;
  lan: number;
  argPe: number;
  trueAnomaly: number;
}

type Vec3 = [number, number, number];
const rad = (deg: number) => (deg * Math.PI) / 180;

/**
 * The craft's state at the seed's own instant, from its orbit and where it is
 * on it: the same instant, so nothing is moved through time. The state the
 * provider is asked from.
 */
export function seedState(seed: BurnPathSeed): AnsweredState {
  const { mu, sma, ecc } = seed;
  const nu = rad(seed.trueAnomaly);
  const p = sma * (1 - ecc * ecc);
  const r = p / (1 + ecc * Math.cos(nu));
  const speed = Math.sqrt(mu / p);
  const px = r * Math.cos(nu);
  const py = r * Math.sin(nu);
  const vx = -speed * Math.sin(nu);
  const vy = speed * (ecc + Math.cos(nu));
  const [cO, sO] = [Math.cos(rad(seed.lan)), Math.sin(rad(seed.lan))];
  const [cw, sw] = [Math.cos(rad(seed.argPe)), Math.sin(rad(seed.argPe))];
  const [ci, si] = [
    Math.cos(rad(seed.inclination)),
    Math.sin(rad(seed.inclination)),
  ];
  const toInertial = (x: number, y: number): Vec3 => [
    (cO * cw - sO * sw * ci) * x + (-cO * sw - sO * cw * ci) * y,
    (sO * cw + cO * sw * ci) * x + (-sO * sw + cO * cw * ci) * y,
    sw * si * x + cw * si * y,
  ];
  return {
    ut: seed.ut,
    position: toInertial(px, py),
    velocity: toInertial(vx, vy),
  };
}

const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** When the path asked for ends, for a craft of orbital period `period` from `seedUt`, reaching `burnUt` with a period of margin. */
export function pathEnd(
  seedUt: number,
  period: number,
  burnUt: number,
): number {
  const periods = Math.max(2, Math.ceil((burnUt - seedUt) / period) + 1);
  return seedUt + periods * period;
}

/**
 * The path the provider answers for the craft from the seed to `until`,
 * as the burn state at any instant it covers, read between its answers. The
 * true anomaly there is the seed's plus the angle the craft has swept in its
 * orbital plane. Throws {@link ProviderRefused} with the provider's own words
 * on a refusal and {@link Unanswered} where nothing answered; the returned
 * reader answers `null` outside the answered span and on an unbound path.
 */
export async function askBurnPath(
  source: PathSource,
  seed: BurnPathSeed,
  until: number,
): Promise<{ at: BurnStateAt; until: number }> {
  const start = seedState(seed);
  const period = 2 * Math.PI * Math.sqrt(seed.sma ** 3 / seed.mu);
  const path = new CraftPath(
    source,
    { index: seed.orbitedIndex, mu: seed.mu },
    start,
    () => BURN_PATH_BUDGET.record(),
  );
  const read = await path.over({
    from: seed.ut,
    to: until,
    spacing: period / CRAFT_ANSWERS_PER_ORBIT,
  });
  const h = cross(start.position as Vec3, start.velocity as Vec3);
  return {
    until,
    at: (burnUt) => {
      let state: ReturnType<typeof read>;
      try {
        state = read(burnUt.valueOf());
      } catch (error) {
        if (error instanceof Unanswered) return null;
        throw error;
      }
      const swept = Math.atan2(
        dot(cross(start.position as Vec3, state.position as Vec3), h) /
          Math.hypot(...h),
        dot(start.position as Vec3, state.position as Vec3),
      );
      return burnStateOf(
        state.position,
        state.velocity,
        seed.mu,
        seed.trueAnomaly + (swept * 180) / Math.PI,
      );
    },
  };
}
