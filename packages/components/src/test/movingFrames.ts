import { act } from "@ksp-gonogo/test-utils";
import { vi } from "vitest";

/**
 * Frames drawn by hand, for a test that steps through a movement: a callback
 * asked for with `requestAnimationFrame` runs at the next `frame`, and every
 * timer moves with it. `placeOf` stands in for the layout jsdom does not do.
 * Undo it with `vi.useRealTimers()` and `vi.restoreAllMocks()`.
 */
export function drawFramesByHand(placeOf: (this: HTMLElement) => DOMRect) {
  let now = 10_000;
  let id = 0;
  const queued = new Map<number, FrameRequestCallback>();
  vi.useFakeTimers({
    shouldAdvanceTime: true,
    toFake: ["setTimeout", "clearTimeout"],
  });
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((draw) => {
    id += 1;
    queued.set(id, draw);
    return id;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((n) => {
    queued.delete(n);
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    placeOf,
  );
  /** One drawn frame, `ms` after the last. */
  return (ms: number) =>
    act(async () => {
      now += ms;
      await vi.advanceTimersByTimeAsync(ms);
      const due = [...queued.values()];
      queued.clear();
      for (const draw of due) draw(now);
    });
}

/** The box an element drawn over the widget during a movement is given in its own style. */
export function styledPlace(el: HTMLElement): DOMRect {
  const px = (v: string) => Number.parseFloat(v) || 0;
  const { left, top, width, height } = el.style;
  return new DOMRect(px(left), px(top), px(width), px(height));
}
