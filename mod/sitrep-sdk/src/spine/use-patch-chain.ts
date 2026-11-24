import { useEffect, useMemo, useRef, useState } from "react";
import { useBodyEphemerisRevision } from "./body-ephemeris";
import type { CelestialFacts } from "./celestial-facts";
import {
  bodyOffsetAt,
  type PatchChain,
  type PatchChainPatch,
  patchChainWith,
} from "./patch-chain";
import { usePathSource } from "./path-source";
import {
  type AnsweredPatches,
  answeredPatches,
  lookupAnswered,
  PATCH_CHAIN_ASKS,
  patchChainAsks,
} from "./provider-patches";

const DEFAULT_SAMPLES = 64;
const MAX_SAMPLES = 128;

/** The least real time between two asks for one chain, however often it changes under thrust. */
const LEAST_MS_BETWEEN_ASKS = 1000;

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
  const [answered, setAnswered] = useState<{
    key: string;
    patches: AnsweredPatches;
  } | null>(null);
  const lastAsk = useRef<{ key: string; at: number } | null>(null);
  const [retry, setRetry] = useState(0);
  const askKey = asked === null || asked.asks.length === 0 ? null : asked.key;
  const askRef = useRef(asked);
  askRef.current = asked;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `retry` asks again once the least gap has passed, and `askRef` carries the asks themselves
  useEffect(() => {
    const chain = askRef.current;
    if (askKey === null || chain === null || source === undefined) return;
    if (answered?.key === askKey) return;
    const now = performance.now();
    const last = lastAsk.current;
    if (last !== null && now - last.at < LEAST_MS_BETWEEN_ASKS) {
      const timer = setTimeout(
        () => setRetry((n) => n + 1),
        LEAST_MS_BETWEEN_ASKS - (now - last.at),
      );
      return () => clearTimeout(timer);
    }
    lastAsk.current = { key: askKey, at: now };
    PATCH_CHAIN_ASKS.record(1, performance.now());
    let live = true;
    source.paths(chain.asks).then(
      (answers) => {
        if (live) {
          setAnswered({
            key: chain.key,
            patches: answeredPatches(chain, answers),
          });
        }
      },
      () => {
        if (live) setAnswered({ key: chain.key, patches: new Map() });
      },
    );
    return () => {
      live = false;
    };
  }, [askKey, source, retry]);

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
    const held =
      answered !== null && answered.key === askKey
        ? answered.patches
        : new Map();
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
    askKey,
  ]);
}
