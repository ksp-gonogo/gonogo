import type { LiveRunFlown } from "@ksp-gonogo/core";

type Listener = (run: LiveRunFlown | undefined) => void;

const listeners = new Set<Listener>();
let latest: LiveRunFlown | undefined;

/** Tells whatever sends the live run on that the screen's run is now `run`, or that it has none. */
export function publishLiveRun(run: LiveRunFlown | undefined): void {
  latest = run;
  for (const listener of listeners) listener(run);
}

/** Calls `listener` with the run the screen has now and each one after, until the returned function is called. */
export function subscribeLiveRun(listener: Listener): () => void {
  listeners.add(listener);
  listener(latest);
  return () => listeners.delete(listener);
}
