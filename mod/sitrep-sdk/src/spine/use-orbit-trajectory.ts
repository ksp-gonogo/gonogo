import { useEffect, useRef, useState } from "react";
import { useBodyEphemerisRevision } from "./body-ephemeris";
import { useViewClockOptional } from "./context";
import { buildElements, mag } from "./kepler-reckoning";
import {
  arcSpan,
  type OrbitTrajectory,
  type OrbitTrajectoryInput,
  type TrajectoryPoint,
  trajectoryWith,
} from "./orbit-trajectory";
import { type CoastAsk, usePathSource } from "./path-source";
import {
  type AnsweredArc,
  type ArcAsk,
  answeredArc,
  arcAsk,
  arcFromAnswer,
  arcHeldTo,
  NO_ARC,
  ORBIT_ARC_ASKS,
  providerSystemAt,
} from "./provider-arc";
import { noPathSource, waitingForPath } from "./provider-declines";

type HeldPath = Extract<AnsweredArc, { kind: "path" }>;

/**
 * The current answer, and the path answered before it for the same orbit,
 * which the curve is still drawn from while the current one has no arc yet.
 */
interface HeldAnswers {
  current: AnsweredArc | null;
  prior: HeldPath | null;
}

/**
 * The previous path for `next` to fall back on: the one last answered for its
 * orbit, kept through a provider still working and dropped on a refusal or a
 * different orbit.
 */
function priorFor(was: HeldAnswers, next: AnsweredArc): HeldPath | null {
  const last = was.current?.kind === "path" ? was.current : was.prior;
  if (last === null || last.key !== next.key) return null;
  if (next.kind === "declined") {
    return next.declined.resolvesByWaiting ? last : null;
  }
  return last;
}

/** The least real time between two asks for one curve, however often its orbit moves under thrust. */
const LEAST_MS_BETWEEN_ASKS = 1000;

/** How soon a provider still working on a curve is asked again. */
const STILL_WORKING_MS = 1000;

/** Length of the UT bucket an answer is held for, in game seconds. */
const BUCKET_SEC = 1;

/**
 * How far apart two asks may put the craft's orbit and the craft on it, as a
 * share of the orbit's size, and still be one curve on screen. A craft whose
 * orbit a model works out gets new elements with every reading though it
 * coasts on, and these stay within this share of the first for minutes; under
 * thrust they leave it within a second.
 */
const SAME_CURVE = 5e-4;

/**
 * The share of an arc's length an answer asked with other elements may end
 * short of the arc's end and still draw it. An arc that ends at the provider's
 * horizon is asked for up to that horizon and no further, and the horizon moves
 * on with every reading, so an answer that had to reach it would be asked for
 * again each time.
 */
const SHORT_OF_END = 0.2;

type Vec = readonly [number, number, number];

const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const apart = (a: Vec, b: Vec) =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * What a state keeps all the way round its orbit: its angular momentum, which
 * fixes the orbit's plane and with the other its size, and the vector from the
 * body towards the low point as long as the eccentricity, which fixes its
 * shape and which way it lies. Both stay well defined on a circle, where the
 * low point's own angle does not.
 */
function kept(ask: CoastAsk): { momentum: Vec; lowPoint: Vec } {
  const momentum = cross(ask.pos, ask.vel);
  const far = Math.hypot(...ask.pos);
  const swept = cross(ask.vel, momentum);
  return {
    momentum,
    lowPoint: [
      swept[0] / ask.mu - ask.pos[0] / far,
      swept[1] / ask.mu - ask.pos[1] / far,
      swept[2] / ask.mu - ask.pos[2] / far,
    ],
  };
}

/** Where the answered path has the craft at `ut`, read between the two answered points either side, or null outside them. */
function placeOn(points: readonly TrajectoryPoint[], ut: number): Vec | null {
  if (
    points.length < 2 ||
    ut < points[0].ut ||
    ut > points[points.length - 1].ut
  )
    return null;
  let i = 0;
  while (i + 2 < points.length && points[i + 1].ut <= ut) i++;
  const a = points[i];
  const b = points[i + 1];
  const along = b.ut > a.ut ? (ut - a.ut) / (b.ut - a.ut) : 0;
  /* The distance and the direction are each drawn between the two points, so the chord of the orbit is not cut. */
  const chord: Vec = [
    a.x + along * (b.x - a.x),
    a.y + along * (b.y - a.y),
    a.z + along * (b.z - a.z),
  ];
  const far =
    Math.hypot(a.x, a.y, a.z) +
    along * (Math.hypot(b.x, b.y, b.z) - Math.hypot(a.x, a.y, a.z));
  const scale = far / Math.hypot(...chord);
  return [chord[0] * scale, chord[1] * scale, chord[2] * scale];
}

/**
 * Whether the craft `wanted` is asked for is on the curve already answered for
 * `heldAsk`, to within {@link SAME_CURVE}: the two states keep the same
 * angular momentum and the same low point, and the path answered has the craft
 * where `wanted` puts it at that instant. Nothing is moved through time: the
 * shape is compared by what each state keeps, and the place against the
 * provider's own path.
 */
function sameCurve(
  held: Extract<AnsweredArc, { kind: "path" }>,
  heldAsk: CoastAsk,
  wanted: CoastAsk,
): boolean {
  if (heldAsk.mu !== wanted.mu || heldAsk.bodyIndex !== wanted.bodyIndex)
    return false;
  const was = kept(heldAsk);
  const now = kept(wanted);
  if (
    apart(was.momentum, now.momentum) >
    SAME_CURVE * Math.hypot(...now.momentum)
  )
    return false;
  if (apart(was.lowPoint, now.lowPoint) > SAME_CURVE) return false;
  const there = placeOn(held.points, wanted.ut);
  return (
    there !== null &&
    apart(there, wanted.pos) <= SAME_CURVE * Math.hypot(...wanted.pos)
  );
}

/** Whether this curve has nothing to ask, was refused by the provider, or is asked for. */
type AskStanding = "nothing" | "refused" | "asked";

/**
 * How the curve wanted stands against what was answered. A refusal is only for
 * the curve it was given for, so this is the one thing the answer takes from
 * where the orbit puts the craft.
 */
function standingOf(
  wanted: ArcAsk | null,
  answered: AnsweredArc | null,
): AskStanding {
  if (wanted === null) return "nothing";
  return answered?.kind === "declined" && answered.key === wanted.key
    ? "refused"
    : "asked";
}

/**
 * Everything the answer reads from the orbit, as one string, so an orbit rebuilt
 * with the same content keys the same. Where the craft stands on the curve is
 * not among it: the provider's points say that.
 */
function orbitKey(
  orbit: OrbitTrajectoryInput["orbit"],
  options: Pick<OrbitTrajectoryInput, "samples" | "readFrame"> | undefined,
  bucket: number,
): string {
  const e = buildElements(orbit);
  const h = orbit.horizon;
  const until = mag(h?.untilUt);
  const frame = options?.readFrame?.choice;
  return [
    bucket,
    e.sma,
    e.ecc,
    e.inc,
    e.lan,
    e.argPe,
    e.mu,
    h?.kind,
    until,
    h?.trajectoryKind,
    orbit.referenceBodyIndex,
    options?.samples,
    frame?.kind,
    frame?.bodyIndex,
  ].join("|");
}

/**
 * How the vessel's path may be drawn at the instant on screen, for a
 * `vessel.orbit` value you have already read. Useful for drawing the orbit the
 * operator sees, as a conic, a sampled arc or a refusal with its reason. Used by
 * the system diagram, the map's telemetry and the orbit plane trajectory hook.
 *
 * Pass the whole payload, horizon included: the horizon says how far ahead the
 * elements hold, and the answer will not reach past it. You decide which reading
 * counts as the vessel's orbit (observed only, or a modelled one too), and the hook
 * does not subscribe to anything itself.
 *
 * The view instant is read when your widget renders, not on every frame, so the
 * answer moves with your own telemetry. The answer is held for each whole second
 * of that instant: while the orbit's elements, horizon, sample count and read frame
 * are unchanged (a coast re-anchored to a later epoch is the same elements), every render in the same second gets the very same object back, so
 * a caller can memoise whatever it derives from it by identity. An orbit whose
 * payload is rebuilt on every render holds just as well, because the key is the
 * orbit's content and never its reference.
 *
 * `null` means the question could not be put: no elements yet, or no clock. It is
 * not a refusal, which arrives as a `withheld` answer carrying its reason, so do
 * not render the two alike.
 *
 * `readFrame` asks for the curve in a frame of your choosing, which changes
 * nothing in the game. Omit it for the frame it was computed in. Either way an arc
 * carries its `frame`, which is what to name beside it.
 *
 * @category Frames of reference
 */
export function useOrbitTrajectory(
  orbit: OrbitTrajectoryInput["orbit"] | undefined,
  options?: Pick<OrbitTrajectoryInput, "samples" | "readFrame">,
): OrbitTrajectory | null {
  /*
   * Read non-reactively: every input moves on the store frame anyway (the
   * elements, the horizon, a scrub), so an onFrame subscription would add a
   * 60 Hz re-render of a sampled path, and state updates outside act, for
   * nothing.
   */
  const clock = useViewClockOptional();
  const viewUt = clock?.viewUt();
  const source = usePathSource();
  const ephemerisRevision = useBodyEphemerisRevision();
  const [answers_, setAnswers] = useState<HeldAnswers>({
    current: null,
    prior: null,
  });
  const { current: answered, prior } = answers_;
  const asking = useRef<{ key: string; sentAt: number } | null>(null);
  /** The ask each answer held was made with, by its key. */
  const askedWith = useRef(new Map<string, CoastAsk>());
  const [retry, setRetry] = useState(0);
  const held = useRef<{
    key: string;
    facts: unknown;
    held: HeldAnswers;
    standing: AskStanding;
    hasSource: boolean;
    ephemerisRevision: number;
    answer: OrbitTrajectory;
  } | null>(null);

  const ready =
    orbit !== undefined && viewUt !== undefined && Number.isFinite(viewUt);
  const wanted = ready ? wantedFor(orbit, options, viewUt) : null;
  let answer: OrbitTrajectory | null = null;
  if (ready) {
    const key = orbitKey(orbit, options, Math.floor(viewUt / BUCKET_SEC));
    const facts = options?.readFrame?.facts;
    const standing = standingOf(wanted, answered);
    const cached = held.current;
    if (
      cached?.key === key &&
      cached.facts === facts &&
      cached.held === answers_ &&
      cached.standing === standing &&
      cached.hasSource === (source !== undefined) &&
      cached.ephemerisRevision === ephemerisRevision
    ) {
      answer = cached.answer;
    } else {
      answer = trajectoryWith(
        {
          orbit,
          viewUt,
          samples: options?.samples,
          readFrame: options?.readFrame,
        },
        (elements, horizon, at) => {
          const span = arcSpan(elements, horizon, at);
          if (wanted === null || span === null) return NO_ARC;
          if (source === undefined) return noPathSource();
          if (answered === null) return waitingForPath();
          if (answered.kind === "declined") {
            if (standing !== "refused") return waitingForPath();
            const stillDrawn =
              prior !== null && answered.declined.resolvesByWaiting
                ? arcHeldTo(prior, at, span)
                : null;
            return stillDrawn ?? answered.declined;
          }
          return (
            arcFromAnswer(answered, at, span) ??
            arcHeldTo(answered, at, span) ??
            (prior === null ? null : arcHeldTo(prior, at, span)) ??
            waitingForPath()
          );
        },
        providerSystemAt,
      );
      held.current = {
        key,
        facts,
        held: answers_,
        standing,
        hasSource: source !== undefined,
        ephemerisRevision,
        answer,
      };
    }
  }

  const needsAsking =
    wanted !== null &&
    source !== undefined &&
    !answers(
      answered,
      wanted,
      orbit,
      viewUt,
      answered === null ? undefined : askedWith.current.get(answered.key),
    );
  const wantedKey = needsAsking ? wanted.key : null;
  const askRef = useRef(wanted);
  askRef.current = wanted;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `retry` asks again for a provider still working, and `askRef` carries the ask itself
  useEffect(() => {
    if (wantedKey === null || source === undefined) return;
    const ask = askRef.current;
    if (ask === null) return;
    const now = performance.now();
    const since = asking.current;
    if (since !== null && now - since.sentAt < LEAST_MS_BETWEEN_ASKS) {
      const timer = setTimeout(
        () => setRetry((n) => n + 1),
        LEAST_MS_BETWEEN_ASKS - (now - since.sentAt),
      );
      return () => clearTimeout(timer);
    }
    asking.current = { key: ask.key, sentAt: now };
    ORBIT_ARC_ASKS.record(1, performance.now());
    let live = true;
    source.paths([ask.ask]).then(
      (paths) => {
        if (!live) return;
        const next = answeredArc(ask.key, paths?.[0]);
        askedWith.current = new Map([
          ...[...askedWith.current].slice(-1),
          [ask.key, ask.ask],
        ]);
        setAnswers((was) => ({
          current: next,
          prior: priorFor(was, next),
        }));
        if (next.kind === "declined" && next.declined.resolvesByWaiting) {
          setTimeout(() => setRetry((n) => n + 1), STILL_WORKING_MS);
        }
      },
      () => {
        if (live)
          setAnswers({
            current: {
              kind: "declined",
              key: ask.key,
              declined: noPathSource(),
            },
            prior: null,
          });
      },
    );
    return () => {
      live = false;
    };
  }, [wantedKey, source, retry]);

  return answer;
}

/** The ask an orbit's curve needs at `viewUt`, or null when its curve needs none. */
function wantedFor(
  orbit: OrbitTrajectoryInput["orbit"],
  options: Pick<OrbitTrajectoryInput, "samples" | "readFrame"> | undefined,
  viewUt: number,
): ArcAsk | null {
  let wanted: ArcAsk | null = null;
  trajectoryWith(
    { orbit, viewUt, samples: options?.samples, readFrame: options?.readFrame },
    (elements, horizon, at, samples, centre) => {
      wanted = arcAsk(elements, horizon, at, samples, centre);
      return NO_ARC;
    },
    providerSystemAt,
  );
  return wanted;
}

/**
 * Whether what was answered still draws the curve asked for: the same orbit,
 * from before `viewUt` to past the arc's end. An answer asked with other
 * elements is the same orbit while the craft asked for now is on its curve
 * ({@link sameCurve}), and then it has to reach to within {@link SHORT_OF_END} of
 * the arc's end itself, since the arc of an orbit that ends at a horizon moves
 * on with the view.
 */
function answers(
  answered: AnsweredArc | null,
  wanted: ArcAsk,
  orbit: OrbitTrajectoryInput["orbit"] | undefined,
  viewUt: number | undefined,
  answeredWith: CoastAsk | undefined,
): boolean {
  if (answered === null) return false;
  const asked = answered.key === wanted.key;
  if (answered.kind === "declined")
    return asked && !answered.declined.resolvesByWaiting;
  if (orbit === undefined || viewUt === undefined) return asked;
  if (
    !asked &&
    (answeredWith === undefined ||
      answered.centreBodyIndex !== wanted.ask.bodyIndex ||
      !sameCurve(answered, answeredWith, wanted.ask))
  )
    return false;
  const span = arcSpan(buildElements(orbit), orbit.horizon, viewUt);
  if (span === null) return true;
  if (arcFromAnswer(answered, viewUt, span) === null) return false;
  return (
    asked || answered.toUt >= span.toUt - (span.toUt - viewUt) * SHORT_OF_END
  );
}
