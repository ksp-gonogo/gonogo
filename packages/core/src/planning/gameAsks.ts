import type {
  BodyAnswer,
  CoastAnswer,
  CoastAsk,
  PathSource,
  WithdrawablePathSource,
} from "@ksp-gonogo/prediction";
import { orbitsBy, PerfBudget } from "@ksp-gonogo/sitrep-sdk";
import { heldSize } from "./heldSize";
import type { TerrainSource } from "./planningRun";

const SHARED_ASK_LIMIT_MS = 15_000;
let sharedAskLimitMs = SHARED_ASK_LIMIT_MS;

/** Sets how long a body's places asked of the game stay shared with whoever asks the same, for a test. `undefined` puts back the usual. */
export function setSharedAskLimitMs(ms: number | undefined): void {
  sharedAskLimitMs = ms ?? SHARED_ASK_LIMIT_MS;
}

/** The most answers kept for one source of each kind but paths, the oldest let go first. */
export const MOST_ANSWERS_KEPT = 4_096;

/**
 * The most the answers kept for one source of each kind come to between them,
 * as characters of JSON with what each was asked by. Past it the oldest are let
 * go first, down to the newest one, which is kept at any size.
 */
export const ANSWERS_WRITTEN_MOST = 16_000_000;

/**
 * The most paths kept for one source, the oldest let go first. A prediction
 * of a flight to a moon with 96 drawn runs asks for about forty thousand, and
 * the paths of two are kept whole so that either made again asks the game for
 * nothing.
 */
export const MOST_PATHS_KEPT = 100_000;

/**
 * The most the paths kept for one source come to between them, in bytes of
 * their packed numbers with the characters each was asked by. Past it the
 * oldest are let go first, down to the newest one, which is kept at any size.
 */
export const PATHS_HELD_MOST = 160 * 1024 * 1024;
let pathsHeldMost = PATHS_HELD_MOST;

/**
 * Bytes of kept paths let go to make room, each minute. A prediction's paths
 * are kept so that making it again asks the game for nothing, which holds only
 * while they fit: letting go of as much as is kept in all within a minute
 * means predictions are pushing each other's paths out as fast as they come.
 */
export const PATHS_LET_GO_BUDGET = new PerfBudget({
  name: "Planning paths let go/min",
  threshold: PATHS_HELD_MOST,
  windowMs: 60_000,
  unit: "bytes",
});

/** Sets the most the paths kept for one source come to, in bytes, for a test. `undefined` puts back the usual. */
export function setPathsHeldMost(bytes: number | undefined): void {
  pathsHeldMost = bytes ?? PATHS_HELD_MOST;
}

/* An ask that is sent and not yet answered: the answer, or `undefined` when the send as a whole failed. */
type Pending<T> = Promise<T | undefined>;

/* How answers of one kind are kept: how many, how much between them, and the form each is held in. */
interface Keeping<T, Held> {
  most: number;
  sizeMost: () => number;
  hold: (answer: T) => Held;
  sizeOf: (held: Held) => number;
  given: (held: Held) => T;
  /* Told the size of each answer let go to make room. */
  letGo?: (size: number) => void;
}

/* Kept as answered, and counted as the characters it writes as JSON. */
const asAnswered = <T>(): Keeping<T, T> => ({
  most: MOST_ANSWERS_KEPT,
  sizeMost: () => ANSWERS_WRITTEN_MOST,
  hold: (answer) => answer,
  sizeOf: (held) => heldSize(held, ANSWERS_WRITTEN_MOST),
  given: (held) => held,
});

/* The numbers of one state of a path: its time, its place and its velocity. */
const STATE_NUMBERS = 7;

type Path = Exclude<CoastAnswer, { kind: "refused" }>;
type HeldPath = Omit<Path, "states"> & { numbers: Float64Array };

/*
 * A path is kept as its states' numbers in one packed array, a seventh or so
 * of what the states take as objects, and given back as states of the same
 * numbers. A refusal is never kept, so only paths are held.
 */
const asPackedPaths: Keeping<CoastAnswer, HeldPath | CoastAnswer> = {
  most: MOST_PATHS_KEPT,
  sizeMost: () => pathsHeldMost,
  letGo: (size) => PATHS_LET_GO_BUDGET.record(size),
  hold: (answer) => {
    if (answer.kind === "refused") return answer;
    const { states, ...rest } = answer;
    const numbers = new Float64Array(states.length * STATE_NUMBERS);
    for (const [i, { ut, pos, vel }] of states.entries())
      numbers.set([ut, ...pos, ...vel], i * STATE_NUMBERS);
    return { ...rest, numbers };
  },
  sizeOf: (held) =>
    "numbers" in held
      ? held.numbers.byteLength
      : heldSize(held, PATHS_HELD_MOST),
  given: (held) => {
    if (!("numbers" in held)) return held;
    const { numbers, ...rest } = held;
    const states = Array.from(
      { length: numbers.length / STATE_NUMBERS },
      (_, i) => {
        const at = i * STATE_NUMBERS;
        return {
          ut: numbers[at],
          pos: [numbers[at + 1], numbers[at + 2], numbers[at + 3]],
          vel: [numbers[at + 4], numbers[at + 5], numbers[at + 6]],
        } as const;
      },
    );
    return { ...rest, states };
  },
};

/**
 * One request to the game, and who is waiting on it. It is withdrawn once
 * every one of them has withdrawn, and never if one cannot.
 */
class Shared {
  private readonly controller = new AbortController();
  private holders = 0;
  private held = false;

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  join(withdrawn: AbortSignal | undefined) {
    if (!withdrawn) {
      this.held = true;
      return;
    }
    this.holders += 1;
    withdrawn.addEventListener(
      "abort",
      () => {
        this.holders -= 1;
        if (this.holders === 0 && !this.held) this.controller.abort();
      },
      { once: true },
    );
  }
}

/**
 * Answers kept by what was asked, with an ask still on its way shared by
 * whoever asks the same again meanwhile.
 */
class Answers<T, Held = T> {
  private readonly kept = new Map<string, { held: Held; size: number }>();
  private readonly pending = new Map<string, Pending<T>>();
  private written = 0;

  constructor(private readonly keeping: Keeping<T, Held>) {}

  /** How many answers are kept, and what they come to between them. */
  get holds(): { answers: number; size: number } {
    return { answers: this.kept.size, size: this.written };
  }

  had(key: string): T | Pending<T> | undefined {
    const kept = this.kept.get(key);
    return kept ? this.keeping.given(kept.held) : this.pending.get(key);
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
      const held = this.keeping.hold(got);
      const size = key.length + this.keeping.sizeOf(held);
      this.kept.set(key, { held, size });
      this.written += size;
      for (const oldest of this.kept.keys()) {
        if (
          oldest === key ||
          (this.kept.size <= this.keeping.most &&
            this.written <= this.keeping.sizeMost())
        )
          break;
        this.keeping.letGo?.(this.kept.get(oldest)?.size ?? 0);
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
const pathAnswers = new WeakMap<PathSource, WithdrawablePathSource>();
const pathsKept = new WeakMap<
  PathSource,
  Answers<CoastAnswer, HeldPath | CoastAnswer>
>();

/**
 * How many paths are kept for `source`, a source {@link askedOnce} gave or the
 * one it was given, and the bytes they come to between them, which is never
 * past {@link PATHS_HELD_MOST} but for a lone path larger than that.
 */
export function pathsHeld(source: PathSource): {
  answers: number;
  size: number;
} {
  return pathsKept.get(source)?.holds ?? { answers: 0, size: 0 };
}

/**
 * `source` asking the game each path and each body's places only once: an ask
 * answered before is answered from what was kept, and one still on its way is
 * shared by whoever asks the same meanwhile. Only the asks not yet answered
 * are sent, together, in the order asked. Gives the same object for the same
 * source, so every prediction and every worker shares what it has kept.
 */
export function askedOnce(source: PathSource): WithdrawablePathSource {
  const had = pathAnswers.get(source);
  if (had) return had;
  const paths = new Answers(asPackedPaths);
  const bodies = new Answers(asAnswered<BodyAnswer>());
  const coasting: Pick<WithdrawablePathSource, "paths"> = source;
  const sharedBy = new WeakMap<Pending<CoastAnswer>, Shared>();
  const made: WithdrawablePathSource = {
    paths: async (asks, withdrawn) => {
      if (withdrawn?.aborted) return undefined;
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
      for (const answer of held.values())
        if (answer instanceof Promise) sharedBy.get(answer)?.join(withdrawn);
      if (fresh.length > 0) {
        const request = new Shared();
        request.join(withdrawn);
        const sent = Promise.resolve()
          .then(() => coasting.paths(fresh, request.signal))
          .catch(() => undefined);
        for (const [i, key] of [...freshKeys].entries()) {
          const answer = sent.then((answers) => answers?.[i]);
          sharedBy.set(answer, request);
          held.set(key, answer);
          paths.sending(key, answer, (a) => a.kind !== "refused");
        }
        /* A send that failed as a whole fails every ask it carried. */
        if ((await sent) === undefined) return undefined;
      }
      const answers = await Promise.all(keys.map((key) => held.get(key)));
      /* A shared request can be withdrawn by those who sent it just as this call takes hold of it, so what that left unanswered is asked again. */
      const again = keys.flatMap((key, i) => {
        const had = held.get(key);
        return answers[i] === undefined &&
          had instanceof Promise &&
          sharedBy.get(had)?.signal.aborted &&
          !withdrawn?.aborted
          ? [i]
          : [];
      });
      if (again.length === 0) return answers;
      const more = await made.paths(
        again.map((i) => asks[i]),
        withdrawn,
      );
      if (!more) return undefined;
      for (const [n, i] of again.entries()) answers[i] = more[n];
      return answers;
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
  pathsKept.set(source, paths);
  pathsKept.set(made, paths);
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
  const heights = new Answers(asAnswered<number>());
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
