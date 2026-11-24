import { useEffect, useRef, useState } from "react";
import { useBodyEphemerisRevision } from "./body-ephemeris";
import { useViewClockOptional } from "./context";
import { buildElements, mag } from "./kepler-reckoning";
import {
  arcSpan,
  type OrbitTrajectory,
  type OrbitTrajectoryInput,
  trajectoryWith,
} from "./orbit-trajectory";
import { usePathSource } from "./path-source";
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
import { NO_PATH_SOURCE, WAITING_FOR_PATH } from "./provider-declines";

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
 * The mean anomaly the elements put the craft at when the bucket opens, to nine
 * figures. A coast re-anchored to a later epoch carries a different pair of
 * `meanAnomalyAtEpoch` and `epoch` for the same curve; this is the one number both
 * agree on.
 */
function phaseAtBucketStart(
  e: ReturnType<typeof buildElements>,
  bucketUt: number,
): string {
  const sma = e.ecc > 1 ? Math.abs(e.sma) : e.sma;
  const meanMotion = Math.sqrt(e.mu / (sma * sma * sma));
  const advanced = e.meanAnomalyAtEpoch + meanMotion * (bucketUt - e.epoch);
  const phase =
    e.ecc > 1
      ? advanced
      : ((advanced % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  return phase.toPrecision(9);
}

/** Everything `orbitTrajectory` reads from the orbit, as one string, so an orbit rebuilt with the same content keys the same. */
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
    phaseAtBucketStart(e, bucket * BUCKET_SEC),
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
  const [retry, setRetry] = useState(0);
  const held = useRef<{
    key: string;
    facts: unknown;
    held: HeldAnswers;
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
    const cached = held.current;
    if (
      cached?.key === key &&
      cached.facts === facts &&
      cached.held === answers_ &&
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
          if (source === undefined) return NO_PATH_SOURCE;
          if (answered === null) return WAITING_FOR_PATH;
          if (answered.kind === "declined") {
            if (answered.key !== wanted.key) return WAITING_FOR_PATH;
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
            WAITING_FOR_PATH
          );
        },
        providerSystemAt,
      );
      held.current = {
        key,
        facts,
        held: answers_,
        hasSource: source !== undefined,
        ephemerisRevision,
        answer,
      };
    }
  }

  const needsAsking =
    wanted !== null &&
    source !== undefined &&
    !answers(answered, wanted, orbit, viewUt);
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
              declined: NO_PATH_SOURCE,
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

/** Whether what was answered still draws the curve asked for: the same orbit, from before `viewUt` to past the arc's end. */
function answers(
  answered: AnsweredArc | null,
  wanted: ArcAsk,
  orbit: OrbitTrajectoryInput["orbit"] | undefined,
  viewUt: number | undefined,
): boolean {
  if (answered === null || answered.key !== wanted.key) return false;
  if (answered.kind === "declined") return !answered.declined.resolvesByWaiting;
  if (orbit === undefined || viewUt === undefined) return true;
  const span = arcSpan(buildElements(orbit), orbit.horizon, viewUt);
  return span === null || arcFromAnswer(answered, viewUt, span) !== null;
}
