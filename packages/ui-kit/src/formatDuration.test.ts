import { describe, expect, it } from "vitest";
import {
  formatCountdown,
  formatDuration,
  formatIrlDuration,
  fullDurationWords,
} from "./formatDuration";
import { NULL_DISPLAY } from "./NullValue";

describe("formatDuration", () => {
  it("formats plain seconds below the minute boundary", () => {
    expect(formatDuration(45)).toBe("45s");
  });

  it("formats minutes + seconds", () => {
    expect(formatDuration(80)).toBe("1min 20s");
  });

  it("truncates (never rounds up) the smaller unit", () => {
    // The smaller unit is floored, not rounded, so a countdown never shows time that has not elapsed.
    expect(formatDuration(89)).toBe("1min 29s");
    expect(formatDuration(89.9)).toBe("1min 29s");
  });

  it("formats hours + minutes", () => {
    expect(formatDuration(8100)).toBe("2h 15min");
  });

  it("writes as many units as it is asked to, down to seconds, leaving off zeros at the end", () => {
    const t = 1 * 21600 + 1 * 3600 + 28 * 60 + 5;
    expect(formatDuration(t)).toBe("1d 1h");
    expect(formatDuration(t, { units: 3 })).toBe("1d 1h 28min");
    expect(formatDuration(t, { units: 4 })).toBe("1d 1h 28min 5s");
    expect(formatDuration(t, { units: 9 })).toBe("1d 1h 28min 5s");
    expect(formatDuration(21600 + 1700, { units: 3 })).toBe("1d 0h 28min");
    expect(formatDuration(21600 + 3600, { units: 4 })).toBe("1d 1h");
    expect(formatDuration(45, { units: 4 })).toBe("45s");
    expect(formatDuration(8100, { units: 1 })).toBe("2h 15min");
  });

  it("formats KSP days (6h) + hours", () => {
    // 3d 4h in KSP time = 3*21600 + 4*3600
    expect(formatDuration(3 * 21600 + 4 * 3600)).toBe("3d 4h");
  });

  it("formats KSP years (426d) + days", () => {
    // 1y 200d = 426d + 200d, in seconds
    expect(formatDuration(426 * 21600 + 200 * 21600)).toBe("1y 200d");
  });

  it("drops the smaller unit when it is exactly zero at that scale", () => {
    expect(formatDuration(2 * 3600)).toBe("2h");
    expect(formatDuration(60)).toBe("1min");
    expect(formatDuration(3600)).toBe("1h");
    expect(formatDuration(21600)).toBe("1d");
    expect(formatDuration(426 * 21600)).toBe("1y");
  });

  it("rolls a KSP day over at 6 hours, not 24", () => {
    expect(formatDuration(7 * 3600)).toBe("1d 1h");
  });

  it("rolls a KSP year over at 426 days", () => {
    expect(formatDuration(427 * 21600)).toBe("1y 1d");
  });

  it("formats zero as 0s without opts.ms", () => {
    expect(formatDuration(0)).toBe("0s");
  });

  it("floors sub-second durations to 0s without opts.ms", () => {
    expect(formatDuration(0.4)).toBe("0s");
    expect(formatDuration(0.9)).toBe("0s");
  });

  it("renders milliseconds below 1s when opts.ms is set", () => {
    expect(formatDuration(0.82, { ms: true })).toBe("820 ms");
    expect(formatDuration(0, { ms: true })).toBe("0 ms");
  });

  it("never shows a unit finer than seconds once at/above 1s, even with opts.ms", () => {
    expect(formatDuration(45, { ms: true })).toBe("45s");
  });

  it("prefixes T+ for a negative (past) signed input", () => {
    expect(formatDuration(-95, { sign: true })).toBe("T+1min 35s");
  });

  it("prefixes T− for a positive (future) signed input", () => {
    expect(formatDuration(95, { sign: true })).toBe("T−1min 35s");
  });

  it("treats zero as future (T−) when signed", () => {
    expect(formatDuration(0, { sign: true })).toBe("T−0s");
  });

  it("does not prefix a sign by default", () => {
    expect(formatDuration(-95)).toBe("1min 35s");
  });

  it("returns an em dash for non-finite input", () => {
    expect(formatDuration(Number.NaN)).toBe(NULL_DISPLAY);
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe(NULL_DISPLAY);
    expect(formatDuration(Number.NEGATIVE_INFINITY)).toBe(NULL_DISPLAY);
  });
});

describe("formatCountdown", () => {
  it("matches formatDuration for a positive value", () => {
    expect(formatCountdown(89)).toBe("1min 29s");
  });

  it("clamps negative input to zero rather than going negative", () => {
    expect(formatCountdown(-30)).toBe("0s");
  });

  it("never shows milliseconds or a sign prefix", () => {
    expect(formatCountdown(0.4)).toBe("0s");
    expect(formatCountdown(45)).toBe("45s");
  });

  it("returns an em dash for non-finite input", () => {
    expect(formatCountdown(Number.NaN)).toBe(NULL_DISPLAY);
    expect(formatCountdown(Number.POSITIVE_INFINITY)).toBe(NULL_DISPLAY);
  });
});

describe("formatIrlDuration", () => {
  it("uses a 24-hour day where formatDuration uses Kerbin's six", () => {
    // A reading taken yesterday is one day old on the wall calendar and four on Kerbin.
    const oneRealDay = 24 * 60 * 60;
    expect(formatIrlDuration(oneRealDay)).toBe("1d");
    expect(formatDuration(oneRealDay)).toBe("4d");
  });

  it("agrees with formatDuration below a day, where the ladders are shared", () => {
    for (const seconds of [0.4, 1, 45, 90, 3600, 5400]) {
      expect(formatIrlDuration(seconds)).toBe(formatDuration(seconds));
    }
  });

  it("has no year rung: a stale record reads in days", () => {
    // 428 real days, with no year rung.
    expect(formatIrlDuration(428 * 24 * 60 * 60)).toBe("428d");
  });

  it("returns an em dash for non-finite input", () => {
    expect(formatIrlDuration(Number.NaN)).toBe(NULL_DISPLAY);
    expect(formatIrlDuration(Number.POSITIVE_INFINITY)).toBe(NULL_DISPLAY);
  });
});

describe("fullDurationWords", () => {
  it("spells out a duration whose written form leaves a unit out", () => {
    /* 1 day and 17 minutes: the written form is `1d`. */
    expect(fullDurationWords(21600 + 17 * 60 + 25)).toBe(
      "1 day 0 hours 17 minutes 25 seconds",
    );
    expect(fullDurationWords(2 * 3600 + 30)).toBe(
      "2 hours 0 minutes 30 seconds",
    );
  });

  it("spells out a third unit the written form never reaches", () => {
    expect(fullDurationWords(3 * 21600 + 4 * 3600 + 10 * 60)).toBe(
      "3 days 4 hours 10 minutes",
    );
  });

  it("says nothing when the written form already says all of it", () => {
    expect(fullDurationWords(45)).toBeUndefined();
    expect(fullDurationWords(8100)).toBeUndefined();
    expect(fullDurationWords(2 * 3600)).toBeUndefined();
    expect(fullDurationWords(0)).toBeUndefined();
    expect(fullDurationWords(Number.NaN)).toBeUndefined();
  });

  it("keeps a single unit singular", () => {
    expect(fullDurationWords(3600 + 60 + 1)).toBe("1 hour 1 minute 1 second");
  });

  it("counts real days of 24 hours for a real-time duration", () => {
    expect(fullDurationWords(86400 + 5 * 60 + 9, true)).toBe(
      "1 day 0 hours 5 minutes 9 seconds",
    );
  });
});
