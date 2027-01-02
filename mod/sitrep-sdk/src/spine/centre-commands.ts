import type { ClearedUplink } from "../__generated__/contract";
import type { CommandErrorCode } from "../__generated__/error-codes";
import type { CommandStatus } from "../api/types";
import {
  classifyRetained,
  type InFlightCommand,
  type PathConnectedDuring,
  type PendingEntry,
  type SettledEntry,
} from "../command-delay";
import { type Value, value } from "../unit-system/value";
import type { TelemetryClient } from "./client";
import type { CommandOutcomeSet } from "./command-outcomes";
import type { CommandFailure, CommandFound, CommandRefusal } from "./lifecycle";
import type { PendingUplinkQueueLike } from "./resolve-tracked";

/** Marks a row id as the mod's own id, for a command whose sender gave none. */
const QUEUE_ID_PREFIX = "uplink:";

const LOCAL_REFUSAL_PREFIX = "local-refusal:";

/** The id of a refusal this screen made itself, before the command was sent. */
export function localRefusalId(command: string, seq: number): string {
  return `${LOCAL_REFUSAL_PREFIX}${command}:${seq}`;
}

function isLocalRefusal(id: string): boolean {
  return id.startsWith(LOCAL_REFUSAL_PREFIX);
}

/**
 * The rail id of a command another sender put on the centre's queue. The
 * sender's own request id where there is one, so the same command found by two
 * handles of one panel, or as one handle's own dispatch, is one row.
 */
export function centreRowId(entry: PendingEntry): string {
  return entry.clientRequestId || `${QUEUE_ID_PREFIX}${entry.id}`;
}

/** Whether the queue entry carries `command`, alone or as one member of a group. */
export function carriesCommand(entry: PendingEntry, command: string): boolean {
  return entry.memberCommands && entry.memberCommands.length > 0
    ? entry.memberCommands.includes(command)
    : entry.command === command;
}

function sentBy(entry: PendingEntry, own: ReadonlySet<string>): boolean {
  if (own.has(entry.clientRequestId)) return true;
  return entry.members?.some((member) => own.has(member)) ?? false;
}

function rowLabel(entry: PendingEntry): string {
  const size = entry.members?.length ?? 0;
  const name = entry.label || entry.command;
  return size > 1 ? `${name} (group of ${size})` : entry.label;
}

/** What the centre-command rows remember between renders, held by the hook. */
export interface CentreCommandMemory {
  /** Each row's last entry, kept so a loss outlives the entry leaving the queue. */
  entries: Map<string, PendingEntry>;
  /** Rows the operator dismissed, kept until the entry has left the queue. */
  dismissed: Set<string>;
  /** Each outcome the centre reported, by row id, kept until dismissed. */
  outcomes: Map<
    string,
    { entry: SettledEntry; dismissed: boolean; found: boolean }
  >;
  /** Rows this hook last drew overdue or lost, whose outcome, when it comes, is a found. */
  unanswered: Set<string>;
  /** When this hook first looked at the queue; an outcome reported before it is old news. */
  since: Value<"ut"> | null;
  /** The timeline epoch `since` was taken in; a quickload starts a new one and `since` with it. */
  sinceEpoch: number | null;
  /** The last vessel the outcomes were reported under; a switch to another drops them. */
  vesselId: string | null;
}

export function createCentreCommandMemory(): CentreCommandMemory {
  return {
    entries: new Map(),
    dismissed: new Set(),
    outcomes: new Map(),
    unanswered: new Set(),
    since: null,
    sinceEpoch: null,
    vesselId: null,
  };
}

const NO_REFUSALS: CommandRefusal[] = [];
const NO_FAILURES: CommandFailure[] = [];
const NO_FOUNDS: CommandFound[] = [];

/** The id a settled entry's row and outcome go by, as {@link centreRowId} gives a queue entry's. */
export function settledId(entry: SettledEntry | ClearedUplink): string {
  return entry.clientRequestId || `${QUEUE_ID_PREFIX}${entry.id}`;
}

/**
 * The refusals, failures and founds the centre reported for every queued
 * `command` this hook did not send, shaped as the hook's own. An outcome for a
 * command this hook was drawing overdue or lost is a found, as the sender's
 * own late answer is. Each lasts until dismissed with
 * {@link dismissCentreOutcome} or listed by the centre as cleared, after the
 * centre has stopped listing it.
 */
export function centreCommandOutcomes(args: {
  command: string;
  queue: PendingUplinkQueueLike | undefined;
  own: ReadonlySet<string>;
  memory: CentreCommandMemory;
  /** The game's present, or `null` while this screen has heard no sample to place it by; nothing is news until it has. */
  nowUt: number | null;
  /** The timeline epoch the view clock is in; a UT from an earlier epoch says nothing about this one. */
  epoch?: number;
  /** The vessel the view names as active, or `null` while it names none; outcomes reported for an earlier vessel are dropped when it changes. */
  vesselId?: string | null;
  /** When set, only outcomes of commands sent with this topic are listed. */
  topic?: string;
}): {
  refusals: CommandRefusal[];
  failures: CommandFailure[];
  founds: CommandFound[];
} {
  const {
    command,
    queue,
    own,
    memory,
    nowUt,
    epoch = 0,
    vesselId = null,
    topic,
  } = args;
  if (vesselId !== null && vesselId !== memory.vesselId) {
    if (memory.vesselId !== null) {
      memory.outcomes.clear();
      // What the centre still lists was reported about the vessel left.
      memory.since = null;
    }
    memory.vesselId = vesselId;
  }
  if (memory.sinceEpoch !== epoch) {
    // A game load abandons the flight the outcomes held so far were reported for.
    if (memory.sinceEpoch !== null) memory.outcomes.clear();
    memory.since = null;
    memory.sinceEpoch = epoch;
  }
  if (nowUt !== null) memory.since ??= value("ut", nowUt);
  const since = memory.since;
  if (since === null) {
    return { refusals: NO_REFUSALS, failures: NO_FAILURES, founds: NO_FOUNDS };
  }
  const cleared = clearedIdsOf(queue, command);
  for (const id of cleared) dismissCentreOutcome(memory, id);
  const listed = new Set<string>();
  for (const entry of queue?.settled ?? []) {
    if (entry.command !== command || own.has(entry.clientRequestId)) continue;
    if (topic !== undefined && entry.topic !== topic) continue;
    const id = settledId(entry);
    listed.add(id);
    if (memory.outcomes.has(id) || entry.settledAt.lessThan(since)) {
      continue;
    }
    const found = memory.unanswered.delete(id);
    // An answer on time is said by the row leaving; only a late one is news.
    if (entry.outcome === "answered" && !found) continue;
    // Remembered even when already cleared: `cleared` may drop it before `settled` does.
    memory.outcomes.set(id, { entry, dismissed: cleared.has(id), found });
  }
  let refusals = NO_REFUSALS;
  let failures = NO_FAILURES;
  let founds = NO_FOUNDS;
  for (const [id, { entry, dismissed, found }] of memory.outcomes) {
    if (dismissed) {
      if (!listed.has(id)) memory.outcomes.delete(id);
      continue;
    }
    const named = { id, command, args: undefined, label: entry.label };
    if (found) {
      if (founds === NO_FOUNDS) founds = [];
      founds.push(foundOf(named, entry));
      continue;
    }
    if (entry.outcome === "refused") {
      if (refusals === NO_REFUSALS) refusals = [];
      refusals.push({
        ...named,
        errorCode: entry.code as CommandErrorCode,
        reason: entry.reason ?? undefined,
        detail: entry.detail ?? undefined,
      });
      continue;
    }
    if (entry.outcome === "failed") {
      if (failures === NO_FAILURES) failures = [];
      failures.push({
        ...named,
        code: entry.code,
        reason: entry.message ?? "",
      });
    }
  }
  return { refusals, failures, founds };
}

function foundOf(
  named: { id: string; command: string; args: undefined; label: string },
  entry: SettledEntry,
): CommandFound {
  switch (entry.outcome) {
    case "refused":
      return {
        ...named,
        outcome: "refused",
        errorCode: entry.code as CommandErrorCode,
        reason: entry.reason ?? undefined,
        detail: entry.detail ?? undefined,
      };
    case "failed":
      return {
        ...named,
        outcome: "errored",
        error: { code: entry.code, message: entry.message ?? "" },
      };
    default:
      return { ...named, outcome: "ran", result: undefined };
  }
}

/** Hides a reported outcome; it is forgotten once the centre stops listing it. */
export function dismissCentreOutcome(
  memory: CentreCommandMemory,
  id: string,
): void {
  const kept = memory.outcomes.get(id);
  if (kept) kept.dismissed = true;
}

/** The command that takes a notice off every screen at its command centre. */
const UPLINK_DISMISS_COMMAND = "system.uplink.dismiss";

/** Whether a rail row says its command has had no answer. */
export function isUnanswered(row: InFlightCommand): boolean {
  return row.predictedPhase === "lost" || row.predictedPhase === "overdue";
}

/** The ids of every command the centre lists as cleared under `command`, by {@link settledId}. */
export function clearedIdsOf(
  queue: PendingUplinkQueueLike | undefined,
  command: string,
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const entry of queue?.cleared ?? []) {
    if (entry.command === command) ids.add(settledId(entry));
  }
  return ids;
}

/**
 * The ids the row `id` stands for under `command`. A group is one row named by
 * its first member, while its senders know each member by its own id.
 */
function sharedIds(
  entry: PendingEntry | undefined,
  command: string,
  id: string,
): string[] {
  const own = (entry?.members ?? []).filter(
    (member, i) => member !== "" && entry?.memberCommands?.[i] === command,
  );
  return own.length > 0 ? own : [id];
}

/**
 * Whether this screen has a notice of the command `id` that the centre's other
 * screens may have too: the game refused it, it failed, or it had no answer.
 */
export function isSharedNotice(
  own: CommandOutcomeSet,
  memory: CentreCommandMemory,
  rows: readonly InFlightCommand[],
  id: string,
): boolean {
  const centre = memory.outcomes.get(id);
  if (centre) return !centre.dismissed && centre.entry.outcome !== "answered";
  return (
    own.refusals.some((r) => r.id === id && !isLocalRefusal(r.id)) ||
    own.failures.some((f) => f.id === id) ||
    own.losses.some((l) => l.id === id) ||
    rows.some((row) => row.id === id && isUnanswered(row)) ||
    own.founds.some((f) => f.id === id && f.outcome !== "ran")
  );
}

/**
 * Tells the centre the notice `id` of `command` is finished with, so its other
 * screens drop it. This screen has already dropped its own, so a refusal or a
 * loss of this request changes nothing here and is not shown.
 */
export function shareDismissal(
  client: TelemetryClient,
  memory: CentreCommandMemory,
  command: string,
  id: string,
  vantage: string | undefined,
): void {
  for (const shared of sharedIds(memory.entries.get(id), command, id)) {
    const queueId = shared.startsWith(QUEUE_ID_PREFIX)
      ? shared.slice(QUEUE_ID_PREFIX.length)
      : "";
    client
      .dispatch(
        UPLINK_DISMISS_COMMAND,
        { command, clientRequestId: queueId ? "" : shared, id: queueId },
        undefined,
        undefined,
        vantage,
      )
      .result.catch(() => {});
  }
}

const SETTLED_PHASES: ReadonlySet<CommandStatus["phase"]> = new Set([
  "confirmed",
  "refused",
  "failed",
  "found",
  "undelivered",
]);

/**
 * The rail rows for every queued `command` this hook did not send: the same
 * command sent from another screen of the command centre, or from another
 * widget on this one. A row lasts while its entry is on the queue; one that is
 * lost or overdue there stays, as the sender's own loss does, until dismissed
 * here or listed by the centre as cleared.
 *
 * `statusOf` is this screen's own record of the request, which a main screen
 * holds for every command a station relays through it. It settles a row the
 * queue alone cannot: answered, or judged lost.
 */
export function centreCommandRows(args: {
  command: string;
  queue: PendingUplinkQueueLike | undefined;
  own: ReadonlySet<string>;
  memory: CentreCommandMemory;
  nowUt: number;
  pathConnectedDuring: PathConnectedDuring;
  statusOf: (requestId: string) => CommandStatus | undefined;
  /** When set, only entries sent with this topic are listed. */
  topic?: string;
}): InFlightCommand[] {
  const {
    command,
    queue,
    own,
    memory,
    nowUt,
    pathConnectedDuring,
    statusOf,
    topic,
  } = args;
  const present = new Set<string>();
  // A command the centre reports settled is over, however late it was.
  const settled = new Set((queue?.settled ?? []).map(settledId));
  const cleared = clearedIdsOf(queue, command);
  for (const entry of queue?.pending ?? []) {
    if (!carriesCommand(entry, command) || sentBy(entry, own)) continue;
    if (topic !== undefined && entry.topic !== topic) continue;
    const id = centreRowId(entry);
    present.add(id);
    memory.entries.set(id, { ...entry, id, label: rowLabel(entry) });
  }
  const rows: InFlightCommand[] = [];
  for (const [id, entry] of memory.entries) {
    const inQueue = present.has(id);
    const status = entry.clientRequestId
      ? statusOf(entry.clientRequestId)
      : undefined;
    const answered = status !== undefined && SETTLED_PHASES.has(status.phase);
    const judgedLost = status?.phase === "lost";
    let row = answered
      ? undefined
      : classifyRetained({
          entry,
          nowUt,
          present: inQueue,
          acknowledged: false,
          pathConnectedDuring,
        });
    if (row && judgedLost && row.predictedPhase !== "lost") {
      const { held: _held, hold: _hold, ...settled } = row;
      row = { ...settled, predictedPhase: "lost" };
    }
    const unanswered = row !== undefined && isUnanswered(row);
    if (!row || (!inQueue && (!unanswered || settled.has(id)))) {
      memory.entries.delete(id);
      memory.dismissed.delete(id);
      // Kept past the row while its outcome may still be on its way.
      if (!(unanswered && settled.has(id))) memory.unanswered.delete(id);
      continue;
    }
    if (typeof entry.commandedValue === "number") {
      row = { ...row, commandedValue: entry.commandedValue };
    }
    if (unanswered) memory.unanswered.add(id);
    else memory.unanswered.delete(id);
    // Kept as a dismissal: the centre lists only the latest few it has cleared.
    if (
      unanswered &&
      sharedIds(entry, command, id).every((shared) => cleared.has(shared))
    ) {
      memory.dismissed.add(id);
    }
    if (memory.dismissed.has(id)) {
      if (!inQueue) {
        memory.entries.delete(id);
        memory.dismissed.delete(id);
      }
      continue;
    }
    rows.push(row);
  }
  return rows;
}
