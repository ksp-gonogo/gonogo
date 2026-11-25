import type { Value } from "../value";
import type { WireOrbitElements } from "./kepler-reckoning";
import {
  type OrbitalSolve,
  solveOrbitViaProvider,
  utSeconds,
} from "./orbital-solve";
import { getPathSource } from "./path-source";

/**
 * Solves one orbit at one instant at a time by the elected propagation
 * provider, for a service that cannot use a hook. Asking for the figures gives
 * the answer when it is held for exactly that orbit, instant and body radius,
 * and otherwise asks the provider once and gives nothing until it answers. An
 * answer is never kept past a change of the orbit, the instant or the radius,
 * and a refusal gives nothing. Useful for planning against another craft's
 * orbit without the app carrying it through time itself. Used by the
 * maneuver-trigger services.
 *
 * @category Orbit and vector maths
 */
export class ProviderOrbitSolver {
  private held: { key: string; solve: OrbitalSolve | undefined } | undefined;
  private asking: string | undefined;

  /** `onAnswer` is called when a provider answer lands, so a service can look again. */
  constructor(private readonly onAnswer: () => void) {}

  /** The figures of `orbit` at `at`, or undefined while the provider is asked and where it refused. */
  solve(
    orbit:
      | (WireOrbitElements & { referenceBodyIndex?: number | null })
      | undefined,
    at: Value<"ut"> | undefined,
    referenceBodyRadius: number | null | undefined,
  ): OrbitalSolve | undefined {
    if (orbit === undefined || at === undefined) return undefined;
    const key = JSON.stringify([
      orbit.sma,
      orbit.ecc,
      orbit.inc,
      orbit.lan,
      orbit.argPe,
      orbit.meanAnomalyAtEpoch,
      orbit.epoch,
      orbit.mu,
      orbit.referenceBodyIndex,
      utSeconds(at),
      referenceBodyRadius,
    ]);
    if (this.held?.key === key) return this.held.solve;
    if (this.asking === key) return undefined;
    this.asking = key;
    void solveOrbitViaProvider(
      getPathSource(),
      orbit,
      at,
      referenceBodyRadius,
    ).then((answer) => {
      if (this.asking !== key) return;
      this.asking = undefined;
      this.held = { key, solve: "solve" in answer ? answer.solve : undefined };
      this.onAnswer();
    });
    return undefined;
  }
}
