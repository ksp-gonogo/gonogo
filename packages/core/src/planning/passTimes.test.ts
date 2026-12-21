import { describe, expect, it } from "vitest";
import { passLine, passTimer } from "./passTimes";

describe("passTimer", () => {
  it("gives each pass its wall time and the asks made while it ran", () => {
    let t = 1000;
    const timer = passTimer(() => t);
    timer.begin("first");
    timer.asked(3);
    t += 40;
    timer.begin("spread");
    timer.asked(10);
    timer.asked(5);
    t += 200;
    timer.begin("ground");
    t += 60;
    expect(timer.take()).toEqual({
      first: { ms: 40, asks: 3, bytes: 0, runs: 0 },
      spread: { ms: 200, asks: 15, bytes: 0, runs: 0 },
      ground: { ms: 60, asks: 0, bytes: 0, runs: 0 },
    });
  });

  it("gives the bytes of an answer to the pass that asked, even when it comes after that pass", () => {
    const timer = passTimer(() => 0);
    timer.begin("first");
    const firstAnswered = timer.asked(1);
    timer.begin("spread");
    timer.flew(8);
    const spreadAnswered = timer.asked(2);
    firstAnswered(560);
    spreadAnswered(1120);
    expect(timer.take()).toEqual({
      first: { ms: 0, asks: 1, bytes: 560, runs: 0 },
      spread: { ms: 0, asks: 2, bytes: 1120, runs: 8 },
    });
  });

  it("gives nothing when no pass ran, and drops asks made outside a pass", () => {
    const timer = passTimer(() => 0);
    timer.asked(4)(560);
    expect(timer.take()).toBeUndefined();
  });
});

describe("passTimer, taken more than once", () => {
  it("gives each pass once, and times a pass that runs after a take on its own", () => {
    let t = 0;
    const timer = passTimer(() => t);
    timer.begin("first");
    const lateAnswer = timer.asked(2);
    t += 30;
    expect(timer.take()).toEqual({
      first: { ms: 30, asks: 2, bytes: 0, runs: 0 },
    });
    expect(timer.take()).toBeUndefined();
    lateAnswer(900);
    expect(timer.take()).toBeUndefined();
    timer.begin("link");
    timer.asked(1)(100);
    t += 7;
    expect(timer.take()).toEqual({
      link: { ms: 7, asks: 1, bytes: 100, runs: 0 },
    });
  });
});

describe("passLine", () => {
  it("names each pass timed in the order they run, with its kilobytes, each run's share and the total", () => {
    expect(
      passLine({
        spread: { ms: 200, asks: 15, bytes: 96_000, runs: 8 },
        first: { ms: 40, asks: 3, bytes: 4_000, runs: 0 },
      }),
    ).toBe(
      "prediction passes first=40ms/3asks/4.0kB spread=200ms/15asks/96.0kB/12.0kB/run total=240ms",
    );
  });
});
