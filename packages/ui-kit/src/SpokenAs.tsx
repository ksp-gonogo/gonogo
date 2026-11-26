import type { ReactNode } from "react";
import { VisuallyHidden } from "./VisuallyHidden";

/** The minus or launch-clock sign a written duration opens with, which its spelled-out words open with too. */
export function writtenSign(written: string): string {
  return /^(?:T[+−-]|[−-])/.exec(written)?.[0] ?? "";
}

/**
 * Props for {@link SpokenAs}. Useful for giving a figure written short the
 * words the operator hears for it. Used by {@link SpokenAs}.
 *
 * @category Typography
 */
export interface SpokenAsProps {
  /** What a screen reader reads in place of `children`. */
  words: string;
  /** What is drawn. */
  children: ReactNode;
}

/**
 * Draws its children and has a screen reader read `words` in their place, such
 * as "1 day 0 hours 17 minutes 25 seconds" for a duration drawn as `1d`.
 * Useful for giving an operator who uses assistive technology all of a figure
 * the tile has room to write only in part, without adding a tab stop. Used by
 * {@link Unit} and {@link Countdown}.
 *
 * @category Typography
 */
export function SpokenAs({ words, children }: SpokenAsProps) {
  return (
    <>
      <span aria-hidden="true">{children}</span>
      <VisuallyHidden data-unit-word="">{words}</VisuallyHidden>
    </>
  );
}
