import {
  FIGURES,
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

/** How far each figure of a reading lay from the run at its instant, in the figure's own unit. */
export type Residuals = Readonly<Partial<Record<Figure, number>>>;

/**
 * The differences measured between readings and the live run, kept per
 * regime. The spread at a lead is the largest difference measured at that
 * lead or nearer, so it never falls as the lead grows, and a lead longer than
 * any measured has the spread of the longest. A figure never measured has no
 * spread at all, which is not the same as none being wide.
 *
 * Each figure keeps only the steps that raise that running maximum: a
 * difference measured further ahead and no larger than one measured nearer
 * never changes any answer, so it is dropped.
 */
export class ResidualEnvelope {
  private readonly steps = new Map<string, Step[]>();

  /** Notes one reading's differences, `lead` seconds after the run it was compared with began. */
  record(regime: string, lead: number, residuals: Residuals): void {
    for (const figure of FIGURES) {
      const residual = residuals[figure];
      if (residual === undefined || !Number.isFinite(residual)) continue;
      const key = `${regime}\0${figure}`;
      const kept = this.steps.get(key) ?? [];
      const nearer = kept.filter((s) => s.lead <= lead);
      const largest = nearer.reduce((m, s) => Math.max(m, s.residual), -1);
      if (residual <= largest) continue;
      const further = kept.filter(
        (s) => s.lead > lead && s.residual > residual,
      );
      this.steps.set(key, [...nearer, { lead, residual }, ...further]);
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
   * Whether any figure of a reading at `lead` lies outside the spread
   * measured before it. A figure with no spread yet cannot be outside it.
   */
  outside(regime: string, lead: number, residuals: Residuals): boolean {
    const spread = this.spreadAt(regime, lead);
    if (!spread) return false;
    return FIGURES.some((figure) => {
      const band = spread[figure];
      const residual = residuals[figure];
      return (
        band !== undefined &&
        residual !== undefined &&
        Number.isFinite(residual) &&
        residual > band
      );
    });
  }

  /** Forgets everything measured, for a craft that is no longer the one measured. */
  clear(): void {
    this.steps.clear();
  }
}
