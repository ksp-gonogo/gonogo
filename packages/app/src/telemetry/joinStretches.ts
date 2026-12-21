import type { CoastAnswer, CoastAsk } from "@ksp-gonogo/sitrep-sdk";

/** An ask as it is sent: `stretches`, where given, holds the first and last point of each stretch in turn, in place of the ask's own. */
export interface StretchedAsk {
  ask: CoastAsk;
  stretches?: readonly number[];
}

interface Member {
  /** Its place among the asks joined. */
  at: number;
  first: number;
  last: number;
}

/**
 * Joins the asks that read different stretches of points from one path, so the
 * path's start, most of an ask's bytes, is sent once for all of them. Useful
 * for a prediction's searches, which read one long coast in up to ten places at
 * a time. Used by the planning feeder for the paths a flight coasts along.
 *
 * `sent` is what to send, and `answers` turns the replies to it, in order, into
 * the answer to each of `asks`, in order. Asks whose stretches share a point
 * are sent apart, and an ask that names no stretch goes as it is.
 */
export function joinStretches(asks: readonly CoastAsk[]): {
  sent: readonly StretchedAsk[];
  answers: (
    replies: readonly (CoastAnswer | undefined)[],
  ) => (CoastAnswer | undefined)[];
} {
  const groups: Member[][] = [];
  const byPath = new Map<string, Member[]>();
  for (const [at, ask] of asks.entries()) {
    const { firstPoint: first, lastPoint: last, ...path } = ask;
    if (first === undefined || last === undefined || ask.burn) {
      groups.push([{ at, first: 0, last: 0 }]);
      continue;
    }
    const key = JSON.stringify(path);
    const open = byPath.get(key);
    const before = open?.at(-1);
    if (open && before && first > before.last && last >= first) {
      open.push({ at, first, last });
      continue;
    }
    const opened = [{ at, first, last }];
    byPath.set(key, opened);
    groups.push(opened);
  }

  return {
    sent: groups.map((members) => ({
      ask: asks[members[0].at],
      ...(members.length > 1
        ? { stretches: members.flatMap((m) => [m.first, m.last]) }
        : {}),
    })),
    answers: (replies) => {
      const out: (CoastAnswer | undefined)[] = asks.map(() => undefined);
      for (const [n, members] of groups.entries()) {
        const reply = replies[n];
        if (members.length === 1 || !reply || reply.kind === "refused") {
          for (const m of members) out[m.at] = reply;
          continue;
        }
        let from = 0;
        for (const m of members) {
          const to = from + m.last - m.first + 1;
          out[m.at] = { ...reply, states: reply.states.slice(from, to) };
          from = to;
        }
      }
      return out;
    },
  };
}

/**
 * The most points the game answers `sent` with: each stretch it names, or the
 * points from its first to its last, and never more than the ask allows.
 */
export function pointsAsked({ ask, stretches }: StretchedAsk): number {
  if (stretches) {
    let points = 0;
    for (let i = 0; i + 1 < stretches.length; i += 2)
      points += stretches[i + 1] - stretches[i] + 1;
    return points;
  }
  const last = Math.min(ask.lastPoint ?? ask.maxPoints - 1, ask.maxPoints - 1);
  return Math.max(0, last - (ask.firstPoint ?? 0) + 1);
}
