import { afterEach, describe, expect, it, vi } from "vitest";
import { bytePacer } from "./bytePacer";

describe("bytePacer", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts at most the given bytes in a second, in the order asked", async () => {
    vi.useFakeTimers();
    const pace = bytePacer(100);
    const order: number[] = [];
    for (const [i, bytes] of [60, 40, 30, 80].entries())
      void pace(bytes).then(() => order.push(i));
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual([0, 1]);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(order).toEqual([0, 1, 2]);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(order).toEqual([0, 1, 2, 3]);
  });

  it("starts a send larger than a second holds alone, and holds what follows for the seconds it fills", async () => {
    vi.useFakeTimers();
    const pace = bytePacer(100);
    const order: string[] = [];
    void pace(10).then(() => order.push("small"));
    void pace(300).then(() => order.push("large"));
    void pace(10).then(() => order.push("after"));
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(["small"]);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(order).toEqual(["small", "large"]);
    await vi.advanceTimersByTimeAsync(2_200);
    expect(order).toEqual(["small", "large"]);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(order).toEqual(["small", "large", "after"]);
  });
});
