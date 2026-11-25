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
  type Quat,
  rotate,
  scale,
  sub,
  type Vec3,
  ZERO,
} from "../math";
import type {
  AeroConfiguration,
  AeroLoads,
  AeroModel,
  AeroPartState,
  AirFlow,
} from "../providers";
import type { CraftPart, DragCube } from "../types";
import {
  ANGULAR_DRAG_MULTIPLIER,
  ATM_PER_KPA,
  BODY_LIFT,
  BODY_LIFT_MACH,
  BODY_LIFT_MULTIPLIER,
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

const FACES: readonly Vec3[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

const clamp01 = (x: number) => clamp(x, 0, 1);

function cubeOf(state: AeroPartState): DragCube | undefined {
  const chute = state.part.parachute;
  if (chute && state.parachute === "semi-deployed") return chute.semiDeployed;
  if (chute && state.parachute === "deployed") return chute.deployed;
  return state.part.dragCube;
}

/** The area of a cube that faces the direction, summed over its faces. */
function facingArea(direction: Vec3, area: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < 6; i++)
    sum += area[i] * clamp01(dot(direction, FACES[i]));
  return sum;
}

interface Configured {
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
function occlude(states: readonly AeroPartState[]): Configured[] {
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
interface MachDrag {
  side: number;
  tail: number;
  tip: number;
  mach: number;
}

const machDrag = (mach: number): MachDrag => ({
  side: evaluate(DRAG_SURFACE, mach),
  tail: evaluate(DRAG_TAIL, mach),
  tip: evaluate(DRAG_TIP, mach),
  mach: evaluate(DRAG_MACH, mach),
});

/** The game's mix of its tip, side and tail curves for a face, by how squarely it meets the air. */
function faceCurve(along: number, curves: MachDrag): number {
  const normalized = (along + 1) / 2;
  const { side, tail, tip } = curves;
  const mix =
    normalized <= 0.5
      ? tail + (side - tail) * clamp01(normalized * 2)
      : side + (tip - side) * clamp01((normalized - 0.5) * 2);
  return mix * curves.mach;
}

/** A configured part with what does not change while its configuration holds: its frame, the points its loads act at, and its faces' drag coefficients. */
interface Prepared extends Configured {
  toPart: Quat;
  liftPoint: Vec3;
  pressurePoint: Vec3;
  normal: Vec3 | undefined;
  /** For each face whose coefficient is below 1, the game's drag curve read at it. */
  dragCd: (number | undefined)[] | undefined;
}

function prepare(configured: Configured): Prepared {
  const { part, drag } = configured;
  const at = (offset: Vec3 | undefined) =>
    offset ? add(part.position, rotate(part.rotation, offset)) : part.position;
  return {
    ...configured,
    toPart: conjugate(part.rotation),
    liftPoint: at(part.centreOfLiftOffset),
    pressurePoint: at(part.centreOfPressureOffset),
    normal: part.liftingSurface
      ? rotate(part.rotation, part.liftingSurface.normal)
      : undefined,
    dragCd: drag?.map((d) => (d < 1 ? evaluate(DRAG_CD, d) : undefined)),
  };
}

class StockConfiguration implements AeroConfiguration {
  private readonly parts: Prepared[];
  private readonly states: readonly AeroPartState[];
  readonly pitchControl: boolean;

  constructor(states: readonly AeroPartState[]) {
    this.states = states;
    this.parts = occlude(states).map(prepare);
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
    for (const state of this.states) {
      const part = state.part;
      if (!part.liftingSurface) continue;
      const force = new StockConfiguration([state]).loads({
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
    let force: Vec3 = ZERO;
    let torque: Vec3 = ZERO;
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
    const apply = (f: Vec3, at: Vec3) => {
      force = add(force, f);
      torque = add(torque, cross(sub(at, flow.centreOfMass), f));
    };

    this.parts.forEach((prepared, index) => {
      const { part, area, drag, toPart, liftPoint, pressurePoint } = prepared;
      const arm = sub(part.position, flow.centreOfMass);
      const velocity = add(flow.velocity, cross(flow.angularVelocity, arm));
      const speed = length(velocity);
      if (speed <= 0) return;
      const along = scale(velocity, 1 / speed);
      const q = 0.0005 * density * speed * speed;
      const local = rotate(toPart, along);

      /*
       * The game damps each part's own spin by its angular drag times the
       * dynamic pressure, which takes that share of the craft's rotation.
       */
      const [sx, sy, sz] = part.size;
      const m = flow.partMass[index] / 12;
      const spin = rotate(toPart, flow.angularVelocity);
      const own: Vec3 = [
        m * (sy * sy + sz * sz) * spin[0],
        m * (sx * sx + sz * sz) * spin[1],
        m * (sx * sx + sy * sy) * spin[2],
      ];
      torque = sub(
        torque,
        scale(
          rotate(part.rotation, own),
          part.angularDrag * q * ATM_PER_KPA * ANGULAR_DRAG_MULTIPLIER,
        ),
      );

      const wing = part.liftingSurface;
      if (wing) {
        const normal = prepared.normal as Vec3;
        const liftDot = dot(along, normal);
        const sine = Math.abs(liftDot);
        const pascals = q * 1000;
        const liftAt = (dotted: number) =>
          Math.sign(dotted) *
          evaluate(WING_LIFT, Math.abs(dotted)) *
          wingLiftMach *
          wing.liftCoefficient *
          pascals *
          LIFT_MULTIPLIER;
        /*
         * A control surface turns a share of its lift: that share is read at
         * the angle the flow meets the surface after the deflection, and the
         * rest at the angle it meets the fixed surface. A pitch command turns
         * it the way that gives the craft a nose-up moment.
         */
        const turned = wing.controlArea ?? 0;
        const pitching =
          flow.pitchControl !== undefined &&
          flow.pitchAxis !== undefined &&
          turned > 0 &&
          !wing.ignorePitch &&
          (wing.controlRange ?? 0) > 0;
        let lift = liftAt(liftDot);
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
          lift = (1 - turned) * lift + turned * liftAt(deflected);
        }
        apply(scale(normal, -lift), liftPoint);
        if (wing.internalDrag) {
          const wingDrag =
            evaluate(WING_DRAG, sine) *
            wingDragMach *
            wing.liftCoefficient *
            pascals *
            LIFT_DRAG_MULTIPLIER;
          apply(scale(along, -wingDrag), pressurePoint);
        }
      }

      if (!area || !drag) return;
      let areaDrag = 0;
      let lift: Vec3 = ZERO;
      for (let i = 0; i < 6; i++) {
        const facing = dot(local, FACES[i]);
        const cd = prepared.dragCd?.[i];
        const coefficient = cd !== undefined ? cd ** cdPower : drag[i];
        areaDrag += area[i] * faceCurve(facing, curves) * coefficient;
        if (facing > 0) {
          lift = sub(
            lift,
            scale(
              FACES[i],
              facing * area[i] * drag[i] * evaluate(BODY_LIFT, facing),
            ),
          );
        }
      }
      apply(
        scale(
          along,
          -q * areaDrag * DRAG_CUBE_MULTIPLIER * reynolds * DRAG_MULTIPLIER,
        ),
        pressurePoint,
      );

      if (wing) return;
      const liftScale =
        q *
        (part.bodyLiftMultiplier ?? 1) *
        BODY_LIFT_MULTIPLIER *
        bodyLiftMach;
      if (liftScale === 0) return;
      const pushed = rotate(part.rotation, scale(lift, liftScale));
      /* Body lift acts across the craft's motion only. */
      apply(sub(pushed, scale(along, dot(pushed, along))), liftPoint);
    });
    return { force, torque };
  }
}

/** The game's stock aerodynamics: drag cubes, body lift and lifting surfaces, with the game's own curves. */
export const stockAero: AeroModel = {
  id: "stock",
  configure: (parts) => new StockConfiguration(parts),
};
