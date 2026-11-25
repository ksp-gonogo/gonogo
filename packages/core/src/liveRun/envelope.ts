/** One figure of the live run: the three the reckoning of flight and orbit models. */
export const FIGURES = [
  "altitudeAsl",
  "orbitalSpeed",
  "meanAnomalyAtEpoch",
  "orbitRelativePosition",
  "orbitRelativeVelocity",
  "labData",
] as const;
export type Figure = (typeof FIGURES)[number];

/** How far each figure of a reading lay from the run at its instant, in the figure's own unit. */
export type Residuals = Readonly<Partial<Record<Figure, number>>>;

/** The most each figure has differed so far at a lead time or nearer. A figure with no measurement is absent. */
export type Spread = Readonly<Partial<Record<Figure, number>>>;

/** What tells the regime a craft is in: how deep the air is, whether a throttle is held, whether it rests. */
export interface RegimeInputs {
  /** Metres above the datum below which the craft is in the body's air. */
  depth: number;
  /** The throttle held now. */
  throttle: number;
  resting: boolean;
}

/** The regime of a craft at `altitude`: a craft at rest, in the air, under thrust, or coasting. */
export function regimeFor(
  altitude: number,
  { depth, throttle, resting }: RegimeInputs,
): string {
  if (resting) return "rest";
  if (altitude < depth) return "air";
  return throttle > 0 ? "thrust" : "coast";
}

/** One measured difference: how far ahead of the run's start the reading was, and how far off. */
export interface Step {
  lead: number;
  residual: number;
}

/** The measured differences by regime and figure, each as the steps that raise the running maximum. */
export type Steps = Readonly<Record<string, readonly Step[]>>;

/** The spread at `lead` in `regime` from measured `steps`, or `undefined` where none lies at that lead or nearer. */
export function spreadOf(
  steps: Steps,
  regime: string,
  lead: number,
): Spread | undefined {
  const out: Partial<Record<Figure, number>> = {};
  for (const figure of FIGURES) {
    const kept = steps[`${regime}\0${figure}`];
    if (!kept) continue;
    const nearer = kept.filter((s) => s.lead <= lead);
    if (nearer.length === 0) continue;
    out[figure] = nearer.reduce((m, s) => Math.max(m, s.residual), 0);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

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
