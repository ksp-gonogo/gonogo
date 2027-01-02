import type { CommandWarning, RailTags, Value } from "@ksp-gonogo/sitrep-sdk";
import {
  CORE_ERROR_CODES,
  classifyCommandRejection,
  getControlChannel,
  railTagsForControlAxis,
} from "@ksp-gonogo/sitrep-sdk";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import {
  useTelemetryClientOptional,
  useTelemetryStoreOptional,
} from "./context";
import {
  COMMAND_HISTORY_MARGIN_SECONDS,
  type ControlRange,
  type ControlSample,
  deriveStrip,
  exceedsDeadband,
  type LoggedSample,
  MIN_DELAY_SECONDS,
  normalize01,
  recordSample,
} from "./control-stream-model";
import { readOneWaySeconds } from "./delay-authority";
import { useOwnCraftVantage } from "./own-craft-vantage";
import { useCommand } from "./use-command";
import { useFrameSelect, utNowOf } from "./use-frame-select";
import { useLatestValue } from "./use-stream";

/**
 * The magnitude of a readback field, whether or not it carries a unit.
 *
 * A control channel's read field is whatever the channel names, so it can be
 * a declared quantity (`vessel.control.throttle`, a ratio) or a bare number.
 */
function magnitudeOfMaybe(v: unknown): unknown {
  if (v !== null && typeof v === "object" && "magnitude" in v) {
    return (v as { magnitude: unknown }).magnitude;
  }
  return v;
}

/*
 * Only a send the mod never answered is worth repeating. An answer from the
 * mod (a refusal, or a drop at a relay) is the outcome of that value: sending
 * it again earns the same answer, ten times a second, and floods the wire.
 */
function neverReachedMod(err: unknown): boolean {
  const rejection = classifyCommandRejection(err);
  if (rejection.kind === "lost") return true;
  return rejection.kind === "failed" && CLIENT_FAULTS.has(rejection.code);
}

/** The faults this client mints about its own link, every one a send the mod never heard. */
const CLIENT_FAULTS: ReadonlySet<string> = new Set(
  CORE_ERROR_CODES.filter(
    (d) => d.kind === "fault" && d.origin === "client",
  ).map((d) => d.id),
);

/** The axes SAS flies. It never touches the throttle or the translation axes. */
const SAS_AXES: ReadonlySet<string> = new Set([
  "vessel.control.pitch",
  "vessel.control.yaw",
  "vessel.control.roll",
]);

/** Coalescing cadence: record one command + readback sample and (past the deadband) dispatch, at 10 Hz. */
const COALESCE_MS = 100;
/**
 * Skip a dispatch when the raw value moved less than this since the last
 * sent value, measured in the shared 0..1 band (both values normalised
 * before comparing, see `exceedsDeadband`), so the effective deadband is
 * the same fraction of visible travel on a "unit" (0..1) axis as on a
 * "signed" (-1..1) one.
 */
const DISPATCH_DEADBAND = 0.005;

export interface ControlStreamOptions {
  /** Human label for the axis (shown by the component). Defaults to the channel id's last segment. */
  label?: string;
  /** How the raw value maps into the shared 0..1 band. Default "unit" (throttle); pass "signed" for -1..1 axes. */
  range?: ControlRange;
  /**
   * Called once per actual dispatch (past the deadband, at most 10 Hz): the
   * PerfBudget seam. `@ksp-gonogo/sitrep-client` deliberately does not depend
   * on `@ksp-gonogo/core` (that would be a cycle: core imports this package,
   * see `websocket-transport.ts`'s `onStreamFrame` for the same shape), so
   * the `PerfBudget` itself lives in the consuming layer (`ControlDelayStream`
   * / `Navball`, which already depend on core) and records from this
   * callback, the same way `SitrepTelemetryProvider` wires `onStreamFrame`
   * to `SITREP_STREAM_BUDGET.record()`.
   */
  onDispatch?: () => void;
}

export interface ControlStream {
  id: string;
  label: string;
  /** One-way delay seconds; the strip spans 3x this. null / near-zero => the component renders nothing. */
  oneWaySeconds: number | null;
  /** Commanded path, now-left (age 0) to oldest (a little past the strip's 3T, for a readback that comes home late), values in the shared 0..1 band. */
  inTransit: ControlSample[];
  /** Confirmed readback samples, populated for age ~ 2T..3T, empty when the axis has no readback. */
  echo: ControlSample[];
  /** Current commanded value in the shared 0..1 band, or `null` while nothing has been commanded. */
  current: number | null;
  /**
   * What this entry is on the rail's three axes:
   * `railTagsForControlAxis(channel.writeCommand)`.
   *
   * Continuous because a held axis is a span, which is this hook's whole
   * subject; acked off what the command answers. So the strip is drawn because
   * the entry's properties say what it is, not because a widget handed the
   * datum to a graph that only draws one picture, which is what decided it
   * before, and which drew a discrete command as a continuous stream without
   * anything having claimed it was one.
   */
  tags: RailTags;
  /** What the mod said of this axis's inputs still on their way, one per distinct sentence. */
  warnings: CommandWarning[];
  /**
   * The newest input still queued for this axis by anyone at this command
   * centre, this screen included, as the raw value it set and the UT it was
   * sent at; `null` while nothing is queued.
   */
  queued: { atUt: number; value: number } | null;
  /** Sends the commanded value again on the next tick, even when it equals the value this screen last sent. */
  resend: () => void;
}

/* The newest measured one-way delay. Read as the number itself, since every report of it is a new object and most carry the figure already shown. */
function useLatestOneWaySeconds(): number | null {
  const client = useTelemetryClientOptional();
  const subscribe = useCallback(
    (onChange: () => void) =>
      client?.subscribe("comms.delay", onChange) ?? (() => {}),
    [client],
  );
  const read = useCallback(
    () => readOneWaySeconds(client?.getValue("comms.delay")),
    [client],
  );
  return useSyncExternalStore(subscribe, read);
}

interface QueuedInput {
  command: string;
  dispatchedAt: Value<"ut">;
  commandedValue?: number;
}

interface PendingQueueLike {
  pending: QueuedInput[];
}

const NO_WARNINGS: CommandWarning[] = [];

/**
 * The newest input queued for `command` by anyone at this command centre, this
 * screen included, as the value it set and when it was sent.
 */
function latestQueuedInput(
  queue: PendingQueueLike | undefined,
  command: string,
): LoggedSample | null {
  let latest: LoggedSample | null = null;
  for (const entry of queue?.pending ?? []) {
    if (entry.command !== command) continue;
    if (typeof entry.commandedValue !== "number") continue;
    const atUt = entry.dispatchedAt.magnitude;
    if (latest === null || atUt > latest.atUt) {
      latest = { atUt, value: entry.commandedValue };
    }
  }
  return latest;
}

/**
 * Span-based eviction for the derived-strip read path: drops samples older
 * than `span` (the delayed branch only, called from the `useMemo` below).
 * The MAX_SAMPLES cap itself is already enforced on every push by
 * `recordSample`, unconditionally, so it does not depend on this ever
 * running (see that function's doc for why: this branch is unreachable on
 * a direct/low-delay link, which is exactly the case that must still stay
 * bounded).
 */
function trimBySpan(ring: LoggedSample[], nowUt: number, span: number): void {
  while (ring.length > 0 && nowUt - ring[0].atUt > span) ring.shift();
}

/**
 * Dispatches `value` on the channel's delayed write half (coalesced at 10 Hz
 * with a deadband) and rolls the in-transit + confirmed-readback buffer for the
 * continuous sibling of `useCommand` + `InFlightList`. The echo is intrinsic:
 * the channel already knows its own readback topic/field (the
 * `ControlChannelHandle`), so no back-channel is wired at the call site. Returns
 * the derived stream `<ControlDelayStream>` draws. Degrades to an inert stream
 * (null delay, empty buffers) when the channel id is unknown or no provider is
 * mounted, so a widget on a direct link pays nothing.
 */
export function useControlStream(
  channelId: string,
  /**
   * The operator's commanded value, or `null` for no intent yet. `null` sends
   * nothing and logs no command sample: a stream that has not been touched
   * must not command the craft, neither to a default nor back to a readback
   * that is a round trip old.
   */
  value: number | null,
  options?: ControlStreamOptions,
): ControlStream {
  const channel = getControlChannel(channelId);
  const range = options?.range ?? "unit";
  const label = options?.label ?? channelId.split(".").pop() ?? channelId;

  // Hooks are called unconditionally with a stable order. When the channel is
  // unknown, writeCommand/readTopic fall back to inert strings and nothing sends.
  // Off the panel rail: this hook's own `ControlDelayStream` draws the stream.
  // gonogo:reads vessel.control.setAxes, vessel.control.setThrottle
  const command = useCommand(channel?.writeCommand ?? "", { rail: false });
  /*
   * Nothing draws this handle's outcomes: the stream's own strip shows what was
   * sent and what came back. An outcome the handle kept would stay for as long
   * as the widget is mounted, one for every input that went unanswered or was
   * refused, so each is dismissed as it arrives. Outcomes are held per command,
   * so another control writing the same command is told apart by its label.
   */
  const { dismiss, losses, founds, undelivered, failures, refusals } = command;
  const warnings = useDistinctWarnings(command.warnings);
  useEffect(() => {
    for (const outcome of [
      ...losses,
      ...founds,
      ...undelivered,
      ...failures,
      ...refusals,
    ]) {
      if (outcome.label === label) dismiss(outcome.id);
    }
  }, [dismiss, label, losses, founds, undelivered, failures, refusals]);
  /*
   * The rail axes for this channel. Continuous because this hook is what makes
   * an axis continuous (it rolls a ring against light-time and coalesces at
   * 10 Hz; there is no way to use it for a one-shot), with delivery read off
   * the command it writes. The empty string for an unresolved channel falls to
   * the undeclared-command answer for that axis, which is the honest one:
   * nothing has declared anything about it.
   *
   * Safe as a dependency of the returned stream's `useMemo` below without being
   * memoised itself: the derivation hands back one interned instance per
   * combination, so its identity is stable across renders. See `rail-tags.ts`.
   */
  const tags = railTagsForControlAxis(channel?.writeCommand ?? "");
  const latestOneWay = useLatestOneWaySeconds();
  // gonogo:reads vessel.control
  const readback = useLatestValue<Record<string, unknown>>(
    channel?.readTopic ?? "",
  );
  const queue = useLatestValue<PendingQueueLike>("system.uplink.pending");
  const queuedRef = useRef<LoggedSample | null>(null);
  const queued = latestQueuedInput(queue, channel?.writeCommand ?? "");
  queuedRef.current = queued;
  const queuedAtUt = queued?.atUt ?? null;
  const queuedValue = queued?.value ?? null;
  const queuedSample = useMemo(
    () =>
      queuedAtUt === null || queuedValue === null
        ? null
        : { atUt: queuedAtUt, value: queuedValue },
    [queuedAtUt, queuedValue],
  );

  // The own-craft zero is applied HERE as well as on the view clock because
  // this hook is the one delay surface that bypasses the clock entirely: it
  // reads `comms.delay` off the topic, and that topic reports the active
  // craft's path HOME whoever is asking. A pilot at the craft's own vantage
  // commands it with no light-time at all, so an in-transit pill sized from
  // the ground's number would draw seconds of flight on a control that has
  // already answered. Zero (rather than null) is deliberate: it is a known
  // delay that happens to be none, and it lands on the same
  // `< MIN_DELAY_SECONDS` branch below that a direct link already takes.
  const ownCraftVantage = useOwnCraftVantage();
  const oneWaySeconds = ownCraftVantage ? 0 : latestOneWay;

  /*
   * The strip is the only thing here drawn against the clock, and it is drawn
   * only over a delay long enough to show an input in transit. Without one the
   * clock is read where a sample is stamped and never followed, so a control
   * with no strip does not render at the display's rate.
   */
  const stripDrawn =
    oneWaySeconds !== null && oneWaySeconds >= MIN_DELAY_SECONDS;
  // gonogo:reads none
  const clock = useTelemetryStoreOptional()?.clock;
  const followedUt = useFrameSelect((frameClock) =>
    stripDrawn ? utNowOf(frameClock) : undefined,
  );
  // 0 before a clock exists, the same "not synced yet" seed `useCommand` falls back to.
  const nowUt = followedUt ?? utNowOf(clock) ?? 0;

  const commandRing = useRef<LoggedSample[]>([]);
  const readbackRing = useRef<LoggedSample[]>([]);
  const valueRef = useRef(value);
  valueRef.current = value;
  const clockRef = useRef(clock);
  clockRef.current = clock;
  // When this screen last moved the value, so an input queued from elsewhere after it wins the strip.
  const changedAtUtRef = useRef<number | null>(null);
  useEffect(() => {
    changedAtUtRef.current =
      value === null ? null : (utNowOf(clockRef.current) ?? 0);
  }, [value]);
  /*
   * The newest input seen queued by anyone at this centre, kept after it
   * leaves the queue: an answered input is still what the craft was last told.
   * A withdrawn value (a vessel switch re-arms the caller) withdraws it too.
   */
  const lastQueuedRef = useRef<LoggedSample | null>(null);
  const hadValueRef = useRef(false);
  useEffect(() => {
    if (value === null && hadValueRef.current) lastQueuedRef.current = null;
    hadValueRef.current = value !== null;
  }, [value]);
  const lastSentRef = useRef<number | null>(null);
  /*
   * The latch compares against what the craft was last told, so it only holds
   * while the value it describes is still the operator's live intent: a
   * withdrawn value (a vessel switch re-arms the caller) must send again even
   * when it equals the one sent before.
   */
  useEffect(() => {
    if (value === null) lastSentRef.current = null;
  }, [value]);
  /*
   * The latch above only knows what this screen sent. Once another screen has
   * moved the craft, the same value pressed again here is a new command, and
   * the caller says so.
   */
  const resend = useCallback(() => {
    lastSentRef.current = null;
  }, []);
  const sendRef = useRef(command.dangerouslySendWithoutInput);
  sendRef.current = command.dangerouslySendWithoutInput;
  const onDispatchRef = useRef(options?.onDispatch);
  onDispatchRef.current = options?.onDispatch;

  // Latest readback value, mirrored into a ref every render (same pattern as
  // `valueRef`/`clockRef`) so the coalescing interval below can read it
  // without becoming an effect dependency of its own.
  // The readback field arrives wrapped when the contract declares a unit for
  // it (a throttle is a ratio), so the magnitude comes off here: the ring
  // below stores plain normalised numbers and the strip does arithmetic on
  // them. Left as-is, the `typeof echo === "number"` guard in the interval
  // rejected every sample and the echo track was permanently empty.
  const echoRaw = magnitudeOfMaybe(
    channel ? readback?.[channel.readField] : undefined,
  );
  const echoRawRef = useRef(echoRaw);
  echoRawRef.current = echoRaw;
  // From the same report as the readback, so the two describe one moment.
  const sasFlying = SAS_AXES.has(channelId) && readback?.sas === true;
  const sasFlyingRef = useRef(sasFlying);
  sasFlyingRef.current = sasFlying;

  // `toArgs` mirrored into a ref for the same reason `echoRawRef` above is:
  // `getControlChannel` hands back a FRESH object (and a fresh `toArgs`
  // closure) on every call, so putting it directly in the interval effect's
  // dependency array would tear down and recreate the interval on every
  // render, resetting its 100ms cadence each time and starving it of an
  // uninterrupted window to ever fire under any steady stream of re-renders
  // (telemetry updates, the view clock's per-frame tick, ...). `hasChannel`
  // is a stable boolean (derived from `channelId`, which callers don't
  // change at runtime) so the interval is created once and left alone.
  const toArgs = channel?.toArgs;
  const toArgsRef = useRef(toArgs);
  toArgsRef.current = toArgs;
  const hasChannel = toArgs !== undefined;

  // Coalesced record + dispatch. One interval owns BOTH read halves: it
  // records a command sample AND a readback sample every tick (so both the
  // outgoing strip and the confirmed zone stay continuous held lines, not
  // just a single sample that ages out the moment the readback stops
  // changing), and dispatches the RAW command value only when it moved past
  // the deadband (so a held stick does not spam the uplink). Every push goes
  // through `recordSample`, which caps the ring at `MAX_SAMPLES`
  // unconditionally: the rings must stay bounded even while a widget sits on
  // a direct/low-delay link, where the span-based `trimBySpan` below is
  // never reached (the delayed branch short-circuits before it).
  useEffect(() => {
    if (!hasChannel) return;
    const id = setInterval(() => {
      const dispatch = toArgsRef.current;
      if (!dispatch) return;
      const raw = valueRef.current;
      /*
       * The strip shows what the craft was last told by anyone at this
       * centre: this screen's value until an input queued from another screen
       * is newer, then that one.
       */
      const live = queuedRef.current;
      if (
        live !== null &&
        (lastQueuedRef.current === null ||
          live.atUt > lastQueuedRef.current.atUt)
      ) {
        lastQueuedRef.current = live;
      }
      const queued = lastQueuedRef.current;
      const changedAt = changedAtUtRef.current;
      const commanded =
        queued !== null &&
        (raw === null || changedAt === null || queued.atUt > changedAt)
          ? queued.value
          : raw;
      if (commanded !== null) {
        recordSample(commandRing.current, {
          atUt: utNowOf(clockRef.current) ?? 0,
          value: normalize01(commanded, range),
        });
      }
      const echo = echoRawRef.current;
      if (typeof echo === "number" && Number.isFinite(echo)) {
        recordSample(readbackRing.current, {
          atUt: utNowOf(clockRef.current) ?? 0,
          value: normalize01(echo, range),
          autopilot: sasFlyingRef.current,
        });
      }
      const last = lastSentRef.current;
      if (
        raw !== null &&
        (last === null || exceedsDeadband(raw, last, range, DISPATCH_DEADBAND))
      ) {
        lastSentRef.current = raw;
        onDispatchRef.current?.();
        sendRef.current(dispatch(raw), { label }).catch((err) => {
          if (!neverReachedMod(err)) return;
          if (lastSentRef.current === raw) lastSentRef.current = null;
        });
      }
    }, COALESCE_MS);
    return () => clearInterval(id);
  }, [hasChannel, range, label]);

  return useMemo<ControlStream>(() => {
    if (oneWaySeconds === null || oneWaySeconds < MIN_DELAY_SECONDS) {
      return {
        id: channelId,
        label,
        oneWaySeconds,
        inTransit: [],
        echo: [],
        current: value === null ? null : normalize01(value, range),
        tags,
        warnings,
        queued: queuedSample,
        resend,
      };
    }
    const span = 3 * oneWaySeconds;
    trimBySpan(
      commandRing.current,
      nowUt,
      span + COMMAND_HISTORY_MARGIN_SECONDS,
    );
    trimBySpan(readbackRing.current, nowUt, span);
    const { inTransit, echo } = deriveStrip({
      commandLog: commandRing.current,
      readbackLog: readbackRing.current,
      nowUt,
      oneWaySeconds,
    });
    return {
      id: channelId,
      label,
      oneWaySeconds,
      inTransit,
      echo,
      current: value === null ? null : normalize01(value, range),
      tags,
      warnings,
      queued: queuedSample,
      resend,
    };
  }, [
    channelId,
    label,
    oneWaySeconds,
    nowUt,
    value,
    range,
    tags,
    warnings,
    queuedSample,
    resend,
  ]);
}

/** One warning per distinct sentence, the same array while the set is unchanged. */
function useDistinctWarnings(
  warnings: readonly CommandWarning[],
): CommandWarning[] {
  const ref = useRef<CommandWarning[]>(NO_WARNINGS);
  const distinct: CommandWarning[] = [];
  for (const warned of warnings) {
    if (!distinct.some((d) => d.warning === warned.warning)) {
      distinct.push(warned);
    }
  }
  const prev = ref.current;
  const same =
    prev.length === distinct.length &&
    prev.every((p, i) => p.warning === distinct[i].warning);
  if (!same) ref.current = distinct.length === 0 ? NO_WARNINGS : distinct;
  return ref.current;
}
