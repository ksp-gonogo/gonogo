import {
  cubeBoxOf,
  cubeOf,
  FACES,
  faceCurve,
  facingArea,
  machDrag,
  occlude,
} from "./aero/stock";
import { DRAG_CD, DRAG_CD_POWER } from "./aero/stockPhysics";
import { evaluate } from "./curve";
import {
  add,
  conjugate,
  cross,
  dot,
  length,
  normalize,
  rotate,
  scale,
  sub,
  type Vec3,
} from "./math";
import { type AeroPartState, isShielded } from "./providers";
import type {
  CraftPart,
  PeakHeat,
  PredictedSample,
  PredictedThermal,
} from "./types";

/**
 * The game's heating constants, as the stock `Physics.cfg` sets them. Where the
 * file and `PhysicsGlobals`' own initialisers differ the file wins, since the
 * game loads it over them at start.
 */
export const HEATING = {
  stefanBoltzmann: 5.670373e-8,
  standardSpecificHeatCapacity: 800,
  radiationFactor: 1,
  fullConvectionAreaMin: 0.2,
  fullToCrossSectionLerpStart: 0.8,
  fullToCrossSectionLerpEnd: 1.5,
  newtonianTemperatureFactor: 1,
  newtonianConvectionFactorBase: 8.14,
  newtonianConvectionFactorTotal: 4,
  newtonianDensityExponent: 0.5,
  newtonianVelocityExponent: 1,
  newtonianMachTempLerpStartMach: 2,
  newtonianMachTempLerpEndMach: 5,
  newtonianMachTempLerpExponent: 3,
  machConvectionFactor: 7,
  machConvectionDensityExponent: 0.5,
  machConvectionVelocityExponent: 3,
  machTemperatureScalar: 21,
  machTemperatureVelocityExponent: 0.75,
  turbulentConvectionStart: 100,
  turbulentConvectionEnd: 200,
  turbulentConvectionMult: 50,
  conductionFactor: 120,
  skinSkinConductionFactor: 0.003,
  skinInternalConductionFactor: 0.005,
  thermalConvergenceFactor: 0.63,
  shieldedConductionFactor: 0.01,
  solarInsolationAtHome: 0.15,
} as const;

/** The air's own heating figures at one moment, as FlightIntegrator.CalculateConstantsAtmosphere works them out. */
export interface AirHeating {
  /** The temperature the air is heated to in front of the craft, in kelvin. */
  shockTemperature: number;
  /** The larger of the air's temperature and the shock's, in kelvin. */
  externalTemperature: number;
  /** The convective coefficient, before an area turns it into kW/K. */
  convectiveCoefficient: number;
  /** The share of the background that is still space, from 0 to 1. */
  densityThermalLerp: number;
  /** The air's density times the speed, which picks the turbulent multiplier. */
  pseudoReynolds: number;
}

/** What `airHeating` reads: the air, the speed through it, and the body's and save's multipliers. */
export interface AirHeatingInput {
  /** Speed through the air, in m/s. */
  speed: number;
  mach: number;
  /** In kg/m³. */
  density: number;
  /** In kelvin. */
  temperature: number;
  adiabaticIndex: number;
  convectionMultiplier: number;
  shockTemperatureMultiplier: number;
  reentryHeatScale: number;
}

/** The air's heating figures, as the game works them out for a craft in a body's air. */
export function airHeating(input: AirHeatingInput): AirHeating {
  const { speed, mach, density } = input;
  const h = HEATING;
  const machLerp =
    clamp01(
      (mach - h.newtonianMachTempLerpStartMach) /
        (h.newtonianMachTempLerpEndMach - h.newtonianMachTempLerpStartMach),
    ) ** h.newtonianMachTempLerpExponent;
  let shock = speed * h.newtonianTemperatureFactor;
  if (machLerp > 0)
    shock = lerpUnclamped(
      shock,
      h.machTemperatureScalar * speed ** h.machTemperatureVelocityExponent,
      machLerp,
    );
  shock *= input.reentryHeatScale * input.shockTemperatureMultiplier;
  const newtonian = () =>
    (density > 1 ? density : density ** h.newtonianDensityExponent) *
    (h.newtonianConvectionFactorBase + speed ** h.newtonianVelocityExponent) *
    h.newtonianConvectionFactorTotal;
  const machCoefficient = () =>
    1e-7 *
    h.machConvectionFactor *
    (density > 1 ? density : density ** h.machConvectionDensityExponent) *
    speed ** h.machConvectionVelocityExponent;
  const coefficient =
    machLerp === 0
      ? newtonian()
      : machLerp === 1
        ? machCoefficient()
        : lerpUnclamped(newtonian(), machCoefficient(), machLerp);
  return {
    shockTemperature: shock,
    externalTemperature: Math.max(input.temperature, shock),
    convectiveCoefficient: coefficient * input.convectionMultiplier,
    densityThermalLerp: densityThermalLerp(density, mach, input.adiabaticIndex),
    pseudoReynolds: density * speed,
  };
}

/** The share of the background that is still space, as CalculateDensityThermalLerp works it out: 1 in vacuum, falling as the air thickens. */
export function densityThermalLerp(
  density: number,
  mach: number,
  adiabaticIndex: number,
): number {
  let d = density;
  if (mach > 1) {
    const m2 = mach * mach;
    d = (((adiabaticIndex + 1) * m2) / (2 + (adiabaticIndex - 1) * m2)) * d;
  }
  if (d < 0.0625) return 1 - Math.sqrt(Math.sqrt(d));
  if (d < 0.25) return 0.75 - Math.sqrt(d);
  return 0.0625 / d;
}

/**
 * The share of the star's light that reaches a craft in a body's air, as
 * `CelestialBody.GetSolarAtmosphericEffects` works it out. `sunDot` is the
 * cosine of the star's angle from straight up, `radiusAtmoFactor` the body's
 * radius over its air's depth times `-ln(1e-6)`, and `homeDensity` the home
 * world's sea-level density.
 */
export function solarAirFactor(
  sunDot: number,
  density: number,
  radiusAtmoFactor: number,
  homeDensity: number,
): number {
  const r = radiusAtmoFactor;
  const airMass =
    sunDot < 0
      ? Math.sqrt(2 * r + 1)
      : Math.sqrt((r * sunDot) ** 2 + 2 * r + 1) - r * sunDot;
  const k = (1 - HEATING.solarInsolationAtHome) * homeDensity;
  return k / (k + density * airMass * HEATING.solarInsolationAtHome);
}

/** A part's drag cube read along one direction, as `DragCubeList.AddSurfaceDragDirection` sums it. */
export interface CubeAlong {
  /** The area the air meets, weighted by each face's drag curve. */
  area: number;
  /** The drag coefficient over that area. */
  dragCoeff: number;
  /** The area the part shows along the direction. */
  crossSectionalArea: number;
  /** The area the air meets once the Mach multiplier is taken back out and each low-drag face is counted by its coefficient's inverse. */
  exposedArea: number;
  /** How deep the part is along the direction, in metres. */
  depth: number;
  /** How blunt the faces toward the direction are, by their coefficients' inverses. */
  taperDot: number;
}

/**
 * The cube's figures along `direction`, a unit vector in the part's frame
 * toward where it moves. `area` and `drag` are each face's figures once
 * stacked neighbours are taken off, and `depth` the cube's own.
 */
export function cubeAlong(
  direction: Vec3,
  area: readonly number[],
  drag: readonly number[],
  depth: readonly number[],
  mach: number,
): CubeAlong {
  const curves = machDrag(mach);
  const cdPower = evaluate(DRAG_CD_POWER, mach);
  let curved = 0;
  let areaDrag = 0;
  let crossSectionalArea = 0;
  let exposedArea = 0;
  let deep = 0;
  let taper = 0;
  let sum = 0;
  for (let i = 0; i < 6; i++) {
    const d = dot(direction, FACES[i]);
    const curve = faceCurve(d, curves);
    const a = area[i] * curve;
    curved += a;
    areaDrag +=
      a * (drag[i] < 1 ? evaluate(DRAG_CD, drag[i]) ** cdPower : drag[i]);
    crossSectionalArea += area[i] * clamp01(d);
    const inverse = drag[i] > 0.01 && drag[i] < 1 ? 1 / drag[i] : 1;
    exposedArea += (a / curves.mach) * inverse;
    if (d > 0) {
      deep += d * depth[i];
      /* The game sums the inverse here, not the coefficient. */
      taper += d * inverse;
      sum += d;
    }
  }
  return {
    area: curved,
    dragCoeff: curved > 0 ? areaDrag / curved : 0,
    crossSectionalArea,
    exposedArea,
    depth: sum > 0 ? deep / sum : 0,
    taperDot: sum > 0 ? taper / sum : 0,
  };
}

/** A part's place in the flow for the shock test: its drag cube's box seen along the craft's path. */
interface Projected {
  id: string;
  maximumDot: number;
  centroidDot: number;
  projectedCenter: Vec3;
  center: [number, number];
  minExtents: [number, number];
  maxExtents: [number, number];
  extents: [number, number];
  projectedRadius: number;
  invFineness: number;
  maxWidthDepth: number;
}

/** The multipliers the shock in front of a part leaves it with. */
export interface ShockMultipliers {
  area: number;
  temperature: number;
  coefficient: number;
}

/** A shock cone a part sets, which the parts behind it are tested against. */
interface Cone {
  center: Vec3;
  extents: [number, number];
  offset: [number, number];
  radius: number;
  shockNoseDot: number;
  shockAngle: number;
  shockTemp: number;
  shockCoeff: number;
  occludeTemp: number;
  occludeCoeff: number;
  occludeArea: number;
}

const DETACHED_SHOCK_HEAT = 0.5;
const DETACHED_SHOCK_COEFF = 1;
const DETACHED_BEHIND_HEAT = 0.4;
const DETACHED_BEHIND_COEFF = 1;
const DETACHED_MACH_ANGLE = 0.05;
const DETACHED_START_ANGLE = (Math.PI * 49) / 100;
const DETACHED_END_ANGLE = (Math.PI * 9) / 25;
const OBLIQUE_ANGLE = 0.8;
const OBLIQUE_PART_ANGLE = 0.25;
const OBLIQUE_MIN_ANGLE = 1.05;
const OBLIQUE_CONE_HEAT = 0.75;
const OBLIQUE_CONE_COEFF = 1;
const OBLIQUE_CYL_HEAT = 0.55;
const OBLIQUE_CYL_COEFF = 1;

/**
 * Sets up the cone a part's shock makes, as `OcclusionCone.Setup` does, and
 * gives back the part's own multipliers, which a blunt part's detached shock
 * changes. `previousOccludeCoeff` is the cone's last coefficient, which the
 * game leaves in place for a detached shock.
 */
function setupCone(
  p: Projected,
  own: ShockMultipliers,
  mach: number,
  previousOccludeCoeff: number,
): { cone: Cone; own: ShockMultipliers } {
  const sqrtMach = Math.sqrt(mach);
  const sqrtMachAngle = Math.asin(1 / sqrtMach);
  const detachAngle = 0.7957 * (1 - 1 / (mach * sqrtMach));
  let temperature = own.temperature;
  let coefficient = own.coefficient;
  const partAngle = Math.asin(p.invFineness);
  const base = {
    center: p.projectedCenter,
    extents: p.extents,
    offset: [-p.center[0], -p.center[1]] as [number, number],
    radius: p.projectedRadius,
  };
  if (p.invFineness < 1 && !(partAngle > detachAngle)) {
    const shockAngle = Math.max(
      partAngle * OBLIQUE_MIN_ANGLE,
      sqrtMachAngle * OBLIQUE_ANGLE + partAngle * OBLIQUE_PART_ANGLE,
    );
    let shock: Pick<
      Cone,
      "shockTemp" | "shockCoeff" | "occludeTemp" | "occludeCoeff"
    >;
    if (
      !(temperature < DETACHED_SHOCK_HEAT - 0.05) &&
      !(coefficient < DETACHED_SHOCK_COEFF - 0.05)
    )
      shock = {
        occludeTemp: OBLIQUE_CYL_HEAT,
        shockTemp: OBLIQUE_CONE_HEAT,
        occludeCoeff: OBLIQUE_CYL_COEFF,
        shockCoeff: OBLIQUE_CONE_COEFF,
      };
    else {
      const t = Math.max(temperature, DETACHED_BEHIND_HEAT);
      const c = Math.max(coefficient, DETACHED_BEHIND_COEFF);
      shock = {
        occludeTemp: Math.min(t, OBLIQUE_CYL_HEAT),
        shockTemp: Math.min(t, OBLIQUE_CONE_HEAT),
        occludeCoeff: Math.min(c, OBLIQUE_CYL_COEFF),
        shockCoeff: Math.min(c, OBLIQUE_CONE_COEFF),
      };
    }
    return {
      cone: {
        ...base,
        ...shock,
        shockNoseDot: p.maximumDot,
        shockAngle,
        occludeArea: 1,
      },
      own: { area: own.area, temperature, coefficient },
    };
  }
  let shockTemp: number;
  let shockCoeff: number;
  if (
    !(temperature < DETACHED_SHOCK_HEAT - 0.05) &&
    !(coefficient < DETACHED_SHOCK_COEFF - 0.05)
  ) {
    temperature = DETACHED_SHOCK_HEAT;
    coefficient = DETACHED_SHOCK_COEFF;
    shockTemp = DETACHED_BEHIND_HEAT;
    shockCoeff = DETACHED_BEHIND_COEFF;
  } else {
    temperature = shockTemp = DETACHED_BEHIND_HEAT;
    coefficient = shockCoeff = DETACHED_BEHIND_COEFF;
  }
  return {
    cone: {
      ...base,
      shockNoseDot: p.maximumDot + p.projectedRadius * p.invFineness,
      shockAngle: lerp(
        DETACHED_END_ANGLE,
        DETACHED_START_ANGLE,
        sqrtMach * DETACHED_MACH_ANGLE,
      ),
      shockTemp,
      shockCoeff,
      occludeTemp: 0,
      occludeCoeff: previousOccludeCoeff,
      occludeArea: 0,
    },
    own: { area: own.area, temperature, coefficient },
  };
}

const shockRadius = (cone: Cone, at: number): number =>
  cone.radius + (cone.shockNoseDot - at) * Math.tan(cone.shockAngle);

/** How much of a part's box falls inside a central box of half-extents `cx` by `cy`, as a share of the part's box, as `OcclusionData.RectRectIntersection` works it out. */
export function rectRectIntersection(
  cx: number,
  cy: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
): number {
  const whole = (maxX - minX) * (maxY - minY);
  if (maxX < -cx || minX > cx || maxY < -cy || minY > cy || whole === 0)
    return 0;
  return (
    (Math.max(0, Math.min(cx, maxX) - Math.max(-cx, minX)) *
      Math.max(0, Math.min(cy, maxY) - Math.max(-cy, minY))) /
    whole
  );
}

/** The share of a circle of `potential` radius that a circle of `existing` radius covers, their centres `sqrDistance` squared apart, as `OcclusionData.AreaOfIntersection` works it out. */
export function areaOfIntersection(
  existing: number,
  potential: number,
  sqrDistance: number,
): number {
  const both = existing + potential;
  if (sqrDistance >= both * both) return 0;
  if (potential === 0) return 1;
  if (existing === 0) return 0;
  const distance = Math.sqrt(sqrDistance);
  if (existing >= distance + potential) return 1;
  const potential2 = potential * potential;
  if (potential >= distance + existing)
    return clamp01((existing * existing) / potential2);
  const small = Math.min(existing, potential);
  const large = Math.max(existing, potential);
  const small2 = small * small;
  const large2 = large * large;
  const a =
    small2 *
    Math.acos((sqrDistance + small2 - large2) / (2 * distance * small));
  const b =
    large2 *
    Math.acos((sqrDistance + large2 - small2) / (2 * distance * large));
  const c =
    0.5 *
    Math.sqrt(
      (-distance + both) *
        (distance + small - large) *
        (distance - small + large) *
        (distance + both),
    );
  if (Number.isNaN(a) || Number.isNaN(b) || Number.isNaN(c)) return 0;
  return (a + b - c) / (Math.PI * potential2);
}

function shockStats(p: Projected, cone: Cone, m: ShockMultipliers): number {
  let rect = rectRectIntersection(
    cone.extents[0],
    cone.extents[1],
    cone.offset[0] + p.minExtents[0],
    cone.offset[0] + p.maxExtents[0],
    cone.offset[1] + p.minExtents[1],
    cone.offset[1] + p.maxExtents[1],
  );
  if (Number.isNaN(rect)) rect = 0;
  let circle = 1;
  if (rect < 0.99) {
    const apart = sub(p.projectedCenter, cone.center);
    circle = areaOfIntersection(
      shockRadius(cone, p.centroidDot),
      p.projectedRadius,
      dot(apart, apart),
    );
  } else rect = 1;
  const clear = 1 - circle;
  const shocked = circle - rect;
  m.temperature =
    clear * m.temperature + shocked * cone.shockTemp + rect * cone.occludeTemp;
  m.coefficient =
    clear * m.coefficient +
    shocked * cone.shockCoeff +
    rect * cone.occludeCoeff;
  return 1 - rect + rect * cone.occludeArea;
}

/* The game projects onto the plane across the path through `Quaternion.FromToRotation(velocity, up)` in its world frame; the run has no world frame, so the craft's own up stands in for it. */
function fromToUp(v: Vec3): (p: Vec3) => Vec3 {
  const up: Vec3 = [0, 1, 0];
  const c = dot(v, up);
  if (c > 1 - 1e-12) return (p) => p;
  const axis: Vec3 = c < -1 + 1e-12 ? [1, 0, 0] : normalize(cross(v, up));
  const angle = Math.acos(Math.max(-1, Math.min(1, c)));
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return (p) => {
    const d = dot(axis, p);
    const x = cross(axis, p);
    return [
      p[0] * cos + x[0] * sin + axis[0] * d * (1 - cos),
      p[1] * cos + x[1] * sin + axis[1] * d * (1 - cos),
      p[2] * cos + x[2] * sin + axis[2] * d * (1 - cos),
    ];
  };
}

function project(
  part: CraftPart,
  nVel: Vec3,
  turn: (p: Vec3) => Vec3,
  along: CubeAlong,
): Projected | undefined {
  const box = cubeBoxOf(part);
  if (!box) return undefined;
  const { center, size } = box;
  const world = (local: Vec3) =>
    add(part.position, rotate(part.rotation, local));
  const mid = world(center);
  const centroidDot = dot(mid, nVel);
  let maximumDot = -Infinity;
  const minExtents: [number, number] = [Infinity, Infinity];
  const maxExtents: [number, number] = [-Infinity, -Infinity];
  for (let i = 0; i < 8; i++) {
    const corner = world([
      center[0] + (i & 1 ? 0.5 : -0.5) * size[0],
      center[1] + (i & 2 ? 0.5 : -0.5) * size[1],
      center[2] + (i & 4 ? 0.5 : -0.5) * size[2],
    ]);
    maximumDot = Math.max(maximumDot, dot(corner, nVel));
    const turned = turn(corner);
    maxExtents[0] = Math.max(maxExtents[0], turned[0]);
    maxExtents[1] = Math.max(maxExtents[1], turned[2]);
    minExtents[0] = Math.min(minExtents[0], turned[0]);
    minExtents[1] = Math.min(minExtents[1], turned[2]);
  }
  const extents: [number, number] = [
    (maxExtents[0] - minExtents[0]) * 0.5,
    (maxExtents[1] - minExtents[1]) * 0.5,
  ];
  return {
    id: part.id,
    maximumDot,
    centroidDot,
    projectedCenter: sub(mid, scale(nVel, centroidDot)),
    center: [minExtents[0] + extents[0], minExtents[1] + extents[1]],
    minExtents,
    maxExtents,
    extents,
    projectedRadius: Math.sqrt(along.crossSectionalArea / Math.PI),
    invFineness: along.taperDot,
    maxWidthDepth: along.depth,
  };
}

/** The heat a part holds: its internal temperature and the two halves of its skin, in kelvin. */
interface PartHeat {
  temperature: number;
  skin: number;
  unexposed: number;
  /** The share of the skin the air meets, 1 while the skin is one body. */
  frac: number;
  exposed: boolean;
  /** The heat the ablator carried off in the last step, in kW, taken from the exposed skin on the next as the game does. */
  ablatorFlux: number;
  overheated: boolean;
  occludeCoeff: number;
}

/** Where the craft is for one step of `HeatingModel`, every vector in the craft's frame. */
export interface HeatingMoment {
  /** The craft's velocity through the air, in m/s. Unused out of the air. */
  velocity: Vec3;
  /** The air's figures, absent out of the air. */
  air?: AirHeatingInput;
  /** Toward the star, with the light at the craft in W/m² after the air has taken its share. Absent in the body's shadow. */
  sun?: { direction: Vec3; flux: number };
  /** Toward the body's centre. */
  down: Vec3;
  /** The heat and reflected light the body sends the craft, in W/m². */
  bodyFlux: number;
  /** In kelvin. */
  spaceTemperature: number;
}

/** What one step did that the flight has to know of. */
export interface HeatingStep {
  /** Units of ablator each heat shield burned, by part id. */
  ablated: { partId: string; resource: string; units: number }[];
  /** The parts that went over a limit for the first time this step. */
  overheated: CraftPart[];
}

interface ThermalBody {
  part: CraftPart;
  area: readonly number[];
  cubeArea: readonly number[];
  along: CubeAlong;
  shielded: boolean;
  heat: PartHeat;
  conductivity: number;
  radiativeArea: number;
  skinMass: number;
  thermalMass: number;
}

interface Join {
  to: ThermalBody;
  contactArea: number;
}

/*
 * For a heat link between two parts the area is the other part's side that faces a stack node, or 0.01 where no node
 * joins the two. The game gives a surface-mounted part its own side that faces the mount instead,
 * and a `CraftPart` does not say which side that is.
 */
function contactArea(a: ThermalBody, b: ThermalBody): number {
  const facing = (from: ThermalBody, to: ThermalBody): number => {
    const node = from.part.stackAttachments.find(
      (s) => s.partId === to.part.id,
    );
    if (!node) return 0;
    const towards = rotate(
      conjugate(to.part.rotation),
      rotate(from.part.rotation, scale(node.direction, -1)),
    );
    return FACES.reduce(
      (sum, face, i) => sum + to.cubeArea[i] * clamp01(dot(towards, face)),
      0,
    );
  };
  return Math.max(facing(b, a) || facing(a, b), 0.01);
}

/* The pairs `FlightIntegrator` links: each part with its parent, and a fuel line with the part it feeds. */
function joinsBetween(
  bodies: ReadonlyMap<string, ThermalBody>,
): Map<ThermalBody, Join[]> {
  const joins = new Map<ThermalBody, Join[]>();
  const add = (from: ThermalBody, to: ThermalBody, contact: number) => {
    const list = joins.get(from);
    if (list) list.push({ to, contactArea: contact });
    else joins.set(from, [{ to, contactArea: contact }]);
  };
  for (const body of bodies.values())
    for (const id of [body.part.parentId, body.part.fuelLineTargetId]) {
      const other = id ? bodies.get(id) : undefined;
      if (!other) continue;
      const contact = contactArea(body, other);
      add(body, other, contact);
      add(other, body, contact);
    }
  return joins;
}

/** How much of the flux a part takes it keeps, given how far the whole rise would carry it past the mean of it and its neighbours. */
function levelledShare(over: number, rise: number): number {
  if (over > rise) return 0;
  if (over > 0 && rise > 0) return (rise - over) / rise;
  return 1;
}

/*
 * One part's intake from the parts hotter than it, held so the part does not pass the mean of
 * them all and none of them falls below it. `into` collects each body's energy rate.
 */
function level(
  into: Map<string, number>,
  dest: { id: string; temperature: number; mass: number },
  sources: ReadonlyArray<{
    id: string;
    temperature: number;
    mass: number;
    flux: number;
  }>,
): void {
  let energy = dest.mass * dest.temperature;
  let mass = dest.mass;
  let taken = 0;
  for (const s of sources) {
    energy += s.mass * s.temperature;
    mass += s.mass;
    taken += s.flux;
  }
  if (taken === 0) return;
  const mean = energy / mass;
  const rise = taken / dest.mass;
  const over = dest.temperature + rise - mean;
  const share = levelledShare(over, rise);
  let gained = taken * share;
  for (const s of sources) {
    let given = -s.flux * share;
    const fall = given / s.mass;
    const under = s.temperature + fall - mean;
    if (under < 0 && fall < 0) {
      const spare = under * s.mass;
      const back = given < spare ? spare : given;
      gained += back;
      given -= back;
    }
    into.set(s.id, (into.get(s.id) ?? 0) + given);
  }
  if (gained > 0) into.set(dest.id, (into.get(dest.id) ?? 0) + gained);
}

const unifiedSkin = (heat: PartHeat): number =>
  heat.exposed
    ? heat.skin * heat.frac + heat.unexposed * (1 - heat.frac)
    : heat.skin;

/* `FlightIntegrator.UpdateConduction`, between parts: the insides, then the skins of parts that are alike in being shielded or not. */
function conductBetween(
  bodies: ReadonlyMap<string, ThermalBody>,
): Map<string, { internal: number; skin: number }> {
  const h = HEATING;
  const internal = new Map<string, number>();
  const skin = new Map<string, number>();
  for (const [body, joins] of joinsBetween(bodies)) {
    const id = body.part.id;
    const conductionMult = h.conductionFactor * 10 * body.conductivity;
    level(
      internal,
      { id, temperature: body.heat.temperature, mass: body.thermalMass },
      joins
        .filter((j) => j.to.heat.temperature > body.heat.temperature)
        .map((j) => ({
          id: j.to.part.id,
          temperature: j.to.heat.temperature,
          mass: j.to.thermalMass,
          flux:
            j.contactArea *
            conductionMult *
            j.to.conductivity *
            (body.shielded === j.to.shielded ? 1 : h.shieldedConductionFactor) *
            (j.to.heat.temperature - body.heat.temperature),
        })),
    );
    const own = unifiedSkin(body.heat);
    level(
      skin,
      { id, temperature: own, mass: body.skinMass },
      joins
        .filter(
          (j) =>
            body.shielded === j.to.shielded &&
            unifiedSkin(j.to.heat) > own &&
            body.heat.skin <
              Math.max(
                j.to.heat.skin,
                j.to.heat.exposed ? j.to.heat.unexposed : j.to.heat.skin,
              ),
        )
        .map((j) => ({
          id: j.to.part.id,
          temperature: unifiedSkin(j.to.heat),
          mass: j.to.skinMass,
          flux:
            conductionMult *
            0.5 *
            j.to.conductivity *
            (body.part.thermal?.skinSkinConductionMult ?? 1) *
            (j.to.part.thermal?.skinSkinConductionMult ?? 1) *
            h.skinSkinConductionFactor *
            Math.sqrt(j.contactArea) *
            200 *
            (unifiedSkin(j.to.heat) - own),
        })),
    );
  }
  return new Map(
    [...bodies.keys()].map((id) => [
      id,
      { internal: internal.get(id) ?? 0, skin: skin.get(id) ?? 0 },
    ]),
  );
}

/**
 * Each part's internal and skin temperature through a flight, as KSP 1.12's
 * FlightIntegrator works them out at one integration pass per step:
 * convection behind the shocks the parts ahead make, radiation in from the
 * star and the body and out to the background, conduction between each
 * part's skin and its insides and between joined parts, and each heat
 * shield's ablator. A part with
 * no thermal figures or no drag cube has no temperature.
 */
export class HeatingModel {
  private readonly heat = new Map<string, PartHeat>();
  private last: PredictedThermal | undefined;
  private shadows: { of: string; by: Map<string, ShockMultipliers> } = {
    of: "",
    by: new Map(),
  };

  /** The figures after the last step, or `undefined` before the first or when no part has any. */
  get figures(): PredictedThermal | undefined {
    return this.last;
  }

  step(
    states: readonly AeroPartState[],
    tanks: Readonly<Record<string, Readonly<Record<string, number>>>>,
    at: HeatingMoment,
    dt: number,
  ): HeatingStep {
    const out: HeatingStep = { ablated: [], overheated: [] };
    const configured = occlude(states);
    const speed = length(at.velocity);
    /* The game heats a part in the air at any speed, so a craft standing on the pad starts and stays at the air's temperature. */
    const inAir = at.air !== undefined && at.air.density > 0;
    const air = inAir && at.air ? airHeating(at.air) : undefined;
    const mach = air && at.air ? at.air.mach : 0;
    const nVel =
      speed > 0 ? scale(at.velocity, 1 / speed) : ([0, 1, 0] as Vec3);
    const airTemperature =
      air && at.air ? at.air.temperature : at.spaceTemperature;
    const externalTemperature = air
      ? air.externalTemperature
      : at.spaceTemperature;
    const dtl = air ? air.densityThermalLerp : 1;
    const background = lerp(airTemperature, at.spaceTemperature, dtl);
    const backgroundExposed = lerp(
      externalTemperature,
      at.spaceTemperature,
      dtl,
    );
    const byId = new Map(states.map((s) => [s.part.id, s]));

    const alongs = new Map<string, CubeAlong>();
    for (const c of configured) {
      const cube = cubeOf(byId.get(c.part.id) as AeroPartState);
      if (!c.area || !c.drag || !cube) continue;
      const local = rotate(conjugate(c.part.rotation), nVel);
      alongs.set(c.part.id, cubeAlong(local, c.area, c.drag, cube.depth, mach));
    }
    const shock = this.shock(
      configured.map((c) => c.part),
      alongs,
      nVel,
      mach,
    );

    const thermal: Record<
      string,
      { temperature: number; skinTemperature: number }
    > = {};
    let maxSkin = 0;
    let maxInternal = 0;
    let hottest: string | undefined;
    let hottestRatio = -Infinity;
    let shield: { temp: number; flux: number } | undefined;
    const h = HEATING;
    const bodies = new Map<string, ThermalBody>();
    for (const c of configured) {
      const { part, area } = c;
      const t = part.thermal;
      const along = alongs.get(part.id);
      if (!t || !area || !along) continue;
      const state = byId.get(part.id) as AeroPartState;
      const cube = cubeOf(state);
      if (!cube) continue;

      const radiativeArea = area.reduce((s, a) => s + a, 0);
      const c0 = h.standardSpecificHeatCapacity * t.thermalMassModifier;
      const skinMass = Math.max(
        0.1,
        Math.min(
          0.001 *
            t.skinMassPerArea *
            t.skinThermalMassModifier *
            radiativeArea *
            c0,
          part.dryMass * c0 * 0.5,
        ),
      );
      let resourceMass = 0;
      const held = tanks[part.id];
      for (const r of part.resources)
        resourceMass +=
          (held?.[r.name] ?? 0) * r.density * (r.specificHeatCapacity ?? 0);
      const thermalMass = Math.max(
        part.dryMass * c0 + resourceMass - skinMass,
        0.1,
      );
      bodies.set(part.id, {
        part,
        area,
        cubeArea: cube.area,
        along,
        shielded: isShielded(state),
        heat: this.heatOf(part, airTemperature),
        conductivity: this.conductivity(part, area, cube.area, states),
        radiativeArea,
        skinMass,
        thermalMass,
      });
    }

    /* The game conducts between parts from the temperatures the step starts with, before any part is changed. */
    const joined = conductBetween(bodies);

    for (const body of bodies.values()) {
      const {
        part,
        area,
        along,
        shielded,
        heat,
        conductivity,
        radiativeArea,
        skinMass,
        thermalMass,
      } = body;
      const held = tanks[part.id];
      const t = part.thermal as NonNullable<CraftPart["thermal"]>;

      const multipliers = shock.get(part.id) ?? {
        area: 1,
        temperature: 1,
        coefficient: 1,
      };
      const radArea = Math.max(radiativeArea, 0.001);
      let convectionArea = 0;
      if (!shielded && air) {
        convectionArea =
          lerp(
            radArea,
            along.exposedArea,
            -h.fullConvectionAreaMin +
              (mach - h.fullToCrossSectionLerpStart) /
                (h.fullToCrossSectionLerpEnd - h.fullToCrossSectionLerpStart),
          ) * multipliers.area;
        const share = convectionArea / radArea;
        if (Number.isNaN(share) || share <= 0.001) this.unify(heat);
        else this.expose(heat, share >= 0.999 ? 1 : share, skinMass);
      } else this.unify(heat);
      const frac = heat.frac;
      const expMult = 1 / frac;
      const unexpMult = frac < 1 ? 1 / (1 - frac) : 0;

      /* The ablator's heat comes off the exposed skin a step late, as the game adds it as next frame's flux. */
      const ablatorFlux = heat.ablatorFlux;

      const conduction = h.conductionFactor * 10 * conductivity * 0.5;
      let skinSkin = 0;
      let unexposedInternal = 0;
      let exposedInternal = 0;
      if (heat.exposed && frac < 1) {
        const dT = heat.skin - heat.unexposed;
        if (Math.abs(dT) > 0.001) {
          const k =
            conduction *
            t.skinSkinConductionMult *
            h.skinSkinConductionFactor *
            Math.min(frac, 1 - frac) *
            2 *
            Math.sqrt(radArea);
          const unified = heat.skin * frac + heat.unexposed * (1 - frac);
          const a = ((-dT * k) / skinMass) * expMult;
          const b = ((dT * k) / skinMass) * unexpMult;
          const overA = heat.skin + a - unified;
          const overB = heat.unexposed + b - unified;
          const limitA =
            dT > 0
              ? overA < 0
                ? (a - overA) / a
                : 1
              : overA > 0
                ? (a - overA) / a
                : 1;
          const limitB =
            dT > 0
              ? overB > 0
                ? (b - overB) / b
                : 1
              : overB < 0
                ? (b - overB) / b
                : 1;
          skinSkin = k * Math.max(0, Math.min(limitA, limitB)) * dT;
        }
        unexposedInternal = skinToInternal(
          heat.unexposed,
          heat.temperature,
          1 - frac,
          unexpMult,
        );
      }
      exposedInternal = skinToInternal(
        heat.skin,
        heat.temperature,
        frac,
        expMult,
      );

      function skinToInternal(
        skin: number,
        internal: number,
        share: number,
        mult: number,
      ): number {
        const dT = skin - internal;
        if (Math.abs(dT) <= 0.001) return 0;
        const k =
          radArea *
          share *
          conduction *
          h.skinInternalConductionFactor *
          (t as NonNullable<typeof t>).skinInternalConductionMult;
        const m = skinMass * share;
        const eq = (internal * thermalMass + skin * m) / (thermalMass + m);
        const a = ((-dT * k) / skinMass) * mult;
        const b = (dT * k) / thermalMass;
        const overA = skin + a - eq;
        const overB = internal + b - eq;
        const limitA =
          dT > 0
            ? overA < 0
              ? (a - overA) / a
              : 1
            : overA > 0
              ? (a - overA) / a
              : 1;
        const limitB =
          dT > 0
            ? overB > 0
              ? (b - overB) / b
              : 1
            : overB < 0
              ? (b - overB) / b
              : 1;
        return k * Math.max(0, Math.min(limitA, limitB)) * dT;
      }

      let convection = 0;
      if (convectionArea > 0 && air) {
        const postShock = lerpUnclamped(
          airTemperature,
          externalTemperature,
          multipliers.temperature,
        );
        let coeff =
          air.convectiveCoefficient *
          convectionArea *
          0.001 *
          t.heatConvectiveConstant *
          multipliers.coefficient;
        const partRe = air.pseudoReynolds * along.dragCoeff;
        if (partRe > h.turbulentConvectionStart)
          coeff *=
            partRe > h.turbulentConvectionEnd
              ? h.turbulentConvectionMult
              : lerpUnclamped(
                  1,
                  h.turbulentConvectionMult,
                  (partRe - h.turbulentConvectionStart) /
                    (h.turbulentConvectionEnd - h.turbulentConvectionStart),
                );
        coeff = Math.min(coeff, skinMass * frac);
        convection = (postShock - heat.skin) * coeff;
      }

      let expFlux = 0;
      let unexpFlux = 0;
      if (!shielded) {
        const emiss = t.emissiveConstant * h.radiationFactor * 0.001;
        const absorb = t.absorptiveConstant * h.radiationFactor * 0.001;
        const unexposedArea = radiativeArea * (1 - frac);
        const exposedArea = radiativeArea * frac;
        const toPart = conjugate(part.rotation);
        if (at.sun) {
          const sunArea = facingArea(rotate(toPart, at.sun.direction), area);
          if (sunArea > 0) {
            const flux = absorb * at.sun.flux;
            if (heat.exposed) {
              const lit = (dot(at.sun.direction, nVel) + 1) * 0.5;
              const front = Math.min(sunArea, exposedArea * lit);
              const back = Math.min(sunArea - front, unexposedArea * (1 - lit));
              expFlux += flux * front;
              unexpFlux += flux * back;
            } else expFlux += flux * sunArea;
          }
        }
        if (at.bodyFlux > 0) {
          const bodyArea = facingArea(rotate(toPart, at.down), area);
          if (bodyArea > 0) {
            const flux = lerp(0, at.bodyFlux, dtl) * absorb;
            if (heat.exposed) {
              const seen = (dot(at.down, nVel) + 1) * 0.5;
              const front = Math.min(bodyArea, exposedArea * seen);
              const back = Math.min(
                bodyArea - front,
                unexposedArea * (1 - seen),
              );
              expFlux += flux * front;
              unexpFlux += flux * back;
            } else expFlux += flux * bodyArea;
          }
        }
        const brtExposed = lerp(
          background,
          backgroundExposed,
          multipliers.temperature,
        );
        const sigma = h.stefanBoltzmann * emiss;
        if (heat.unexposed > 0 && unexposedArea > 0)
          unexpFlux -=
            (heat.unexposed ** 4 - background ** 4) * sigma * unexposedArea;
        if (heat.skin > 0 && exposedArea > 0)
          expFlux -= (heat.skin ** 4 - brtExposed ** 4) * sigma * exposedArea;
      }

      /* Conduction and convection are damped by the convergence factor; radiation and the ablator are not. */
      const k = h.thermalConvergenceFactor;
      const skinStep = (dt / skinMass) * expMult;
      const unexpStep = (dt / skinMass) * unexpMult;
      heat.skin -= ablatorFlux * skinStep;
      heat.temperature +=
        (exposedInternal + unexposedInternal) * k * (dt / thermalMass);
      heat.skin += (-skinSkin - exposedInternal) * skinStep * k;
      heat.unexposed += (skinSkin - unexposedInternal) * unexpStep * k;
      const between = joined.get(part.id);
      if (between) {
        heat.temperature += between.internal * k * (dt / thermalMass);
        const rise = between.skin * k * (dt / skinMass);
        heat.skin += rise;
        heat.unexposed += rise;
      }
      heat.skin += convection * k * skinStep;
      heat.skin += expFlux * skinStep;
      heat.unexposed += unexpFlux * unexpStep;
      heat.temperature = Math.max(heat.temperature, at.spaceTemperature);
      heat.skin = Math.max(heat.skin, at.spaceTemperature);
      heat.unexposed = Math.max(heat.unexposed, at.spaceTemperature);

      heat.ablatorFlux = 0;
      const ablator = t.ablator;
      if (ablator && heat.skin > ablator.ablationTempThresh) {
        const resource = part.resources.find(
          (r) => r.name === ablator.resource,
        );
        const amount = held?.[ablator.resource] ?? 0;
        if (resource && amount > 0) {
          let loss = ablator.lossConst * Math.exp(ablator.lossExp / heat.skin);
          if (loss > 0) {
            loss *= resource.maxAmount;
            let units = loss * dt;
            if (units > amount) {
              units = amount;
              loss = amount / dt;
            }
            out.ablated.push({
              partId: part.id,
              resource: resource.name,
              units,
            });
            heat.ablatorFlux =
              ablator.pyrolysisLossFactor *
              (resource.specificHeatCapacity ?? 0) *
              loss *
              resource.density;
          }
        }
      }

      const skinRatio = heat.skin / t.skinMaxTemp;
      const internalRatio = heat.temperature / t.maxTemp;
      thermal[part.id] = {
        temperature: heat.temperature,
        skinTemperature: heat.skin,
      };
      maxSkin = Math.max(maxSkin, skinRatio);
      maxInternal = Math.max(maxInternal, internalRatio);
      if (internalRatio > hottestRatio) {
        hottestRatio = internalRatio;
        hottest = part.id;
      }
      if (ablator && (!shield || heat.temperature > shield.temp))
        shield = { temp: heat.temperature, flux: heat.ablatorFlux };
      if (!heat.overheated && Math.max(skinRatio, internalRatio) > 1) {
        heat.overheated = true;
        out.overheated.push(part);
      }
    }
    this.last =
      hottest === undefined
        ? undefined
        : {
            parts: thermal,
            maxSkinTempRatio: maxSkin,
            maxInternalTempRatio: maxInternal,
            hottestPartId: hottest,
            ...(shield
              ? { heatShieldTemp: shield.temp, heatShieldFlux: shield.flux }
              : {}),
          };
    return out;
  }

  private heatOf(part: CraftPart, airTemperature: number): PartHeat {
    let heat = this.heat.get(part.id);
    if (!heat) {
      const temperature = part.thermal?.temperature ?? airTemperature;
      const skin = part.thermal?.skinTemperature ?? temperature;
      heat = {
        temperature,
        skin,
        unexposed: skin,
        frac: 1,
        exposed: false,
        ablatorFlux: 0,
        overheated: false,
        occludeCoeff: 0,
      };
      this.heat.set(part.id, heat);
    }
    return heat;
  }

  /* SetSkinProperties: a change of the exposed share moves heat between the two halves so the skin keeps its energy. */
  private expose(heat: PartHeat, frac: number, skinMass: number): void {
    if (!heat.exposed || frac === 1) {
      heat.unexposed = heat.skin;
      heat.exposed = true;
    }
    const was = heat.frac;
    if (
      was !== frac &&
      heat.unexposed !== heat.skin &&
      was > 0 &&
      was < 1 &&
      frac < 1
    ) {
      const wasUnexposed = 1 - was;
      const exposedEnergy = heat.skin * was * skinMass;
      const unexposedEnergy = heat.unexposed * wasUnexposed * skinMass;
      const moved = frac - was;
      const transfer =
        moved > 0
          ? (moved / wasUnexposed) * unexposedEnergy
          : (moved / was) * exposedEnergy;
      heat.skin = (exposedEnergy + transfer) / frac / skinMass;
      heat.unexposed = (unexposedEnergy - transfer) / (1 - frac) / skinMass;
    }
    heat.frac = frac;
  }

  /* UnifySkinTemp: the two halves become one body at their mass-weighted temperature. */
  private unify(heat: PartHeat): void {
    if (heat.exposed)
      heat.skin = heat.skin * heat.frac + heat.unexposed * (1 - heat.frac);
    heat.unexposed = heat.skin;
    heat.exposed = false;
    heat.frac = 1;
  }

  /* `ModuleAblator.FixedUpdate`: a shield takes its re-entry conductivity while the side it guards is uncovered. */
  private conductivity(
    part: CraftPart,
    area: readonly number[],
    cubeArea: readonly number[],
    states: readonly AeroPartState[],
  ): number {
    const t = part.thermal;
    if (!t) return 0;
    const ablator = t.ablator;
    if (!ablator) return t.heatConductivity;
    let covered: boolean;
    if (ablator.nodeDirection) {
      const node = ablator.nodeDirection;
      covered = part.stackAttachments.some(
        (a) =>
          dot(a.direction, node) > 0.99 &&
          states.some((s) => s.part.id === a.partId),
      );
    } else covered = area[3] <= 0.1 * cubeArea[3];
    return covered ? t.heatConductivity : ablator.reentryConductivity;
  }

  /* UpdateOcclusionConvection: above Mach 1 each part is tested against the shock of every part ahead of it. */
  private shock(
    parts: readonly CraftPart[],
    alongs: ReadonlyMap<string, CubeAlong>,
    nVel: Vec3,
    mach: number,
  ): Map<string, ShockMultipliers> {
    /*
     * The game checks its Mach convection flag before clearing these and never sets it, so the
     * last shadows outlast the shock, until a change of parts has it rebuild every part's figures.
     */
    const of = parts.map((p) => p.id).join();
    if (!(mach > 1))
      return this.shadows.of === of ? this.shadows.by : new Map();
    const out = new Map<string, ShockMultipliers>();
    const turn = fromToUp(nVel);
    const projected: Projected[] = [];
    for (const part of parts) {
      const along = alongs.get(part.id);
      const p = along && project(part, nVel, turn, along);
      if (p) projected.push(p);
    }
    projected.sort((a, b) => b.maximumDot - a.maximumDot);
    const cones: Cone[] = [];
    for (const [i, p] of projected.entries()) {
      const m: ShockMultipliers = { area: 1, temperature: 1, coefficient: 1 };
      if (i > 0) {
        for (const cone of cones) {
          m.area *= shockStats(p, cone, m);
          if (m.area <= 0.001) m.area = 0;
        }
      }
      const heat = this.heat.get(p.id);
      if (i === 0 || m.area > 0) {
        const set = setupCone(p, m, mach, heat?.occludeCoeff ?? 0);
        cones.push(set.cone);
        if (heat) heat.occludeCoeff = set.cone.occludeCoeff;
        out.set(p.id, set.own);
      } else out.set(p.id, m);
    }
    this.shadows = { of, by: out };
    return out;
  }
}

const clamp01 = (x: number): number => Math.min(Math.max(x, 0), 1);
const lerp = (a: number, b: number, t: number): number =>
  a + (b - a) * clamp01(t);
const lerpUnclamped = (a: number, b: number, t: number): number =>
  a + (b - a) * t;

/** The moment in `samples` a part's skin or insides came nearest the temperature it survives, or nothing where no sample states a temperature. */
export function peakHeatOf(
  samples: readonly PredictedSample[],
  parts: readonly CraftPart[],
): PeakHeat | undefined {
  let peak: PeakHeat | undefined;
  for (const { t, thermal } of samples) {
    if (!thermal) continue;
    const most = Math.max(
      thermal.maxSkinTempRatio,
      thermal.maxInternalTempRatio,
    );
    if (peak && most <= peak.share) continue;
    for (const part of parts) {
      const at = thermal.parts[part.id];
      if (!at || !part.thermal) continue;
      const skin = at.skinTemperature / part.thermal.skinMaxTemp;
      const inside = at.temperature / part.thermal.maxTemp;
      const share = Math.max(skin, inside);
      if (peak && share <= peak.share) continue;
      peak = {
        t,
        partId: part.id,
        title: part.title,
        temperature: skin >= inside ? at.skinTemperature : at.temperature,
        share,
      };
    }
  }
  return peak;
}
