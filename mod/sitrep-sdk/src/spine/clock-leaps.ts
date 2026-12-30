/** The widest step, in seconds of play at the current warp, between two deliveries that still counts as the game clock running on. */
const WIDEST_STEP_SECONDS = 10;

/**
 * Remembers when the game clock last leapt: when the game time of what is
 * being delivered, on any Topic, stepped further at once than play at the
 * stated warp accounts for. A clock set forward and a page that was asleep or
 * disconnected both look like that. Used by the timeline store to tell a Topic
 * whose reports stopped from one the clock left behind.
 *
 * A step too wide for the warp last heard is a leap until a warp statement from
 * before the step's end shows the game was running fast enough to cover it.
 */
export class ClockLeaps {
  private newestUt: number | undefined;
  private warpRate = 1;
  private settledUt = Number.NEGATIVE_INFINITY;
  /** The latest leap, which a warp statement still on its way can explain. */
  private latest: { toUt: number; step: number } | undefined;

  /** Record that something was delivered at game time `ut`. */
  noteDelivery(ut: number): void {
    if (!Number.isFinite(ut)) return;
    const from = this.newestUt;
    if (from !== undefined && ut <= from) return;
    this.newestUt = ut;
    if (from === undefined || this.covers(ut - from, this.warpRate)) return;
    if (this.latest) this.settledUt = this.latest.toUt;
    this.latest = { toUt: ut, step: ut - from };
  }

  /** Record the warp rate the game stated as of game time `atUt`. */
  noteWarp(rate: number, atUt: number): void {
    if (!Number.isFinite(rate)) return;
    this.warpRate = rate;
    if (
      this.latest &&
      atUt <= this.latest.toUt &&
      this.covers(this.latest.step, rate)
    ) {
      this.latest = undefined;
    }
  }

  /** Whether the clock leapt to an instant later than `ut`. */
  leaptSince(ut: number): boolean {
    return (this.latest?.toUt ?? this.settledUt) > ut;
  }

  /** Forget everything but the warp rate, for a new timeline. */
  reset(): void {
    this.newestUt = undefined;
    this.settledUt = Number.NEGATIVE_INFINITY;
    this.latest = undefined;
  }

  private covers(step: number, rate: number): boolean {
    return step <= WIDEST_STEP_SECONDS * Math.max(1, rate);
  }
}
