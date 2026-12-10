import type {
  BodyAnswer,
  CoastAnswer,
  CoastAsk,
  PathSource,
} from "@ksp-gonogo/prediction";
import { orbitsBy } from "@ksp-gonogo/sitrep-sdk";
import { heldSize } from "./heldSize";
import type { TerrainSource } from "./planningRun";

const SHARED_ASK_LIMIT_MS = 15_000;
let sharedAskLimitMs = SHARED_ASK_LIMIT_MS;

/** Sets how long a body's places asked of the game stay shared with whoever asks the same, for a test. `undefined` puts back the usual. */
export function setSharedAskLimitMs(ms: number | undefined): void {
  sharedAskLimitMs = ms ?? SHARED_ASK_LIMIT_MS;
}

/** The most answers kept for one source of each kind, the oldest let go first. */
export const MOST_ANSWERS_KEPT = 4_096;

/**
 * The most the answers kept for one source of each kind come to between them,
 * as characters of JSON with what each was asked by. Past it the oldest are let
 * go first, down to the newest one, which is kept at any size.
 */
export const ANSWERS_WRITTEN_MOST = 16_000_000;

/* An ask that is sent and not yet answered: the answer, or `undefined` when the send as a whole failed. */
type Pending<T> = Promise<T | undefined>;

/**
 * Answers kept by what was asked, with an ask still on its way shared by
 * whoever asks the same again meanwhile.
 */
class Answers<T> {
  private readonly kept = new Map<string, { answer: T; size: number }>();
  private readonly pending = new Map<string, Pending<T>>();
  private written = 0;

  had(key: string): T | Pending<T> | undefined {
    return this.kept.get(key)?.answer ?? this.pending.get(key);
  }

  /** Lets go of an ask still on its way, so the next to ask the same sends it again. */
  forget(key: string, answer: Pending<T>) {
    if (this.pending.get(key) === answer) this.pending.delete(key);
  }

  sending(key: string, answer: Pending<T>, keep: (answer: T) => boolean) {
    this.pending.set(key, answer);
    void answer.then((got) => {
      if (this.pending.get(key) === answer) this.pending.delete(key);
      if (got === undefined || !keep(got)) return;
      this.drop(key);
      const size = key.length + heldSize(got, ANSWERS_WRITTEN_MOST);
      this.kept.set(key, { answer: got, size });
      this.written += size;
      for (const oldest of this.kept.keys()) {
        if (
          oldest === key ||
          (this.kept.size <= MOST_ANSWERS_KEPT &&
            this.written <= ANSWERS_WRITTEN_MOST)
        )
          break;
        this.drop(oldest);
      }
    });
  }

  private drop(key: string) {
    const had = this.kept.get(key);
    if (!had) return;
    this.written -= had.size;
    this.kept.delete(key);
  }
}

/*
 * A path or a body's places from the same state and times is the same answer
 * every time the same provider is asked, so it is kept by what was asked and
 * by the provider. A refusal is not kept: one that is still working wants
 * asking again, and the others are cheap to ask again.
 */
const pathAnswers = new WeakMap<PathSource, PathSource>();

/**
 * `source` asking the game each path and each body's places only once: an ask
 * answered before is answered from what was kept, and one still on its way is
 * shared by whoever asks the same meanwhile. Only the asks not yet answered
 * are sent, together, in the order asked. Gives the same object for the same
 * source, so every prediction and every worker shares what it has kept.
 */
export function askedOnce(source: PathSource): PathSource {
  const had = pathAnswers.get(source);
  if (had) return had;
  const paths = new Answers<CoastAnswer>();
  const bodies = new Answers<BodyAnswer>();
  const made: PathSource = {
    paths: async (asks) => {
      const by = orbitsBy();
      const keys = asks.map((ask) => JSON.stringify([by, ask]));
      const fresh: CoastAsk[] = [];
      const freshKeys = new Set<string>();
      /*
       * Each ask's answer is taken hold of here, before anything is waited on.
       * While this call's own request is on its way, an answer that was kept
       * can be let go to make room for newer ones, and an ask that was shared
       * can be refused and forgotten.
       */
      const held = new Map<string, CoastAnswer | Pending<CoastAnswer>>();
      for (const [i, key] of keys.entries()) {
        if (held.has(key) || freshKeys.has(key)) continue;
        const had = paths.had(key);
        if (had !== undefined) {
          held.set(key, had);
          continue;
        }
        fresh.push(asks[i]);
        freshKeys.add(key);
      }
      if (fresh.length > 0) {
        const sent = Promise.resolve()
          .then(() => source.paths(fresh))
          .catch(() => undefined);
        for (const [i, key] of [...freshKeys].entries()) {
          const answer = sent.then((answers) => answers?.[i]);
          held.set(key, answer);
          paths.sending(key, answer, (a) => a.kind !== "refused");
        }
        /* A send that failed as a whole fails every ask it carried. */
        if ((await sent) === undefined) return undefined;
      }
      return Promise.all(keys.map((key) => held.get(key)));
    },
    bodies: (ask, listed) => {
      const key = JSON.stringify([orbitsBy(), ask, listed ?? null]);
      const had = bodies.had(key);
      if (had !== undefined) return Promise.resolve(had).then(orRefused);
      const sent = source.bodies(ask, listed);
      const shared = sent.catch(() => undefined);
      bodies.sending(key, shared, (a) => a.kind === "states");
      /* An ask the game has not answered in time is not shared any longer, or one lost across a reconnect would be waited on by everyone who asks it again. */
      const limit = setTimeout(
        () => bodies.forget(key, shared),
        sharedAskLimitMs,
      );
      void shared.then(() => clearTimeout(limit));
      return sent;
    },
  };
  pathAnswers.set(source, made);
  return made;
}

/* A shared ask whose send failed reads as one the provider could not answer, as the send itself does. */
const orRefused = (answer: BodyAnswer | undefined): BodyAnswer =>
  answer ?? {
    kind: "refused",
    refusal: "The game did not answer where the bodies are.",
    stillWorking: true,
  };

const heightAnswers = new WeakMap<TerrainSource, TerrainSource>();

/**
 * `source` asking the height of the ground at each place on a body only once,
 * in the way {@link askedOnce} asks for paths. The ground does not move, so a
 * place asked again by another flight of the same craft is answered from what
 * was kept. Gives the same object for the same source.
 */
export function heightsOnce(source: TerrainSource): TerrainSource {
  const had = heightAnswers.get(source);
  if (had) return had;
  const heights = new Answers<number>();
  const made: TerrainSource = {
    label: source.label,
    heights: async (body, points) => {
      const keys = points.map((p) =>
        JSON.stringify([body, p.latitude, p.longitude]),
      );
      const fresh: (typeof points)[number][] = [];
      const freshKeys = new Set<string>();
      /* Held before anything is waited on, as a path's answer is. */
      const held = new Map<string, number | Pending<number>>();
      for (const [i, key] of keys.entries()) {
        if (held.has(key) || freshKeys.has(key)) continue;
        const had = heights.had(key);
        if (had !== undefined) {
          held.set(key, had);
          continue;
        }
        fresh.push(points[i]);
        freshKeys.add(key);
      }
      if (fresh.length > 0) {
        const sent = Promise.resolve()
          .then(() => source.heights(body, fresh))
          .catch(() => undefined);
        for (const [i, key] of [...freshKeys].entries()) {
          const answer = sent.then((answers) => answers?.[i]);
          held.set(key, answer);
          heights.sending(key, answer, () => true);
        }
        if ((await sent) === undefined) return undefined;
      }
      return Promise.all(keys.map((key) => held.get(key)));
    },
  };
  heightAnswers.set(source, made);
  return made;
}
