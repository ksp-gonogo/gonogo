import {
  type FIGURES,
  type Figure,
  type RegimeInputs,
  type Spread,
  type Step,
  type Steps,
  spreadOf,
} from "@ksp-gonogo/sitrep-sdk/spine";

export {
  FIGURES,
  type Figure,
  type RegimeInputs,
  regimeFor,
  type Spread,
  type Step,
  type Steps,
  spreadOf,
} from "@ksp-gonogo/sitrep-sdk/spine";

/** One figure of a reading that lay outside the spread, with its three amounts in the unit {@link FIGURE_UNITS} gives the figure. */
export interface Outside {
  figure: Figure;
  miss: number;
  spread: number;
  unsure: number;
}

/** The unit each figure's misses and spreads are in. */
export const FIGURE_UNITS: Readonly<Record<(typeof FIGURES)[number], string>> =
  {
    altitudeAsl: "m",
    orbitalSpeed: "m/s",
    meanAnomalyAtEpoch: "rad",
    orbitRelativePosition: "m",
    orbitRelativeVelocity: "m/s",
    labData: "Mit",
  };

/** How far each figure of a reading lay from the run at its instant, in the figure's own unit. */
export type Residuals = Readonly<Partial<Record<Figure, number>>>;

/** How much further ahead than the step before it a reading is measured before it is kept as a step of its own, as a share of that step's lead. */
/* A choice of size, not of physics: each step kept is a tenth further ahead than the last, so an hour measured from one second ahead keeps under ninety steps a figure, which go to every screen with each run. Between two steps the miss is read along the line that joins them, so a coarser share would flatten a miss that grows faster than in proportion. */
const STEP_APART = 0.1;

/**
 * The differences measured between readings and the live run, kept per
 * regime. The spread at a lead is the largest difference measured at that
 * lead or nearer, so it never falls as the lead grows, and a lead longer than
 * any measured has the spread of the longest. A figure never measured has no
 * spread at all, which is not the same as none being wide.
 *
 * Each figure keeps the steps that raise that running maximum, and one more
 * at the longest lead measured where the difference there raised nothing, so
 * the steps also say how far ahead the figure has been measured. A reading
 * less than {@link STEP_APART} further ahead than the step before it is
 * counted at that step, so readings each second for an hour keep tens of
 * steps and not thousands.
 */
export class ResidualEnvelope {
  private readonly steps = new Map<string, Step[]>();

  /** Notes one reading's differences, `lead` seconds after the run it was compared with began. */
  record(regime: string, lead: number, residuals: Residuals): void {
    for (const [name, residual] of Object.entries(residuals)) {
      const figure = name as Figure;
      if (residual === undefined || !Number.isFinite(residual)) continue;
      const key = `${regime}\0${figure}`;
      const kept = this.steps.get(key) ?? [];
      const nearer = kept.filter((s) => s.lead <= lead);
      const last = nearer[nearer.length - 1];
      const near = last !== undefined && lead <= last.lead * (1 + STEP_APART);
      if (residual <= (last?.residual ?? -1)) {
        /* Nothing is raised: only a lead further than any measured is news, and it moves the step that says how far that is. */
        if (near || nearer.length < kept.length || !last) continue;
        const flat = nearer[nearer.length - 2]?.residual === last.residual;
        this.steps.set(key, [
          ...(flat ? nearer.slice(0, -1) : nearer),
          { lead, residual: last.residual },
        ]);
        continue;
      }
      const further = kept.filter(
        (s) => s.lead > lead && s.residual > residual,
      );
      this.steps.set(key, [
        ...(near ? nearer.slice(0, -1) : nearer),
        { lead: near ? last.lead : lead, residual },
        ...further,
      ]);
    }
  }

  /** The spread at `lead`, or `undefined` where nothing has been measured at that lead or nearer. */
  spreadAt(regime: string, lead: number): Spread | undefined {
    return spreadOf(this.export(), regime, lead);
  }

  /** What has been measured, as plain data that `spreadOf` reads, for a screen that holds none of its own. */
  export(): Steps {
    return Object.fromEntries(
      [...this.steps].map(([key, kept]) => [key, kept.map((s) => ({ ...s }))]),
    );
  }

  /**
   * Each figure of a reading at `lead` that lies outside the spread measured
   * before it by more than the run is unsure of that figure there, with how
   * far it missed, the spread and what the run was unsure by, all in the
   * figure's own unit. `unsure` is how far the run's own value depends on how
   * it is read between its two samples, and a figure it leaves out is taken
   * as sure. A figure with no spread yet cannot be outside it.
   */
  outsideBy(
    regime: string,
    lead: number,
    residuals: Residuals,
    unsure: Residuals = {},
  ): Outside[] {
    const spread = this.spreadAt(regime, lead);
    if (!spread) return [];
    return (Object.keys(residuals) as Figure[]).flatMap((figure) => {
      const band = spread[figure];
      const residual = residuals[figure];
      const allowed = unsure[figure] ?? 0;
      return band !== undefined &&
        residual !== undefined &&
        Number.isFinite(residual) &&
        residual > band + allowed
        ? [{ figure, miss: residual, spread: band, unsure: allowed }]
        : [];
    });
  }

  /** Whether {@link outsideBy} names any figure. */
  outside(
    regime: string,
    lead: number,
    residuals: Residuals,
    unsure: Residuals = {},
  ): boolean {
    return this.outsideBy(regime, lead, residuals, unsure).length > 0;
  }

  /** Forgets everything measured, for a craft that is no longer the one measured. */
  clear(): void {
    this.steps.clear();
  }
}
