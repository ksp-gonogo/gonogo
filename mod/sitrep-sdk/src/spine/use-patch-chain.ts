import { useEffect, useMemo, useRef, useState } from "react";
import { useBodyEphemerisRevision } from "./body-ephemeris";
import type { CelestialFacts } from "./celestial-facts";
import { useTelemetryStoreOptional } from "./context";
import {
  bodyOffsetAt,
  type PatchChain,
  type PatchChainPatch,
  patchChainWith,
} from "./patch-chain";
import {
  type CoastAnswer,
  type PathSource,
  usePathSource,
} from "./path-source";
import {
  type AnsweredPatches,
  answeredPatches,
  chainFollowsOn,
  lookupAnswered,
  PATCH_CHAIN_ASKS,
  type PatchChainAsks,
  patchChainAsks,
  patchStillAnswered,
} from "./provider-patches";
import { useObservedVantage } from "./use-observed-vantage";

const DEFAULT_SAMPLES = 64;
const MAX_SAMPLES = 128;

/** The least real time between two asks for one chain, however often it changes under thrust. */
const LEAST_MS_BETWEEN_ASKS = 1000;

/** One craft's chain through one run of bodies, on one timeline, from one command centre and one provider. Told from another by identity. */
interface Subject {
  /** The chain's latest asks, which the next have to follow on from. */
  last: PatchChainAsks;
  /** The bodies the chain runs past, in order. */
  bodies: string;
  epoch: number | undefined;
  vantage: string | undefined;
  source: PathSource | undefined;
}

interface Answered {
  subject: Subject;
  asked: PatchChainAsks;
  /** Whether the provider answered at all, a refusal included. */
  complete: boolean;
  /** Whether it was still working on any patch. */
  stillWorking: boolean;
  patches: AnsweredPatches;
}

/** Whether what was answered still stands for the chain wanted. A chain given no answer at all stands only for the very same one. */
function chainAnswered(held: Answered, wanted: PatchChainAsks): boolean {
  if (held.stillWorking) return false;
  if (!held.complete) return held.asked.key === wanted.key;
  return wanted.patchIndex.every((patch, n) => {
    const was = held.asked.asks[held.asked.patchIndex.indexOf(patch)];
    return (
      was !== undefined &&
      patchStillAnswered(was, held.patches.get(patch), wanted.asks[n])
    );
  });
}

/**
 * What {@link usePatchChain} is asked: a chain you have already read, the body
 * to draw it about, the catalogue that places the bodies it passes, and the
 * instant on screen. Useful for drawing a vessel's predicted path through its
 * encounters on a system diagram. Used by the system view.
 *
 * @category Orbits and trajectories
 */
export interface UsePatchChainInput {
  /** The chain, such as `vessel.orbit.patches`. `undefined` or empty before one arrives. */
  patches: readonly PatchChainPatch[] | undefined;
  /** Name of the body the arcs are drawn about, or `null` while there is none. */
  frameBodyName: string | null | undefined;
  /** The system's celestial facts, or `undefined` before they arrive. */
  facts: CelestialFacts | undefined;
  /** When the catalogue stopped arriving, in UT seconds, or `null` while it is current. A body is then placed where its held pose puts it. */
  catalogueAsOfUt?: number | null;
  /** The instant on screen, in UT seconds, or `null` before there is one. */
  ut: number | null | undefined;
  /** Samples along each arc, from 2 to 128. Defaults to 64. */
  samplesPerPatch?: number;
}

/**
 * A craft's patch chain as arcs and sphere-of-influence crossings about a
 * frame body, in metres: the transfer it is on, the pass through a moon's
 * sphere of influence, the orbit it leaves on. Useful for showing the operator
 * where the craft goes next and where each encounter and escape falls. Used by
 * the system diagram for the active craft's predicted route.
 *
 * You pass the chain: the hook subscribes to nothing, so which reading counts
 * as the craft's chain is yours to decide. The game's patches are conics, so
 * pass them only while the craft's path is a conic (see `useOrbitTrajectory`).
 *
 * The same object comes back while the chain, the frame body, the catalogue
 * and `ut` are unchanged, so whatever you derive from it can be memoised by
 * identity. Every new `ut` samples the chain again, so hold `ut` to a step no
 * finer than you redraw at. An instant earlier than the chain's first patch is
 * taken as that patch's start.
 *
 * Each patch's arc is the propagation provider's path across it, asked once
 * for the whole chain each time the chain changes. A patch the provider has
 * not answered, or refused, has no arc.
 *
 * `null` when there is nothing to sample: no chain, no frame body, no
 * catalogue, or no instant.
 *
 * @category Orbits and trajectories
 */
export function usePatchChain({
  patches,
  frameBodyName,
  facts,
  catalogueAsOfUt = null,
  ut,
  samplesPerPatch,
}: UsePatchChainInput): PatchChain | null {
  const ephemerisRevision = useBodyEphemerisRevision();
  const source = usePathSource();
  const steps = Math.max(
    2,
    Math.min(MAX_SAMPLES, Math.floor(samplesPerPatch ?? DEFAULT_SAMPLES)),
  );
  const asked = useMemo(
    () =>
      patches === undefined || facts === undefined || ut == null
        ? null
        : patchChainAsks(patches, facts, ut, steps),
    [patches, facts, ut, steps],
  );
  // gonogo:reads none
  const epoch = useTelemetryStoreOptional()?.clock.getEpoch();
  const vantage = useObservedVantage();
  const bodies = patches?.map((p) => p.referenceBody).join("|") ?? "";
  const known = useRef<Subject | null>(null);
  if (asked !== null && asked.asks.length > 0) {
    const was = known.current;
    if (
      was !== null &&
      was.bodies === bodies &&
      was.epoch === epoch &&
      was.vantage === vantage &&
      was.source === source &&
      chainFollowsOn(was.last, asked)
    ) {
      was.last = asked;
    } else {
      known.current = { last: asked, bodies, epoch, vantage, source };
    }
  }
  const subject = known.current;
  const [stored, setStored] = useState<Answered | null>(null);
  const answered = stored?.subject === subject ? stored : null;
  /** The one ask out, which runs to its end however the chain is restated meanwhile. */
  const out = useRef<{ subject: Subject } | null>(null);
  /** The page's own time before which nothing more is asked. */
  const notBefore = useRef(0);
  const [retry, setRetry] = useState(0);
  const needsAsking = useMemo(
    () =>
      asked !== null &&
      asked.asks.length > 0 &&
      (answered === null || !chainAnswered(answered, asked)),
    [asked, answered],
  );
  const askRef = useRef(asked);
  askRef.current = asked;

  useEffect(
    () => () => {
      out.current = null;
      notBefore.current = 0;
    },
    [],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: `retry` and `stored` ask again once the least gap has passed or an answer has landed, and `askRef` carries the asks themselves
  useEffect(() => {
    const chain = askRef.current;
    if (!needsAsking || chain === null || subject === null) return;
    if (source === undefined || out.current?.subject === subject) return;
    const now = performance.now();
    if (now < notBefore.current) {
      const timer = setTimeout(
        () => setRetry((n) => n + 1),
        notBefore.current - now,
      );
      return () => clearTimeout(timer);
    }
    const mine = { subject };
    out.current = mine;
    notBefore.current = now + LEAST_MS_BETWEEN_ASKS;
    PATCH_CHAIN_ASKS.record(1, now);
    const land = (
      answers: readonly (CoastAnswer | undefined)[] | undefined,
    ) => {
      if (out.current !== mine) return;
      out.current = null;
      const stillWorking = answers?.some(
        (a) => a?.kind === "refused" && a.stillWorking,
      );
      if (stillWorking)
        notBefore.current = performance.now() + LEAST_MS_BETWEEN_ASKS;
      setStored((was) => ({
        subject,
        asked: chain,
        complete: answers !== undefined,
        stillWorking: stillWorking === true,
        patches: answeredPatches(
          chain,
          answers,
          was?.subject === subject ? was.patches : undefined,
        ),
      }));
    };
    source.paths(chain.asks).then(land, () => land(undefined));
  }, [needsAsking, subject, source, stored, retry]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new answer about the bodies is the change `ephemerisRevision` stands for
  return useMemo(() => {
    if (
      patches === undefined ||
      patches.length === 0 ||
      frameBodyName == null ||
      facts === undefined ||
      ut == null
    ) {
      return null;
    }
    const held = answered?.patches ?? new Map();
    return patchChainWith(
      {
        patches,
        frameBodyName,
        ut: Math.max(ut, patches[0].startUt.valueOf()),
        offsetAt: (bodyName, at) =>
          bodyOffsetAt(facts, frameBodyName, bodyName, at, catalogueAsOfUt),
        samplesPerPatch,
      },
      lookupAnswered(patches, held),
    );
  }, [
    patches,
    frameBodyName,
    facts,
    catalogueAsOfUt,
    ut,
    samplesPerPatch,
    ephemerisRevision,
    answered,
  ]);
}
