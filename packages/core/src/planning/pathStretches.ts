import type {
  CoastAnswer,
  CoastAsk,
  SuppliedCoast,
} from "@ksp-gonogo/prediction";
import { usePathSource } from "@ksp-gonogo/sitrep-sdk/spine";
import { useEffect, useRef, useState } from "react";
import { PerfBudget } from "../perf/PerfBudget";

/** The fewest milliseconds between two asks, however often a run being worked out grows. */
const LEAST_ASK_GAP_MS = 1_000;
/** The most stretches one ask names, so a long run's reply stays a size the game sends in one go. */
const MOST_ASKS_AT_ONCE = 128;

const STRETCH_BUDGET = new PerfBudget({
  name: "Planned run provider path asks/sec",
  threshold: 4,
  windowMs: 1000,
  unit: "asks",
});

/** A stretch of a run between two of its moments, with the ask that gives the path over it. */
export interface PathStretch {
  key: string;
  ask: CoastAsk;
}

/** The provider's answered stretches by {@link PathStretch} key, with `null` for one it would not answer. */
export type AnsweredStretches = ReadonlyMap<string, SuppliedCoast | null>;

const NONE_ANSWERED: AnsweredStretches = new Map();

/** An answered stretch as a run reads it, on the game's axes and clock, or null where the provider gave no path. */
export function answeredStretch(
  answer: CoastAnswer | undefined,
): SuppliedCoast | null {
  if (answer === undefined || answer.kind === "refused") return null;
  return {
    t: answer.states[0]?.ut ?? 0,
    body: "",
    states: answer.states.map((s) => ({ t: s.ut, pos: s.pos, vel: s.vel })),
  };
}

/**
 * The provider's path over each of `stretches`, asked for once and kept while
 * the stretch is still among them. A stretch with no answer yet is absent, and
 * one the provider is still working on is asked for again.
 */
export function usePathStretches(
  stretches: readonly PathStretch[],
): AnsweredStretches {
  const source = usePathSource();
  const [held, setHeld] = useState<{
    source: typeof source;
    answered: AnsweredStretches;
  }>({ source, answered: NONE_ANSWERED });
  const answered = held.source === source ? held.answered : NONE_ANSWERED;
  /* The stretches out with a provider, so a run that grows meanwhile does not ask for them twice. */
  const out = useRef<{ source: typeof source; keys: Set<string> }>({
    source,
    keys: new Set(),
  });
  const latest = useRef(stretches);
  latest.current = stretches;
  /* Runs until the next ask may go, noting whether one is held up by it. */
  const gap = useRef<{
    timer?: ReturnType<typeof setTimeout>;
    waiting: boolean;
  }>({ waiting: false });
  const [round, setRound] = useState(0);
  useEffect(() => {
    const held = gap.current;
    return () => {
      clearTimeout(held.timer);
      held.timer = undefined;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a change of `round` asks for what the gap held up or got no answer
  useEffect(() => {
    if (source === undefined) return;
    if (out.current.source !== source)
      out.current = { source, keys: new Set() };
    const asking = out.current.keys;
    const asks = stretches.filter(
      (s) => !answered.has(s.key) && !asking.has(s.key),
    );
    if (asks.length === 0) return;
    if (gap.current.timer !== undefined) {
      gap.current.waiting = true;
      return;
    }
    const send = async (group: readonly PathStretch[]) => {
      const answers = await source
        .paths(group.map((s) => s.ask))
        .catch(() => undefined);
      const found = new Map<string, SuppliedCoast | null>();
      group.forEach(({ key }, i) => {
        asking.delete(key);
        const answer = answers?.[i];
        if (answer === undefined) return;
        if (answer.kind === "refused" && answer.stillWorking) return;
        found.set(key, answeredStretch(answer));
      });
      if (found.size < group.length) setRound((n) => n + 1);
      if (found.size === 0) return;
      const wanted = new Set(latest.current.map((s) => s.key));
      setHeld((h) => ({
        source,
        answered: new Map(
          [
            ...(h.source === source ? h.answered : NONE_ANSWERED),
            ...found,
          ].filter(([key]) => wanted.has(key)),
        ),
      }));
    };
    gap.current.timer = setTimeout(() => {
      const { waiting } = gap.current;
      gap.current = { waiting: false };
      if (waiting) setRound((n) => n + 1);
    }, LEAST_ASK_GAP_MS);
    STRETCH_BUDGET.record();
    for (const { key } of asks) asking.add(key);
    for (let i = 0; i < asks.length; i += MOST_ASKS_AT_ONCE)
      void send(asks.slice(i, i + MOST_ASKS_AT_ONCE));
  }, [stretches, source, answered, round]);
  return answered;
}
