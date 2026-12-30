import { evaluate } from "../curve";
import {
  add,
  clamp,
  conjugate,
  cross,
  DEG,
  dot,
  length,
  normalize,
  perpendicular,
  type Quat,
  rotate,
  rotateInto,
  scale,
  sub,
  type Vec3,
  ZERO,
} from "../math";
import {
  type AeroConfiguration,
  type AeroLoads,
  type AeroModel,
  type AeroPartState,
  type AirFlow,
  isShielded,
} from "../providers";
import type { CraftPart, DragCube, PartLiftingSurface } from "../types";
import {
  ANGULAR_DRAG_MULTIPLIER,
  ATM_PER_KPA,
  BODY_LIFT,
  BODY_LIFT_MACH,
  BODY_LIFT_MULTIPLIER,
  CAPSULE_LIFT_MACH,
  DRAG_CD,
  DRAG_CD_POWER,
  DRAG_CUBE_MULTIPLIER,
  DRAG_MACH,
  DRAG_MULTIPLIER,
  DRAG_PSEUDO_REYNOLDS,
  DRAG_SURFACE,
  DRAG_TAIL,
  DRAG_TIP,
  LIFT_DRAG_MULTIPLIER,
  LIFT_MULTIPLIER,
  WING_DRAG,
  WING_DRAG_MACH,
  WING_LIFT,
  WING_LIFT_MACH,
} from "./stockPhysics";

export const FACES: readonly Vec3[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

const clamp01 = (x: number) => clamp(x, 0, 1);

/** The cube a share of the way from one to the other. The game weighs area, drag and depth each on its own. */
function between(
  from: DragCube | undefined,
  to: DragCube,
  share: number,
): DragCube {
  if (!from || share >= 1) return to;
  const mix = (a: DragCube["area"], b: DragCube["area"]) => {
    const at = (i: number) => a[i] + (b[i] - a[i]) * share;
    return [at(0), at(1), at(2), at(3), at(4), at(5)] as DragCube["area"];
  };
  return {
    ...to,
    area: mix(from.area, to.area),
    drag: mix(from.drag, to.drag),
    depth: mix(from.depth, to.depth),
  };
}

export function cubeOf(state: AeroPartState): DragCube | undefined {
  const { parachute: chute, shroud } = state.part;
  const dragCube =
    state.bare && shroud ? shroud.bareDragCube : state.part.dragCube;
  const share = state.canopyOpen ?? 1;
  if (chute && state.parachute === "semi-deployed")
    return between(dragCube, chute.semiDeployed, share);
  if (chute && state.parachute === "deployed")
    return between(chute.semiDeployed, chute.deployed, share);
  return dragCube;
}

const faces = (cube: DragCube) => cube.area.reduce((sum, a) => sum + a, 0);

/**
 * How far a parachute part's own drag cube, the one it has now, reaches from
 * its part-open cube towards its fully open one: 1 at fully open, 0 or less at
 * no further than part open. Absent with no cube to tell by.
 */
export function canopyOwnShare(part: CraftPart): number | undefined {
  const { parachute: chute, dragCube } = part;
  if (!chute || !dragCube) return undefined;
  const semi = faces(chute.semiDeployed);
  const span = faces(chute.deployed) - semi;
  if (!(span > 0)) return undefined;
  return Math.min(1, (faces(dragCube) - semi) / span);
}

/** The box a part's drag cube spans in the part's own frame, or `undefined` for a part with no cube or a cube the game gave no box for. */
export function cubeBoxOf(
  part: CraftPart,
): { center: Vec3; size: Vec3 } | undefined {
  const { center, size } = part.dragCube ?? {};
  return center && size ? { center, size } : undefined;
}

/** True unless the part has a drag cube whose box the game left out. */
export const cubeBoxKnown = (part: CraftPart): boolean =>
  !part.dragCube || cubeBoxOf(part) !== undefined;

/** The area of a cube that faces the direction, summed over its faces. */
export function facingArea(direction: Vec3, area: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < 6; i++)
    sum += area[i] * clamp01(dot(direction, FACES[i]));
  return sum;
}

export interface Configured {
  part: CraftPart;
  /** Each face's area left exposed by the parts stacked against it, and its coefficient once they are. */
  area: number[] | undefined;
  drag: number[] | undefined;
}

/**
 * Hides the faces that parts stacked on each other cover, as the game does:
 * a face loses the area of the neighbour's face that meets it, and its drag
 * coefficient falls to what the exposed ring is left with.
 */
export function occlude(states: readonly AeroPartState[]): Configured[] {
  const cubes = new Map(states.map((s) => [s.part.id, cubeOf(s)]));
  const byId = new Map(states.map((s) => [s.part.id, s.part]));
  return states.map((state) => {
    const { part } = state;
    const cube = cubes.get(part.id);
    if (!cube) return { part, area: undefined, drag: undefined };
    const area = [...cube.area];
    const drag = [...cube.drag];
    for (const node of part.stackAttachments) {
      const other = byId.get(node.partId);
      const otherCube = cubes.get(node.partId);
      if (!other || !otherCube) continue;
      const inOther = rotate(
        conjugate(other.rotation),
        rotate(part.rotation, node.direction),
      );
      const facing = facingArea(scale(inOther, -1), otherCube.area);
      for (let i = 0; i < 6; i++) {
        const along = clamp01(dot(node.direction, FACES[i]));
        if (along <= 0) continue;
        area[i] = Math.max(0, area[i] - facing * along);
        const covered = cube.area[i] - area[i];
        drag[i] =
          area[i] > 0
            ? Math.max(0, (cube.drag[i] * cube.area[i] - covered) / area[i])
            : 1e-5;
      }
    }
    return { part, area, drag };
  });
}

/** The game's drag curves read at one Mach number. */
export interface MachDrag {
  side: number;
  tail: number;
  tip: number;
  mach: number;
}

export const machDrag = (mach: number): MachDrag => ({
  side: evaluate(DRAG_SURFACE, mach),
  tail: evaluate(DRAG_TAIL, mach),
  tip: evaluate(DRAG_TIP, mach),
  mach: evaluate(DRAG_MACH, mach),
});

/** The game's mix of its tip, side and tail curves for a face, by how squarely it meets the air. */
export function faceCurve(along: number, curves: MachDrag): number {
  const normalized = (along + 1) / 2;
  const { side, tail, tip } = curves;
  const mix =
    normalized <= 0.5
      ? tail + (side - tail) * clamp01(normalized * 2)
      : side + (tip - side) * clamp01((normalized - 0.5) * 2);
  return mix * curves.mach;
}

/** Degrees an open canopy sways off the airflow. The game turns it by up to five, a new way from moment to moment. */
const CANOPY_SWAY = 2.5;
/** How many ways round a sway is read, to stand for all of them. */
const SWAYS = 8;
const SWAY_COS = Math.cos(CANOPY_SWAY * DEG);
const SWAY_SIN = Math.sin(CANOPY_SWAY * DEG);
/** The cosine and sine of each way round. */
const ROUND: readonly (readonly [number, number])[] = Array.from(
  { length: SWAYS },
  (_, i) => {
    const round = (2 * Math.PI * i) / SWAYS;
    return [Math.cos(round), Math.sin(round)];
  },
);

/**
 * The ways the air meets an open canopy's drag cube, given the way the part
 * moves through the air, in the part's frame. The game turns a canopy to
 * trail in the airflow and reads its cube along the part's motion turned by
 * the canopy's own rotation, which lands on the cube's sides and not its top.
 * Which side follows the canopy's lean, so a canopy trailing straight is read
 * as it sways round.
 */
function canopyFlows(along: Vec3): Float64Array {
  const trailing = scale(along, -1);
  const a = perpendicular(trailing);
  const b = cross(trailing, a);
  /* Read for every open canopy at every step, so the vectors are written out as numbers, three to a sway. */
  const flows = new Float64Array(SWAYS * 3);
  for (let i = 0; i < SWAYS; i++) {
    const [cos, sin] = ROUND[i];
    const x = trailing[0] * SWAY_COS + (a[0] * cos + b[0] * sin) * SWAY_SIN;
    const y = trailing[1] * SWAY_COS + (a[1] * cos + b[1] * sin) * SWAY_SIN;
    const z = trailing[2] * SWAY_COS + (a[2] * cos + b[2] * sin) * SWAY_SIN;
    /* The canopy's right is level in its part's frame: across `(x, y, z)` and the part's y axis. */
    const flat = Math.sqrt(z * z + x * x);
    const inverse = flat > 0 ? 1 / flat : 0;
    const rx = z * inverse;
    const rz = -x * inverse;
    flows[i * 3] = rx * along[0] + y * rz * along[1] + x * along[2];
    flows[i * 3 + 1] = (z * rx - x * rz) * along[1] + y * along[2];
    flows[i * 3 + 2] = rz * along[0] + -(y * rx) * along[1] + z * along[2];
  }
  return flows;
}

/** A configured part with what does not change while its configuration holds: its frame, the points its loads act at, and its faces' drag coefficients. */
interface Prepared extends Configured {
  /** True for a part the air does not reach. It still covers the faces of the parts stacked against it. */
  shielded: boolean;
  toPart: Quat;
  liftPoint: Vec3;
  pressurePoint: Vec3;
  normal: Vec3 | undefined;
  /** The part's lifting surface, unless a part attached over it switches it off. */
  wing: PartLiftingSurface | undefined;
  /** The normal of the surface that lifts in place of this part's body lift. */
  provider: Vec3 | undefined;
  /** For each face whose coefficient is below 1, the game's drag curve read at it. */
  dragCd: (number | undefined)[] | undefined;
  /** Each face's drag coefficient raised to `atPower`, the power the last reading took, which holds across the readings of one step and over long stretches of Mach number. */
  raised: number[] | undefined;
  atPower: number;
}

/** The craft's parts by id, for the surfaces one part switches off on another. */
type PartsById = ReadonlyMap<string, CraftPart>;

/** The part's lifting surface, or `undefined` while the part attached over it is on the craft. */
function openSurface(
  part: CraftPart | undefined,
  byId: PartsById,
): PartLiftingSurface | undefined {
  const surface = part?.liftingSurface;
  return surface?.coveredBy !== undefined && byId.has(surface.coveredBy)
    ? undefined
    : surface;
}

/** The normal the air meets the surface on, which for an airbrake turns with its flap. */
function surfaceNormal({ normal, airbrake }: PartLiftingSurface): Vec3 {
  if (!airbrake) return normal;
  return airbrake.deployed ? airbrake.deployedNormal : airbrake.retractedNormal;
}

/** True for an airbrake's surface, which the game gives drag and no lift. */
export const dragsOnly = (surface: PartLiftingSurface): boolean =>
  surface.curve === "SpeedBrake";

/** The normal of the surface that lifts in place of the part's body lift, or `undefined` when none can. */
function providerNormal(part: CraftPart, byId: PartsById): Vec3 | undefined {
  const provider =
    part.bodyLiftProvider === undefined
      ? undefined
      : byId.get(part.bodyLiftProvider);
  const surface = openSurface(provider, byId);
  return provider && surface && rotate(provider.rotation, surface.normal);
}

function prepare(
  configured: Configured,
  byId: PartsById,
  shielded: boolean,
): Prepared {
  const { part, drag } = configured;
  const at = (offset: Vec3 | undefined) =>
    offset ? add(part.position, rotate(part.rotation, offset)) : part.position;
  return {
    ...configured,
    shielded,
    toPart: conjugate(part.rotation),
    liftPoint: at(part.centreOfLiftOffset),
    pressurePoint: at(part.centreOfPressureOffset),
    normal: part.liftingSurface
      ? rotate(part.rotation, surfaceNormal(part.liftingSurface))
      : undefined,
    wing: openSurface(part, byId),
    provider: providerNormal(part, byId),
    dragCd: drag?.map((d) => (d < 1 ? evaluate(DRAG_CD, d) : undefined)),
    raised: drag && [...drag],
    atPower: Number.NaN,
  };
}

/** Each face's drag coefficient at this power, worked out again only when the power is not the last one asked for. */
function raisedTo(prepared: Prepared, power: number): readonly number[] {
  const { dragCd, raised } = prepared;
  if (!dragCd || !raised) return [];
  if (prepared.atPower !== power) {
    for (let i = 0; i < 6; i++) {
      const cd = dragCd[i];
      if (cd !== undefined) raised[i] = cd ** power;
    }
    prepared.atPower = power;
  }
  return raised;
}

class StockConfiguration implements AeroConfiguration {
  private readonly parts: Prepared[];
  private readonly states: readonly AeroPartState[];
  readonly pitchControl: boolean;

  constructor(states: readonly AeroPartState[]) {
    this.states = states;
    const byId = new Map(states.map((s) => [s.part.id, s.part]));
    this.parts = occlude(states).map((c, i) =>
      prepare(c, byId, isShielded(states[i])),
    );
    this.pitchControl = states.some(
      ({ part: p }) =>
        (p.liftingSurface?.controlArea ?? 0) > 0 &&
        (p.liftingSurface?.controlRange ?? 0) > 0 &&
        !p.liftingSurface?.ignorePitch,
    );
  }

  /**
   * The game's own centre of lift: each lifting surface's centre of lift
   * weighted by the lift that surface alone gives across the craft's path.
   * Drag and the body lift of the other parts do not move it.
   */
  centreOfLift(flow: AirFlow): Vec3 | undefined {
    const along = normalize(flow.velocity);
    let total = 0;
    let moment: Vec3 = ZERO;
    for (const { part, wing, shielded } of this.parts) {
      if (!wing || shielded) continue;
      /* The surface alone, without the drag cube that would add the part's body lift. */
      const force = new StockConfiguration([
        { part: { ...part, dragCube: undefined, parachute: undefined } },
      ]).loads({
        ...flow,
        partMass: [1],
      }).force;
      const lift = length(sub(force, scale(along, dot(force, along))));
      if (lift <= 0) continue;
      const at = part.centreOfLiftOffset
        ? add(part.position, rotate(part.rotation, part.centreOfLiftOffset))
        : part.position;
      total += lift;
      moment = add(moment, scale(at, lift));
    }
    return total > 0 ? scale(moment, 1 / total) : undefined;
  }

  loads(flow: AirFlow): AeroLoads {
    /*
     * The force and torque summed, x, y, z of each. They take a term from every
     * part at every tick, so they are held in one array of numbers rather than
     * as a new vector, or a number written through a closure, for each term.
     */
    const sums = new Float64Array(6);
    /* The flow in a part's own frame, and a vector being turned between the part's frame and the craft's. */
    const local = new Float64Array(3);
    const turned = new Float64Array(3);
    const com = flow.centreOfMass;
    const { mach, density } = flow;
    const reynolds = evaluate(
      DRAG_PSEUDO_REYNOLDS,
      density * length(flow.velocity),
    );
    const cdPower = evaluate(DRAG_CD_POWER, mach);
    const curves = machDrag(mach);
    const wingLiftMach = evaluate(WING_LIFT_MACH, mach);
    const wingDragMach = evaluate(WING_DRAG_MACH, mach);
    const bodyLiftMach = evaluate(BODY_LIFT_MACH, mach);
    /** Adds the force `(x, y, z)` acting at `at` to the sums, with its moment about the centre of mass. */
    const apply = (x: number, y: number, z: number, at: Vec3) => {
      sums[0] += x;
      sums[1] += y;
      sums[2] += z;
      const rx = at[0] - com[0];
      const ry = at[1] - com[1];
      const rz = at[2] - com[2];
      sums[3] += ry * z - rz * y;
      sums[4] += rz * x - rx * z;
      sums[5] += rx * y - ry * x;
    };

    for (let index = 0; index < this.parts.length; index++) {
      const prepared = this.parts[index];
      if (prepared.shielded) continue;
      const { part, area, drag, toPart, liftPoint, pressurePoint } = prepared;
      /* The air's velocity past the part: the craft's, and the turn of the craft at the part's arm. */
      const at = part.position;
      const ax = at[0] - com[0];
      const ay = at[1] - com[1];
      const az = at[2] - com[2];
      const spinning = flow.angularVelocity;
      const vx = flow.velocity[0] + (spinning[1] * az - spinning[2] * ay);
      const vy = flow.velocity[1] + (spinning[2] * ax - spinning[0] * az);
      const vz = flow.velocity[2] + (spinning[0] * ay - spinning[1] * ax);
      const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
      if (speed <= 0) continue;
      const inverse = 1 / speed;
      const alongX = vx * inverse;
      const alongY = vy * inverse;
      const alongZ = vz * inverse;
      const q = 0.0005 * density * speed * speed;
      rotateInto(local, toPart, alongX, alongY, alongZ);

      /*
       * The game damps each part's own spin by its angular drag times the
       * dynamic pressure, which takes that share of the craft's rotation.
       */
      const size = part.size;
      const sx = size[0];
      const sy = size[1];
      const sz = size[2];
      const m = flow.partMass[index] / 12;
      rotateInto(turned, toPart, spinning[0], spinning[1], spinning[2]);
      rotateInto(
        turned,
        part.rotation,
        m * (sy * sy + sz * sz) * turned[0],
        m * (sx * sx + sz * sz) * turned[1],
        m * (sx * sx + sy * sy) * turned[2],
      );
      const damping =
        part.angularDrag * q * ATM_PER_KPA * ANGULAR_DRAG_MULTIPLIER;
      sums[3] -= turned[0] * damping;
      sums[4] -= turned[1] * damping;
      sums[5] -= turned[2] * damping;

      const wing = prepared.wing;
      if (wing) {
        const normal = prepared.normal as Vec3;
        const liftDot =
          alongX * normal[0] + alongY * normal[1] + alongZ * normal[2];
        const sine = Math.abs(liftDot);
        const pascals = q * 1000;
        const capsule = wing.curve === "CapsuleBottom";
        const liftCurve = capsule ? BODY_LIFT : WING_LIFT;
        const liftMach = capsule ? CAPSULE_LIFT_MACH : wingLiftMach;
        const liftAt = (dotted: number) =>
          Math.sign(dotted) *
          evaluate(
            liftCurve,
            wing.oneSided ? Math.max(0, dotted) : Math.abs(dotted),
          ) *
          liftMach *
          wing.liftCoefficient *
          pascals *
          LIFT_MULTIPLIER;
        /*
         * A control surface turns a share of its lift: that share is read at
         * the angle the flow meets the surface after the deflection, and the
         * rest at the angle it meets the fixed surface. A pitch command turns
         * it the way that gives the craft a nose-up moment.
         */
        const moving = wing.controlArea ?? 0;
        const lifting = !dragsOnly(wing);
        const pitching =
          flow.pitchControl !== undefined &&
          flow.pitchAxis !== undefined &&
          moving > 0 &&
          !wing.ignorePitch &&
          (wing.controlRange ?? 0) > 0;
        let lift = lifting ? liftAt(liftDot) : 0;
        if (pitching) {
          const lever = dot(
            cross(sub(liftPoint, flow.centreOfMass), scale(normal, -1)),
            flow.pitchAxis as Vec3,
          );
          const angle =
            Math.sign(lever) *
            (flow.pitchControl as number) *
            (wing.controlRange ?? 0) *
            DEG;
          const cosine = Math.sqrt(Math.max(0, 1 - liftDot * liftDot));
          const deflected = clamp(
            liftDot * Math.cos(angle) + cosine * Math.sin(angle),
            -1,
            1,
          );
          lift = (1 - moving) * lift + moving * liftAt(deflected);
        }
        const along = wing.acrossFlowOnly ? lift * liftDot : 0;
        apply(
          normal[0] * -lift + alongX * along,
          normal[1] * -lift + alongY * along,
          normal[2] * -lift + alongZ * along,
          liftPoint,
        );
        if (wing.internalDrag) {
          const wingDrag =
            evaluate(WING_DRAG, sine) *
            wingDragMach *
            wing.liftCoefficient *
            pascals *
            LIFT_DRAG_MULTIPLIER;
          apply(
            alongX * -wingDrag,
            alongY * -wingDrag,
            alongZ * -wingDrag,
            pressurePoint,
          );
        }
      }

      if (!area || !drag) continue;
      const { parachute } = this.states[index];
      const flows =
        parachute === "semi-deployed" || parachute === "deployed"
          ? canopyFlows([local[0], local[1], local[2]])
          : undefined;
      const coefficients = raisedTo(prepared, cdPower);
      let areaDrag = 0;
      let lx = 0;
      let ly = 0;
      let lz = 0;
      for (let i = 0; i < 6; i++) {
        /* The faces come in pairs along x, y and z, the positive one first. */
        const axis = i >> 1;
        const side = (i & 1) === 0 ? 1 : -1;
        const facing = side * local[axis];
        let met = 0;
        if (flows)
          for (let sway = 0; sway < SWAYS; sway++)
            met += faceCurve(side * flows[sway * 3 + axis], curves) / SWAYS;
        else met = faceCurve(facing, curves);
        areaDrag += area[i] * met * coefficients[i];
        if (facing > 0) {
          const face = FACES[i];
          const k = facing * area[i] * drag[i] * evaluate(BODY_LIFT, facing);
          lx -= face[0] * k;
          ly -= face[1] * k;
          lz -= face[2] * k;
        }
      }
      const dragged =
        -q * areaDrag * DRAG_CUBE_MULTIPLIER * reynolds * DRAG_MULTIPLIER;
      apply(
        alongX * dragged,
        alongY * dragged,
        alongZ * dragged,
        pressurePoint,
      );

      if (part.liftingSurface && !part.liftingSurface.keepsBodyLift) continue;
      const { provider } = prepared;
      if (
        provider &&
        alongX * provider[0] + alongY * provider[1] + alongZ * provider[2] > 0
      )
        continue;
      const liftScale =
        q *
        (part.bodyLiftMultiplier ?? 1) *
        BODY_LIFT_MULTIPLIER *
        bodyLiftMach;
      if (liftScale === 0) continue;
      rotateInto(
        turned,
        part.rotation,
        lx * liftScale,
        ly * liftScale,
        lz * liftScale,
      );
      /* Body lift acts across the craft's motion only. */
      const across =
        turned[0] * alongX + turned[1] * alongY + turned[2] * alongZ;
      apply(
        turned[0] - alongX * across,
        turned[1] - alongY * across,
        turned[2] - alongZ * across,
        liftPoint,
      );
    }
    return {
      force: [sums[0], sums[1], sums[2]],
      torque: [sums[3], sums[4], sums[5]],
    };
  }
}

/** The game's stock aerodynamics: drag cubes, body lift and lifting surfaces, with the game's own curves. */
export const stockAero: AeroModel = {
  id: "stock",
  configure: (parts) => new StockConfiguration(parts),
};
