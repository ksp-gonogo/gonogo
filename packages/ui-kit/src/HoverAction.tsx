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
  /**
   * A second control, drawn directly under {@link HoverAction.action} on the
   * same centre line and shown and hidden with it, such as an edit button under
   * a remove button. It takes no room of its own, so the row must leave the
   * room under its first line. Give it its own accessible name.
   */
  below?: ReactNode;
  /**
   * What stands in the control's place while the control is hidden, such as the
   * row's number in a list. It gives way to the control when the control is
   * drawn, and a row with no action keeps it. Where there is no pointer to hover
   * with it is not drawn, since the control is always there: a row that needs it
   * then draws it in its own content, inside a {@link NoHoverOnly}.
   */
  resting?: ReactNode;
  /** The row's content, which takes the row's whole width. */
  children?: ReactNode;
}

/**
 * A row with a control drawn over its left edge, only while the pointer is
 * over the row or focus is inside it. The control takes no room of its own, so
 * the row's content keeps its full width. Where there is no pointer to hover
 * with, the control is always drawn. Useful for a remove button on each card
 * of a list, so the list stays quiet until the operator reaches for it, and
 * for numbering those cards in the same place. Used by the Flight Plan
 * editor's step cards.
 *
 * @category Layout
 */
export function HoverAction({
  action,
  below,
  resting,
  children,
  ...row
}: HoverActionProps) {
  const acts = action !== null && action !== undefined && action !== false;
  return (
    <HoverRow {...row}>
      <Gutter>
        {resting === undefined ? null : (
          <Resting data-gives-way={acts || undefined}>{resting}</Resting>
        )}
        {acts ? <Control>{action}</Control> : null}
        {below === undefined || below === null || below === false ? null : (
          <Below>{below}</Below>
        )}
      </Gutter>
      {children}
    </HoverRow>
  );
}

/* One cell for what rests and the control, so each is centred where the other was. */
const Gutter = styled.div`
  position: absolute;
  top: calc(0.5rem - 1px);
  left: 0.8rem;
  z-index: var(--z-sticky);
  transform: translateX(-50%);
  display: grid;
  /* As tall as the control at least, so what rests in a row with no action stands where it does in the others. */
  grid-auto-rows: minmax(1.5rem, auto);
  justify-items: center;
  align-items: center;
`;

const Resting = styled.div`
  grid-area: 1 / 1;
  pointer-events: none;
  font-size: var(--font-size-compact);
  transition: opacity var(--duration-instant);
  @media (hover: none) {
    display: none;
  }
`;

const Control = styled.div`
  grid-area: 1 / 1;
  opacity: 0;
  transition: opacity var(--duration-instant);
  @media (hover: none) {
    opacity: 1;
  }
`;

const Below = styled.div`
  position: absolute;
  top: 100%;
  left: 50%;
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
  &:hover ${Control}, &:focus-within ${Control},
  &:hover ${Below}, &:focus-within ${Below} {
    opacity: 1;
  }
  &:hover ${Resting}[data-gives-way],
  &:focus-within ${Resting}[data-gives-way] {
    opacity: 0;
  }
`;

/**
 * Props for {@link NoHoverOnly}: any `span` attribute, passed to the run it
 * draws. Useful for naming the run for assistive technology. Used by
 * {@link NoHoverOnly}.
 *
 * @category Layout
 */
export interface NoHoverOnlyProps extends ComponentPropsWithoutRef<"span"> {
  /** What is drawn where there is no pointer to hover with. */
  children?: ReactNode;
}

/**
 * A run of content drawn only where there is no pointer to hover with, such as
 * on a phone. Useful for showing the operator there what a {@link HoverAction}
 * shows beside its control on a screen with a pointer. Used by the Flight Plan
 * editor's step numbers.
 *
 * @category Layout
 */
export function NoHoverOnly(props: NoHoverOnlyProps) {
  return <NoHover {...props} />;
}

const NoHover = styled.span`
  display: none;
  @media (hover: none) {
    display: inline;
  }
`;
