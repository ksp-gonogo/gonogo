/** The passes a prediction in Planning is flown in, in the order they run. */
export type PassName = "first" | "spread" | "ground" | "link";

/** One pass's wall time in milliseconds and the path asks it made of the game. */
export interface PassTime {
  readonly ms: number;
  readonly asks: number;
}

/**
 * The wall time and path asks of each pass of one prediction, for one log line
 * a Deck check reads the split from. `first` is the main run, `spread` the
 * drawn runs, `ground` and `link` the passes that fly runs again.
 */
export function passTimer(now: () => number) {
  const done: Partial<Record<PassName, PassTime>> = {};
  let open: { name: PassName; at: number; asks: number } | undefined;
  const close = () => {
    if (!open) return;
    const before = done[open.name];
    done[open.name] = {
      ms: (before?.ms ?? 0) + Math.round(now() - open.at),
      asks: (before?.asks ?? 0) + open.asks,
    };
    open = undefined;
  };
  return {
    /** Ends the pass running and starts `name`. */
    begin(name: PassName) {
      close();
      open = { name, at: now(), asks: 0 };
    },
    /** The pass running now, if one is. */
    running: (): PassName | undefined => open?.name,
    /** Counts `count` path asks to the pass running. */
    asked(count: number) {
      if (open) open.asks += count;
    },
    /** Ends the pass running and gives every pass timed, or undefined when none was. */
    finish(): Partial<Record<PassName, PassTime>> | undefined {
      close();
      return Object.keys(done).length > 0 ? { ...done } : undefined;
    },
  };
}

/** The log line for passes timed: each pass as `name=<ms>ms/<asks>asks`. */
export function passLine(passes: Partial<Record<PassName, PassTime>>): string {
  const total = Object.values(passes).reduce((s, p) => s + p.ms, 0);
  return `prediction passes ${(["first", "spread", "ground", "link"] as const)
    .flatMap((n) => {
      const p = passes[n];
      return p ? [`${n}=${p.ms}ms/${p.asks}asks`] : [];
    })
    .join(" ")} total=${total}ms`;
}
