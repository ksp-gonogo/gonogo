import { PerfBudget } from "@ksp-gonogo/core";
import {
  type ProvidedFall,
  type SuppliedCoast,
  stateOnCoast,
} from "@ksp-gonogo/prediction";
import {
  type buildElements,
  orbitalPeriod,
  useLastKnownPath,
} from "@ksp-gonogo/sitrep-client";
import {
  PropagationCertification,
  TrajectoryKind,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { useEffect, useMemo, useRef, useState } from "react";
import { type PathPoint, surfaceCrossingUt } from "./orbitImpact";

const IMPACT_ASK_BUDGET = new PerfBudget({
  name: "LandingStatus orbit-impact asks/sec",
  threshold: 3,
  windowMs: 1000,
  unit: "asks",
});

/** How often the path is asked for again, in game seconds. */
const ASK_EVERY_UT_SECONDS = 30;

/** The least real time between asks, since under time warp game seconds pass far faster than a provider can answer. */
const LEAST_MS_BETWEEN_ASKS = 5000;

/** The least real time between asks when the craft has left the coast last asked about, as it does all through a burn. */
const LEAST_MS_BETWEEN_COASTS = 1000;

/**
 * How far two readings of an orbit may differ in size, as a share of its
 * semi-major axis, or in eccentricity and orientation, and still be the same
 * coast: a metre or so in low orbit, far above what the game's figures wander
 * by between readings.
 */
const SAME_COAST_SHARE = 1e-6;

/**
 * How far apart two readings' apoapsis and periapsis may be, as a share of each,
 * for the last answer still to be drawn while the next is out: tens of metres in
 * low orbit.
 */
const SAME_APSIDES_SHARE = 1e-4;

/** How soon to ask again when the provider says it is still working. */
const RETRY_MS = 1000;

/** How far ahead to ask when the elements state no period, in game seconds. */
const OPEN_ORBIT_SPAN_SECONDS = 3600;

/** Fine enough that a straight line between two points follows the path closely where it meets the surface. */
const PATH_POINTS = 256;

/** How many times as long as a fall is taken to last its path is asked for, and the seconds more, so it goes on past the ground. */
const PAST_THE_GROUND = 1.1;
const PAST_THE_GROUND_SECONDS = 30;

/**
 * How far the craft's kinetic energy may be from the path's at the same instant,
 * as a share of the energy it takes to leave the body from there, and how far
 * its vertical speed, for it still to be on that path. The other bodies' pull
 * between two readings of the orbit moves the first by far less.
 */
const SAME_ENERGY_SHARE = 3e-4;
const SAME_VERTICAL_SPEED = 2;

type Elements = ReturnType<typeof buildElements>;

/** An orbit about one body, as one reading described it. */
interface Coast {
  elements: Elements;
  body: number | undefined;
}

/** The unit normal of the orbit's plane, and the eccentricity vector pointing at periapsis. */
function orientation({ ecc, inc, lan, argPe }: Elements) {
  const [ci, si] = [Math.cos(inc), Math.sin(inc)];
  const [co, so] = [Math.cos(lan), Math.sin(lan)];
  const [cw, sw] = [Math.cos(argPe), Math.sin(argPe)];
  return [
    si * so,
    -si * co,
    ci,
    ecc * (co * cw - so * sw * ci),
    ecc * (so * cw + co * sw * ci),
    ecc * sw * si,
  ];
}

/*
 * Whether two readings describe one coast. The figures are never compared as
 * they stand: the game reads them afresh every frame, so their last digits
 * differ on a craft nothing is pushing, and the node and periapsis angles swing
 * widely on a near-equatorial or near-circular orbit while the orbit stays put.
 * The size, plane and eccentricity vector are what a push changes. Where the
 * craft is along the orbit is left out, since placing it there is the
 * propagation provider's work.
 */
function sameCoast(asked: Coast, now: Coast): boolean {
  const a = asked.elements;
  const b = now.elements;
  if (asked.body !== now.body || a.mu !== b.mu) return false;
  if (Math.abs(a.sma - b.sma) > SAME_COAST_SHARE * Math.abs(b.sma))
    return false;
  const was = orientation(a);
  return orientation(b).every(
    (x, i) => Math.abs(x - was[i]) <= SAME_COAST_SHARE,
  );
}

/* Whether two readings put apoapsis and periapsis where they were, about the same body: no push has moved the path far, whatever else was read differently. */
function sameApsides(asked: Coast, now: Coast): boolean {
  const a = asked.elements;
  const b = now.elements;
  return (
    asked.body === now.body &&
    [1, -1].every((sign) => {
      const was = a.sma * (1 + sign * a.ecc);
      const is = b.sma * (1 + sign * b.ecc);
      return Math.abs(is - was) <= SAME_APSIDES_SHARE * Math.abs(is);
    })
  );
}

/** Where a craft is coming down, from the propagation provider. */
export interface OrbitImpact {
  /** Seconds until the path reaches the surface at sea level, or `null` where that is not known. */
  seconds: number | null;
  /** The path the craft is on, where the provider integrates it: what the burn solve reads the fall from. `undefined` for a conic, which is the fall the solve flies itself. */
  fall: ProvidedFall | undefined;
}

/* Whether the craft, as its orbit and its vertical speed read now, moves as the path does at this instant. */
function onThePath(
  fall: ProvidedFall,
  { mu, sma }: Elements,
  verticalSpeed: number | undefined,
): boolean {
  const state = stateOnCoast(fall.path, fall.at);
  if (!state || verticalSpeed === undefined) return false;
  const [x, y, z] = state.pos;
  const [vx, vy, vz] = state.vel;
  const radius = Math.hypot(x, y, z);
  const leaving = mu / radius;
  const kinetic = (vx * vx + vy * vy + vz * vz) / 2;
  const climbing = (x * vx + y * vy + z * vz) / radius;
  return (
    Math.abs(kinetic - (leaving - mu / (2 * sma))) <=
      SAME_ENERGY_SHARE * leaving &&
    Math.abs(climbing - verticalSpeed) <= SAME_VERTICAL_SPEED
  );
}

/**
 * Seconds from `viewUt` until the craft's coast, as the game's elected
 * propagation provider integrates it from the state this command centre last
 * heard, reaches the surface of the body it orbits. `null` while the provider
 * has not answered, when it refuses, when its path stays above the surface
 * over the span asked, or while `enabled` is false.
 *
 * `enabled` should hold whenever the widget needs an impact time: the provider
 * is asked for every such coast, since its path can reach the surface where the
 * craft's conic clears it.
 *
 * `fallSeconds` is about how long the craft has left to fall, where it is
 * falling to the ground, and ends the path soon after it. `verticalSpeed`, in
 * m/s, tells whether the craft is still on the path last answered, which is
 * given as `fall` while it is.
 */
export function useOrbitImpactSeconds({
  elements,
  referenceBodyIndex,
  bodyRadius,
  viewUt,
  enabled,
  fallSeconds,
  verticalSpeed,
}: {
  elements: Elements | undefined;
  referenceBodyIndex: number | undefined;
  bodyRadius: number | undefined;
  viewUt: number;
  enabled: boolean;
  fallSeconds?: number | null;
  verticalSpeed?: number | undefined;
}): OrbitImpact {
  const { solve, reply, pending } = useLastKnownPath();
  const wanted =
    enabled &&
    elements !== undefined &&
    bodyRadius !== undefined &&
    Number.isFinite(viewUt);
  const bucket = wanted ? Math.floor(viewUt / ASK_EVERY_UT_SECONDS) : null;
  const period = elements === undefined ? null : orbitalPeriod(elements);
  const span =
    fallSeconds == null
      ? (period ?? OPEN_ORBIT_SPAN_SECONDS)
      : fallSeconds * PAST_THE_GROUND +
        PAST_THE_GROUND_SECONDS +
        ASK_EVERY_UT_SECONDS;
  const coast =
    elements === undefined ? null : { elements, body: referenceBodyIndex };

  /* True for a while after an ask, each kept by a timer so no clock is read. */
  const coolingDown = useRef(false);
  const coolTimer = useRef<ReturnType<typeof setTimeout>>();
  const justAsked = useRef(false);
  const floorTimer = useRef<ReturnType<typeof setTimeout>>();
  const asked = useRef<Coast | null>(null);
  const left =
    coast !== null &&
    (asked.current === null || !sameCoast(asked.current, coast));
  const [retry, setRetry] = useState(0);
  const stillWorking = reply?.solved === false && reply.stillWorking === true;

  useEffect(
    () => () => {
      clearTimeout(coolTimer.current);
      clearTimeout(floorTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (!stillWorking) {
      return;
    }
    const timer = setTimeout(() => {
      coolingDown.current = false;
      setRetry((n) => n + 1);
    }, RETRY_MS);
    return () => clearTimeout(timer);
  }, [stillWorking]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `retry` re-runs this after the provider asked for another try and once a second has passed since an ask, and `left` after a burn; the coast and its span are read as they are then.
  useEffect(() => {
    if (bucket === null || pending || justAsked.current) {
      return;
    }
    if (!left && coolingDown.current) {
      return;
    }
    coolingDown.current = true;
    clearTimeout(coolTimer.current);
    coolTimer.current = setTimeout(() => {
      coolingDown.current = false;
    }, LEAST_MS_BETWEEN_ASKS);
    justAsked.current = true;
    floorTimer.current = setTimeout(() => {
      justAsked.current = false;
      setRetry((n) => n + 1);
    }, LEAST_MS_BETWEEN_COASTS);
    asked.current = coast;
    IMPACT_ASK_BUDGET.record();
    void solve({
      toUt: value("ut", bucket * ASK_EVERY_UT_SECONDS + span),
      maxPoints: value("count", PATH_POINTS),
      certification: PropagationCertification.CertifiedOnly,
    });
  }, [bucket, left, solve, pending, retry]);

  /* The last answer, which a provider still working on the next one does not take off the screen. */
  const answer = useRef<typeof reply>(null);
  if (!stillWorking) answer.current = reply;
  const answered = answer.current;

  const impactUt = useMemo(() => {
    const path = answered?.solved ? answered.path : null;
    if (
      !path ||
      bodyRadius === undefined ||
      path.states.length < 2 ||
      (referenceBodyIndex !== undefined &&
        path.centreBodyIndex.valueOf() !== referenceBodyIndex)
    ) {
      return null;
    }
    const points: PathPoint[] = path.states.map((s) => ({
      x: s.x.in("m").valueOf(),
      y: s.y.in("m").valueOf(),
      z: s.z.in("m").valueOf(),
      ut: s.ut.valueOf(),
    }));
    return surfaceCrossingUt(points, bodyRadius);
  }, [answered, bodyRadius, referenceBodyIndex]);

  const path = useMemo((): SuppliedCoast | undefined => {
    const given = answered?.solved ? answered.path : null;
    if (
      given?.kind !== TrajectoryKind.Integrated ||
      given.states.length < 2 ||
      given.centreBodyIndex.valueOf() !== referenceBodyIndex
    )
      return undefined;
    return {
      t: given.states[0].ut.valueOf(),
      body: "",
      integrated: true,
      states: given.states.map((s) => ({
        t: s.ut.valueOf(),
        pos: [
          s.x.in("m").valueOf(),
          s.y.in("m").valueOf(),
          s.z.in("m").valueOf(),
        ],
        vel: [
          s.vx.in("m/s").valueOf(),
          s.vy.in("m/s").valueOf(),
          s.vz.in("m/s").valueOf(),
        ],
      })),
    };
  }, [answered, referenceBodyIndex]);
  const fall =
    wanted &&
    path !== undefined &&
    onThePath({ path, at: viewUt }, elements, verticalSpeed)
      ? { path, at: viewUt }
      : undefined;

  // A reply to a coast the craft has since left says nothing about the one it is on. One that has only been read differently, its apsides unmoved, is still on it.
  const gone =
    left &&
    (asked.current === null ||
      coast === null ||
      !sameApsides(asked.current, coast));
  if (!wanted || impactUt === null || gone) {
    return { seconds: null, fall };
  }
  const seconds = impactUt - viewUt;
  return { seconds: seconds >= 0 ? seconds : null, fall };
}
