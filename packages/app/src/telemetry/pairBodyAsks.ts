import {
  type BodyAnswer,
  type BodyAsk,
  type BodyStatesReply,
  orbitsBySentence,
  PropagationCertification,
} from "@ksp-gonogo/sitrep-sdk";
import { ReadRefused } from "./answeredRead";

type Where = Pick<BodyAsk, "bodyIndex" | "centreBodyIndex" | "uts">;

type Read = (
  ask: Where,
  certification: PropagationCertification,
  alsoAccurate: boolean,
) => Promise<BodyStatesReply | undefined>;

/** A reply to `trackingStation.bodies.statesAt` as the answer a {@link BodyAsk} is given. */
export function answerOf(reply: BodyStatesReply | undefined): BodyAnswer {
  if (!reply)
    return {
      kind: "refused",
      refusal: "The game did not answer where the bodies are.",
      /* A lost send says nothing of the bodies, so it is worth asking again. */
      stillWorking: true,
    };
  if (!reply.solved)
    return {
      kind: "refused",
      refusal: reply.refusal ?? `${orbitsBySentence()} could not place a body.`,
      stillWorking: reply.stillWorking,
      ...(reply.knownFromUt == null
        ? {}
        : { knownFromUt: Number(reply.knownFromUt) }),
    };
  return {
    kind: "states",
    states: reply.states.map((s) => ({
      ut: Number(s.ut),
      pos: [Number(s.x), Number(s.y), Number(s.z)],
      vel: [Number(s.vx), Number(s.vy), Number(s.vz)],
      orientation:
        s.orientation?.length === 4
          ? ([
              Number(s.orientation[0]),
              Number(s.orientation[1]),
              Number(s.orientation[2]),
              Number(s.orientation[3]),
            ] as const)
          : null,
    })),
  };
}

interface Waiter {
  resolve: (answer: BodyAnswer) => void;
  reject: (reason: unknown) => void;
}

interface Pending {
  where: Where;
  analytic: Waiter[];
  accurate: Waiter[];
}

/**
 * Answers {@link BodyAsk}s through `read`, sending the analytic and the accurate
 * ask for one body at one set of instants as a single request that carries both
 * answers, so the instants, most of a request's bytes, go out once. Asks made in
 * the same turn of the event loop are paired; one with no partner is sent on its
 * own. Where the game answers a paired request with the analytic answer alone,
 * the accurate one is asked for separately. A game that refuses a paired request
 * is asked in the older shape from then on, one request for each answer. A refusal
 * of any request in that shape is an answer that is not worth asking again.
 */
export function pairBodyAsks(read: Read): {
  ask(where: Where, answer: BodyAsk["answer"]): Promise<BodyAnswer>;
} {
  const pending = new Map<string, Pending>();
  let pairingRefused = false;

  const readNow = async (
    where: Where,
    certification: PropagationCertification,
  ): Promise<BodyAnswer> => {
    try {
      return answerOf(await read(where, certification, false));
    } catch (error) {
      if (!(error instanceof ReadRefused)) throw error;
      return { kind: "refused", refusal: error.message, stillWorking: false };
    }
  };

  const settle = (
    waiters: Waiter[],
    answer: () => Promise<BodyAnswer> | BodyAnswer,
  ) =>
    Promise.resolve()
      .then(answer)
      .then(
        (a) => {
          for (const w of waiters) w.resolve(a);
        },
        (error: unknown) => {
          for (const w of waiters) w.reject(error);
        },
      );

  const send = async ({
    where,
    analytic,
    accurate,
  }: Pending): Promise<void> => {
    const alone = (
      waiters: Waiter[],
      certification: PropagationCertification,
    ) =>
      waiters.length > 0
        ? settle(waiters, () => readNow(where, certification))
        : undefined;
    if (analytic.length === 0 || accurate.length === 0 || pairingRefused) {
      await Promise.all([
        alone(analytic, PropagationCertification.Unbounded),
        alone(accurate, PropagationCertification.CertifiedOnly),
      ]);
      return;
    }
    let reply: BodyStatesReply | undefined;
    try {
      reply = await read(where, PropagationCertification.Unbounded, true);
    } catch (error) {
      if (!(error instanceof ReadRefused)) {
        for (const w of [...analytic, ...accurate]) w.reject(error);
        return;
      }
      pairingRefused = true;
      await Promise.all([
        alone(analytic, PropagationCertification.Unbounded),
        alone(accurate, PropagationCertification.CertifiedOnly),
      ]);
      return;
    }
    await Promise.all([
      settle(analytic, () => answerOf(reply)),
      settle(accurate, async () => {
        if (reply?.accurate) return answerOf(reply.accurate);
        if (reply?.solved)
          return readNow(where, PropagationCertification.CertifiedOnly);
        return answerOf(reply);
      }),
    ]);
  };

  return {
    ask: (where, answer) =>
      new Promise<BodyAnswer>((resolve, reject) => {
        const key = JSON.stringify([
          where.bodyIndex,
          where.centreBodyIndex,
          where.uts,
        ]);
        let entry = pending.get(key);
        if (!entry) {
          const made: Pending = { where, analytic: [], accurate: [] };
          entry = made;
          pending.set(key, made);
          queueMicrotask(() => {
            pending.delete(key);
            void send(made);
          });
        }
        entry[answer].push({ resolve, reject });
      }),
  };
}
