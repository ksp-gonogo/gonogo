import { useEffect, useRef, useState } from "react";
import { useBodyEphemerisRevision } from "./body-ephemeris";
import { useTelemetryStoreOptional, useViewClockOptional } from "./context";
import { buildElements, mag } from "./kepler-reckoning";
import {
  arcSpan,
  type OrbitTrajectory,
  type OrbitTrajectoryInput,
  trajectoryWith,
} from "./orbit-trajectory";
import { type CoastAsk, type PathSource, usePathSource } from "./path-source";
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
import { apart, followsOn, placeOn, SAME_CURVE, sameShape } from "./same-curve";
import { useObservedVantage } from "./use-observed-vantage";

type HeldPath = Extract<AnsweredArc, { kind: "path" }>;

/** One craft's curve on one timeline, from one command centre and one provider. Told from another by identity. */
interface Subject {
  /** The craft's latest ask, which the next one has to follow on from. */
  last: CoastAsk;
  epoch: number | undefined;
  vantage: string | undefined;
  source: PathSource | undefined;
}

/**
 * The current answer with the ask it was given for, and the path answered
 * before it, which the curve is still drawn from while the current one has no
 * arc yet. `ask` is null where the provider gave no answer at all.
 */
interface HeldAnswers {
  subject: Subject | null;
  ask: CoastAsk | null;
  current: AnsweredArc | null;
  prior: HeldPath | null;
}

const NOTHING_HELD: HeldAnswers = {
  subject: null,
  ask: null,
  current: null,
  prior: null,
};

/**
 * The previous path for `next` to fall back on: the one last answered for the
 * same craft that reaches back to the instant on screen, kept through a
 * provider still working and dropped on a refusal.
 */
function priorFor(
  was: HeldAnswers,
  next: AnsweredArc,
  viewUt: number,
): HeldPath | null {
  if (next.kind === "declined" && !next.declined.resolvesByWaiting) return null;
  return was.current?.kind === "path" && was.current.fromUt <= viewUt
    ? was.current
    : was.prior;
}

/** Whether `now` would be answered as `was` already has been, so asking it gains nothing. */
function sameAsk(was: CoastAsk | null, now: CoastAsk): boolean {
  return (
    was !== null &&
    was.ut === now.ut &&
    was.fromUt === now.fromUt &&
    was.toUt === now.toUt &&
    apart(was.pos, now.pos) === 0 &&
    apart(was.vel, now.vel) === 0
  );
}

/** The least real time between two asks for one curve, however often its orbit moves under thrust. */
const LEAST_MS_BETWEEN_ASKS = 1000;

/** How soon after a provider says it is still working on a curve it is asked again. */
const STILL_WORKING_MS = 1000;

/** Length of the UT bucket an answer is held for, in game seconds. */
const BUCKET_SEC = 1;

/**
 * The share of an arc's length an answer asked with other elements may end
 * short of the arc's end and still draw it. An arc that ends at the provider's
 * horizon is asked for up to that horizon and no further, and the horizon moves
 * on with every reading, so an answer that had to reach it would be asked for
 * again each time.
 */
const SHORT_OF_END = 0.2;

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
  if (!sameShape(heldAsk, wanted, SAME_CURVE)) return false;
  const there = placeOn(
    held.points.map(({ ut, x, y, z }) => ({ ut, pos: [x, y, z] })),
    wanted.ut,
  );
  return (
    there !== null &&
    apart(there, wanted.pos) <= SAME_CURVE * Math.hypot(...wanted.pos)
  );
}

/** Whether a refusal given for `ask` stands for the curve wanted: the same one, whatever angles a circle's readings give it. */
function refusalStands(
  refusal: AnsweredArc,
  ask: CoastAsk | null,
  wanted: ArcAsk,
): boolean {
  return (
    refusal.key === wanted.key ||
    (ask !== null && sameShape(ask, wanted.ask, SAME_CURVE))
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
  { current, ask }: HeldAnswers,
): AskStanding {
  if (wanted === null) return "nothing";
  return current?.kind === "declined" && refusalStands(current, ask, wanted)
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
  // gonogo:reads none
  const epoch = useTelemetryStoreOptional()?.clock.getEpoch();
  const vantage = useObservedVantage();
  const viewUt = clock?.viewUt();
  const source = usePathSource();
  const ephemerisRevision = useBodyEphemerisRevision();
  const [stored, setStored] = useState<HeldAnswers>(NOTHING_HELD);
  /** The one ask out, which runs to its end however the orbit is restated meanwhile. */
  const out = useRef<{ subject: Subject } | null>(null);
  /** The page's own time before which nothing more is asked. */
  const notBefore = useRef(0);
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
  const known = useRef<Subject | null>(null);
  if (wanted !== null) {
    const was = known.current;
    const same =
      was !== null &&
      was.epoch === epoch &&
      was.vantage === vantage &&
      was.source === source &&
      followsOn(was.last, wanted.ask);
    if (same) was.last = wanted.ask;
    else known.current = { last: wanted.ask, epoch, vantage, source };
  }
  const subject = known.current;
  const answers_ = stored.subject === subject ? stored : NOTHING_HELD;
  const { current: answered, prior } = answers_;
  let answer: OrbitTrajectory | null = null;
  if (ready) {
    const key = orbitKey(orbit, options, Math.floor(viewUt / BUCKET_SEC));
    const facts = options?.readFrame?.facts;
    const standing = standingOf(wanted, answers_);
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
            const stillDrawn =
              prior === null ? null : arcHeldTo(prior, at, span);
            if (standing !== "refused") return stillDrawn ?? waitingForPath();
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
    !answers(answers_, wanted, orbit, viewUt);
  const askRef = useRef({ wanted, viewUt });
  askRef.current = { wanted, viewUt };

  useEffect(
    () => () => {
      out.current = null;
      notBefore.current = 0;
    },
    [],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: `retry` and `stored` ask again once the least gap has passed or an answer has landed, and `askRef` carries the ask itself
  useEffect(() => {
    if (!needsAsking || subject === null || source === undefined) return;
    if (out.current?.subject === subject) return;
    const now = performance.now();
    const ask = askRef.current.wanted;
    if (ask === null) return;
    const answeredAlready =
      answers_.current?.kind === "path" && sameAsk(answers_.ask, ask.ask);
    if (answeredAlready || now < notBefore.current) {
      const timer = setTimeout(
        () => setRetry((n) => n + 1),
        answeredAlready ? LEAST_MS_BETWEEN_ASKS : notBefore.current - now,
      );
      return () => clearTimeout(timer);
    }
    const mine = { subject };
    out.current = mine;
    notBefore.current = now + LEAST_MS_BETWEEN_ASKS;
    ORBIT_ARC_ASKS.record(1, now);
    const land = (next: AnsweredArc, answeredFor: CoastAsk | null) => {
      if (out.current !== mine) return;
      out.current = null;
      if (next.kind === "declined" && next.declined.resolvesByWaiting)
        notBefore.current = performance.now() + STILL_WORKING_MS;
      setStored((was) => ({
        subject,
        ask: answeredFor,
        current: next,
        prior:
          was.subject === subject
            ? priorFor(was, next, askRef.current.viewUt ?? 0)
            : null,
      }));
    };
    source.paths([ask.ask]).then(
      (paths) =>
        land(
          answeredArc(ask.key, paths?.[0]),
          paths?.[0] === undefined ? null : ask.ask,
        ),
      () =>
        land(
          { kind: "declined", key: ask.key, declined: noPathSource() },
          null,
        ),
    );
  }, [needsAsking, subject, source, stored, retry]);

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
  { current: answered, ask: answeredWith }: HeldAnswers,
  wanted: ArcAsk,
  orbit: OrbitTrajectoryInput["orbit"] | undefined,
  viewUt: number | undefined,
): boolean {
  if (answered === null) return false;
  const asked = answered.key === wanted.key;
  if (answered.kind === "declined")
    return (
      !answered.declined.resolvesByWaiting &&
      refusalStands(answered, answeredWith, wanted)
    );
  if (orbit === undefined || viewUt === undefined) return asked;
  if (
    !asked &&
    (answeredWith === null ||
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
