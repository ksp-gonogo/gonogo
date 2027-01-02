import { type CSSProperties, useLayoutEffect, useRef, useState } from "react";
import styled, { css } from "styled-components";
import { fitBox } from "./fitBox";
import { focusRing } from "./focusRing";
import { tagLook } from "./tagLook";

/**
 * Props for {@link FilterChip}: its label, whether it is selected, an optional
 * count and the toggle handler.
 * Useful for letting the operator switch one filter term on or off. Used by
 * {@link FilterChip}.
 *
 * @category FilterList
 */
export interface FilterChipProps {
  /** The chip's text, which is also its accessible name. */
  label: string;
  /** Whether the filter is on. Drives `aria-pressed` and the filled look. */
  selected: boolean;
  /** An optional count drawn after the label, such as how many rows the filter matches. */
  count?: number;
  /** Called on press; flip `selected` here. */
  onToggle: () => void;
}

/**
 * A squared toggle `button` for one filter term, lettered like a {@link Tag},
 * with `aria-pressed` following `selected` and an optional count after the
 * label. It is filled while on and outlined while off. On a touch screen its
 * touch area is taller than the box it draws: 44 px where the chips sit in one
 * row, and 32 px where they wrap onto several rows of the same parent. Useful for
 * letting the operator switch one filter term on or off. Used by
 * {@link useRowFilter} for each contributed term, and by research and development. Use it
 * directly for a filter row of your own.
 *
 * @example
 * ```tsx
 * import { useState } from "react";
 * import { Cluster, FilterChip } from "@ksp-gonogo/ui-kit";
 *
 * const BODIES = ["Kerbin", "Mun", "Minmus"] as const;
 *
 * function BodyFilter({ countFor }: { countFor: (body: string) => number }) {
 *   const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
 *   const toggle = (body: string) =>
 *     setShown((prev) => {
 *       const next = new Set(prev);
 *       if (!next.delete(body)) next.add(body);
 *       return next;
 *     });
 *   return (
 *     <Cluster justify="start" wrap role="group" aria-label="Filters">
 *       {BODIES.map((body) => (
 *         <FilterChip
 *           key={body}
 *           label={body}
 *           selected={shown.has(body)}
 *           count={countFor(body)}
 *           onToggle={() => toggle(body)}
 *         />
 *       ))}
 *     </Cluster>
 *   );
 * }
 * ```
 *
 * @category FilterList
 */
export function FilterChip({
  label,
  selected,
  count,
  onToggle,
}: FilterChipProps) {
  const ref = useRef<HTMLButtonElement>(null);
  const rowGap = useWrappedRowGap(ref);
  return (
    <ChipButton
      ref={ref}
      type="button"
      onClick={onToggle}
      aria-pressed={selected}
      data-filter-chip=""
      data-wrapped={rowGap === null ? undefined : ""}
      style={
        rowGap === null
          ? undefined
          : ({ "--filter-chip-row-gap": `${rowGap}px` } as CSSProperties)
      }
    >
      <ChipBox $selected={selected}>
        <span>{label}</span>
        {count !== undefined && <Count>{count}</Count>}
      </ChipBox>
    </ChipButton>
  );
}

/*
 * The parent's row gap where the sibling chips sit on more than one row, else
 * null. A chip cannot learn this from CSS, and asking every caller to use one
 * wrapper would leave the chips already laid out in a `Cluster` as they were.
 * The height it changes does not affect where rows break, so it settles at once.
 */
function useWrappedRowGap(ref: { current: HTMLElement | null }): number | null {
  const [rowGap, setRowGap] = useState<number | null>(null);

  useLayoutEffect(() => {
    const parent = ref.current?.parentElement;
    if (!parent) return;
    const measure = () => {
      const tops = new Set<number>();
      for (const chip of parent.querySelectorAll<HTMLElement>(
        ":scope > [data-filter-chip]",
      )) {
        tops.add(chip.offsetTop);
      }
      setRowGap(
        tops.size > 1
          ? Number.parseFloat(getComputedStyle(parent).rowGap) || 0
          : null,
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    return () => observer.disconnect();
  });

  return rowGap;
}

/* The button is the touch area and draws nothing; the box inside it is the chip. Keeping the two in one layout box means wrapped rows can never overlap. */
const ChipButton = styled.button`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  background: none;
  border: none;
  font: inherit;
  cursor: pointer;

  ${focusRing}

  @media (pointer: coarse) {
    min-height: var(--touch-target);

    /* Rows 32 px apart, each touch area reaching half the gap each way so neighbouring rows meet without overlapping. */
    &[data-wrapped] {
      min-height: 32px;
      margin-block: calc(var(--filter-chip-row-gap) / -2);
    }
  }
`;

const ChipBox = styled.span<{ $selected: boolean }>`
  ${fitBox("chip")}
  ${tagLook}
  display: inline-flex;
  align-items: center;
  gap: var(--gap-glyph-control);
  padding: var(--inset-chip);
  transition:
    background var(--duration-fast) var(--ease-standard),
    border-color var(--duration-fast) var(--ease-standard),
    color var(--duration-fast) var(--ease-standard);

  border: var(--border-width-hairline) solid;

  /* Hover sits in the outlined branch: a filled chip already carries the accent. */
  ${({ $selected }) =>
    $selected
      ? css`
          background: var(--color-accent-fg);
          color: var(--color-text-inverse);
          border-color: var(--color-accent-fg);
        `
      : css`
          background: transparent;
          color: var(--color-text-dim);
          border-color: var(--color-border-subtle);

          ${ChipButton}:hover & {
            border-color: var(--color-accent-fg);
            color: var(--color-text-primary);
          }
        `}
`;

const Count = styled.span`
  font-variant-numeric: tabular-nums;
`;
