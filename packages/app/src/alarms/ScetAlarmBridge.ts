import { logger } from "@ksp-gonogo/logger";
import {
  dispatchActiveCommandTopic,
  getActiveTelemetryClient,
  getVesselIdentity,
  subscribeActiveTelemetryClient,
} from "@ksp-gonogo/sitrep-client";
import {
  COMMAND_LOST,
  CommandErrorCode,
  FaultCode,
  KspParameterState,
  type PlanUploadArgs,
  type ScetAlarmAction,
  ScetAlarmActionKind,
  ScetAlarmConditionKind,
  ScetAlarmState,
  ScetAlarmThresholdOp,
} from "@ksp-gonogo/sitrep-sdk";
import type { HostJobs } from "../hosting/HostJobs";
import {
  type Alarm,
  type AlarmFireAction,
  actionsRunAboard,
  type ForeignScetAlarm,
  type ForeignScetCondition,
  isAtSubjectVantage,
  type ThresholdOp,
} from "./types";

/** What the simulation now holds for an alarm whose copy the player edited in the game. */
export interface EditedInGame {
  id: string;
  name: string;
  ut: number;
  /** The roster's count of edits made in the game, which this side now has seen. */
  edits: number;
}

/**
 * How long to leave an arm that could not be made yet before asking again: a
 * vantage the simulation could not check, or one this side could not name.
 * Long enough that sitting at the main menu is not a command per tick, short
 * enough that an alarm armed before a save loaded is live soon after it.
 */
const TRANSIENT_REARM_INTERVAL_MS = 10_000;

/**
 * How many arms in a row may go unanswered before this side stops asking and
 * says so. An arm lost in transit, or never sent because the link gave up on
 * it, is no answer at all rather than a refusal, so it is asked again; but an
 * arm that is never answered however often it is sent is not going to be, and
 * sending it every ten seconds for ever would leave the operator believing an
 * alarm is watched that nothing is watching.
 */
const MAX_UNANSWERED_ARMS = 5;

/**
 * `buildArmArgs`'s answer when the arm cannot be stated yet: no vantage has
 * been observed, or no vessel identity has arrived to name the craft.
 */
/** How many acknowledged ids are remembered. The mod replays only its latest fire, so old ones are never asked about. */
export const MAX_ACKNOWLEDGED_KEPT = 200;

const NOT_YET = Symbol("not-yet");

export const SCET_ROSTER_TOPIC = "alarm.activeList";
export const SCET_FIRED_TOPIC = "alarm.scet.fired";
export const SCET_ARM_COMMAND = "alarm.scet.arm";
export const SCET_DISARM_COMMAND = "alarm.scet.disarm";
export const SCET_PLAN_UPLOAD_COMMAND = "alarm.scet.plan.upload";

/**
 * The operator's comparison word as the contract's own member.
 *
 * The two lists are deliberately the same six, so an alarm armed on the command
 * vantage and the same alarm armed on the craft's clock mean the same thing and
 * can be checked against each other at zero delay. This is the one place they
 * have to meet.
 */
const THRESHOLD_OP_MEMBER: Readonly<Record<ThresholdOp, ScetAlarmThresholdOp>> =
  {
    ">": ScetAlarmThresholdOp.GreaterThan,
    ">=": ScetAlarmThresholdOp.GreaterThanOrEqual,
    "<": ScetAlarmThresholdOp.LessThan,
    "<=": ScetAlarmThresholdOp.LessThanOrEqual,
    "==": ScetAlarmThresholdOp.Equal,
    "!=": ScetAlarmThresholdOp.NotEqual,
  };

function readStoredIds(stored: unknown): Set<string> {
  return new Set(
    Array.isArray(stored)
      ? stored.filter((id): id is string => typeof id === "string")
      : [],
  );
}

export interface ScetAlarmBridgeContext {
  /**
   * The host's own jobs connection, which the bridge arms and reads the roster
   * through, and the session whose centre a command-vantage alarm is armed at.
   * Omitted on a screen that holds none, where the bridge uses whichever
   * client is mounted.
   */
  hostJobs?: HostJobs;
  /** The host's current alarm list, read live so the bridge never holds a stale copy. */
  getAlarms(): readonly Alarm[];
  /**
   * The simulation fired an alarm of this list at `firedAtUt` and the warp is
   * already stopped. `actionsWithheld` says its onboard actions did not run
   * because the craft being flown was not the one they were for. Must be
   * idempotent: the notice is replayed to a reconnecting client on purpose.
   */
  onFired(id: string, firedAtUt: number, actionsWithheld: boolean): void;
  /**
   * The simulation fired an alarm this list does not hold, armed by another
   * screen or by an Uplink for itself. That screen latches it; this one only
   * needs to announce it. Idempotent for the same reason `onFired` is.
   */
  onForeignFired(id: string, firedAtUt: number): void;
  /**
   * The simulation refused to arm this alarm, and said why in its own words.
   *
   * The refusal is the only way a client learns that a Topic is not addressable
   * there: the table of what a threshold can be read from lives in the mod and
   * is not published anywhere the picker could consult first. Carrying the
   * message rather than a flag is deliberate: it names the Topic, and the
   * operator picked the Topic.
   */
  onArmRefused(id: string, reason: string): void;
  /** Wall clock, injected so the retry interval is drivable from a test. */
  nowMs(): number;
  /**
   * Whether the loaded save is one this alarm was not made in: the simulation
   * refused its arm on those grounds (`true`), or has since accepted or holds
   * it (`false`). An alarm of another save is neither listed nor planned
   * against.
   */
  onOtherSave(id: string, otherSave: boolean): void;
  /** The roster row for this alarm names the save it was armed in, and the alarm did not yet. */
  onSaveLearned(id: string, save: string): void;
  /** The arm went through, so any refusal recorded against this id is stale. */
  onArmAccepted(id: string): void;
  /**
   * The ids this install has asked the mod to hold, kept across a reload so an
   * alarm deleted while the link was down is still retracted when it returns.
   */
  armedIds: {
    get(): readonly string[];
    set(ids: readonly string[]): void;
  };
  /** The ids of acknowledged fires, kept across a reload so a replayed notice stays read. */
  acknowledgedIds: {
    get(): readonly string[];
    set(ids: readonly string[]): void;
  };
  /** A roster frame arrived, so what the simulation holds may have changed. */
  onRoster(): void;
  /**
   * A load put these rows back on the roster, still to fire. Called before the
   * list is armed from the roster, so an alarm it takes back here is armed too.
   */
  onRestored(ids: ReadonlySet<string>): void;
  /**
   * The simulation cancelled these alarms because the player switched to
   * another craft. Called before the frame is reconciled, so an alarm dropped
   * here is not armed again.
   */
  onCancelled(ids: readonly string[]): void;
  /**
   * The player deleted these alarms' copies in the game's own alarm clock,
   * which deletes the alarms. Called before the frame is reconciled, like
   * {@link onCancelled}.
   */
  onDeletedInGame(ids: readonly string[]): void;
  /**
   * The player edited these alarms' copies in the game's own alarm clock, and
   * the simulation moved the alarms to match. Called before the frame is
   * reconciled.
   */
  onEditedInGame(edits: readonly EditedInGame[]): void;
}

/**
 * The client half of the alarm arm: has the simulation watch every alarm in
 * this list, and turns its fire notice into a local alarm transition. Nothing
 * on this side judges a condition.
 *
 * ## Why this reads raw frames rather than `useTelemetry`
 *
 * The notice is `DelayRole.TrueNow` on the mod, so it reaches the wire on the
 * tick it was captured rather than a signal delay later.
 *
 * The store honours the role (`warp-delay.characterise.test.ts` measures what
 * it buys), so the ordinary path would work. This still reads raw frames,
 * because `TelemetryClient.subscribe` delivers on arrival with no view clock in
 * the way, which is the right shape for a one-shot event: a fire notice is an
 * edge, and a view-time read of an edge can only ever miss one that fell
 * between two frames.
 *
 * ## Reconciliation, not a handshake
 *
 * The client's list is the authority for which alarms exist: they live in its
 * own localStorage list, and every one crosses. On every roster
 * frame the bridge arms what the mod does not hold, and disarms what it holds
 * that this install once asked for and no pending alarm of ours accounts for
 * any more. It is self-healing: after a quickload the mod publishes an empty
 * roster and the next reconcile re-arms everything.
 *
 * The roster is global, so it also carries alarms other screens armed: a
 * pilot's own list, an Uplink arming for itself. Those are left alone. An id
 * this install never asked for is one it knows nothing about, and its absence
 * from our list is not an instruction to delete it. Retracting on absence
 * alone had two screens disarming each other's alarms on every frame.
 */
export class ScetAlarmBridge {
  private readonly ctx: ScetAlarmBridgeContext;
  /*
   * The craft last seen reporting. With no active vessel the identity reads no
   * value, and an alarm set then is still about the craft just flown, not
   * whichever craft flies next.
   */
  private lastCraft: string | undefined;
  private unsubscribeClient: (() => void) | null = null;
  private unsubscribeRoster: (() => void) | null = null;
  private unsubscribeFired: (() => void) | null = null;
  /** The ids the mod last said it held. Empty before any roster frame has arrived. */
  private rosterIds: readonly string[] = [];
  /** The ids the mod last said it holds onboard actions for. */
  private rosterActing: ReadonlySet<string> = new Set();
  /** Every row of the last roster frame, as a readout states it. */
  private rosterAlarms: readonly ForeignScetAlarm[] = [];
  /** The ids the mod last said can never come due, because their craft is gone. */
  private rosterUnreachable: ReadonlySet<string> = new Set();
  private rosterGameCopies: ReadonlySet<number> = new Set();
  private rosterSeen = false;
  /** Each time alarm's name, time and count of edits made in the game, off the last roster frame. */
  private rosterEdits: ReadonlyMap<string, RosterEdit> = new Map();
  /**
   * Ids already commanded since the last roster frame, so a reconcile running
   * between frames does not re-send what is already in flight.
   *
   * Cleared on every roster frame rather than on the dispatch's own promise,
   * which makes the retry exactly one per frame: an arm the mod did receive is
   * on the next roster and drops out of the wanted diff, and one it did not is
   * re-sent once. A promise-keyed guard would instead retry forever on a
   * command that resolved but changed nothing.
   */
  private commandedSinceRoster = new Set<string>();
  /**
   * Ids the mod is owed an arm for, against the earliest moment worth asking.
   *
   * An arm that is never answered moves nothing: it cannot reach the mod's
   * roster, so no roster frame arrives and `commandedSinceRoster` is never
   * cleared, and the first attempt would be the last word until the operator
   * edited the alarm. Three things leave an arm unanswered: one that could not
   * be stated yet, one that could not be routed, and a refusal for a reason
   * that resolves by waiting. A permanent refusal is an answer and clears the
   * debt, since re-asking a settled question is noise on every tick for ever.
   *
   * Also how an alarm is armed whatever state it has reached. A new or edited
   * alarm is owed one even if its condition already holds and it fired on the
   * tick that created it, which is exactly the alarm that must not be left
   * unwatched; and an edited one is owed one even though the mod holds its id,
   * because what the mod holds is the condition that was replaced.
   */
  private owed = new Map<string, number>();
  /** The revision of the last plan upload sent to each craft of each save. A refused one is only worth sending again while it is still the last. */
  private readonly uploadRevisions = new Map<string, number>();
  /** Plan uploads refused for the moment they were sent in, by save and craft, each with the earliest time worth sending it again. */
  private readonly owedUploads = new Map<
    string,
    { args: PlanUploadArgs; at: number }
  >();
  /** Arms sent in a row with no answer, per id; reset by any answer. */
  private unanswered = new Map<string, number>();
  /**
   * Ids with a settled outcome for their current condition: refused for a
   * reason waiting cannot change, or given up on after too many unanswered
   * arms. Not armed again until the alarm is edited, so a roster frame that
   * clears the in-flight guard does not re-send a question already answered.
   */
  private settled = new Set<string>();
  /**
   * The ids this install has asked the mod to hold and not yet seen leave its
   * roster: the only ids a reconcile may disarm unasked.
   */
  private readonly armedIds: Set<string>;
  /**
   * Every id this list has held since the page loaded, kept after the alarm
   * leaves it. A fire notice is replayed to a reconnecting client, and one for
   * an alarm this list acknowledged is a repeat, not another screen's alarm.
   */
  private readonly heldIds = new Set<string>();

  /**
   * Alarms the operator acknowledged after they fired, this list's own and
   * other screens'. Kept across a reload, because the mod replays its last fire
   * notice to every new connection. An id leaves when the mod holds it unfired
   * again, so that its next fire is announced.
   */
  private readonly dismissed: Set<string>;

  /** The dismissed alarms a load has put back on the roster since, that this list did not take back. */
  private readonly broughtBack = new Set<string>();
  /** The ids the last roster frame held as put back by a load and still to fire. */
  private restoredToFire: ReadonlySet<string> = new Set();
  private disposed = false;

  constructor(ctx: ScetAlarmBridgeContext) {
    this.ctx = ctx;
    this.armedIds = readStoredIds(ctx.armedIds.get());
    this.dismissed = readStoredIds(ctx.acknowledgedIds.get());
  }

  /**
   * Subscribe to the mod's roster and fire notice. Separate from construction
   * because the notice is replayed synchronously on subscribe, and what it
   * calls back into must already hold this bridge.
   */
  start(): void {
    if (this.disposed || this.unsubscribeClient) return;
    this.unsubscribeClient = this.ctx.hostJobs
      ? this.ctx.hostJobs.onClientChange(() => this.bind())
      : subscribeActiveTelemetryClient(() => this.bind());
    this.bind();
  }

  /** The mod is owed an arm for this alarm's current condition, as soon as it can be made. */
  owe(alarm: Alarm): void {
    this.owed.set(alarm.id, 0);
    this.commandedSinceRoster.delete(alarm.id);
    this.unanswered.delete(alarm.id);
    this.settled.delete(alarm.id);
  }

  /** The operator acknowledged this alarm after it fired. */
  acknowledged(id: string): void {
    this.dismissed.add(id);
    this.saveDismissed();
  }

  private saveDismissed(): void {
    this.ctx.acknowledgedIds.set(
      [...this.dismissed].slice(-MAX_ACKNOWLEDGED_KEPT),
    );
  }

  /** Forget the acknowledgement of an alarm the roster holds unfired again. */
  private forgetAcknowledgedRearms(): void {
    let changed = false;
    for (const row of this.rosterAlarms) {
      if (row.state !== "fired" && this.dismissed.delete(row.id)) {
        changed = true;
      }
    }
    if (changed) this.saveDismissed();
  }

  /** Drop any arm still owed for this alarm, for one that is not to be armed again. */
  release(id: string): void {
    this.owed.delete(id);
    this.unanswered.delete(id);
  }

  /**
   * Whether the mod holds this alarm, and therefore whether it will stop the
   * warp when the alarm comes due.
   *
   * The mod's own statement off its roster: an arm it refused, or one not
   * made yet, is absent. Undefined before the first roster frame, when what it
   * holds is not known at all.
   */
  holdsAlarm(id: string): boolean | undefined {
    if (!this.rosterSeen) return undefined;
    return this.rosterIds.includes(id);
  }

  /** Whether the mod does not hold this alarm yet and an arm for it is still owed or unanswered by the roster. */
  awaitsHolding(id: string): boolean {
    if (this.holdsAlarm(id) !== false || this.settled.has(id)) return false;
    return this.owed.has(id) || this.commandedSinceRoster.has(id);
  }

  /**
   * Whether the mod holds this alarm's `onFire` actions and runs them itself in
   * the frame it fires. The mod's own statement off the roster, like
   * {@link holdsAlarm}: sending them from here as well would act on the craft
   * twice, the second time a signal delay late.
   */
  actsAboard(id: string): boolean {
    return this.rosterActing.has(id);
  }

  /** The ids in the game's alarm clock of the copies the mod holds of its roster's alarms. */
  gameCopyIds(): readonly number[] {
    return [...this.rosterGameCopies];
  }

  /** The ids the mod holds as unreachable, off its roster. */
  unreachableIds(): readonly string[] {
    return [...this.rosterUnreachable];
  }

  /**
   * The instant each alarm that follows a Topic is currently waiting for, by
   * alarm id, as the mod last read it. Absent for an alarm whose Topic has not
   * given one yet.
   */
  followedInstants(): ReadonlyMap<string, number> {
    const out = new Map<string, number>();
    for (const row of this.rosterAlarms) {
      if (row.condition?.kind === "instant" && row.condition.ut > 0) {
        out.set(row.id, row.condition.ut);
      }
    }
    return out;
  }

  /** The roster's alarms that the client's own list does not hold. */
  foreignAlarms(): readonly ForeignScetAlarm[] {
    const ours = new Set(this.ctx.getAlarms().map((alarm) => alarm.id));
    return this.rosterAlarms.filter((row) => !ours.has(row.id));
  }

  /**
   * Push the mod's roster towards the client's list.
   *
   * Called on every roster frame and after any change to the alarm list. Does
   * nothing until a roster frame has arrived: before that the mod's holdings
   * are unknown, and arming against an unknown roster would re-send every alarm
   * on every tick.
   */
  reconcile(): void {
    if (this.disposed) return;
    for (const { args, at } of [...this.owedUploads.values()]) {
      if (this.ctx.nowMs() >= at) this.upload(args);
    }
    if (!this.rosterSeen) return;

    for (const alarm of this.ctx.getAlarms()) this.heldIds.add(alarm.id);
    const wanted = new Map<string, Alarm>();
    for (const alarm of this.ctx.getAlarms()) {
      /* A PENDING alarm, or one still owed its arm. An alarm that fired after
         the mod was told must not be re-armed when a timeline reset drops the
         roster: its condition is in the past, so it would fire again at once. */
      /* A plan's alarms reach the craft whole, in an upload, and are never armed one by one. */
      if (alarm.owner) continue;
      if (alarm.state === "pending" || this.owed.has(alarm.id)) {
        wanted.set(alarm.id, alarm);
      }
    }
    for (const id of this.owed.keys()) {
      if (!wanted.has(id)) this.owed.delete(id);
    }

    const held = new Set(this.rosterIds);
    const before = this.armedIds.size;
    let forgot = false;
    for (const id of wanted.keys()) this.armedIds.add(id);
    for (const id of this.rosterIds) {
      if (
        !wanted.has(id) &&
        this.armedIds.has(id) &&
        !this.commandedSinceRoster.has(id)
      ) {
        this.commandedSinceRoster.add(id);
        this.disarm(id);
      }
    }
    /* Forgotten once off the roster, but not while a command is in flight: an
       arm that lands after its alarm was deleted must still be ours to retract. */
    for (const id of this.armedIds) {
      if (
        !wanted.has(id) &&
        !held.has(id) &&
        !this.commandedSinceRoster.has(id)
      ) {
        this.armedIds.delete(id);
        forgot = true;
      }
    }
    if (forgot || this.armedIds.size !== before) {
      this.ctx.armedIds.set([...this.armedIds]);
    }
    for (const [id, alarm] of wanted) {
      if (this.commandedSinceRoster.has(id) || this.settled.has(id)) continue;
      const owedAt = this.owed.get(id);
      if (owedAt === undefined && held.has(id)) continue;
      if (owedAt !== undefined && this.ctx.nowMs() < owedAt) continue;
      this.commandedSinceRoster.add(id);
      this.arm(alarm);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribeClient?.();
    this.unsubscribeClient = null;
    this.unbindTopics();
  }

  /**
   * Send a command on the host's jobs connection, or on the mounted client where
   * the screen holds none. With a jobs connection configured but not yet open
   * the command is not routed: falling back to the mounted client would send it
   * from wherever the screen's picker stands.
   */
  private dispatch(command: string, args: unknown) {
    const { hostJobs } = this.ctx;
    if (!hostJobs) return dispatchActiveCommandTopic(command, args);
    const client = hostJobs.commandClient();
    return client
      ? dispatchActiveCommandTopic(command, args, client)
      : ({ routed: false } as const);
  }

  /**
   * Arm one alarm on the mod. Arming an id the mod already holds replaces it,
   * so an edit needs no disarm-then-arm to race.
   */
  /** The craft reporting now, or the one last seen when none is. */
  private currentCraft(): string | undefined {
    this.lastCraft = getVesselIdentity()?.vesselId ?? this.lastCraft;
    return this.lastCraft;
  }

  arm(alarm: Alarm): void {
    const armed = this.buildArmArgs(alarm);
    if (armed === NOT_YET) {
      this.askAgainLater(alarm.id);
      return;
    }
    const outcome = this.dispatch(SCET_ARM_COMMAND, {
      ...armed,
      save: alarm.save ?? "",
      /* An alarm a plan step armed is an instruction to the craft, not something to be told of, so it leaves the warp alone. Absent is today's behaviour. */
      ...(alarm.owner ? { stopsWarp: false } : {}),
    });
    if (!outcome.routed) {
      logger.warn("alarm-host: SCET arm not routed", { id: alarm.id });
      this.askAgainLater(alarm.id);
      return;
    }
    /* Held off while the command is in flight: the roster frame that shows it
       held can arrive before the answer does, and a debt still due then would
       send it again. */
    if (this.owed.has(alarm.id)) {
      this.owed.set(alarm.id, this.ctx.nowMs() + TRANSIENT_REARM_INTERVAL_MS);
    }
    void outcome.settled.then((refusal) => {
      if (this.disposed) return;
      if (refusal === undefined) {
        this.owed.delete(alarm.id);
        this.unanswered.delete(alarm.id);
        this.ctx.onOtherSave(alarm.id, false);
        this.ctx.onArmAccepted(alarm.id);
        return;
      }
      /* Lost in transit, or never sent because the link gave up on it: nobody
         decided anything, so it is not a refusal and nothing about the alarm is
         wrong. Asked again, up to a point. */
      if (
        refusal.code === COMMAND_LOST ||
        refusal.code === FaultCode.Undelivered
      ) {
        this.noAnswer(alarm, refusal.message);
        return;
      }
      this.unanswered.delete(alarm.id);
      /* The mod's own words when it quoted the game, which name the Topic or
         the vantage the operator picked. `message` is built from the code and
         names only the command, so it reads identically for every refusal of
         the arm and tells an operator nothing about their alarm. */
      const reason = refusal.detail ?? refusal.message;
      if (refusal.errorCode === CommandErrorCode.WrongState) {
        /* The loaded save is not the one this alarm was made in. Nothing about
           the alarm is wrong, so it is kept and not shown as refused; it is
           asked again on the slow cadence, which is how it comes back live
           when its own save is loaded again. */
        this.askAgainLater(alarm.id);
        this.ctx.onOtherSave(alarm.id, true);
        logger.debug("alarm-host: alarm belongs to another save", {
          id: alarm.id,
          reason,
        });
        return;
      }
      if (refusal.errorCode === CommandErrorCode.NotClearToProceed) {
        /* Nothing about the alarm is wrong: the simulation has not been told
           what places exist yet, which is the main menu and the ticks before
           the first capture. Asked again on a slow cadence rather than every
           tick, because that window lasts as long as the operator leaves it.

           Never surfaced, whoever latches the alarm. A refusal on record hands
           the latch back to this side and puts a row in front of the operator,
           and neither is true of an answer that is only about the moment. */
        this.askAgainLater(alarm.id);
        logger.debug("alarm-host: arm deferred until places are known", {
          id: alarm.id,
          reason,
        });
        return;
      }
      this.owed.delete(alarm.id);
      this.settled.add(alarm.id);
      /* The mod is the authority on what it can read, and this is the first
         moment this side could have known. Reported with the mod's own words
         rather than a sentence of ours: the message names the Topic the
         operator chose, and a paraphrase would have to keep a second copy of a
         table we deliberately do not hold. */
      logger.warn("alarm-host: arm refused", {
        id: alarm.id,
        code: refusal.errorCode,
        reason,
      });
      this.ctx.onArmRefused(alarm.id, reason);
    });
  }

  /**
   * One more arm with no answer. Asked again on the slow cadence until
   * {@link MAX_UNANSWERED_ARMS} have gone unanswered in a row, and then given
   * up on and said to the operator, since that alarm will now never fire.
   */
  private noAnswer(alarm: Alarm, message: string): void {
    const count = (this.unanswered.get(alarm.id) ?? 0) + 1;
    if (count < MAX_UNANSWERED_ARMS) {
      this.unanswered.set(alarm.id, count);
      this.askAgainLater(alarm.id);
      return;
    }
    this.unanswered.delete(alarm.id);
    this.owed.delete(alarm.id);
    this.settled.add(alarm.id);
    const reason = `the simulation never answered ${count} requests to watch this alarm`;
    logger.warn("alarm-host: arm never answered", {
      id: alarm.id,
      attempts: count,
      message,
    });
    this.ctx.onArmRefused(alarm.id, reason);
  }

  /** Owe this arm again after the transient interval, and let the reconcile send it. */
  private askAgainLater(id: string): void {
    this.owed.set(id, this.ctx.nowMs() + TRANSIENT_REARM_INTERVAL_MS);
    this.commandedSinceRoster.delete(id);
  }

  /**
   * Sends a plan to the craft. It rides the signal delay and replaces the plan
   * the craft holds whole when it arrives; a lost upload is not sent again
   * here, since the next change to the plan sends the whole of it. One refused
   * as the game changes vessel is sent again, unless a newer upload has gone to
   * the same craft since: the craft holds one plan, and the older one would
   * take the newer one's place.
   */
  upload(args: PlanUploadArgs): void {
    const key = `${args.save}/${args.vessel}`;
    this.owedUploads.delete(key);
    this.uploadRevisions.set(key, args.revision);
    const outcome = this.dispatch(SCET_PLAN_UPLOAD_COMMAND, args);
    if (!outcome.routed) {
      logger.warn("alarm-host: plan upload not routed", { plan: args.plan });
      return;
    }
    void outcome.settled.then((refusal) => {
      if (refusal === undefined || this.disposed) return;
      logger.warn("alarm-host: plan upload refused", {
        plan: args.plan,
        code: refusal.errorCode,
        reason: refusal.detail ?? refusal.message,
      });
      /* Sent in the middle of a vessel switch or a load, so nobody decided anything about the plan. */
      if (
        refusal.errorCode === CommandErrorCode.WrongState &&
        this.uploadRevisions.get(key) === args.revision
      ) {
        this.owedUploads.set(key, {
          args,
          at: this.ctx.nowMs() + TRANSIENT_REARM_INTERVAL_MS,
        });
      }
    });
  }

  /** Disarm one alarm on the mod. Harmless for an id it does not hold. */
  disarm(id: string): void {
    const outcome = this.dispatch(SCET_DISARM_COMMAND, { id });
    if (!outcome.routed) {
      logger.warn("alarm-host: SCET disarm not routed", { id });
      return;
    }
    void outcome.settled;
  }

  /**
   * The `alarm.scet.arm` arguments for one alarm, or `NOT_YET` when they cannot
   * be stated honestly yet: a command-vantage alarm before any frame has named
   * the place this screen commands from, or a craft-scoped Topic before any
   * vessel identity has arrived. Both are the first moments of a connection.
   *
   * A refusal to guess: an arm carrying the wrong subject or place is accepted
   * and then never fires, which is the one outcome an alarm must not have.
   */
  private buildArmArgs(alarm: Alarm): Record<string, unknown> | typeof NOT_YET {
    const trigger = alarm.trigger;
    /* Where the simulation reads this alarm. Empty is sent for a SCET alarm and
       the mod resolves it to the alarm's own subject, which is what a SCET alarm
       has always been read at. A command-vantage alarm names the place this
       screen is commanding from, so the mod compares against the readings that
       place has actually been sent: the centre it chose, or until it chooses,
       the one the mod stamped its frames with. */
    const { hostJobs } = this.ctx;
    const client = hostJobs ? undefined : getActiveTelemetryClient();
    const vantage = isAtSubjectVantage(trigger)
      ? ""
      : hostJobs
        ? hostJobs.alarmVantage()
        : (client?.selectedVantage ?? client?.observedVantage ?? "");
    if (!isAtSubjectVantage(trigger) && vantage === "") return NOT_YET;
    if (trigger.kind === "time") {
      const craft = this.currentCraft();
      return {
        id: alarm.id,
        name: alarm.name,
        vantage,
        // A time condition is about the game's own clock, so it names no craft.
        subject: "game",
        condition: {
          kind: ScetAlarmConditionKind.Time,
          ut: trigger.ut,
          leadSeconds: trigger.leadSeconds,
        },
        /* Its actions name the craft being flown as it is armed, so a switch
           before the fire withholds them rather than landing them elsewhere.
           With no craft to name they stay on this screen, which sends them from
           the ground; the alarm itself is armed either way. */
        ...(craft ? aboard(alarm, `vessel:${craft}`) : NO_ONBOARD_ACTIONS),
      };
    }
    if (trigger.kind === "instant") {
      const subject = subjectFor(trigger.topic, this.currentCraft());
      if (subject === null) {
        logger.warn("alarm-host: instant alarm has no subject yet", {
          id: alarm.id,
          topic: trigger.topic,
        });
        return NOT_YET;
      }
      return {
        id: alarm.id,
        name: alarm.name,
        vantage,
        subject,
        ...aboard(alarm, subject),
        condition: {
          kind: ScetAlarmConditionKind.TopicInstant,
          topic: trigger.topic,
          fieldPath: trigger.fieldPath,
          leadSeconds: trigger.leadSeconds,
        },
      };
    }
    if (trigger.kind === "contract-parameter") {
      /* Career bookkeeping belongs to the save rather than to any craft, so it
         is read at the game's own subject, the same way funds are. */
      return {
        id: alarm.id,
        name: alarm.name,
        vantage,
        subject: "game",
        ...NO_ONBOARD_ACTIONS,
        condition: {
          kind: ScetAlarmConditionKind.ContractParameter,
          contractId: trigger.contractId,
          parameterTitle: trigger.parameterTitle,
          targetState:
            trigger.targetState === "Failed"
              ? KspParameterState.Failed
              : KspParameterState.Complete,
          sustainSeconds: trigger.sustainSeconds,
        },
      };
    }
    const subject = subjectFor(trigger.topic, this.currentCraft());
    if (subject === null) {
      logger.warn("alarm-host: threshold has no subject yet", {
        id: alarm.id,
        topic: trigger.topic,
      });
      return NOT_YET;
    }
    return {
      id: alarm.id,
      name: alarm.name,
      vantage,
      subject,
      ...aboard(alarm, subject),
      condition: {
        kind: ScetAlarmConditionKind.Threshold,
        topic: trigger.topic,
        fieldPath: trigger.fieldPath,
        op: THRESHOLD_OP_MEMBER[trigger.op],
        threshold: trigger.value,
        sustainSeconds: trigger.sustainSeconds,
      },
    };
  }

  /**
   * The time alarms whose roster row says the player edited their copy in the
   * game more times than this list has taken. The row's name and time are then
   * the player's, and this list takes them.
   */
  private editsMadeInGame(): EditedInGame[] {
    const edits: EditedInGame[] = [];
    for (const alarm of this.ctx.getAlarms()) {
      if (alarm.trigger.kind !== "time" || this.owed.has(alarm.id)) continue;
      const row = this.rosterEdits.get(alarm.id);
      if (row === undefined || row.edits <= (alarm.gameEditsSeen ?? 0))
        continue;
      edits.push({
        id: alarm.id,
        name: row.name,
        ut: row.ut,
        edits: row.edits,
      });
    }
    return edits;
  }

  /**
   * A load put these alarms back on the roster as the save held them. This
   * list is the one the operator edits, so each it holds is armed again with
   * its own name and time, once the player's edits in the game are taken.
   */
  private oweRestored(ids: ReadonlySet<string>): void {
    if (ids.size === 0) return;
    for (const alarm of this.ctx.getAlarms()) {
      if (
        ids.has(alarm.id) &&
        alarm.state === "pending" &&
        !this.owed.has(alarm.id)
      ) {
        this.owed.set(alarm.id, 0);
      }
    }
  }

  /**
   * Point the topic subscriptions at whichever `TelemetryProvider` is mounted
   * now. The roster is forgotten across the swap: a new connection's roster is
   * a fact about the mod behind it, not about the one that went away.
   */
  private bind(): void {
    if (this.disposed) return;
    this.unbindTopics();
    const client = this.ctx.hostJobs
      ? this.ctx.hostJobs.client
      : getActiveTelemetryClient();
    if (!client) return;
    this.unsubscribeRoster = client.subscribe(SCET_ROSTER_TOPIC, (payload) => {
      this.rosterIds = readRosterIds(payload);
      this.rosterActing = readActingIds(payload);
      this.rosterUnreachable = readUnreachableIds(payload);
      this.rosterGameCopies = readGameCopyIds(payload);
      this.rosterAlarms = readRosterAlarms(payload);
      this.rosterEdits = readRosterEdits(payload);
      this.rosterSeen = true;
      this.commandedSinceRoster.clear();
      for (const row of this.rosterAlarms) this.ctx.onOtherSave(row.id, false);
      this.learnSaves(payload);
      const cancelled = readIdsInState(payload, ScetAlarmState.Cancelled);
      if (cancelled.length > 0) this.ctx.onCancelled(cancelled);
      const deleted = readIdsInState(payload, ScetAlarmState.DeletedInGame);
      if (deleted.length > 0) this.ctx.onDeletedInGame(deleted);
      const edited = this.editsMadeInGame();
      if (edited.length > 0) this.ctx.onEditedInGame(edited);
      const restored = readRestoredIds(payload);
      const toFire = new Set(
        this.rosterAlarms
          .filter((row) => row.state === "armed" && restored.has(row.id))
          .map((row) => row.id),
      );
      /* Only a row a load has just put back: one already read as restored can be deleted here before its disarm lands. */
      const arrived = new Set(
        [...toFire].filter((id) => !this.restoredToFire.has(id)),
      );
      this.restoredToFire = toFire;
      if (arrived.size > 0) this.ctx.onRestored(arrived);
      const ours = new Set(this.ctx.getAlarms().map((alarm) => alarm.id));
      for (const id of restored) {
        if (this.dismissed.has(id) && !ours.has(id)) this.broughtBack.add(id);
      }
      this.forgetAcknowledgedRearms();
      this.oweRestored(restored);
      this.latchFiredRows();
      this.reconcile();
      this.ctx.onRoster();
    });
    this.unsubscribeFired = client.subscribe(SCET_FIRED_TOPIC, (payload) => {
      const notice = readFiredNotice(payload);
      if (!notice) return;
      if (this.ctx.getAlarms().some((alarm) => alarm.id === notice.id)) {
        this.ctx.onFired(notice.id, notice.firedAtUt, notice.actionsWithheld);
        return;
      }
      const known =
        this.heldIds.has(notice.id) ||
        this.armedIds.has(notice.id) ||
        this.dismissed.has(notice.id);
      if (known && !this.broughtBack.has(notice.id)) return;
      this.broughtBack.delete(notice.id);
      if (this.dismissed.delete(notice.id)) this.saveDismissed();
      this.ctx.onForeignFired(notice.id, notice.firedAtUt);
    });
  }

  /**
   * Latch every alarm of this list that the roster holds as fired.
   *
   * The fire notice is a sticky last value, so a screen that was away while
   * several alarms fired is replayed only the latest of them. The roster keeps
   * every fired row until it is disarmed, so reading the fire off it as well is
   * what leaves no alarm of this list unannounced after a reconnect. An alarm
   * owed an arm is skipped: the row describes the condition it replaced.
   */
  private latchFiredRows(): void {
    const ours = new Set(this.ctx.getAlarms().map((alarm) => alarm.id));
    for (const row of this.rosterAlarms) {
      if (row.state !== "fired" || row.firedAtUt == null) continue;
      if (!ours.has(row.id) || this.owed.has(row.id)) continue;
      this.ctx.onFired(row.id, row.firedAtUt, false);
    }
  }

  /** Give each alarm of this list that has no save the one its roster row names. */
  private learnSaves(payload: unknown): void {
    if (!Array.isArray(payload)) return;
    const ours = new Map(this.ctx.getAlarms().map((a) => [a.id, a]));
    for (const row of payload) {
      const id = readId(row);
      if (id === null || typeof row !== "object" || row === null) continue;
      const save: unknown = Reflect.get(row, "save");
      const alarm = ours.get(id);
      if (alarm && !alarm.save && typeof save === "string" && save !== "") {
        this.ctx.onSaveLearned(id, save);
      }
    }
  }

  private unbindTopics(): void {
    this.unsubscribeRoster?.();
    this.unsubscribeRoster = null;
    this.unsubscribeFired?.();
    this.unsubscribeFired = null;
    this.rosterIds = [];
    this.rosterActing = new Set();
    this.rosterUnreachable = new Set();
    this.rosterGameCopies = new Set();
    this.rosterAlarms = [];
    this.rosterEdits = new Map();
    this.rosterSeen = false;
    this.commandedSinceRoster.clear();
    /* A new connection is a new simulation to ask, so every debt is due now. */
    for (const id of this.owed.keys()) this.owed.set(id, 0);
  }
}

/**
 * What a threshold on `topic` is about, in the vocabulary `meta.source` uses:
 * `"vessel:<guid>"` for a craft, `"game"` for the simulation as a whole. Null
 * when it is about a craft and no identity has arrived to name one.
 *
 * Decided from the Topic's own namespace rather than from a list of which
 * Topics are craft-scoped. A list would be a second copy of something the mod
 * already knows, and the namespace is not a proxy for the answer: a Topic under
 * `vessel.` is a reading of a vessel, which is exactly what the stamp records.
 * The guid is the one the contract points at for this. `VesselIdentity
 * .vesselId` is documented as the currency of the `"vessel:<guid>"` stamp.
 *
 * The identity read is a signal delay old, and that is right rather than a
 * compromise: the craft the operator is looking at is the craft they mean.
 */
function subjectFor(
  topic: string,
  vesselId: string | undefined,
): string | null {
  if (!topic.startsWith("vessel.")) return "game";
  return vesselId ? `vessel:${vesselId}` : null;
}

/**
 * An operator's saved group id as the contract's typed action, or null for one
 * that has no onboard form. A custom group is `AG<index>` and crosses as its
 * index; a stock singleton crosses as its own kind, so no name reaches the wire
 * and a custom group a player called "Stage" cannot be read as staging.
 */
const STOCK_ONBOARD: Readonly<Record<string, ScetAlarmActionKind>> = {
  Stage: ScetAlarmActionKind.Stage,
  SAS: ScetAlarmActionKind.Sas,
  RCS: ScetAlarmActionKind.Rcs,
  Light: ScetAlarmActionKind.Lights,
  Gear: ScetAlarmActionKind.Gear,
  Brake: ScetAlarmActionKind.Brakes,
  Abort: ScetAlarmActionKind.Abort,
};

function onboardAction(fx: AlarmFireAction): ScetAlarmAction | null {
  const custom = /^AG(\d+)$/.exec(fx.action);
  if (custom) {
    const group = Number(custom[1]);
    return group >= 1 ? { kind: ScetAlarmActionKind.ActionGroup, group } : null;
  }
  const kind = STOCK_ONBOARD[fx.action];
  return kind === undefined ? null : { kind, group: 0 };
}

/**
 * What an arm states when no action runs aboard. Both fields are required by
 * the command, so an alarm with nothing to run still sends them, empty: an
 * empty `actsOn` resolves to the alarm's own subject.
 */
const NO_ONBOARD_ACTIONS: { onFire: ScetAlarmAction[]; actsOn: string } = {
  onFire: [],
  actsOn: "",
};

/**
 * The `onFire` and `actsOn` arm fields for an alarm whose actions run aboard,
 * or both empty. All or none: a list the craft can run only part of stays with
 * this screen whole, so the operator's order is never split across two places
 * a signal delay apart.
 */
function aboard(
  alarm: Alarm,
  actsOn: string,
): { onFire: ScetAlarmAction[]; actsOn: string } {
  if (!alarm.onFire?.length || !actionsRunAboard(alarm.trigger)) {
    return NO_ONBOARD_ACTIONS;
  }
  const onFire: ScetAlarmAction[] = [];
  for (const fx of alarm.onFire) {
    const action = onboardAction(fx);
    if (action === null) return NO_ONBOARD_ACTIONS;
    onFire.push(action);
  }
  return { onFire, actsOn };
}

/** The ids of the roster rows whose craft is gone, so they can never come due. */
function readUnreachableIds(payload: unknown): ReadonlySet<string> {
  const ids = new Set<string>();
  if (!Array.isArray(payload)) return ids;
  for (const row of payload) {
    const id = readId(row);
    if (
      id !== null &&
      typeof row === "object" &&
      row !== null &&
      "state" in row &&
      row.state === ScetAlarmState.Unreachable
    ) {
      ids.add(id);
    }
  }
  return ids;
}

/** The ids of the roster rows in `state`. */
function readIdsInState(
  payload: unknown,
  state: ScetAlarmState,
): readonly string[] {
  if (!Array.isArray(payload)) return [];
  const ids: string[] = [];
  for (const row of payload) {
    const id = readId(row);
    if (
      id !== null &&
      typeof row === "object" &&
      row !== null &&
      "state" in row &&
      row.state === state
    ) {
      ids.push(id);
    }
  }
  return ids;
}

/** The ids of the roster rows that hold onboard actions. */
function readActingIds(payload: unknown): ReadonlySet<string> {
  const ids = new Set<string>();
  if (!Array.isArray(payload)) return ids;
  for (const row of payload) {
    const id = readId(row);
    if (
      id !== null &&
      typeof row === "object" &&
      row !== null &&
      "onFire" in row &&
      Array.isArray(row.onFire) &&
      row.onFire.length > 0
    ) {
      ids.add(id);
    }
  }
  return ids;
}

/**
 * The ids on a roster frame. Only the ids: everything else on a row is for a
 * readout, and this side's job is deciding what to arm and what to drop.
 */
function readRosterIds(payload: unknown): readonly string[] {
  if (!Array.isArray(payload)) return [];
  const ids: string[] = [];
  for (const row of payload) {
    const id = readId(row);
    if (id !== null) ids.push(id);
  }
  return ids;
}

const THRESHOLD_OP_OF_MEMBER = new Map<number, ThresholdOp>(
  (Object.keys(THRESHOLD_OP_MEMBER) as ThresholdOp[]).map((op) => [
    THRESHOLD_OP_MEMBER[op],
    op,
  ]),
);

/** The ids of the roster rows that came back from a save and that no client has armed again. */
function readRestoredIds(payload: unknown): ReadonlySet<string> {
  const ids = new Set<string>();
  if (!Array.isArray(payload)) return ids;
  for (const row of payload) {
    const id = readId(row);
    if (
      id !== null &&
      typeof row === "object" &&
      row !== null &&
      "restored" in row &&
      row.restored === true
    ) {
      ids.add(id);
    }
  }
  return ids;
}

/** The game alarm ids of the copies the mod holds of its roster's alarms. */
function readGameCopyIds(payload: unknown): ReadonlySet<number> {
  const ids = new Set<number>();
  if (!Array.isArray(payload)) return ids;
  for (const row of payload) {
    if (
      typeof row === "object" &&
      row !== null &&
      "gameAlarmId" in row &&
      typeof row.gameAlarmId === "number"
    ) {
      ids.add(row.gameAlarmId);
    }
  }
  return ids;
}

interface RosterEdit {
  name: string;
  ut: number;
  edits: number;
}

/** The rows of a roster frame that are armed time alarms, with their count of edits made in the game. */
function readRosterEdits(payload: unknown): ReadonlyMap<string, RosterEdit> {
  const rows = new Map<string, RosterEdit>();
  if (!Array.isArray(payload)) return rows;
  for (const row of payload) {
    const id = readId(row);
    if (id === null || typeof row !== "object" || row === null) continue;
    if (Reflect.get(row, "state") !== ScetAlarmState.Armed) continue;
    const condition: unknown = Reflect.get(row, "condition");
    if (typeof condition !== "object" || condition === null) continue;
    if (Reflect.get(condition, "kind") !== ScetAlarmConditionKind.Time)
      continue;
    const ut = readWireUt(Reflect.get(condition, "ut"));
    const name: unknown = Reflect.get(row, "name");
    const edits = "gameEdits" in row ? readWireUt(row.gameEdits) : null;
    if (ut === null || typeof name !== "string" || edits === null) continue;
    rows.set(id, { name, ut, edits });
  }
  return rows;
}

/** A roster frame's rows, each as a readout states it; a row with no id is skipped. */
function readRosterAlarms(payload: unknown): readonly ForeignScetAlarm[] {
  if (!Array.isArray(payload)) return [];
  const rows: ForeignScetAlarm[] = [];
  for (const row of payload) {
    const id = readId(row);
    if (id === null || typeof row !== "object" || row === null) continue;
    const name: unknown = Reflect.get(row, "name");
    const armedBy: unknown = Reflect.get(row, "armedBy");
    const state: unknown = Reflect.get(row, "state");
    // Finished rather than held: nothing here can change it, and the list it belonged to has already dropped it.
    if (
      state === ScetAlarmState.Cancelled ||
      state === ScetAlarmState.DeletedInGame
    )
      continue;
    rows.push({
      id,
      name: typeof name === "string" ? name : "",
      armedBy: typeof armedBy === "string" ? armedBy : "",
      state:
        state === ScetAlarmState.Fired
          ? "fired"
          : state === ScetAlarmState.Unreachable
            ? "unreachable"
            : "armed",
      firedAtUt: readWireUt(Reflect.get(row, "firedAtUt")),
      condition: readRosterCondition(Reflect.get(row, "condition")),
      withheld: Reflect.get(row, "withheld") === true,
    });
  }
  return rows;
}

function readRosterCondition(raw: unknown): ForeignScetCondition | null {
  if (typeof raw !== "object" || raw === null) return null;
  const field = (key: string): unknown => Reflect.get(raw, key);
  switch (field("kind")) {
    case ScetAlarmConditionKind.Time: {
      const ut = readWireUt(field("ut"));
      return ut === null ? null : { kind: "time", ut };
    }
    case ScetAlarmConditionKind.Threshold: {
      const opMember = field("op");
      const op =
        typeof opMember === "number"
          ? THRESHOLD_OP_OF_MEMBER.get(opMember)
          : undefined;
      const threshold = field("threshold");
      const value =
        typeof threshold === "number" && Number.isFinite(threshold)
          ? threshold
          : null;
      const topic = field("topic");
      const fieldPath = field("fieldPath");
      if (
        typeof topic !== "string" ||
        typeof fieldPath !== "string" ||
        op === undefined ||
        value === null
      ) {
        return null;
      }
      return { kind: "threshold", topic, fieldPath, op, value };
    }
    case ScetAlarmConditionKind.TopicInstant: {
      const topic = field("topic");
      const fieldPath = field("fieldPath");
      if (typeof topic !== "string" || typeof fieldPath !== "string") {
        return null;
      }
      return {
        kind: "instant",
        topic,
        fieldPath,
        ut: readWireUt(field("ut")) ?? 0,
      };
    }
    case ScetAlarmConditionKind.ContractParameter: {
      const parameterTitle = field("parameterTitle");
      return typeof parameterTitle === "string"
        ? { kind: "contract-parameter", parameterTitle }
        : null;
    }
    default:
      return null;
  }
}

/**
 * A universal time off a raw alarm frame, or null for anything that is not a
 * finite one.
 *
 * Both shapes are accepted. A field the contract declares as a universal time
 * arrives as a `Value` once the unit wrap in `parseServerMessage` has keyed its
 * topic, and as the bare number where it has not, and a reader of raw frames
 * has to take either.
 */
function readWireUt(raw: unknown): number | null {
  const magnitude =
    typeof raw === "object" && raw !== null && "magnitude" in raw
      ? raw.magnitude
      : raw;
  return typeof magnitude === "number" && Number.isFinite(magnitude)
    ? magnitude
    : null;
}

/**
 * The `alarm.scet.fired` payload as this side needs it, or null for anything
 * that is not one.
 *
 * Checked field by field rather than asserted into a shape. The two fields are
 * the whole channel, so there is nothing an assertion would buy that a check
 * does not, and what arrives here is raw wire rather than anything this code
 * constructed.
 */
function readFiredNotice(payload: unknown): {
  id: string;
  firedAtUt: number;
  actionsWithheld: boolean;
} | null {
  const id = readId(payload);
  if (id === null) return null;
  if (typeof payload !== "object" || payload === null) return null;
  if (!("firedAtUt" in payload)) return null;
  const firedAtUt = readWireUt(payload.firedAtUt);
  if (firedAtUt === null) return null;
  return {
    id,
    firedAtUt,
    actionsWithheld:
      "actionsWithheld" in payload && payload.actionsWithheld === true,
  };
}

/** A non-empty `id` off an arbitrary wire object, or null. */
function readId(row: unknown): string | null {
  if (typeof row !== "object" || row === null) return null;
  if (!("id" in row)) return null;
  return typeof row.id === "string" && row.id !== "" ? row.id : null;
}
