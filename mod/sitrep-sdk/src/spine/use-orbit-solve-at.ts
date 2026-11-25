import { useEffect, useState } from "react";
import type { Value } from "../value";
import type { WireOrbitElements } from "./kepler-reckoning";
import { type OrbitSolveAnswer, solveOrbitViaProvider } from "./orbital-solve";
import { usePathSource } from "./path-source";

/**
 * The figures of `orbit` at the game time `at`, from the elected propagation
 * provider, or `undefined` while the provider is being asked and for an orbit
 * or instant not given. Useful for showing the operator where another craft is
 * on its orbit at the instant on screen without the app carrying the orbit
 * through time itself. A refusal arrives as `{ notKnown }` with the provider's
 * words. An answer is held only for the orbit, instant and body radius it was
 * asked for, and is never shown for another. Used by the maneuver planner and
 * the Tracking Station.
 *
 * @category Orbit and vector maths
 */
export function useOrbitSolveAt(
  orbit:
    | (WireOrbitElements & { referenceBodyIndex?: number | null })
    | null
    | undefined,
  at: Value<"ut"> | undefined,
  referenceBodyRadius: number | null | undefined,
): OrbitSolveAnswer | undefined {
  const source = usePathSource();
  const [held, setHeld] = useState<
    { key: string; answer: OrbitSolveAnswer } | undefined
  >();
  const key =
    orbit == null || at === undefined
      ? undefined
      : JSON.stringify([
          orbit.sma,
          orbit.ecc,
          orbit.inc,
          orbit.lan,
          orbit.argPe,
          orbit.meanAnomalyAtEpoch,
          orbit.epoch,
          orbit.mu,
          orbit.referenceBodyIndex,
          at,
          referenceBodyRadius,
        ]);
  /* The key stands for the orbit, the instant and the radius; the source is its own dependency. */
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    if (key === undefined || orbit == null || at === undefined) return;
    let current = true;
    void solveOrbitViaProvider(source, orbit, at, referenceBodyRadius).then(
      (answer) => {
        if (current) setHeld({ key, answer });
      },
    );
    return () => {
      current = false;
    };
  }, [key, source]);
  return held !== undefined && held.key === key ? held.answer : undefined;
}
