/** How long after a time command leaves this screen a drop to 1x is taken to be its answer, in milliseconds. */
export const WARP_COMMAND_WINDOW_MS = 5_000;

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

/**
 * Writes one line each time the game's time warp falls to 1x with no time
 * command having left this screen in the last {@link WARP_COMMAND_WINDOW_MS},
 * with the game time and the rate it fell from. Something in the game stopped
 * the warp, such as a mod that stops it on a warning message. A command is
 * known by {@link noteCommandSent}. Returns the function that stops the watch.
 */
export function startWarpDropLog(
  source: DropSource,
  clock: { utNowEstimate(): number },
  log: DropLog,
  now: () => number = Date.now,
): () => void {
  let rate: number | undefined;
  let lastTimeCommand = Number.NEGATIVE_INFINITY;
  const off = source.onRawMessage((message) => {
    if (message.type !== "stream-data" || message.topic !== "time.warp") return;
    const raw = warpRateOf(message.payload);
    const next = Number(raw);
    if (!Number.isFinite(next)) return;
    const before = rate;
    rate = next;
    if (
      before !== undefined &&
      before > 1 &&
      next === 1 &&
      now() - lastTimeCommand > WARP_COMMAND_WINDOW_MS
    ) {
      log.info("warp dropped to 1x with no command asking for it", {
        ut: clock.utNowEstimate(),
        fromRate: before,
      });
    }
  });
  const onCommand = (command: string) => {
    if (command.startsWith("time.")) lastTimeCommand = now();
  };
  commandListeners.add(onCommand);
  return () => {
    off();
    commandListeners.delete(onCommand);
  };
}
