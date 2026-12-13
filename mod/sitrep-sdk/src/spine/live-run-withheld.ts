let withheld = false;

/**
 * Runs `read` with no live run to take a modelled value from. Used by a store
 * of a mode's samples: the live run is flown from the live craft's readings, so
 * it says nothing about the craft that store holds.
 */
export function withoutLiveRun<Answer>(read: () => Answer): Answer {
  const outer = withheld;
  withheld = true;
  try {
    return read();
  } finally {
    withheld = outer;
  }
}

export function liveRunWithheld(): boolean {
  return withheld;
}
