import { PerfBudget, type StateLike } from "@ksp-gonogo/core";
import { useBodyStates } from "@ksp-gonogo/sitrep-client";
import {
  type BodyState,
  orbitsBySentence,
  PropagationCertification,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { useEffect, useState } from "react";
import type { PorkchopAxes } from "./transferData";

/** A body's identity and parent: all this hook needs to ask the game. */
export interface BodyRef {
  index: number;
  name: string | null;
  referenceBody: string | null;
}

export interface BodyStatePropagators {
  propagateOrigin: (ut: number) => StateLike;
  propagateDest: (ut: number) => StateLike;
}

/** The index of the body both endpoints orbit, or null when they do not share one. */
function sharedParentIndex(
  origin: BodyRef,
  dest: BodyRef,
  bodies: BodyRef[],
): number | null {
  if (!origin.referenceBody || origin.referenceBody !== dest.referenceBody) {
    return null;
  }
  const parent = bodies.find((b) => b.name === origin.referenceBody);
  return parent ? parent.index : null;
}

/**
 * The reply's states against the instants they were asked for, or null when
 * they do not line up one to one. Positional, since a round-tripped float UT
 * would miss every lookup keyed on the value sent.
 */
function statesByUt(
  uts: number[],
  states: BodyState[] | undefined,
): Map<number, StateLike> | null {
  if (!states || states.length !== uts.length) {
    return null;
  }
  const byUt = new Map<number, StateLike>();
  for (let i = 0; i < uts.length; i++) {
    const s = states[i];
    byUt.set(uts[i], {
      position: [s.x.magnitude, s.y.magnitude, s.z.magnitude],
      velocity: [s.vx.magnitude, s.vy.magnitude, s.vz.magnitude],
    });
  }
  return byUt;
}

/** Unreachable fallback for a total lookup: at the origin, so a cell built from it scores no transfer. */
const ORIGIN_UNKNOWN: StateLike = {
  position: [0, 0, 0],
  velocity: [0, 0, 0],
};

const BODY_STATE_ASK_BUDGET = new PerfBudget({
  name: "TransferWindow body-state asks/sec",
  threshold: 10,
  windowMs: 1000,
  unit: "asks",
});

/** How soon to ask again when the provider says it is still working. */
const RETRY_MS = 1000;

/**
 * What the game's propagation provider has said about the two bodies' places on
 * the porkchop's axes. `idle` is nothing asked, `pending` an ask outstanding or
 * the provider still working, `refused` its words (or the reason the request
 * never reached it), `ready` the whole of both axes.
 */
export type BodyStateAnswer =
  | { status: "idle" }
  | { status: "pending" }
  | { status: "refused"; why: string }
  | ({ status: "ready" } & BodyStatePropagators);

const IDLE: BodyStateAnswer = { status: "idle" };
const PENDING: BodyStateAnswer = { status: "pending" };

const noReasonGiven = () => `${orbitsBySentence()} did not say why.`;
const noAnswer = () => `${orbitsBySentence()} gave no answer.`;
const shortReply = () =>
  `${orbitsBySentence()}'s answer did not cover every instant asked.`;

/**
 * Where the two bodies are on a porkchop's own time axes, asked of the game's
 * elected propagation provider and nothing else. Requests are `Unbounded`: a
 * transfer search asks about instants nobody has reached. One batched dispatch
 * per body.
 *
 * Ready only when it holds the whole of both axes, since a half-answered grid
 * would put a seam through the Δv surface. `axes` must be memoised by the
 * caller: a new identity dispatches again.
 */
export function useBodyStatePropagators(
  origin: BodyRef | null,
  dest: BodyRef | null,
  bodies: BodyRef[],
  axes: PorkchopAxes | null,
): BodyStateAnswer {
  const { solve } = useBodyStates();
  const [held, setHeld] = useState<{
    axes: PorkchopAxes;
    originIndex: number;
    destIndex: number;
    answer: BodyStateAnswer;
  } | null>(null);
  const [retry, setRetry] = useState(0);

  const originIndex = origin?.index ?? null;
  const destIndex = dest?.index ?? null;
  const centreIndex =
    origin && dest ? sharedParentIndex(origin, dest, bodies) : null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `retry` re-runs the ask when the provider said it was still working.
  useEffect(() => {
    if (
      originIndex == null ||
      destIndex == null ||
      !axes ||
      centreIndex == null
    ) {
      setHeld(null);
      return;
    }

    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const departureUts = axes.departureUts;
    const arrivalUts = axes.arrivalUts;

    // The one place the plain-number axes meet the command's `Value<"ut">` instants.
    const asUts = (uts: number[]) => uts.map((ut) => value("ut", ut));

    const hold = (answer: BodyStateAnswer) =>
      setHeld({ axes, originIndex, destIndex, answer });

    const ask = async () => {
      BODY_STATE_ASK_BUDGET.record();
      try {
        const [originReply, destReply] = await Promise.all([
          solve({
            bodyIndex: originIndex,
            centreBodyIndex: centreIndex,
            uts: asUts(departureUts),
            certification: PropagationCertification.Unbounded,
            alsoAccurate: false,
          }),
          solve({
            bodyIndex: destIndex,
            centreBodyIndex: centreIndex,
            uts: asUts(arrivalUts),
            certification: PropagationCertification.Unbounded,
            alsoAccurate: false,
          }),
        ]);
        if (!live) {
          return;
        }
        if (!originReply || !destReply) {
          hold({ status: "refused", why: noAnswer() });
          return;
        }
        if (originReply.stillWorking || destReply.stillWorking) {
          timer = setTimeout(() => setRetry((n) => n + 1), RETRY_MS);
          return;
        }
        const refused = [originReply, destReply].find((r) => !r.solved);
        if (refused) {
          hold({
            status: "refused",
            why: refused.refusal ?? noReasonGiven(),
          });
          return;
        }
        const originStates = statesByUt(departureUts, originReply.states);
        const destStates = statesByUt(arrivalUts, destReply.states);
        if (!originStates || !destStates) {
          hold({ status: "refused", why: shortReply() });
          return;
        }
        hold({
          status: "ready",
          propagateOrigin: (ut) => originStates.get(ut) ?? ORIGIN_UNKNOWN,
          propagateDest: (ut) => destStates.get(ut) ?? ORIGIN_UNKNOWN,
        });
      } catch (error) {
        if (live) {
          hold({
            status: "refused",
            why:
              error instanceof Error
                ? `The request did not reach the game: ${error.message}`
                : "The request did not reach the game.",
          });
        }
      }
    };
    void ask();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [originIndex, destIndex, centreIndex, axes, solve, retry]);

  // An answer belongs to the bodies and axes it was asked for; against any others the question is still open.
  if (
    !axes ||
    originIndex == null ||
    destIndex == null ||
    centreIndex == null
  ) {
    return IDLE;
  }
  return held &&
    held.axes === axes &&
    held.originIndex === originIndex &&
    held.destIndex === destIndex
    ? held.answer
    : PENDING;
}
