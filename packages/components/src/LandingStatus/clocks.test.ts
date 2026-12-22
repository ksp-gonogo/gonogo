import { describe, expect, it } from "vitest";
import { classifyRegime, deriveDelayClocks } from "./clocks";

describe("classifyRegime", () => {
  it("no-path when the one-way delay is absent", () => {
    expect(classifyRegime(null, 60)).toBe("no-path");
    expect(classifyRegime(undefined, 60)).toBe("no-path");
    expect(classifyRegime(Number.NaN, 60)).toBe("no-path");
  });

  it("live at zero / negligible delay (LAN, Kerbin-local)", () => {
    expect(classifyRegime(0, 60)).toBe("live");
    expect(classifyRegime(0.4, 60)).toBe("live"); // round-trip 0.8s
  });

  it("staged when the round-trip fits inside the descent", () => {
    // Mun ~4s one-way => 8s round-trip, descent ~40s: one decision fits.
    expect(classifyRegime(4, 40)).toBe("staged");
  });

  it("turns autonomous one delay before the round trip alone would say: a result is seen at 3N on the view clock, so 4 s each way needs more than 12 s of descent", () => {
    expect(classifyRegime(4, 13)).toBe("staged");
    expect(classifyRegime(4, 12)).toBe("autonomous");
    expect(classifyRegime(4, 10)).toBe("autonomous"); // 8 s round trip alone fits 10 s
  });

  it("is unchanged at N = 0 whatever the descent", () => {
    expect(classifyRegime(0, 5)).toBe("live");
    expect(classifyRegime(0, null)).toBe("live");
  });

  it("autonomous when the round-trip swamps the descent", () => {
    // A 30s round-trip against a 20s descent: no decision fits.
    expect(classifyRegime(15, 20)).toBe("autonomous");
  });

  it("falls back to an absolute cut when the descent window is unknown", () => {
    expect(classifyRegime(4, null)).toBe("staged"); // 8s round-trip
    expect(classifyRegime(3000, null)).toBe("autonomous"); // Duna-scale
  });
});

describe("deriveDelayClocks", () => {
  it("collapses every clock when LANDED: no stale future countdown", () => {
    // A landed vessel can still report a non-zero time-to-impact from residual CoM altitude.
    const c = deriveDelayClocks({
      oneWaySeconds: 2,
      suicideBurnCountdown: 30,
      timeToImpact: 50,
      landed: true,
    });
    expect(c.landed).toBe(true);
    expect(c.blindInSeconds).toBeNull();
    expect(c.blind).toBe(false);
    expect(c.commitInSeconds).toBeNull();
    expect(c.committed).toBe(false);
  });

  it("no path => no clocks, no-path regime", () => {
    const c = deriveDelayClocks({
      oneWaySeconds: null,
      suicideBurnCountdown: 30,
      timeToImpact: 50,
    });
    expect(c.regime).toBe("no-path");
    expect(c.oneWaySeconds).toBeNull();
    expect(c.commitInSeconds).toBeNull();
    expect(c.blindInSeconds).toBeNull();
    expect(c.committed).toBe(false);
    expect(c.blind).toBe(false);
  });

  /*
   * The countdown and the impact time count from the view instant, which is N behind the game's present. A command sent now reaches the vessel at view + 2N and its result is seen at view + 3N.
   */
  it("staged Mun descent: the countdown is read N behind the vessel, so a GO sent now reaches it at countdown - 2N and its result is seen at impact - 3N", () => {
    const c = deriveDelayClocks({
      oneWaySeconds: 4,
      suicideBurnCountdown: 30,
      timeToImpact: 50,
    });
    expect(c.regime).toBe("staged");
    expect(c.roundTripSeconds).toBe(8);
    expect(c.commitInSeconds).toBe(22); // 30 - 2 * 4
    expect(c.committed).toBe(false);
    expect(c.blindInSeconds).toBe(38); // 50 - 3 * 4
    expect(c.blind).toBe(false);
  });

  it("committed exactly when the countdown is no more than 2N: a GO sent at that instant would arrive as the burn starts", () => {
    const at = (countdown: number) =>
      deriveDelayClocks({
        oneWaySeconds: 4,
        suicideBurnCountdown: countdown,
        timeToImpact: 60,
      });
    expect(at(9).commitInSeconds).toBe(1);
    expect(at(9).committed).toBe(false);
    expect(at(8).commitInSeconds).toBe(0);
    expect(at(8).committed).toBe(true);
    expect(at(2).commitInSeconds).toBe(-6);
    expect(at(2).committed).toBe(true);
  });

  it("blind exactly when the impact is no more than 3N away: a command sent now would be answered after the vessel is down", () => {
    const at = (impact: number) =>
      deriveDelayClocks({
        oneWaySeconds: 4,
        suicideBurnCountdown: null,
        timeToImpact: impact,
      });
    expect(at(13).blindInSeconds).toBe(1);
    expect(at(13).blind).toBe(false);
    expect(at(12).blindInSeconds).toBe(0);
    expect(at(12).blind).toBe(true);
    expect(at(6).blindInSeconds).toBe(-6);
  });

  it("at N = 0 the margins are the raw countdown and impact time, as before the delay was counted", () => {
    const c = deriveDelayClocks({
      oneWaySeconds: 0,
      suicideBurnCountdown: 10,
      timeToImpact: 40,
    });
    expect(c.regime).toBe("live");
    expect(c.commitInSeconds).toBe(10);
    expect(c.blindInSeconds).toBe(40);
    expect(c.committed).toBe(false);
    expect(c.blind).toBe(false);
  });

  it("no burn solution => commit clock is null but the blind clock still runs, at impact - 3N", () => {
    const c = deriveDelayClocks({
      oneWaySeconds: 2,
      suicideBurnCountdown: null,
      timeToImpact: 30,
    });
    expect(c.commitInSeconds).toBeNull();
    expect(c.blindInSeconds).toBe(24);
  });
});
