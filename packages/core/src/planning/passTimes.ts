/** The passes a prediction in Planning is flown in, in the order they run. */
export type PassName = "first" | "spread" | "ground" | "link";

/**
 * One pass's wall time in milliseconds, the path asks it made of the game, the
 * bytes of path points the game sent back for them, and how many runs it flew.
 */
export interface PassTime {
  readonly ms: number;
  readonly asks: number;
  readonly bytes: number;
  readonly runs: number;
}

/**
 * The wall time, path asks and bytes of each pass of one prediction, for the
 * log lines a Deck check reads the split from. `first` is the main run,
 * `spread` the drawn runs, `ground` and `link` the passes that fly runs again.
 */
export function passTimer(now: () => number) {
  let done: Partial<Record<PassName, PassTime>> = {};
  let open: { name: PassName; at: number } | undefined;
  const add = (name: PassName, more: Partial<PassTime>) => {
    const before = done[name] ?? { ms: 0, asks: 0, bytes: 0, runs: 0 };
    done[name] = {
      ms: before.ms + (more.ms ?? 0),
      asks: before.asks + (more.asks ?? 0),
      bytes: before.bytes + (more.bytes ?? 0),
      runs: more.runs ?? before.runs,
    };
  };
  const end = () => {
    if (!open) return;
    add(open.name, { ms: Math.round(now() - open.at) });
    open = undefined;
  };
  return {
    /** Ends the pass running and starts `name`. */
    begin(name: PassName) {
      end();
      open = { name, at: now() };
      add(name, {});
    },
    /** The pass running now, if one is. */
    running: (): PassName | undefined => open?.name,
    /**
     * Counts `count` path asks to the pass running, and gives what counts the
     * bytes of their answers to that same pass, however late they come. An
     * answer that comes after its pass was taken is not counted.
     */
    asked(count: number): (bytes: number) => void {
      const name = open?.name;
      if (!name) return () => {};
      add(name, { asks: count });
      const held = done;
      return (bytes) => {
        if (done === held) add(name, { bytes });
      };
    },
    /** Sets how many runs the pass running has flown so far. */
    flew(runs: number) {
      if (open) add(open.name, { runs });
    },
    /** Ends the pass running. */
    end,
    /**
     * Ends the pass running and gives every pass timed since the last take,
     * or undefined when none was. The passes given are timed afresh if they
     * run again.
     */
    take(): Partial<Record<PassName, PassTime>> | undefined {
      end();
      const taken = done;
      done = {};
      return Object.keys(taken).length > 0 ? taken : undefined;
    },
  };
}

const kilobytes = (bytes: number) => (bytes / 1000).toFixed(1);

/**
 * The log line for passes timed: each pass as
 * `name=<ms>ms/<asks>asks/<kB>kB`, followed by `/<kB>kB/run` when it flew any
 * runs.
 */
export function passLine(passes: Partial<Record<PassName, PassTime>>): string {
  const total = Object.values(passes).reduce((s, p) => s + p.ms, 0);
  return `prediction passes ${(["first", "spread", "ground", "link"] as const)
    .flatMap((n) => {
      const p = passes[n];
      if (!p) return [];
      const perRun = p.runs > 0 ? `/${kilobytes(p.bytes / p.runs)}kB/run` : "";
      return [`${n}=${p.ms}ms/${p.asks}asks/${kilobytes(p.bytes)}kB${perRun}`];
    })
    .join(" ")} total=${total}ms`;
}
