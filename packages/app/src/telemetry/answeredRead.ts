import {
  type BodyStatesReply,
  classifyCommandRejection,
  FaultCode,
  type StatePathsReply,
} from "@ksp-gonogo/sitrep-sdk";

/** Milliseconds a read the client gave up on is waited on for its late reply: as long as a provider still working is waited on. */
export const LATE_READ_WAIT_MS = 120_000;
const LATE_READ_POLL_MS = 500;
const SENDS = 2;

/**
 * The game's answer to a read that sending it again cannot change: it refused the
 * command, or could not read its arguments or does not have the command.
 * Thrown by {@link answeredRead} so a caller can tell it from a read the game
 * never answered, which is worth asking again.
 */
export class ReadRefused extends Error {
  constructor(
    /** The refusal's code: a command error code, or a fault code. */
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ReadRefused";
  }
}

const FINAL_FAULTS: ReadonlySet<string> = new Set([
  FaultCode.InvalidEnvelope,
  FaultCode.UnknownEnvelopeType,
  FaultCode.UnhandledEnvelope,
  FaultCode.CommandUnavailable,
]);

/** What a command handle knows of dispatches answered after the client gave up on them. */
export interface LateAnswers {
  founds: readonly {
    id: string;
    args: unknown;
    outcome: string;
    result?: unknown;
  }[];
  dismiss: (id: string) => void;
}

/** A late reply to `trackingStation.bodies.statesAt` as its reply, or `undefined` when it lacks the fields one carries. */
export const bodyStatesReply = (
  result: unknown,
): BodyStatesReply | undefined =>
  isBodyStatesReply(result) ? result : undefined;

/** A late reply to `system.trajectory.fromState` as its reply, or `undefined` when it lacks the paths one carries. */
export const statePathsReply = (
  result: unknown,
): StatePathsReply | undefined =>
  isStatePathsReply(result) ? result : undefined;

function isBodyStatesReply(result: unknown): result is BodyStatesReply {
  return (
    typeof result === "object" &&
    result !== null &&
    "solved" in result &&
    typeof result.solved === "boolean" &&
    "states" in result &&
    Array.isArray(result.states)
  );
}

function isStatePathsReply(result: unknown): result is StatePathsReply {
  return (
    typeof result === "object" &&
    result !== null &&
    "paths" in result &&
    Array.isArray(result.paths)
  );
}

/**
 * A read-only ask to the game, answered however late the answer comes, or
 * `undefined` when none does.
 *
 * A loss only means the reply missed the client's deadline, and the client
 * still records a reply that arrives after it. That reply is waited for, as
 * long as a provider still working is waited for, and the ask is sent again
 * only when none has come by then. Sending a burst again to a game that is
 * slow to answer would only add to what it is behind on.
 *
 * A refusal the game gave, or a fault sending again cannot change, is thrown as
 * {@link ReadRefused} and never sent again. Any other failure resolves
 * `undefined`.
 */
export async function answeredRead<Args, Reply>(
  send: (args: Args) => Promise<Reply>,
  late: () => LateAnswers,
  /** The late reply as the command's reply, or `undefined` when it is not one. */
  read: (result: unknown) => Reply | undefined,
  args: Args,
  waitMs = LATE_READ_WAIT_MS,
  pollMs = LATE_READ_POLL_MS,
): Promise<Reply | undefined> {
  for (let sent = 0; sent < SENDS; sent++) {
    try {
      return await send(args);
    } catch (e) {
      const rejection = classifyCommandRejection(e);
      if (rejection.kind === "refused")
        throw new ReadRefused(rejection.errorCode, rejection.message);
      if (rejection.kind === "failed" && FINAL_FAULTS.has(rejection.code))
        throw new ReadRefused(rejection.code, rejection.message);
      if (rejection.kind !== "lost") return undefined;
    }
    for (let waited = 0; waited < waitMs; waited += pollMs) {
      const answers = late();
      const found = answers.founds.find((f) => f.args === args);
      if (found) {
        answers.dismiss(found.id);
        return found.outcome === "ran" ? read(found.result) : undefined;
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  }
  return undefined;
}
