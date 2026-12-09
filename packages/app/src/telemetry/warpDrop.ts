/** How long after a time command leaves this screen a drop to 1x is taken to be its answer, in milliseconds. */
export const WARP_COMMAND_WINDOW_MS = 5_000;

/**
 * How long after a drop to 1x the watch waits for an alarm's fire notice before
 * calling the drop unexplained, in milliseconds. The mod stops the warp and then
 * publishes the notice, so the two can reach this screen in either order.
 */
export const WARP_ALARM_SETTLE_MS = 2_000;

const commandListeners = new Set<(command: string) => void>();

/** Tells every running watch that this screen has sent `command`. Called by the transport tap that sees each outgoing frame. */
export function noteCommandSent(command: string): void {
  for (const listener of commandListeners) listener(command);
}

interface DropLog {
  info(message: string, context?: Record<string, unknown>): void;
}

interface DropSource {
  /** Calls `listener` for each message the game sends this screen; returns the function that stops it. */
  onRawMessage(
    listener: (message: {
      type: string;
      topic?: string;
      payload?: unknown;
    }) => void,
  ): () => void;
}

/** The `warpRate` a `time.warp` sample carries, or `undefined` where it carries none. */
function warpRateOf(payload: unknown): unknown {
  return typeof payload === "object" &&
    payload !== null &&
    "warpRate" in payload
    ? payload.warpRate
    : undefined;
}

/** The `maxWarpRateIndex` a `time.warp` sample carries, or `undefined` where it carries none. */
function maxIndexOf(payload: unknown): number | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const value = "maxWarpRateIndex" in payload ? payload.maxWarpRateIndex : null;
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

/** The `warpRateIndex` a `time.warp` sample carries, or `undefined` where it carries none. */
function indexOf(payload: unknown): number | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const value = "warpRateIndex" in payload ? payload.warpRateIndex : null;
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

/**
 * Writes one line each time the game's time warp falls to 1x without this
 * screen or the mod asking for it, with the game time and the rate it fell
 * from. A time command that left this screen in the last
 * {@link WARP_COMMAND_WINDOW_MS} ({@link noteCommandSent}) or an alarm fire
 * notice that arrives with the drop explains it and writes nothing: the mod
 * logs its own stops. Where the sample's `maxWarpRateIndex` fell below the rung
 * the warp was on, the line says the game's warp limit did it; otherwise
 * something else in the game stopped it, such as a mod that stops warp on a
 * warning message. Returns the function that stops the watch.
 */
export function startWarpDropLog(
  source: DropSource,
  clock: { utNowEstimate(): number },
  log: DropLog,
  now: () => number = Date.now,
): () => void {
  let rate: number | undefined;
  let index: number | undefined;
  let lastTimeCommand = Number.NEGATIVE_INFINITY;
  let lastAlarmFire = Number.NEGATIVE_INFINITY;
  const pending = new Set<ReturnType<typeof setTimeout>>();
  const off = source.onRawMessage((message) => {
    if (
      message.type === "stream-data" &&
      message.topic === "alarm.scet.fired"
    ) {
      lastAlarmFire = now();
      return;
    }
    if (message.type !== "stream-data" || message.topic !== "time.warp") return;
    const raw = warpRateOf(message.payload);
    const next = Number(raw);
    if (!Number.isFinite(next)) return;
    const before = rate;
    const beforeIndex = index;
    rate = next;
    index = indexOf(message.payload);
    if (
      before === undefined ||
      before <= 1 ||
      next !== 1 ||
      now() - lastTimeCommand <= WARP_COMMAND_WINDOW_MS
    ) {
      return;
    }
    const droppedAt = now();
    const ut = clock.utNowEstimate();
    const limit = maxIndexOf(message.payload);
    const limited =
      limit !== undefined && beforeIndex !== undefined && limit < beforeIndex;
    const timer = setTimeout(() => {
      pending.delete(timer);
      if (lastAlarmFire >= droppedAt - WARP_COMMAND_WINDOW_MS) return;
      if (limited) {
        log.info("warp dropped to 1x: the game's warp limit fell below it", {
          ut,
          fromRate: before,
          fromIndex: beforeIndex,
          maxWarpRateIndex: limit,
        });
        return;
      }
      log.info("warp dropped to 1x with no command asking for it", {
        ut,
        fromRate: before,
      });
    }, WARP_ALARM_SETTLE_MS);
    pending.add(timer);
  });
  const onCommand = (command: string) => {
    if (command.startsWith("time.")) lastTimeCommand = now();
  };
  commandListeners.add(onCommand);
  return () => {
    off();
    for (const timer of pending) clearTimeout(timer);
    pending.clear();
    commandListeners.delete(onCommand);
  };
}
