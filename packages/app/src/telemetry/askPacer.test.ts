import { afterEach, describe, expect, it, vi } from "vitest";
import { askPacer } from "./askPacer";

describe("askPacer", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts at most the given number of asks in a second, in the order asked", async () => {
    vi.useFakeTimers();
    const turn = askPacer(2);
    const order: number[] = [];
    for (const i of [0, 1, 2, 3]) void turn().then(() => order.push(i));
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual([0, 1]);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(order).toEqual([0, 1, 2, 3]);
  });

  it("starts an ask made first ahead of the asks already waiting", async () => {
    vi.useFakeTimers();
    const turn = askPacer(1);
    const order: string[] = [];
    for (const i of [0, 1, 2]) void turn().then(() => order.push(`path ${i}`));
    void turn(true).then(() => order.push("body"));
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(["path 0"]);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(order).toEqual(["path 0", "body"]);
    await vi.advanceTimersByTimeAsync(2_200);
    expect(order).toEqual(["path 0", "body", "path 1", "path 2"]);
  });
});
