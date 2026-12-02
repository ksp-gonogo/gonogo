/*
 * True while the simulation is calling a run's `close`. A worker reads it to
 * tell what a run sends to let go of what it holds outside the app from
 * everything else the run sends, which a cancelled prediction no longer
 * sends on. A pilot's `close` therefore sends before it returns.
 */
export const closingRun = { now: false };
