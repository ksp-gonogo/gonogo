import styled, { css } from "styled-components";

/** The rules that take an element out of sight and out of the layout while leaving it in the accessibility tree, for a kit part that hides an element it does not render itself. */
export const visuallyHiddenRules = css`
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
`;

/**
 * Screen-reader-only content: visually removed but kept in the accessibility
 * tree. Useful for giving an operator who uses assistive technology what a
 * sighted operator reads from another channel (colour, a ticking number), such
 * as a discrete power-state word beside a colour-coded net-rate readout, or the
 * word a currency icon stands for. Used by the station radio indicator.
 *
 * Pair it with `role="status" aria-live="polite"` to announce a discrete state
 * change; keep a streaming value out of the live region so it does not flood
 * the screen reader every tick.
 *
 * @example
 * ```tsx
 * import { VisuallyHidden } from "@ksp-gonogo/ui-kit";
 *
 * // `netRate` stands for a figure the widget reads, here a resource's rate of change.
 * <span role="status" aria-live="polite">
 *   <VisuallyHidden>{netRate < 0 ? "Draining" : "Charging"}</VisuallyHidden>
 * </span>
 * ```
 *
 * @category Typography
 */
export const VisuallyHidden = styled.span`
  ${visuallyHiddenRules}
`;
