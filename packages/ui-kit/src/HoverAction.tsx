import type { ComponentPropsWithoutRef, ReactNode } from "react";
import styled from "styled-components";

/**
 * Props for {@link HoverAction}. Any other `div` attribute is passed to the row.
 * Useful for putting a small control, such as a remove button, beside content
 * that fills the row. Used by {@link HoverAction}.
 *
 * @category Layout
 */
export interface HoverActionProps extends ComponentPropsWithoutRef<"div"> {
  /** The control, drawn over the row's left edge, centred 0.8rem in and in line with the row's first line. Give it its own accessible name. */
  action: ReactNode;
  /** The row's content, which takes the row's whole width. */
  children?: ReactNode;
}

/**
 * A row with a control drawn over its left edge, only while the pointer is
 * over the row or focus is inside it. The control takes no room of its own, so
 * the row's content keeps its full width. Where there is no pointer to hover
 * with, the control is always drawn. Useful for a remove button on each card
 * of a list, so the list stays quiet until the operator reaches for it. Used
 * by the Flight Plan editor's step cards.
 *
 * @category Layout
 */
export function HoverAction({ action, children, ...row }: HoverActionProps) {
  return (
    <HoverRow {...row}>
      <Gutter>{action}</Gutter>
      {children}
    </HoverRow>
  );
}

const Gutter = styled.div`
  position: absolute;
  top: calc(0.5rem - 1px);
  left: 0.8rem;
  z-index: var(--z-sticky);
  transform: translateX(-50%);
  opacity: 0;
  transition: opacity var(--duration-instant);
  @media (hover: none) {
    opacity: 1;
  }
`;

const HoverRow = styled.div`
  position: relative;
  isolation: isolate;
  &:hover > ${Gutter}, &:focus-within > ${Gutter} {
    opacity: 1;
  }
`;
