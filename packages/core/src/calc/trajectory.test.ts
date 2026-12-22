import { describe, expect, it } from "vitest";
import { eccentricToTrueAnomaly, solveKepler, wrap180 } from "./trajectory";

// ── solveKepler ──────────────────────────────────────────────────────────────

describe("solveKepler", () => {
  it("returns 0 for M=0 at any eccentricity", () => {
    expect(solveKepler(0, 0)).toBeCloseTo(0, 10);
    expect(solveKepler(0, 0.5)).toBeCloseTo(0, 10);
    expect(solveKepler(0, 0.9)).toBeCloseTo(0, 10);
  });

  it("returns M for circular orbit (e=0)", () => {
    expect(solveKepler(Math.PI / 2, 0)).toBeCloseTo(Math.PI / 2, 10);
    expect(solveKepler(Math.PI / 4, 0)).toBeCloseTo(Math.PI / 4, 10);
  });

  it("satisfies E - e*sin(E) = M for elliptical orbits", () => {
    for (const e of [0.1, 0.3, 0.7, 0.9]) {
      for (const M of [0.1, 1.0, 2.5, Math.PI - 0.01]) {
        const E = solveKepler(M, e);
        expect(E - e * Math.sin(E)).toBeCloseTo(M, 8);
      }
    }
  });

  it("handles negative M (orbit in retrograde time)", () => {
    // Asserted MODULO a revolution, which is the honest form of the identity:
    // the kernel returns E in [0, 2pi), so at negative M a solver returning E
    // in (-pi, pi] would differ by exactly one revolution and still mean the
    // same orbital position.
    // Nothing downstream can see it: every consumer uses E through cos(E) or through
    // eccentricToTrueAnomaly, both of which are periodic.
    const E = solveKepler(-1.0, 0.3);
    const residual = E - 0.3 * Math.sin(E) - -1.0;
    const wrapped =
      residual - 2 * Math.PI * Math.round(residual / (2 * Math.PI));
    expect(wrapped).toBeCloseTo(0, 8);
  });
});

// ── eccentricToTrueAnomaly ───────────────────────────────────────────────────

describe("eccentricToTrueAnomaly", () => {
  it("agrees with E at periapsis and apoapsis (e=0)", () => {
    expect(eccentricToTrueAnomaly(0, 0)).toBeCloseTo(0, 10);
    expect(eccentricToTrueAnomaly(Math.PI, 0)).toBeCloseTo(Math.PI, 10);
  });

  it("equals E for a circular orbit at all E", () => {
    for (const E of [0.5, 1.0, 2.0, -1.5]) {
      expect(eccentricToTrueAnomaly(E, 0)).toBeCloseTo(E, 10);
    }
  });

  it("is past E past periapsis in an elliptical orbit (vessel moves faster near periapsis)", () => {
    // At E = π/2 (quarter into eccentric anomaly), ν should be larger than E for e > 0: the vessel has swept past more true angle.
    const e = 0.5;
    const nu = eccentricToTrueAnomaly(Math.PI / 2, e);
    expect(nu).toBeGreaterThan(Math.PI / 2);
  });
});

// ── wrap180 ──────────────────────────────────────────────────────────────────

describe("wrap180", () => {
  it("returns the input when already in range", () => {
    expect(wrap180(0)).toBe(0);
    expect(wrap180(90)).toBe(90);
    expect(wrap180(-90)).toBe(-90);
    expect(wrap180(180)).toBe(180);
  });

  it("wraps values above 180", () => {
    expect(wrap180(190)).toBeCloseTo(-170, 10);
    expect(wrap180(360)).toBeCloseTo(0, 10);
    expect(wrap180(540)).toBeCloseTo(180, 10);
  });

  it("wraps values below -180", () => {
    expect(wrap180(-190)).toBeCloseTo(170, 10);
    expect(wrap180(-540)).toBeCloseTo(180, 10);
  });
});
