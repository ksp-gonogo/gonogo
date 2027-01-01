import { airAt, warmed } from "./body";
import { airHeating, HEATING } from "./heating";
import type { ChuteSafeSpeed, PartParachute, PredictionBody } from "./types";

/** The speed in m/s an armed canopy is held shut above where the game's own figures for it are not known. */
const SAFE_SPEED = 250;

/** Heights the boundary is stated at, spread evenly from the datum to the top of the air. */
const HEIGHTS = 48;

/** The fastest a craft is asked about, in m/s, past the escape speed of every stock body with air but Jool. */
const FASTEST = 6_000;

/** Halvings of {@link FASTEST}, which leave the boundary within a tenth of a metre a second. */
const HALVINGS = 16;

/** The air a canopy would open into. */
export interface CanopyAir {
  /** The craft's speed through the air, in m/s. */
  speed: number;
  mach: number;
  /** In kg/m³. */
  density: number;
  /** The larger of the air's temperature and the temperature the craft's speed heats it to, in kelvin, as the game works it out. Absent where the body's heating figures are not known. */
  externalTemperature?: number;
  /** False while the craft climbs, which holds shut a canopy that drags by its own area. Absent reads as falling. */
  descending?: boolean;
}

/** The air at a height as a canopy on a craft doing `speed` m/s through it meets it. */
export function canopyAir(
  body: PredictionBody,
  air: ReturnType<typeof airAt>,
  speed: number,
): CanopyAir {
  const mach = air.soundSpeed > 0 ? speed / air.soundSpeed : 0;
  const heats = body.atmosphere;
  return {
    speed,
    mach,
    density: air.density,
    ...(heats &&
    heats.shockTemperatureMultiplier !== undefined &&
    heats.reentryHeatScale !== undefined &&
    air.density > 0
      ? {
          externalTemperature: airHeating({
            speed,
            mach,
            density: air.density,
            temperature: air.temperature,
            adiabaticIndex: heats.adiabaticIndex,
            convectionMultiplier: heats.convectionMultiplier ?? 1,
            shockTemperatureMultiplier: heats.shockTemperatureMultiplier,
            reentryHeatScale: heats.reentryHeatScale,
          }).externalTemperature,
        }
      : {}),
  };
}

/**
 * Whether the game lets an armed canopy open in this air: its safe-deploy
 * check, which holds the canopy shut until the air ahead of the craft is cool
 * enough for it. A canopy the player lets open when the game calls it risky
 * is held to the safe rule too, since the canopy's own temperature, which
 * that state is worked from, is not flown.
 */
export function safeToOpen(
  rule: PartParachute["safeDeploy"],
  air: CanopyAir,
): boolean {
  if (!rule || air.externalTemperature === undefined)
    return air.speed <= SAFE_SPEED;
  if (rule.automatic >= 2) return true;
  const blend = (to: number, share: number) =>
    1 + (to - 1) * Math.min(1, Math.max(0, share));
  const { fullToCrossSectionLerpStart: start, fullToCrossSectionLerpEnd: end } =
    HEATING;
  const byMach = blend(
    (rule.machBase + air.mach) ** rule.machPower,
    (air.mach * rule.machScalar - start) / (end - start),
  );
  const heated = air.externalTemperature * blend(byMach, air.density);
  return heated <= rule.maxTemperature * rule.safeShare;
}

/**
 * The greatest speed every one of `rules` lets its canopy open at, height by
 * height, by asking {@link safeToOpen} itself. Nothing for a craft with no
 * canopy, and nothing where the game did not state a canopy's rule, where the
 * player has it open at any risk, or where the body's heating is not known. A
 * height at which no speed is safe is left out.
 */
export function chuteSafeSpeeds(
  rules: readonly PartParachute["safeDeploy"][],
  body: PredictionBody,
  temperatureScale: number,
): readonly ChuteSafeSpeed[] | undefined {
  const top = body.atmosphere?.depth;
  if (top === undefined || rules.length === 0) return undefined;
  if (rules.some((rule) => !rule || rule.automatic >= 2)) return undefined;
  const speeds: ChuteSafeSpeed[] = [];
  for (let i = 0; i < HEIGHTS; i++) {
    const altitude = (top * i) / HEIGHTS;
    const air = warmed(airAt(body, altitude), temperatureScale);
    const safe = (speed: number) => {
      const met = canopyAir(body, air, speed);
      return (
        met.externalTemperature !== undefined &&
        rules.every((rule) => safeToOpen(rule, met))
      );
    };
    if (!safe(0)) continue;
    let slow = 0;
    let fast = FASTEST;
    for (let n = 0; n < HALVINGS; n++) {
      const between = (slow + fast) / 2;
      if (safe(between)) slow = between;
      else fast = between;
    }
    speeds.push({ altitude, speed: slow });
  }
  return speeds.length > 1 ? speeds : undefined;
}
