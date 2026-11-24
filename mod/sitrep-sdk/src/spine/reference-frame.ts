/**
 * Read frames: the arithmetic that lets one widget draw in a different
 * reference frame from the widget beside it.
 *
 * ## Two different things live here, and only one of them is a transform
 *
 * `toFrame` and `fromFrame` are a coordinate change and nothing else: arithmetic
 * over points the caller already holds, which is what makes a read frame free of
 * the hazard the in-game plotting frame carries. That one is singular and
 * synced, so a second screen picking it moves what the player sees; this one
 * cannot move anything at all. The boundary is the trajectory, not the
 * transform: a read frame inherits the fidelity of whatever propagated the
 * curve rather than conferring any of its own.
 *
 * {@link systemInstantAt} is not that. It evaluates the catalogue's elements at
 * an arbitrary UT, which is a claim about where a body will be and not a
 * restatement of one. The claim is sound under stock, where a body rides a fixed
 * conic about a fixed parent and its place at a UT is a published fact computed
 * on demand; it is bounded under an n-body install, where the elements are the
 * conic tangent to an integrated path and the elected provider says how far it
 * stays worth having. See that function for both halves. Nothing here asks the
 * n-body mod for anything directly: the bound arrives on the wire beside the
 * elements it bounds, stated by whoever propagates them.
 *
 * ## The frames, and what each needs
 *
 * | Frame | Origin | Orientation from | Velocities additionally need |
 * |---|---|---|---|
 * | body-centred inertial | one body | nothing, the axes are the catalogue's | nothing |
 * | parent-direction | the selected body | the bearing to its parent | the pair's relative acceleration |
 * | rotating-pulsating | the pair's mass centre | the bearing between two sets | the same, plus the separation's rate |
 *
 * The accelerations are the part that looks expensive and is not. A frame's
 * angular velocity depends on the relative acceleration only through the
 * component orthogonal to the plane the separation and its rate span, and a
 * two-body acceleration is parallel to the separation, so it contributes
 * nothing there at all. What is missing under a two-body shortcut is the pull of
 * the other bodies, and restoring it is a point-mass sum over the catalogue.
 * The oblateness of the bodies, which is the part that would need a gravity
 * field we do not have, moves the angular velocity by about four parts in a
 * hundred million for the Earth-Moon pair, and is not computed here.
 *
 * ## The scale convention, which had to be chosen rather than copied
 *
 * A pulsating frame divides every coordinate by the separation of its two mass
 * centres, so its length unit moves with time and there is no one right way to
 * quote a number in it. The n-body mod itself uses two at once, scaling
 * positions at the render instant and velocities at their own, and says in its
 * own source that the result is a convenience rather than a physical quantity.
 *
 * **This module divides each point by the separation at that point's own
 * instant**, and says so on every curve it produces
 * ({@link TRAJECTORY_SCALE_CONVENTIONS}). That is the convention under which the
 * two bodies sit at fixed coordinates for the whole length of the curve, which
 * is the only reason to draw in this frame: under the alternative, fixing the
 * separation at the view instant, the secondary body drifts along the curve and
 * the Lagrange points drift with it. The cost is that a coordinate is a
 * multiple of the current separation rather than a distance, which is what
 * `lengthsPulsate` exists to say.
 */

import { PerfBudget } from "../perf/PerfBudget";
import type { SystemPoses } from "./body-pose";
import {
  elementsOf,
  finite,
  horizonUt,
  MAX_PARENT_DEPTH,
  parentOf,
} from "./catalogue-elements";
import type { CelestialBody, CelestialFacts } from "./celestial-facts";
import { solve, type Vec3Tuple } from "./kepler";
import {
  vecAdd as add,
  vecCross as cross,
  vecDot as dot,
  vecNorm as norm,
  vecScale as scale,
  vecSub as sub,
} from "./vector";

/**
 * The reference frames a widget may draw in. Useful for letting the operator
 * choose the frame a path or position is shown in. Offered by
 * {@link ReadFrameControl}.
 *
 * - `follow-control-frame`: whatever frame is selected in the game, where a mod
 *   reports one. With no such mod, there is none to follow
 * - `body-centred-inertial`: centred on a body, not rotating
 * - `parent-direction`: centred on a body, turning to keep its parent in one
 *   direction
 * - `rotating-pulsating`: turning with a body and its parent, and scaled so the
 *   distance between them stays 1
 *
 * @category Frames of reference
 */
export const READ_FRAME_KINDS = [
  "follow-control-frame",
  "body-centred-inertial",
  "parent-direction",
  "rotating-pulsating",
] as const;

/**
 * One of {@link READ_FRAME_KINDS}. Useful for typing the kind of frame the
 * operator has chosen. Used by {@link ReadFrameControl}.
 *
 * @category Frames of reference
 */
export type ReadFrameKind = (typeof READ_FRAME_KINDS)[number];

/**
 * A frame a widget draws in: a {@link ReadFrameKind} and the body it is built on.
 * Useful for remembering which frame the operator picked. Used by
 * {@link ReadFrameControl}, the orbit view widget and the system diagram. The
 * centred frames are centred on that body; the rotating frames turn with that
 * body and its parent, as the game's own frame selector does.
 *
 * @category Frames of reference
 */
export interface ReadFrameChoice {
  /** Which kind of frame. */
  kind: ReadFrameKind;
  /** The selected body's `trackingStation.bodies` index. Unused by `follow-control-frame`. */
  bodyIndex?: number | null;
}

/**
 * What a coordinate in a frame is measured in. Useful for deciding whether a
 * coordinate may be read as metres. Used by the system diagram's projection.
 *
 * @category Frames of reference
 */
export const TRAJECTORY_SCALE_CONVENTIONS = {
  /** Metres. Every frame whose length unit stands still. */
  metres: "metres",
  /** A multiple of the distance between the frame's two bodies at the point's own instant. Not a distance. */
  separationAtPointInstant: "separation-at-point-instant",
} as const;

/**
 * One of {@link TRAJECTORY_SCALE_CONVENTIONS}. Useful for typing what a frame's
 * coordinates are measured in, so a readout can tell metres from a ratio.
 *
 * @category Frames of reference
 */
export type TrajectoryScaleConvention =
  (typeof TRAJECTORY_SCALE_CONVENTIONS)[keyof typeof TRAJECTORY_SCALE_CONVENTIONS];

/**
 * A frame's state at one instant: where it is, how it is turned and how it is
 * scaled. Useful for converting every point drawn at that instant into the
 * frame the operator chose. Used by the system diagram's projection. Compute it
 * once with {@link frameInstantAt} and pass it to {@link toFrame} and
 * {@link fromFrame} for every point at that instant. Positions and velocities are
 * relative to the root body, in metres and metres per second, not turning.
 *
 * @category Frames of reference
 */
export interface FrameInstant {
  /** The instant, as a UT. */
  ut: number;
  /** Root-centred inertial position of the frame's origin, metres. */
  origin: Vec3Tuple;
  /** That origin's velocity, m/s. */
  originVelocity: Vec3Tuple;
  /**
   * The frame's axes as rows, each a unit vector in root-centred inertial
   * components: the bearing to the secondary, the in-plane perpendicular ahead
   * of it, and the pair's orbit normal. Identity for a non-rotating frame.
   */
  basis: readonly [Vec3Tuple, Vec3Tuple, Vec3Tuple];
  /** The frame's angular velocity in inertial components, rad/s. Zero for a non-rotating frame. */
  angularVelocity: Vec3Tuple;
  /** What a rotating-pulsating frame divides lengths by, metres: the distance between its bodies. Exactly 1 for every other frame. */
  unitLength: number;
  /** How fast `unitLength` changes, m/s. Exactly 0 for every other frame. */
  unitLengthRate: number;
  /** What the frame's coordinates are measured in. */
  scaleConvention: TrajectoryScaleConvention;
}

/**
 * A point and, when the caller had one, its velocity, both in a frame's
 * coordinates. Useful for drawing a position the operator sees in the frame they
 * chose. Returned by {@link toFrame}.
 *
 * @category Frames of reference
 */
export interface FrameCoordinates {
  /** The position, in the frame's coordinates. */
  position: Vec3Tuple;
  /** The velocity, in the frame's coordinates. Meaningful only when a velocity was given. */
  velocity: Vec3Tuple;
}

/**
 * Frame states computed, per second.
 *
 * Four widgets in four frames refreshing at 1 Hz over a 256-point curve is
 * about 1,000/sec, since a curve needs one state per point instant. The
 * regression this exists to catch is a widget recomputing on every render
 * rather than on new data, which at 60 Hz is ~60,000/sec: the threshold sits
 * above steady state by the usual margin and an order of magnitude below the
 * regression, so it cannot read green through the thing it is watching for.
 *
 * Recorded on the computation itself and never on a cache hit. A budget that
 * counts hits measures the cache, not the work, and reads green through
 * exactly the regression it was installed for.
 */
const FRAME_INSTANT_BUDGET = new PerfBudget({
  name: "Reference frame states computed/sec",
  threshold: 20_000,
  windowMs: 1000,
  unit: "instants",
});

const ZERO: Vec3Tuple = [0, 0, 0];
const IDENTITY: readonly [Vec3Tuple, Vec3Tuple, Vec3Tuple] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

/** `v / |v|`, or null when `v` has no direction to give. */
function unit(v: Vec3Tuple): Vec3Tuple | null {
  const n = norm(v);
  if (!(n > 0) || !Number.isFinite(n)) return null;
  return scale(v, 1 / n);
}

/**
 * The derivative of `v / |v|` given `v` and `v̇`: the part of `v̇` that turns
 * the direction, with the part that only lengthens it removed.
 */
function normalisedRate(v: Vec3Tuple, vDot: Vec3Tuple): Vec3Tuple | null {
  const n = norm(v);
  if (!(n > 0) || !Number.isFinite(n)) return null;
  const n2 = n * n;
  return scale(sub(scale(vDot, n2), scale(v, dot(v, vDot))), 1 / (n2 * n));
}

/**
 * Why a body has no position at an instant: its propagation provider says its
 * orbit holds only until `untilUt`, and the instant is later. Useful for telling
 * the operator why a body is missing from a diagram. Listed in
 * `withdrawnByIndex` of a {@link SystemInstant}.
 *
 * @category Frames of reference
 */
export interface BodyWithdrawal {
  /**
   * The body whose horizon ran out: this body, or one it orbits. A moon is
   * withdrawn when its planet is, even if the moon's own orbit holds.
   */
  bodyIndex: number;
  /** The last UT that body's provider vouched for. */
  untilUt: number;
}

/**
 * Every body's position and velocity relative to the root body at one instant, in
 * metres and m/s. Useful for placing every body on a diagram at the instant on
 * screen. Returned by {@link systemInstantAt}; used by the system diagram.
 *
 * @category Frames of reference
 */
export interface SystemInstant {
  /** The instant, as a UT. */
  ut: number;
  /** Each body's position, by body index. A body missing here has none at this instant. */
  positionByIndex: ReadonlyMap<number, Vec3Tuple>;
  /** Each body's velocity, by body index. */
  velocityByIndex: ReadonlyMap<number, Vec3Tuple>;
  /** Each body's gravitational parameter, m³/s², by body index. */
  muByIndex: ReadonlyMap<number, number>;
  /**
   * The bodies left out of `positionByIndex` because this instant is past their
   * horizon, with which body's horizon ran out. Always empty in stock KSP.
   * Check it before showing a missing body as missing data.
   */
  withdrawnByIndex: ReadonlyMap<number, BodyWithdrawal>;
}

/**
 * Every body's position and velocity relative to the root body at `ut`, computed
 * for that instant from the catalogue's orbits. Useful for placing every body on
 * a diagram at the instant on screen. Used by the system diagram's projection.
 * Call it for the instant you are drawing; nothing needs advancing each frame.
 *
 * In stock KSP every body is on a fixed orbit, so every body is returned for any
 * UT. In an n-body game a body past the horizon its provider states is left out
 * and listed in `withdrawnByIndex`, and so is any body orbiting it. A body whose
 * parent chain cannot be solved is left out too, never placed at the origin.
 *
 * @deprecated Moves every body's orbit in the browser rather than asking the
 * propagation provider. Use {@link systemInstantOf} over the poses
 * `useSystemInstant` reads.
 *
 * @category Frames of reference
 */
export function systemInstantAt(
  facts: CelestialFacts,
  ut: number,
): SystemInstant {
  const positionByIndex = new Map<number, Vec3Tuple>();
  const velocityByIndex = new Map<number, Vec3Tuple>();
  const muByIndex = new Map<number, number>();
  const withdrawnByIndex = new Map<number, BodyWithdrawal>();
  if (!Number.isFinite(ut)) {
    return {
      ut,
      positionByIndex,
      velocityByIndex,
      muByIndex,
      withdrawnByIndex,
    };
  }
  FRAME_INSTANT_BUDGET.record();

  for (const body of facts.bodies) {
    if (finite(body.gravParameter))
      muByIndex.set(body.index, body.gravParameter);
  }

  const solveChain = (body: CelestialBody): boolean => {
    if (positionByIndex.has(body.index)) return true;
    const chain: CelestialBody[] = [];
    let cursor: CelestialBody | null = body;
    let depth = 0;
    while (cursor !== null && depth <= MAX_PARENT_DEPTH) {
      if (positionByIndex.has(cursor.index)) break;
      chain.push(cursor);
      cursor = parentOf(facts, cursor);
      depth++;
    }
    if (cursor !== null && !positionByIndex.has(cursor.index)) {
      // The chain ran past its depth bound, which means the catalogue's parent
      // links form a loop. Refuse the whole chain rather than anchor it at
      // whichever body the walk happened to stop on.
      return false;
    }
    const anchorPosition =
      cursor === null ? ZERO : positionByIndex.get(cursor.index);
    const anchorVelocity =
      cursor === null ? ZERO : velocityByIndex.get(cursor.index);
    if (anchorPosition === undefined || anchorVelocity === undefined) {
      return false;
    }
    let position: Vec3Tuple = anchorPosition;
    let velocity: Vec3Tuple = anchorVelocity;
    for (let i = chain.length - 1; i >= 0; i--) {
      const link = chain[i];

      // Asked past what this body's provider vouched for. Refuse from here
      // down: everything below hangs off a place nobody will state, so a moon
      // whose own elements are unbounded is withdrawn naming the planet that
      // ran out rather than itself.
      const until = horizonUt(link);
      if (until !== null && ut > until) {
        for (let j = i; j >= 0; j--) {
          withdrawnByIndex.set(chain[j].index, {
            bodyIndex: link.index,
            untilUt: until,
          });
        }
        return false;
      }

      const parent = parentOf(facts, link);
      const elements = elementsOf(link, parent);
      if (elements === null) {
        if (parent === null) {
          // The root. It is the origin, and everything below it hangs off this.
          positionByIndex.set(link.index, position);
          velocityByIndex.set(link.index, velocity);
          continue;
        }
        return false;
      }
      if (!(elements.ecc >= 0 && elements.ecc < 1)) return false;
      const state = solve(elements, ut);
      position = add(position, state.position);
      velocity = add(velocity, state.velocity);
      positionByIndex.set(link.index, position);
      velocityByIndex.set(link.index, velocity);
    }
    return true;
  };

  for (const body of facts.bodies) solveChain(body);
  return { ut, positionByIndex, velocityByIndex, muByIndex, withdrawnByIndex };
}

/**
 * Every body's position and velocity relative to the root body at the instant of
 * `poses`, from where the propagation provider placed them. Useful for building a
 * frame of reference at the instant on screen from the poses `useSystemInstant`
 * reads. Used by the system diagram's projection.
 *
 * Only a body placed at that very instant is included. A body held at an
 * earlier one is left out and listed in `withdrawnByIndex`, naming the body
 * highest up its chain that is held, and so is a body the provider has not
 * placed; neither is ever put where it was.
 *
 * @category Frames of reference
 */
export function systemInstantOf(
  facts: CelestialFacts,
  poses: SystemPoses,
): SystemInstant {
  const { ut } = poses;
  const positionByIndex = new Map<number, Vec3Tuple>();
  const velocityByIndex = new Map<number, Vec3Tuple>();
  const muByIndex = new Map<number, number>();
  const withdrawnByIndex = new Map<number, BodyWithdrawal>();
  for (const body of facts.bodies) {
    if (finite(body.gravParameter))
      muByIndex.set(body.index, body.gravParameter);
  }
  for (const body of facts.bodies) {
    const pose = poses.poseByIndex[body.index];
    if (pose === undefined || pose.position === null || pose.velocity === null)
      continue;
    if (pose.atUt === ut) {
      positionByIndex.set(body.index, pose.position);
      velocityByIndex.set(body.index, pose.velocity);
      continue;
    }
    if (pose.atUt === null) continue;
    let heldBy = body;
    for (let depth = 0; depth < MAX_PARENT_DEPTH; depth++) {
      const parent = parentOf(facts, heldBy);
      if (parent === null) break;
      if (poses.poseByIndex[parent.index]?.atUt !== pose.atUt) break;
      heldBy = parent;
    }
    withdrawnByIndex.set(body.index, {
      bodyIndex: heldBy.index,
      untilUt: pose.atUt,
    });
  }
  return { ut, positionByIndex, velocityByIndex, muByIndex, withdrawnByIndex };
}

/**
 * The gravitational acceleration at a point, summed over every body in the
 * catalogue as a point mass. Useful for finding how a rotating frame turns when
 * the operator picks one.
 *
 * Point masses and no field terms. The oblateness this drops reaches a frame's
 * angular velocity only through the component of the acceleration orthogonal to
 * the pair's orbit plane, and there it is some eight orders of magnitude below
 * the angular velocity itself. The bodies this keeps are the ones that matter:
 * for the Earth-Moon pair the Sun's pull is four orders of magnitude larger than
 * the Earth's own bulge.
 *
 * `exclude` drops a body from the sum, which is how a body's own acceleration is
 * computed without dividing by its own zero separation.
 */
export function pointMassAccelerationAt(
  system: SystemInstant,
  at: Vec3Tuple,
  exclude?: number | null,
): Vec3Tuple {
  let sum: Vec3Tuple = ZERO;
  for (const [index, position] of system.positionByIndex) {
    if (index === exclude) continue;
    const mu = system.muByIndex.get(index);
    if (mu === undefined) continue;
    const offset = sub(position, at);
    const distance = norm(offset);
    if (!(distance > 0) || !Number.isFinite(distance)) continue;
    sum = add(sum, scale(offset, mu / (distance * distance * distance)));
  }
  return sum;
}

/**
 * The two sides of a rotating frame, as the sets they really are. Useful for
 * finding the two mass centres a rotating frame turns about. Returned by
 * {@link frameSides}.
 *
 * A pulsating frame turns about two mass centres, and the sides are subtrees
 * rather than bodies: the primary side is the parent's system up to the selected
 * body, so a Sun-Earth frame's primary side is the Sun with Mercury and Venus,
 * and everything orbiting further out is excluded. A plausible-looking pair
 * would be a different frame from the one the game can switch to, and the
 * difference shows in where the origin sits.
 */
export interface FrameSides {
  primary: readonly number[];
  secondary: readonly number[];
}

function childrenOf(
  facts: CelestialFacts,
  body: CelestialBody,
): CelestialBody[] {
  return facts.bodies.filter(
    (b) => b.index !== body.index && b.referenceBody === body.name,
  );
}

function collectSystem(
  facts: CelestialFacts,
  centre: CelestialBody,
  end: CelestialBody | null,
  into: number[],
  depth: number,
): void {
  if (depth > MAX_PARENT_DEPTH) return;
  into.push(centre.index);
  for (const child of childrenOf(facts, centre)) {
    if (end !== null && child.index === end.index) return;
    collectSystem(facts, child, end, into, depth + 1);
  }
}

/**
 * The primary and secondary sides for a frame parameterised by one body. Useful
 * for finding the mass centres a rotating frame turns about. Used by the system
 * diagram's projection.
 *
 * The centred and parent-direction frames have one body a side; only the
 * pulsating frame widens them, and it is the only caller that needs the sets.
 *
 * The two rotating kinds put the parent on opposite sides, matching the game. A
 * parent-direction frame is centred on the selected body with the parent held out
 * in front of it, so the selected body is the primary. A pulsating frame is named
 * for the pair in the other order, so the parent's system is the primary and the
 * selected body's is the secondary. The first axis therefore points at the parent
 * in one frame and away from it in the other.
 */
export function frameSides(
  facts: CelestialFacts,
  choice: ReadFrameChoice,
): FrameSides | null {
  const selected = facts.bodies.find((b) => b.index === choice.bodyIndex);
  if (selected === undefined) return null;
  const parent = parentOf(facts, selected);
  if (choice.kind === "body-centred-inertial") {
    return { primary: [selected.index], secondary: [] };
  }
  if (parent === null) return null;
  if (choice.kind === "parent-direction") {
    return { primary: [selected.index], secondary: [parent.index] };
  }
  if (choice.kind === "rotating-pulsating") {
    const primary: number[] = [];
    const secondary: number[] = [];
    collectSystem(facts, parent, selected, primary, 0);
    collectSystem(facts, selected, null, secondary, 0);
    return { primary, secondary };
  }
  return null;
}

interface Barycentre {
  position: Vec3Tuple;
  velocity: Vec3Tuple;
  acceleration: Vec3Tuple;
}

/** The mass-weighted centre of one side, with the acceleration its own frame maths needs. */
function barycentreOf(
  system: SystemInstant,
  side: readonly number[],
): Barycentre | null {
  let mass = 0;
  let position: Vec3Tuple = ZERO;
  let velocity: Vec3Tuple = ZERO;
  for (const index of side) {
    const mu = system.muByIndex.get(index);
    const p = system.positionByIndex.get(index);
    const v = system.velocityByIndex.get(index);
    if (mu === undefined || p === undefined || v === undefined) continue;
    mass += mu;
    position = add(position, scale(p, mu));
    velocity = add(velocity, scale(v, mu));
  }
  if (!(mass > 0)) return null;
  position = scale(position, 1 / mass);
  velocity = scale(velocity, 1 / mass);
  // The acceleration of the side's mass centre is the sum of the external pulls
  // on each member weighted the same way, and the members' pulls on each other
  // cancel out of it by Newton's third law. Evaluating the field once at the
  // mass centre would be a different quantity for a side with more than one
  // body in it.
  let acceleration: Vec3Tuple = ZERO;
  for (const index of side) {
    const mu = system.muByIndex.get(index);
    const p = system.positionByIndex.get(index);
    if (mu === undefined || p === undefined) continue;
    let external = pointMassAccelerationAt(system, p, index);
    for (const other of side) {
      if (other === index) continue;
      const otherMu = system.muByIndex.get(other);
      const otherPosition = system.positionByIndex.get(other);
      if (otherMu === undefined || otherPosition === undefined) continue;
      const offset = sub(otherPosition, p);
      const distance = norm(offset);
      if (!(distance > 0) || !Number.isFinite(distance)) continue;
      external = sub(
        external,
        scale(offset, otherMu / (distance * distance * distance)),
      );
    }
    acceleration = add(acceleration, scale(external, mu));
  }
  acceleration = scale(acceleration, 1 / mass);
  return { position, velocity, acceleration };
}

/**
 * A frame's state at `ut`, or `null` when the catalogue cannot form it: the body
 * is not in the catalogue, the frame needs a parent the body does not have, or
 * the two bodies are in the same place. Useful for drawing in the frame the
 * operator chose. Used by the system diagram's projection. Show `null` as "cannot
 * draw in this frame". Pass a `system` from {@link systemInstantAt} when you
 * already have one for this instant.
 *
 * @category Frames of reference
 */
export function frameInstantAt(
  facts: CelestialFacts,
  choice: ReadFrameChoice,
  ut: number,
  system?: SystemInstant,
): FrameInstant | null {
  if (!Number.isFinite(ut)) return null;
  const sides = frameSides(facts, choice);
  if (sides === null) return null;
  const state = system ?? systemInstantAt(facts, ut);

  if (choice.kind === "body-centred-inertial") {
    const origin = state.positionByIndex.get(sides.primary[0]);
    const originVelocity = state.velocityByIndex.get(sides.primary[0]);
    if (origin === undefined || originVelocity === undefined) return null;
    return {
      ut,
      origin,
      originVelocity,
      basis: IDENTITY,
      angularVelocity: ZERO,
      unitLength: 1,
      unitLengthRate: 0,
      scaleConvention: TRAJECTORY_SCALE_CONVENTIONS.metres,
    };
  }

  const primary = barycentreOf(state, sides.primary);
  const secondary = barycentreOf(state, sides.secondary);
  if (primary === null || secondary === null) return null;

  // The separation runs primary to secondary, so the frame's first axis points
  // at the body being held on a bearing. Reversing it would leave every drawn
  // curve mirrored, with nothing to say it had happened.
  const r = sub(secondary.position, primary.position);
  const rDot = sub(secondary.velocity, primary.velocity);
  const rDotDot = sub(secondary.acceleration, primary.acceleration);

  const f = unit(r);
  const bRaw = cross(r, rDot);
  const b = unit(bRaw);
  if (f === null || b === null) return null;
  const nRaw = cross(bRaw, r);
  const n = unit(nRaw);
  if (n === null) return null;

  const bDotRaw = cross(r, rDotDot);
  const nDotRaw = add(cross(bDotRaw, r), cross(bRaw, rDot));
  const fRate = normalisedRate(r, rDot);
  const bRate = normalisedRate(bRaw, bDotRaw);
  const nRate = normalisedRate(nRaw, nDotRaw);
  if (fRate === null || bRate === null || nRate === null) return null;

  // The frame's angular velocity from its own triad's rates. Each term is one
  // axis turning about another; the third needs no acceleration at all and is
  // the bulk of it, which is why a two-body shortcut here is a term deleted
  // rather than a term approximated.
  const angularVelocity = add(
    add(scale(f, dot(nRate, b)), scale(n, dot(bRate, f))),
    scale(b, dot(fRate, n)),
  );

  const basis: readonly [Vec3Tuple, Vec3Tuple, Vec3Tuple] = [f, n, b];

  if (choice.kind === "parent-direction") {
    const origin = state.positionByIndex.get(sides.primary[0]);
    const originVelocity = state.velocityByIndex.get(sides.primary[0]);
    if (origin === undefined || originVelocity === undefined) return null;
    return {
      ut,
      origin,
      originVelocity,
      basis,
      angularVelocity,
      unitLength: 1,
      unitLengthRate: 0,
      scaleConvention: TRAJECTORY_SCALE_CONVENTIONS.metres,
    };
  }

  // Rotating-pulsating. The origin is the mass centre of both sides together,
  // not of either one, and the length unit is their separation.
  const both = barycentreOf(state, [...sides.primary, ...sides.secondary]);
  if (both === null) return null;
  const unitLength = norm(r);
  if (!(unitLength > 0) || !Number.isFinite(unitLength)) return null;
  return {
    ut,
    origin: both.position,
    originVelocity: both.velocity,
    basis,
    angularVelocity,
    unitLength,
    unitLengthRate: dot(r, rDot) / unitLength,
    scaleConvention: TRAJECTORY_SCALE_CONVENTIONS.separationAtPointInstant,
  };
}

/**
 * A position relative to the root body, and optionally a velocity, in a frame's
 * coordinates. Useful for drawing a point in the frame the operator chose. Used
 * by the system diagram's projection. Converting only a position is cheaper.
 *
 * @category Frames of reference
 */
export function toFrame(
  instant: FrameInstant,
  positionInertial: Vec3Tuple,
  velocityInertial?: Vec3Tuple,
): FrameCoordinates {
  const [ex, ey, ez] = instant.basis;
  const dq = sub(positionInertial, instant.origin);
  const rotated: Vec3Tuple = [dot(ex, dq), dot(ey, dq), dot(ez, dq)];

  let velocity: Vec3Tuple = ZERO;
  if (velocityInertial !== undefined) {
    const dv = sub(velocityInertial, instant.originVelocity);
    const w = instant.angularVelocity;
    const wFrame: Vec3Tuple = [dot(ex, w), dot(ey, w), dot(ez, w)];
    velocity = sub(
      [dot(ex, dv), dot(ey, dv), dot(ez, dv)],
      cross(wFrame, rotated),
    );
  }

  if (instant.unitLength === 1 && instant.unitLengthRate === 0) {
    return { position: rotated, velocity };
  }
  const k = 1 / instant.unitLength;
  return {
    position: scale(rotated, k),
    velocity: scale(
      sub(
        velocity,
        scale(rotated, instant.unitLengthRate / instant.unitLength),
      ),
      k,
    ),
  };
}

/**
 * A frame choice with `follow-control-frame` replaced by the frame selected in
 * the game, or `null` when there is none to follow, which is usual: draw in the
 * frame the data arrived in then. Any other choice is returned as it is. Useful
 * for turning the operator's choice into a frame that can be drawn. Used by the
 * system diagram's projection.
 *
 * @category Frames of reference
 * @categoryDescription Frames of reference
 * Where a point is in the frame you chose to draw it in: choosing a frame,
 * resolving it to a state at one instant, converting positions to and from it,
 * and the Lagrange points of a pair of bodies. For an Uplink that contributes a
 * projection or a trajectory.
 */
export function resolveReadFrame(
  choice: ReadFrameChoice,
  controlFrame: ReadFrameChoice | null | undefined,
): ReadFrameChoice | null {
  if (choice.kind !== "follow-control-frame") return choice;
  if (controlFrame == null) return null;
  // A control frame that itself said "follow the control frame" would be a
  // cycle. No real descriptor produces one; answering null is the reading that
  // draws something rather than recursing.
  return controlFrame.kind === "follow-control-frame" ? null : controlFrame;
}

/**
 * A position given in a frame's coordinates as a position relative to the root
 * body, in metres: the reverse of {@link toFrame}, for positions only. Useful for
 * measuring distances to a point fixed in a frame, such as a libration point, or
 * drawing it in another frame. Used by the system diagram's projection.
 *
 * @category Frames of reference
 */
export function fromFrame(
  instant: FrameInstant,
  positionInFrame: Vec3Tuple,
): Vec3Tuple {
  const [ex, ey, ez] = instant.basis;
  const scaled = scale(positionInFrame, instant.unitLength);
  return add(
    instant.origin,
    add(add(scale(ex, scaled[0]), scale(ey, scaled[1])), scale(ez, scaled[2])),
  );
}
