import { useLayoutEffect, useState } from "react";

/** Where a sliding selection indicator sits inside its track, in CSS pixels from the track's padding edge. */
export interface IndicatorBox {
  left: number;
  width: number;
}

/**
 * The box of the chosen element inside its track, for an absolutely placed
 * indicator that slides from one choice to the next. Re-measured whenever the
 * track or the chosen element resizes, and whenever `key` changes. Null while
 * there is no track or nothing is chosen.
 */
export function useSlidingIndicator(
  track: () => HTMLElement | null | undefined,
  chosen: () => HTMLElement | null | undefined,
  /** What moves the chosen element, such as its id and the number of choices, joined into one value. */
  key: string,
  /** Measure to the fraction of a pixel, for an indicator that must cover its choice to the edge. Whole pixels otherwise. */
  exact = false,
): IndicatorBox | null {
  // Measured, since labels differ in width and the indicator must land exactly on the chosen one.
  const [box, setBox] = useState<IndicatorBox | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the getters read refs, so the caller's key is what says the chosen element moved.
  useLayoutEffect(() => {
    const bar = track();
    const target = chosen();
    if (!bar || !target) {
      setBox(null);
      return;
    }
    const measure = () => {
      const el = chosen();
      if (!el) return;
      const next = exact
        ? exactBox(bar, el)
        : // offsetLeft is relative to the track, which scrolls with its children, so the indicator does too.
          { left: el.offsetLeft, width: el.offsetWidth };
      setBox((prev) =>
        prev && prev.left === next.left && prev.width === next.width
          ? prev
          : next,
      );
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(bar);
    ro.observe(target);
    return () => ro.disconnect();
  }, [key]);

  return box;
}

/**
 * The chosen element's box inside the track from the rendered boxes, since
 * offsetLeft and offsetWidth round to whole pixels and leave a sliver of a
 * fractional-width choice uncovered. Counted from the track's padding edge and
 * its scrolled content, so the indicator scrolls with the choices.
 */
function exactBox(bar: HTMLElement, el: HTMLElement): IndicatorBox {
  const t = bar.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  // A scale on an ancestor, such as a dialog opening, scales the rendered boxes but not the layout the indicator is placed in.
  const scale = bar.offsetWidth > 0 ? t.width / bar.offsetWidth : 1;
  return {
    left: (r.left - t.left) / scale - bar.clientLeft + bar.scrollLeft,
    width: r.width / scale,
  };
}

/**
 * The indicator's slide, given the properties it animates beyond its place and
 * width. With motion damped the indicator simply appears on the new choice.
 */
export function slidingTransition(...extra: string[]): string {
  const moves = ["left", "width", ...extra]
    .map((p) => `${p} var(--duration-base) var(--ease-standard)`)
    .join(",\n    ");
  return `
  transition:
    ${moves};

  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }
`;
}
