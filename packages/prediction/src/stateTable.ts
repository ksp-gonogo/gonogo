import type { StateLike } from "./bodyTransfer";

/** One state the provider answered, at the instant it was asked for. */
export interface AnsweredState extends StateLike {
  ut: number;
}

/**
 * The states a propagation provider answered, read at any instant between the
 * first and the last. Between two answers the state is the cubic Hermite curve
 * through both positions and velocities; no dynamics are integrated, so a
 * reading is only ever the provider's own answers joined. Answers for instants
 * outside the span, and a table with fewer than two answers or with instants
 * out of order, give `undefined`: not known.
 */
export function readBetween(
  answers: readonly AnsweredState[],
): (ut: number) => StateLike | undefined {
  const ordered = answers.every((a, i) => i === 0 || a.ut > answers[i - 1].ut);
  if (answers.length < 2 || !ordered) return () => undefined;
  const first = answers[0].ut;
  const last = answers[answers.length - 1].ut;
  return (ut) => {
    if (!(ut >= first && ut <= last)) return undefined;
    let lo = 0;
    let hi = answers.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (answers[mid].ut <= ut) lo = mid;
      else hi = mid;
    }
    return hermite(answers[lo], answers[hi], ut);
  };
}

function hermite(a: AnsweredState, b: AnsweredState, ut: number): StateLike {
  const h = b.ut - a.ut;
  const s = (ut - a.ut) / h;
  const s2 = s * s;
  const s3 = s2 * s;
  const h00 = 2 * s3 - 3 * s2 + 1;
  const h10 = s3 - 2 * s2 + s;
  const h01 = -2 * s3 + 3 * s2;
  const h11 = s3 - s2;
  const d00 = (6 * s2 - 6 * s) / h;
  const d10 = 3 * s2 - 4 * s + 1;
  const d01 = (-6 * s2 + 6 * s) / h;
  const d11 = 3 * s2 - 2 * s;
  const position: [number, number, number] = [0, 0, 0];
  const velocity: [number, number, number] = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    position[k] =
      h00 * a.position[k] +
      h10 * h * a.velocity[k] +
      h01 * b.position[k] +
      h11 * h * b.velocity[k];
    velocity[k] =
      d00 * a.position[k] +
      d10 * a.velocity[k] +
      d01 * b.position[k] +
      d11 * b.velocity[k];
  }
  return { position, velocity };
}

/** The instants a table covers `from` to `to`, `count` answers evenly spaced including both ends. */
export function gridUts(from: number, to: number, count: number): number[] {
  const n = Math.max(2, Math.floor(count));
  return Array.from({ length: n }, (_, i) =>
    i === n - 1 ? to : from + ((to - from) * i) / (n - 1),
  );
}
