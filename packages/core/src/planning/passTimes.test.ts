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
    expect(timer.finish()).toEqual({
      first: { ms: 40, asks: 3 },
      spread: { ms: 200, asks: 15 },
      ground: { ms: 60, asks: 0 },
    });
  });

  it("gives nothing when no pass ran, and drops asks made outside a pass", () => {
    const timer = passTimer(() => 0);
    timer.asked(4);
    expect(timer.finish()).toBeUndefined();
  });
});

describe("passLine", () => {
  it("names each pass timed in the order they run, with the total", () => {
    expect(
      passLine({
        spread: { ms: 200, asks: 15 },
        first: { ms: 40, asks: 3 },
      }),
    ).toBe(
      "prediction passes first=40ms/3asks spread=200ms/15asks total=240ms",
    );
  });
});
