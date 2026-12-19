import type { PlanningShareDelta } from "@ksp-gonogo/core";
import { logger } from "@ksp-gonogo/logger";

const shareLogger = logger.tag("peer:share");

/** How long one count runs before its line is logged. */
const DEFAULT_WINDOW_MS = 60_000;

/** The most kinds of send one line lists, those with the most bytes first. */
const MAX_KINDS_LOGGED = 20;

/**
 * What had the planning run sent: a change to it (`sendLatestShare`), or the
 * whole of it to one station, which had just joined or asked for it
 * (`sendHeldShare`).
 */
export type ShareSend =
  | { via: "sendLatestShare" }
  | { via: "sendHeldShare"; why: "joined" | "asked" };

export interface ShareKind {
  via: ShareSend["via"];
  why?: "joined" | "asked";
  /** The fields of the share that were sent, by name. */
  fields: string;
  sends: number;
  /** Drawn runs carried, over these sends. */
  runs: number;
  /** Bytes sent, counted once for each station sent to. */
  bytes: number;
}

export interface ShareCount {
  sends: number;
  bytes: number;
  kinds: ShareKind[];
}

/** The names of what `delta` carries: `whole` for a whole share, `ended` where the share is over. */
export function shareFields(delta: PlanningShareDelta | null): string {
  if (delta === null) return "ended";
  if (delta.whole) return "whole";
  const fields: string[] = [];
  for (const part of ["state", "output"] as const) {
    const patch = delta[part];
    if (patch === null) fields.push(part);
    for (const key of [
      ...Object.keys(patch?.set ?? {}),
      ...(patch?.drop ?? []),
    ])
      fields.push(`${part}.${key}`);
  }
  if (delta.runs) fields.push("runs");
  if (delta.resources !== undefined) fields.push("resources");
  if (delta.pilotEvents !== undefined) fields.push("pilotEvents");
  return fields.sort().join(",");
}

/**
 * The characters each part of `delta` takes written out, by name, with
 * `"unwritable"` for a part that cannot be: the state and output by field,
 * the runs one by one, and the resources and pilot events whole.
 */
export function shareSizes(
  delta: PlanningShareDelta | null | undefined,
): Record<string, number | "unwritable"> {
  const sizes: Record<string, number | "unwritable"> = {};
  if (!delta) return sizes;
  const size = (name: string, value: unknown) => {
    try {
      sizes[name] = (JSON.stringify(value) ?? "").length;
    } catch {
      sizes[name] = "unwritable";
    }
  };
  for (const part of ["state", "output"] as const)
    for (const [key, value] of Object.entries(delta[part]?.set ?? {}))
      size(`${part}.${key}`, value);
  for (const [index, run] of delta.runs?.changed ?? [])
    size(`runs.${index}`, run);
  if (delta.runs) size("runs.rest", delta.runs.rest);
  if (delta.resources !== undefined) size("resources", delta.resources);
  if (delta.pilotEvents !== undefined) size("pilotEvents", delta.pilotEvents);
  return sizes;
}

/** Logs a send of the planning run that failed, with the size of each part of what it carried. */
export function shareFailed(
  send: ShareSend,
  delta: PlanningShareDelta | null | undefined,
  error: unknown,
): void {
  shareLogger.error(
    "a send of the planning run failed",
    error instanceof Error ? error : new Error(String(error)),
    { ...send, fields: shareFields(delta ?? null), sizes: shareSizes(delta) },
  );
}

/**
 * Counts what the main screen sends stations of the planning run over a fixed
 * window, and logs one debug line per window while a run is shared or
 * something was sent, so a window in which nothing was sent says so.
 */
export class ShareMeter {
  private readonly kinds = new Map<string, ShareKind>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private windowStart = 0;

  constructor(
    private readonly sharing: () => boolean,
    private readonly windowMs: number = DEFAULT_WINDOW_MS,
    private readonly now: () => number = Date.now,
  ) {}

  record(
    send: ShareSend,
    delta: PlanningShareDelta | null,
    bytes: number,
  ): void {
    const why = send.via === "sendHeldShare" ? send.why : undefined;
    const fields = shareFields(delta);
    const key = `${send.via}|${why ?? ""}|${fields}`;
    const kind = this.kinds.get(key) ?? {
      via: send.via,
      ...(why ? { why } : {}),
      fields,
      sends: 0,
      runs: 0,
      bytes: 0,
    };
    kind.sends += 1;
    kind.runs += delta?.runs?.changed.length ?? 0;
    kind.bytes += bytes;
    this.kinds.set(key, kind);
  }

  start(): void {
    if (this.timer) return;
    this.windowStart = this.now();
    this.timer = setInterval(() => this.flush(), this.windowMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.kinds.clear();
  }

  /** Logs the window just ended and starts the next. Public for tests. */
  flush(): ShareCount {
    const t = this.now();
    const seconds = Math.round((t - this.windowStart) / 1000);
    const kinds = [...this.kinds.values()].sort((a, b) => b.bytes - a.bytes);
    const count: ShareCount = {
      sends: kinds.reduce((sum, k) => sum + k.sends, 0),
      bytes: kinds.reduce((sum, k) => sum + k.bytes, 0),
      kinds: kinds.slice(0, MAX_KINDS_LOGGED),
    };
    this.kinds.clear();
    this.windowStart = t;
    if (count.sends > 0 || this.sharing())
      shareLogger.debug(
        `planning share sends=${count.sends} bytes=${count.bytes}`,
        { windowSeconds: seconds, ...count },
      );
    return count;
  }
}
