import type { ParachuteMark, PartCanopy } from "./types";

type Stage = "packed" | "part-open" | "straight-to-open" | "open" | "cut";

/** A canopy's drag area, in m², `seconds` into opening from one area to another over `over` seconds. */
function openingArea(
  from: number,
  to: number,
  seconds: number,
  over: number,
): number {
  if (seconds > over || over <= 0) return to;
  const into = Math.max(0, seconds);
  return from + ((to - from) * Math.exp(into - over) * into) / over;
}

/** One canopy through a run: how far it has opened, and when it began to. */
export class AreaCanopy {
  private stage: Stage = "packed";
  /** When it was armed, in seconds since the run began. */
  private armedAt: number | undefined;
  /** When it began to open part way, or straight to open. */
  private startedAt = 0;
  /** When it began to open fully from part way. */
  private openedAt = 0;

  constructor(private readonly spec: PartCanopy) {}

  copy(): AreaCanopy {
    return Object.assign(new AreaCanopy(this.spec), this);
  }

  get state(): "stowed" | ParachuteMark["state"] {
    if (this.stage === "packed" || this.stage === "cut") return "stowed";
    return this.stage === "part-open" ? "semi-deployed" : "deployed";
  }

  /** True until it begins to open or is cut away. */
  get packed(): boolean {
    return this.stage === "packed";
  }

  /**
   * Takes an armed canopy on to what the craft's place asks of it at `t`.
   * `height` is in metres above the ground and `pressure` in atmospheres.
   * `armedBefore` is for a craft taken up in flight with it armed: where it
   * could be open it is taken as open, since when it began is not known.
   */
  update(
    t: number,
    pressure: number,
    height: number,
    descending: boolean,
    armedBefore = false,
  ): void {
    const { spec } = this;
    this.armedAt ??= t;
    if (this.stage === "cut") return;
    const mayOpen =
      spec.minPressure === undefined
        ? height <= (spec.opensBelow ?? 0)
        : pressure >= spec.minPressure;
    if (mayOpen && spec.cutsBelow !== undefined && height <= spec.cutsBelow) {
      this.stage = "cut";
      return;
    }
    if (
      this.stage === "packed" &&
      mayOpen &&
      (armedBefore || t - this.armedAt >= (spec.delaySeconds ?? 0)) &&
      (descending || !spec.descendingOnly)
    ) {
      this.stage =
        height > spec.opensFullyBelow ? "part-open" : "straight-to-open";
      this.startedAt = armedBefore ? Number.NEGATIVE_INFINITY : t;
      return;
    }
    if (this.stage === "part-open" && height <= spec.opensFullyBelow) {
      this.stage = "open";
      this.openedAt = Math.max(t, this.startedAt + spec.partOpenSeconds);
    }
  }

  /** Its drag coefficient times its area at `t`, in m². */
  dragArea(t: number): number {
    const { dragCoefficient, partOpenArea, openArea } = this.spec;
    const { partOpenSeconds, openSeconds } = this.spec;
    switch (this.stage) {
      case "packed":
      case "cut":
        return 0;
      case "part-open":
        return (
          dragCoefficient *
          openingArea(0, partOpenArea, t - this.startedAt, partOpenSeconds)
        );
      case "straight-to-open": {
        /* The canopy starts opening again from nothing once its part-open animation has played. */
        const seconds = t - this.startedAt;
        return (
          dragCoefficient *
          openingArea(
            0,
            openArea,
            seconds < partOpenSeconds ? seconds : seconds - partOpenSeconds,
            partOpenSeconds + openSeconds,
          )
        );
      }
      case "open":
        return (
          dragCoefficient *
          openingArea(partOpenArea, openArea, t - this.openedAt, openSeconds)
        );
    }
  }
}
