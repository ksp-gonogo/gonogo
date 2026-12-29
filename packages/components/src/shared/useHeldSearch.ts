import type { PathSource } from "@ksp-gonogo/prediction";
import { useCallback, useEffect, useRef, useState } from "react";

/** An answer being held, with what it was asked about. */
export interface HeldSearch<Input, Result> {
  /** The input the shown answer was asked from. */
  input: Input;
  result: Result;
  /** The input the last search was asked from, and the one current when it ended. */
  ran: { from: Input; to: Input };
  /** Real time the last search ended, and how long it ran, in milliseconds. */
  settledAt: number;
  tookMs: number;
}

export interface SearchRules<Input, Result> {
  /** Whether an answer asked from `held` may still be shown for `now`; false drops it. */
  same: (held: Input, now: Input) => boolean;
  /** How long after the last search ended to ask again, in milliseconds, or null where the held answer needs no other. */
  askAgainIn: (held: HeldSearch<Input, Result>, now: Input) => number | null;
  /** Whether an answer asked from `input` is one to show the operator as a plan or a path at `now`. */
  usable: (input: Input, result: Result, now: Input) => boolean;
  /** The search. It never rejects: a failure is a result. */
  run: (
    input: Input,
    source: PathSource,
    last: HeldSearch<Input, Result> | null,
  ) => Promise<Result>;
  /** How long the input's subject holds still before the first ask, in milliseconds. */
  holdStillMs: number;
}

/**
 * A search against the propagation provider whose answer is held while it is
 * about the same thing as the current input. One search runs at a time and runs
 * to its end. A held answer that is still usable is replaced only by another
 * usable one, so a later search that fails leaves it shown. `null` while no
 * answer is held for the current input.
 */
export function useHeldSearch<Input, Result>(
  input: Input | null,
  source: PathSource | undefined,
  rules: SearchRules<Input, Result>,
): HeldSearch<Input, Result> | null {
  type Subject = { input: Input };
  type Stored = HeldSearch<Input, Result> & {
    subject: Subject;
    source: PathSource;
  };
  const [stored, setStored] = useState<Stored | null>(null);

  const latest = useRef(input);
  latest.current = input;
  const rulesNow = useRef(rules);
  rulesNow.current = rules;
  const storedNow = useRef(stored);
  storedNow.current = stored;

  /* What the present search is known by, replaced only when the input stops being about the same thing. */
  const subjectRef = useRef<Subject | null>(null);
  const known = subjectRef.current;
  const sameAsKnown =
    input !== null &&
    known !== null &&
    rules.same(stored?.subject === known ? stored.input : known.input, input);
  if (input === null) subjectRef.current = null;
  if (input !== null && !sameAsKnown) subjectRef.current = { input };
  const subject = subjectRef.current;

  const flight = useRef<{ subject: Subject; source: PathSource } | null>(null);
  useEffect(
    () => () => {
      flight.current = null;
    },
    [],
  );

  const ask = useCallback((about: Subject, from: PathSource) => {
    const now = latest.current;
    const running = flight.current;
    if (now === null || subjectRef.current !== about) return;
    if (running?.subject === about && running.source === from) return;
    const mine = { subject: about, source: from };
    flight.current = mine;
    const held = storedNow.current;
    const last = held?.subject === about && held.source === from ? held : null;
    const startedAt = Date.now();
    void rulesNow.current.run(now, from, last).then((result) => {
      if (flight.current !== mine) return;
      flight.current = null;
      const to = latest.current ?? now;
      const ran = { from: now, to };
      const settledAt = Date.now();
      const tookMs = settledAt - startedAt;
      const { usable } = rulesNow.current;
      const keep =
        last !== null &&
        usable(last.input, last.result, to) &&
        !usable(now, result, to);
      setStored(
        keep
          ? { ...last, ran, settledAt, tookMs }
          : {
              subject: about,
              source: from,
              input: now,
              result,
              ran,
              settledAt,
              tookMs,
            },
      );
    });
  }, []);

  const held =
    stored && stored.subject === subject && stored.source === source
      ? stored
      : null;

  const unanswered = held === null;
  useEffect(() => {
    if (!subject || !source || !unanswered) return;
    const timer = setTimeout(
      () => ask(subject, source),
      rulesNow.current.holdStillMs,
    );
    return () => clearTimeout(timer);
  }, [subject, source, unanswered, ask]);

  const pause = held && input !== null ? rules.askAgainIn(held, input) : null;
  /* Timed from the end of the last search, so an input that flickers between wanting another and not does not put the ask off. */
  useEffect(() => {
    if (!subject || !source || !held || pause === null) return;
    const timer = setTimeout(
      () => ask(subject, source),
      Math.max(0, held.settledAt + pause - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [subject, source, held, pause, ask]);

  return held;
}
