import type { Vec3 } from "./math";

/** One key of a game curve: where it sits, its value, and the slopes arriving and leaving, each per unit of `at`. */
export interface CurveKey {
  at: number;
  value: number;
  inSlope: number;
  outSlope: number;
}

/**
 * A game curve's value at `t`, as Unity evaluates an unweighted AnimationCurve:
 * a cubic Hermite between the two keys around `t`, held at the first or last
 * key's value outside them, and held at the left key's value across a segment
 * where either slope is infinite. `undefined` for a curve with no keys.
 */
export function evaluateCurve(
  keys: readonly CurveKey[],
  at: number,
): number | undefined {
  /* AnimationCurve.Evaluate takes and gives a single-precision number. */
  const t = Math.fround(at);
  if (keys.length === 0) return undefined;
  const first = keys[0];
  const last = keys[keys.length - 1];
  if (keys.length === 1 || t <= first.at) return first.value;
  if (t >= last.at) return last.value;
  let i = 0;
  while (i < keys.length - 2 && t > keys[i + 1].at) i++;
  const a = keys[i];
  const b = keys[i + 1];
  const span = b.at - a.at;
  if (!(span > 0)) return a.value;
  const m0 = a.outSlope * span;
  const m1 = b.inSlope * span;
  if (!Number.isFinite(m0) || !Number.isFinite(m1)) return a.value;
  const s = (t - a.at) / span;
  const s2 = s * s;
  const s3 = s2 * s;
  return Math.fround(
    (2 * s3 - 3 * s2 + 1) * a.value +
      (s3 - 2 * s2 + s) * m0 +
      (-2 * s3 + 3 * s2) * b.value +
      (s3 - s2) * m1,
  );
}

/** What `bodyThermalStats` needs of a body, as the game holds it. */
export interface BodyThermalFigures {
  radius: number;
  emissivity: number;
  albedo: number;
  solarDayLength: number;
  coreTemperatureOffset: number;
  /** The body's rotation period; only its sign is read, for which way the 45° sun lead turns. */
  rotationPeriod: number;
  /** The body's orbital inclination, in degrees. */
  inclination: number;
  /** Present on a body with air: its sea-level temperature and its five curves. */
  air?: {
    seaLevelTemperature: number;
    latitudeTemperatureBias: readonly CurveKey[];
    latitudeTemperatureSunMult: readonly CurveKey[];
    axialTemperatureSunBias: readonly CurveKey[];
    axialTemperatureSunMult: readonly CurveKey[];
    eccentricityTemperatureBias: readonly CurveKey[];
  };
}

/** Where things stand at one moment, for `bodyThermalStats`, every vector a unit vector in one frame. */
export interface ThermalMoment {
  /** From the craft toward the star. */
  sunDirection: Vec3;
  /** From the body's centre out through the craft. */
  up: Vec3;
  /** The body's spin axis, toward its north pole. */
  spinAxis: Vec3;
  /** The craft's height above the body's datum, in metres. */
  altitude: number;
  /** The distance from the body's centre to the star's centre, in metres. */
  starDistance: number;
  /** The star's output, in watts. */
  solarLuminosity: number;
  /** The temperature of empty space, in kelvin. */
  spaceTemperature: number;
  /** The game's Stefan-Boltzmann constant, in W/(m²·K⁴). */
  stefanBoltzmann: number;
  /**
   * The orbit about the star of the body the heat comes from, or of the planet
   * that body circles: its true anomaly now in degrees, and where it is
   * between periapsis (0) and apoapsis (1). Read only on a body with air.
   */
  starOrbit?: { trueAnomalyDeg: number; eccentricity: number; share: number };
}

/**
 * The heat a body gives off and the sunlight it reflects at the craft, in W/m²,
 * as KSP 1.12's `CelestialBody.GetAtmoThermalStats` works them out with
 * `getBodyFlux` set. `undefined` where a body with air has no `starOrbit`.
 */
export function bodyThermalStats(
  body: BodyThermalFigures,
  at: ThermalMoment,
): { emissive: number; albedo: number } | undefined {
  /* Unity's Vector3.Dot works in single precision on single-precision vectors, as the game's own figures are. */
  const sunUp = fdot(at.sunDirection, at.spinAxis);
  const upUp = fdot(at.spinAxis, at.up);
  let upAngle = Math.acos(upUp);
  if (Number.isNaN(upAngle)) upAngle = upUp < 0 ? Math.PI : 0;
  let sunAngle = Math.acos(sunUp);
  if (Number.isNaN(sunAngle)) sunAngle = sunUp < 0 ? Math.PI : 0;
  const near = (1 + Math.cos(sunAngle - upAngle)) * 0.5;
  const far = (1 + Math.cos(sunAngle + upAngle)) * 0.5;
  let fromEquator = upAngle;
  if (upAngle > Math.PI / 2) fromEquator = Math.PI - fromEquator;
  const sunFlux =
    at.solarLuminosity / (Math.PI * 4 * at.starDistance * at.starDistance);
  const lead =
    (1 +
      fdot(
        at.sunDirection,
        rotateAbout(
          at.up,
          at.spinAxis,
          ((45 * Math.sign(body.rotationPeriod)) / 180) * Math.PI,
        ),
      )) *
    0.5;
  const swing = near - far;
  let daylight: number;
  if (swing > 0.001) {
    daylight = (lead - far) / swing;
    if (Number.isNaN(daylight)) daylight = lead > 0.5 ? 1 : 0;
  } else daylight = far + swing * 0.5;

  let night: number;
  let day: number;
  let surfaceShare: number;
  let bodyTemperature: number;
  if (body.air) {
    if (!at.starOrbit) return undefined;
    const air = body.air;
    const latitude = f(f(Math.PI / 2 - fromEquator) * f(57.29578));
    const curve = (keys: readonly CurveKey[], t: number) =>
      evaluateCurve(keys, t) ?? 0;
    /* A float times a float, or a sum of floats, rounds to single precision before it widens, as the game's own arithmetic does. */
    const offset =
      curve(air.latitudeTemperatureBias, latitude) +
      curve(air.latitudeTemperatureSunMult, latitude) * daylight +
      f(
        curve(
          air.axialTemperatureSunBias,
          (at.starOrbit.trueAnomalyDeg + 360) % 360,
        ) * curve(air.axialTemperatureSunMult, latitude),
      ) +
      (at.starOrbit.eccentricity !== 0
        ? curve(air.eccentricityTemperatureBias, at.starOrbit.share)
        : 0);
    night =
      air.seaLevelTemperature +
      f(
        curve(air.latitudeTemperatureBias, 90) +
          curve(air.axialTemperatureSunMult, -body.inclination),
      );
    day =
      air.seaLevelTemperature +
      f(
        f(
          curve(air.latitudeTemperatureBias, 0) +
            curve(air.latitudeTemperatureSunMult, 0),
        ) + curve(air.axialTemperatureSunMult, body.inclination),
      );
    surfaceShare = clamp01(1 - Math.sqrt(day) * 0.0016);
    bodyTemperature = air.seaLevelTemperature + offset;
  } else {
    const space4 = at.spaceTemperature ** 4;
    const k = 1 / (at.stefanBoltzmann * body.emissivity);
    const absorbed = sunFlux * (1 - body.albedo) * k;
    const mean = Math.sqrt(Math.sqrt(0.25 * absorbed + space4));
    const rise = Math.sqrt(Math.sqrt(absorbed + space4)) - mean;
    day = mean + Math.sqrt(rise) * 2;
    night = mean - rise ** 1.1 * 1.22;
    const t = 2 / Math.sqrt(Math.sqrt(body.solarDayLength));
    day = lerp(day, mean, t);
    night = lerp(night, mean, t);
    const sunward = Math.sqrt(Math.max(0, near * 2 - 1));
    surfaceShare = clamp01(1 - Math.sqrt(day) * 0.0016);
    const range = (day - night) * sunward;
    const full = night + range;
    const muted = night + range * surfaceShare;
    bodyTemperature = Math.max(
      at.spaceTemperature,
      muted + (full - muted) * daylight + body.coreTemperatureOffset,
    );
  }
  const b = lerpUnclamped(
    lerpUnclamped(
      lerpUnclamped(
        night,
        day,
        lerpUnclamped(0.782048841, 0.87513007, surfaceShare),
      ),
      lerpUnclamped(
        night,
        day,
        lerpUnclamped(0.093081228, 0.87513007, surfaceShare),
      ),
      daylight,
    ),
    lerpUnclamped(
      night,
      day,
      lerpUnclamped(0.398806364, 0.797612728, surfaceShare),
    ),
    near,
  );
  const seen = lerp(
    bodyTemperature,
    b,
    0.2 + (at.altitude / body.radius) * 0.5,
  );
  const reach = Math.min(
    (body.radius * body.radius) /
      ((body.radius + at.altitude) * (body.radius + at.altitude)),
    1,
  );
  const sunDot = dot(at.sunDirection, at.up);
  return {
    emissive: at.stefanBoltzmann * body.emissivity * seen ** 4 * reach,
    albedo: sunFlux * 0.5 * (sunDot + 1) * body.albedo * reach,
  };
}

const dot = (a: Vec3, b: Vec3): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const f = Math.fround;
const fdot = (a: Vec3, b: Vec3): number =>
  f(f(f(f(a[0]) * f(b[0])) + f(f(a[1]) * f(b[1]))) + f(f(a[2]) * f(b[2])));
const clamp01 = (x: number): number => Math.min(Math.max(x, 0), 1);
const lerp = (a: number, b: number, t: number): number =>
  a + (b - a) * clamp01(t);
const lerpUnclamped = (a: number, b: number, t: number): number =>
  a + (b - a) * t;

/* Unity's Quaternion.AngleAxis turns by the left-hand rule in its left-handed frame; the same numbers in a right-handed frame turn the other way, which the game's own reading of the 45° lead settles. */
function rotateAbout(v: Vec3, axis: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const d = dot(axis, v);
  const cross: Vec3 = [
    axis[1] * v[2] - axis[2] * v[1],
    axis[2] * v[0] - axis[0] * v[2],
    axis[0] * v[1] - axis[1] * v[0],
  ];
  return [
    v[0] * c + cross[0] * s + axis[0] * d * (1 - c),
    v[1] * c + cross[1] * s + axis[1] * d * (1 - c),
    v[2] * c + cross[2] * s + axis[2] * d * (1 - c),
  ];
}

/**
 * The share of a body's reflected light and heat that reaches a craft inside
 * its air of `density` kg/m³, as the game's life support works it out
 * (`Sim.CalculateDensityThermalLerp`).
 */
export function densityThermalLerp(density: number): number {
  if (density < 0.0625) return 1 - Math.sqrt(Math.sqrt(density));
  if (density < 0.25) return 0.75 - Math.sqrt(density);
  return 0.0625 / density;
}

/** What a craft's shape takes in and gives off, as the game's life support measures it from the craft's drag cubes in flight. */
export interface CraftGeometry {
  /** The area the craft shows the star, in m², each part's weighted by how well it absorbs. */
  solarCrossSection: number;
  /** The area the craft shows the body below, in m², weighted the same way. */
  bodyCrossSection: number;
  /** The craft's whole radiating surface, in m². */
  surfaceArea: number;
  /** How well the craft radiates, from 0 to 1. */
  emissivity: number;
}

/**
 * A craft's temperature in kelvin as the game's life support works it out
 * (`Sim.TemperatureWithGeometry`): the craft radiates from its whole surface what it absorbs of
 * the star's light, the body's reflected light and the body's heat, each in
 * W/m², over the areas it shows them, against a background of `background`
 * kelvin.
 */
export function temperatureWithGeometry(
  craft: CraftGeometry,
  flux: { solar: number; albedo: number; body: number },
  background: number,
  stefanBoltzmann: number,
): number {
  const absorbed =
    flux.solar * craft.solarCrossSection +
    flux.albedo * craft.bodyCrossSection +
    flux.body * craft.bodyCrossSection;
  const radiated =
    craft.emissivity * stefanBoltzmann * background ** 4 * craft.surfaceArea;
  return (
    ((absorbed + radiated) /
      (craft.emissivity * stefanBoltzmann * craft.surfaceArea)) **
    0.25
  );
}
