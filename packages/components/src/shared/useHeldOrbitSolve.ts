import { useTimelineKey } from "@ksp-gonogo/data";
import {
  type OrbitSolveAnswer,
  solveOrbitViaProvider,
  useObservedVantage,
  usePathSource,
} from "@ksp-gonogo/sitrep-client";
import type { Value } from "@ksp-gonogo/sitrep-sdk";
import { useEffect, useRef, useState } from "react";

/** Real milliseconds an answer for an earlier instant stays shown while no newer one arrives. */
export const HELD_SOLVE_MS = 10_000;

type Orbit = Parameters<typeof solveOrbitViaProvider>[1];

/**
 * The figures of another craft's orbit at a game time that moves with every
 * sample of it. `useOrbitSolveAt` shows nothing until the provider has answered
 * for the exact instant, which over a round trip takes the figures off the
 * screen on each sample. This keeps the newest answer received for `subject`
 * until a newer one arrives, a late one included.
 *
 * An answer is never shown for another subject, body, command centre, timeline
 * or provider, and a refusal replaces the figures as soon as it arrives. One
 * that no newer answer has replaced is dropped after {@link HELD_SOLVE_MS}. A
 * craft whose reading is held asks for one instant, so its answer stays.
 */
export function useHeldOrbitSolve(
  subject: string | undefined,
  orbit: Orbit | null | undefined,
  at: Value<"ut"> | undefined,
  referenceBodyRadius: number | null | undefined,
): OrbitSolveAnswer | undefined {
  const source = usePathSource();
  const vantage = useObservedVantage();
  const timeline = useTimelineKey();
  const [held, setHeld] = useState<{
    seq: number;
    scope: string;
    key: string;
    source: typeof source;
    answer: OrbitSolveAnswer;
  }>();
  const sent = useRef(0);
  const [lapsed, setLapsed] = useState<unknown>();

  const scope = JSON.stringify([
    subject,
    orbit?.referenceBodyIndex,
    vantage,
    timeline,
  ]);
  const key =
    orbit == null || at === undefined
      ? undefined
      : JSON.stringify([orbit, at, referenceBodyRadius]);

  /* The key stands for the orbit, the instant and the radius. */
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    if (key === undefined || orbit == null || at === undefined) return;
    sent.current += 1;
    const seq = sent.current;
    void solveOrbitViaProvider(source, orbit, at, referenceBodyRadius).then(
      (answer) =>
        setHeld((was) =>
          was && was.seq > seq ? was : { seq, scope, key, source, answer },
        ),
    );
  }, [key, scope, source]);

  const mine =
    held !== undefined && held.scope === scope && held.source === source
      ? held
      : undefined;
  const behind = mine !== undefined && mine.key !== key;
  useEffect(() => {
    if (!behind) return;
    const timer = setTimeout(() => setLapsed(mine), HELD_SOLVE_MS);
    return () => clearTimeout(timer);
  }, [behind, mine]);

  if (key === undefined || mine === undefined) return undefined;
  if (behind && lapsed === mine) return undefined;
  return mine.answer;
}
