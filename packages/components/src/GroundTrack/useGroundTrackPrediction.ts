import type { OrbitTrajectory, TrackSample } from "@ksp-gonogo/sitrep-client";
import { CELESTIAL_FACTS, useProcessor } from "@ksp-gonogo/sitrep-client";
import {
  type ManeuverNode,
  type OrbitPatch,
  type ReckoningDecline,
  type Value,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import {
  bodyAtIndex,
  type CelestialBody,
  type CoastAsk,
  getPathSource,
  listedBodyOf,
  mag,
  type PathSource,
  type PathState,
  subscribePathSource,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { kspCalendar, splitAtPoleCrossings } from "@ksp-gonogo/ui-kit";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  answeredStates,
  GROUND_TRACK_PATH_ASKS,
  groundPointsOf,
  patchKey,
  statesOfArc,
  trackAsk,
  trackNoSource,
  trackUnturned,
  turnsAt,
} from "./groundTrackPaths";
import { useThrottledBucket } from "./predictionThrottle";

interface GroundTrackInputs {
  enabled: boolean;
  trajectory: OrbitTrajectory | null;
  orbitPatches: readonly OrbitPatch[] | undefined;
  maneuverNodes: readonly ManeuverNode[] | undefined;
  targetBodyId: string | undefined;
  universalTime: number | undefined;
}

/**
 * How far ahead to predict: `lead`, then 1.5 periods to show the closed loop, capped at one calendar day (about one rotation, which a plane
 * An open patch has no period and no loop to close, so it is walked to the cap, and the path itself ends where the patch does.
 */
function loopHorizon(
  period: Value<"s"> | null | undefined,
  lead: Value<"s"> = value("s", 0),
): number {
  const day = kspCalendar().day;
  if (period == null) return day;
  return lead.plus(period.scaled(1.5)).min(day).magnitude;
}

/** An answer is asked this much further than drawn, so the view time moving on asks again only now and then. */
const ASK_AHEAD = 1.25;

const LEAST_MS_BETWEEN_ASKS = 1000;

/** A turning cache past this many instants is rebuilt from the ones on screen. */
const MOST_TURNS_HELD = 4000;

/** One track to draw: the current orbit's, or one planned burn's. */
interface Segment {
  /** Which track this is, the same while its orbit is refitted, so the last answer is drawn until the next. */
  slot: string;
  /** Which curve the track is of, which a held answer must be of to cover it. */
  key: string;
  /** The path to ask for, or null when the drawn orbit curve already carries it. */
  ask: CoastAsk | null;
  /** The drawn orbit curve's states, when they are the track. */
  arc?: readonly PathState[];
  /** The game time the drawn track ends at. */
  toUt: number;
}

interface Plan {
  body: CelestialBody;
  radius: number;
  main: Segment | null;
  nodes: (Segment | null)[];
}

type Held = readonly PathState[] | ReckoningDecline;

/** A track as it was last laid over the ground, and what it was laid from. */
interface Laid {
  first: PathState;
  last: PathState;
  count: number;
  turns: ReadonlyMap<number, unknown>;
  radius: number;
  track: TrackSample[][];
}

const NO_TRACK: TrackSample[][] = [];
const NO_BURN_TRACKS: TrackSample[][][] = [];

/* A drawn arc's states, kept per arc so the same arc gives the same states on every render. */
const arcStates = new WeakMap<readonly unknown[], readonly PathState[]>();

function statesOfArcOnce(
  points: Parameters<typeof statesOfArc>[0],
): readonly PathState[] {
  let states = arcStates.get(points);
  if (states === undefined) {
    states = statesOfArc(points);
    arcStates.set(points, states);
  }
  return states;
}

function isDecline(held: Held | undefined): held is ReckoningDecline {
  return held !== undefined && !Array.isArray(held);
}

/** When a patch ends. One that no patched conic solver has given a window, as in a save that has not unlocked patched conics, has an empty one and no end. */
function endOf(patch: OrbitPatch): number {
  const end = mag(patch.endUt);
  return end > mag(patch.startUt) ? end : Number.POSITIVE_INFINITY;
}

/** The tracks the view time asks for, or null when there is no body to draw them over. */
function planOf(
  trajectory: OrbitTrajectory | null,
  orbitPatches: readonly OrbitPatch[] | undefined,
  maneuverNodes: readonly ManeuverNode[] | undefined,
  targetBodyId: string | undefined,
  facts: Parameters<typeof bodyAtIndex>[0],
  viewUt: number,
): Plan | null {
  if (!orbitPatches || !targetBodyId) return null;
  const first = orbitPatches.find((p) => p.referenceBody === targetBodyId);
  if (!first) return null;
  const body = bodyAtIndex(facts, first.referenceBodyIndex);
  if (!body || body.radius === null) return null;
  const analytic = trajectory?.shape === "conic";

  const main = mainSegment(trajectory, first, body, viewUt);

  const nodes = (maneuverNodes ?? []).map((node) => {
    const patch = node.patches?.find((p) => p.referenceBody === targetBodyId);
    if (!patch) return null;
    const horizon = loopHorizon(
      patch.period,
      node.ut.minus(value("ut", viewUt)),
    );
    if (horizon <= 0) return null;
    const toUt = Math.min(viewUt + horizon, endOf(patch));
    return segmentOf(
      `node|${node.id}`,
      `node|${node.id}|${patchKey(patch)}`,
      patch,
      viewUt,
      toUt,
      analytic,
    );
  });
  return { body, radius: body.radius, main, nodes };
}

/**
 * The track ahead: the drawn orbit curve when it is already the provider's path
 * about this body, else the provider's analytic path when the orbit is a conic,
 * else none.
 */
function mainSegment(
  trajectory: OrbitTrajectory | null,
  first: OrbitPatch,
  body: CelestialBody,
  viewUt: number,
): Segment | null {
  if (
    trajectory?.shape === "arc" &&
    trajectory.frame.centreBodyIndex === body.index
  ) {
    return {
      slot: "main",
      key: "arc",
      ask: null,
      arc: statesOfArcOnce(trajectory.points),
      toUt: trajectory.toUt,
    };
  }
  if (trajectory?.shape !== "conic") return null;
  const toUt = Math.min(viewUt + loopHorizon(first.period), endOf(first));
  return segmentOf(
    "main",
    `main|${patchKey(first)}`,
    first,
    viewUt,
    toUt,
    true,
  );
}

function segmentOf(
  slot: string,
  key: string,
  patch: OrbitPatch,
  viewUt: number,
  toUt: number,
  analytic: boolean,
): Segment | null {
  const reach = viewUt + (toUt - viewUt) * ASK_AHEAD;
  const ask = trackAsk(patch, viewUt, Math.min(reach, endOf(patch)), analytic);
  return ask === null ? null : { slot, key, ask, toUt };
}

/** The held states from the last one at or before `viewUt` to the first at or past `toUt`. */
function windowOf(
  states: readonly PathState[],
  viewUt: number,
  toUt: number,
): readonly PathState[] {
  let first = 0;
  while (first + 1 < states.length && states[first + 1].ut <= viewUt) first++;
  let last = first;
  while (last < states.length - 1 && states[last].ut < toUt) last++;
  return states.slice(first, last + 1);
}

/**
 * Whether a held answer still covers the segment from the view time to its end:
 * it was asked from the view time or before and its states reach the end. Its
 * first state may fall after `askedFromUt`, since a provider answers on its own
 * steps.
 */
function covers(
  held: Held | undefined,
  askedFromUt: number | undefined,
  askedKey: string | undefined,
  segment: Segment,
  viewUt: number,
) {
  if (held === undefined || askedKey !== segment.key) return false;
  if (isDecline(held)) return !held.resolvesByWaiting;
  if (held.length < 2 || askedFromUt === undefined) return false;
  return askedFromUt <= viewUt && held[held.length - 1].ut >= segment.toUt;
}

/**
 * The predicted ground track of the current orbit, and one per planned
 * manoeuvre, each split where it flies over a pole, from the propagation
 * provider: the path from its own answer (or the drawn orbit curve when that
 * already is the provider's path), placed over the ground by its own turning
 * of the body. `declined` is the provider's reason when it gave no track.
 */
export function useGroundTrackPrediction({
  enabled,
  trajectory,
  orbitPatches,
  maneuverNodes,
  targetBodyId,
  universalTime,
}: Readonly<GroundTrackInputs>): {
  predictionSegments: TrackSample[][];
  maneuverSegments: TrackSample[][][];
  declined: ReckoningDecline | null;
} {
  // One-second buckets, at most four times a second at any warp: the track is cut to the view time, never asked again for it.
  const utBucket = useThrottledBucket(universalTime, 1, undefined);
  const viewUt = universalTime === undefined ? undefined : utBucket;
  const source = useSyncExternalStore(subscribePathSource, getPathSource);
  const factsReading = useProcessor(CELESTIAL_FACTS);
  const facts =
    factsReading?.state === "observed" || factsReading?.state === "held"
      ? factsReading.value
      : undefined;

  const paths = useRef(new Map<string, Held>());
  const askedFrom = useRef(new Map<string, number>());
  const askedKey = useRef(new Map<string, string>());
  const turns = useRef({
    bodyIndex: -1,
    at: new Map<number, readonly [number, number, number, number] | null>(),
    declined: null as ReckoningDecline | null,
  });
  /* Another source is another run of the game, and a path the last one gave is of a craft it no longer flies. */
  const answeredBy = useRef(source);
  if (answeredBy.current !== source) {
    answeredBy.current = source;
    paths.current = new Map();
    askedFrom.current = new Map();
    askedKey.current = new Map();
    turns.current = { bodyIndex: -1, at: new Map(), declined: null };
  }
  const asking = useRef({ busy: false, resting: false });
  /*
   * The widget renders on every frame of the view clock, and a track is the
   * same from one frame to the next until the view time passes one of its
   * states, a new path is answered or the body's turning arrives. Each track
   * is laid once and handed back as it was, so nothing that draws it draws it
   * again.
   */
  const laid = useRef(new Map<string, Laid>());
  const burnTracks = useRef(NO_BURN_TRACKS);
  const [, setRevision] = useState(0);
  const [retry, setRetry] = useState(0);

  const plan =
    enabled && viewUt !== undefined && Number.isFinite(viewUt)
      ? planOf(
          trajectory,
          orbitPatches,
          maneuverNodes,
          targetBodyId,
          facts,
          viewUt,
        )
      : null;

  if (plan && turns.current.bodyIndex !== plan.body.index) {
    turns.current = {
      bodyIndex: plan.body.index,
      at: new Map(),
      declined: null,
    };
  }

  const segments = plan
    ? [plan.main, ...plan.nodes].filter((s): s is Segment => s !== null)
    : [];
  const slots = new Set(segments.map((s) => s.slot));
  for (const held of [paths.current, askedFrom.current, askedKey.current])
    for (const slot of held.keys()) if (!slots.has(slot)) held.delete(slot);
  const stale = segments.filter(
    (s) =>
      s.ask !== null &&
      !covers(
        paths.current.get(s.slot),
        askedFrom.current.get(s.slot),
        askedKey.current.get(s.slot),
        s,
        viewUt ?? 0,
      ),
  );

  const windows = new Map<string, readonly PathState[]>();
  for (const segment of segments) {
    const held = segment.arc ?? paths.current.get(segment.slot);
    if (held === undefined || isDecline(held)) continue;
    windows.set(segment.slot, windowOf(held, viewUt ?? 0, segment.toUt));
  }
  const turnsDeclined = turns.current.declined;
  const missingTurns =
    turnsDeclined !== null && !turnsDeclined.resolvesByWaiting
      ? 0
      : [...windows.values()].reduce(
          (n, w) => n + w.filter((s) => !turns.current.at.has(s.ut)).length,
          0,
        );

  const needKey =
    plan && source && (stale.length > 0 || missingTurns > 0)
      ? `${stale.map((s) => s.key).join(",")}#${missingTurns}`
      : null;
  const latest = useRef({ plan, viewUt, stale, windows });
  latest.current = { plan, viewUt, stale, windows };

  // biome-ignore lint/correctness/useExhaustiveDependencies: `retry` asks again once the pause between rounds has passed, and `latest` carries the round itself
  useEffect(() => {
    if (needKey === null || source === undefined) return;
    if (asking.current.busy || asking.current.resting) return;
    asking.current = { busy: true, resting: true };
    setTimeout(() => {
      asking.current = { ...asking.current, resting: false };
      setRetry((n) => n + 1);
    }, LEAST_MS_BETWEEN_ASKS);
    GROUND_TRACK_PATH_ASKS.record();
    const round = latest.current;
    void askRound(
      source,
      round,
      paths.current,
      askedFrom.current,
      askedKey.current,
      turns.current,
    )
      .catch(() => unanswered(round.stale, paths.current))
      .finally(() => {
        asking.current = { ...asking.current, busy: false };
        setRevision((n) => n + 1);
      });
  }, [needKey, source, retry]);

  if (!enabled || !plan) {
    return {
      predictionSegments: NO_TRACK,
      maneuverSegments: NO_BURN_TRACKS,
      declined: null,
    };
  }
  if (!source) {
    return {
      predictionSegments: NO_TRACK,
      maneuverSegments: NO_BURN_TRACKS,
      declined: trackNoSource(),
    };
  }
  for (const slot of laid.current.keys())
    if (!slots.has(slot)) laid.current.delete(slot);

  let declined: ReckoningDecline | null = null;
  const drawn = (segment: Segment | null): TrackSample[][] => {
    if (segment === null) return NO_TRACK;
    const held = paths.current.get(segment.slot);
    if (segment.ask !== null && isDecline(held)) {
      declined ??= held;
      return NO_TRACK;
    }
    const window = windows.get(segment.slot);
    if (!window || window.length < 2) return NO_TRACK;
    const at = turns.current.at;
    const before = laid.current.get(segment.slot);
    if (
      before !== undefined &&
      before.first === window[0] &&
      before.last === window[window.length - 1] &&
      before.count === window.length &&
      before.turns === at &&
      before.radius === plan.radius
    ) {
      return before.track;
    }
    if (window.some((s) => !at.has(s.ut))) {
      if (turnsDeclined) declined ??= turnsDeclined;
      return NO_TRACK;
    }
    const samples = groundPointsOf(
      window,
      window.map((s) => ({ ...s, orientation: at.get(s.ut) ?? null })),
      plan.radius,
    );
    if (samples === null) {
      declined ??= trackUnturned();
      return NO_TRACK;
    }
    const track = splitAtPoleCrossings(samples);
    laid.current.set(segment.slot, {
      first: window[0],
      last: window[window.length - 1],
      count: window.length,
      turns: at,
      radius: plan.radius,
      track,
    });
    return track;
  };

  const predictionSegments = drawn(plan.main);
  const burns = plan.nodes.map(drawn);
  if (
    burns.length !== burnTracks.current.length ||
    burns.some((track, i) => track !== burnTracks.current[i])
  ) {
    burnTracks.current = burns.length === 0 ? NO_BURN_TRACKS : burns;
  }
  const maneuverSegments = burnTracks.current;
  return { predictionSegments, maneuverSegments, declined };
}

/** A failed ask says nothing of the path, so a track already held stays drawn and one that is not is asked for again. */
function unanswered(stale: readonly Segment[], paths: Map<string, Held>): void {
  for (const s of stale)
    if (!Array.isArray(paths.get(s.slot)))
      paths.set(s.slot, { ...trackNoSource(), resolvesByWaiting: true });
}

/** One round: the stale paths, then the body's turning at every drawn instant not yet held. */
async function askRound(
  source: PathSource,
  latest: {
    plan: Plan | null;
    viewUt: number | undefined;
    stale: Segment[];
    windows: Map<string, readonly PathState[]>;
  },
  paths: Map<string, Held>,
  askedFrom: Map<string, number>,
  askedKey: Map<string, string>,
  turns: {
    bodyIndex: number;
    at: Map<number, readonly [number, number, number, number] | null>;
    declined: ReckoningDecline | null;
  },
): Promise<void> {
  const { plan, viewUt, stale } = latest;
  if (!plan || viewUt === undefined) return;
  const windows = new Map(latest.windows);
  const asks = stale.flatMap((s) => (s.ask === null ? [] : [s.ask]));
  const answered: (() => void)[] = [];
  if (asks.length > 0) {
    const answers = await source.paths(asks);
    /* No answer at all is a source that could not be asked, such as a send the link lost. */
    if (answers === undefined) unanswered(stale, paths);
    (answers === undefined ? [] : stale).forEach((segment, i) => {
      const held = answeredStates(answers?.[i]);
      /* A track is swapped in with the body's turning at its instants, so what is drawn never has states that are not yet placed. */
      const commit = () => {
        paths.set(segment.slot, held);
        askedKey.set(segment.slot, segment.key);
        if (segment.ask !== null)
          askedFrom.set(segment.slot, segment.ask.fromUt ?? segment.ask.ut);
      };
      if (isDecline(held)) commit();
      else {
        answered.push(commit);
        windows.set(segment.slot, windowOf(held, viewUt, segment.toUt));
      }
    });
  }

  const uts = [
    ...new Set(
      [...windows.values()].flatMap((w) =>
        w.filter((s) => !turns.at.has(s.ut)).map((s) => s.ut),
      ),
    ),
  ].sort((a, b) => a - b);
  if (turns.bodyIndex !== plan.body.index) {
    for (const commit of answered) commit();
    return;
  }
  if (uts.length === 0) {
    for (const commit of answered) commit();
    return;
  }
  const answer = await turnsAt(
    source,
    plan.body,
    listedBodyOf(plan.body, null),
    uts,
  );
  if (!Array.isArray(answer)) {
    turns.declined = answer as ReckoningDecline;
    for (const commit of answered) commit();
    return;
  }
  turns.declined = null;
  if (turns.at.size + uts.length > MOST_TURNS_HELD) {
    const onScreen = new Set(
      [...windows.values()].flatMap((w) => w.map((s) => s.ut)),
    );
    for (const ut of turns.at.keys())
      if (!onScreen.has(ut)) turns.at.delete(ut);
  }
  uts.forEach((ut, i) => {
    turns.at.set(ut, answer[i]?.orientation ?? null);
  });
  for (const commit of answered) commit();
}
