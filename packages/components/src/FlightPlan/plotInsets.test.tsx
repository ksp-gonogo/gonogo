import { render } from "@ksp-gonogo/test-utils";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usePlotInsets } from "./figures";

function Chart({ n, drawn = true }: { n: number; drawn?: boolean }) {
  const container = useRef<HTMLDivElement>(null);
  usePlotInsets(container);
  if (!drawn) return null;
  return (
    <div ref={container}>
      <div data-plot-area="">{n}</div>
    </div>
  );
}

describe("the plot insets a strip above a chart lines up to", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("watches the chart once, not again on every render", () => {
    const Real = globalThis.ResizeObserver;
    let made = 0;
    vi.stubGlobal(
      "ResizeObserver",
      class extends Real {
        constructor(cb: ResizeObserverCallback) {
          super(cb);
          made += 1;
        }
      },
    );
    const { rerender } = render(<Chart n={0} />);
    const first = made;
    for (let n = 1; n <= 5; n += 1) rerender(<Chart n={n} />);
    expect(first).toBeGreaterThan(0);
    expect(made).toBe(first);
  });

  it("starts watching a chart drawn only after a first render that drew nothing", () => {
    const Real = globalThis.ResizeObserver;
    let watching = 0;
    vi.stubGlobal(
      "ResizeObserver",
      class extends Real {
        observe(target: Element) {
          watching += 1;
          super.observe(target);
        }
      },
    );
    const { rerender } = render(<Chart n={0} drawn={false} />);
    expect(watching).toBe(0);
    rerender(<Chart n={1} />);
    expect(watching).toBeGreaterThan(0);
  });
});
