import type { HTMLAttributes, ReactNode } from "react";
import styled from "styled-components";
import { ReadoutCaption } from "./Readout";

/**
 * Props for {@link ControlLine}. Useful for naming one control in a stack of
 * controls. Taken by {@link ControlLine}.
 *
 * @category Form
 */
export interface ControlLineProps extends HTMLAttributes<HTMLDivElement> {
  /** What the control sets, in one or two words, drawn as a quiet uppercase caption. */
  label: ReactNode;
  /** The control: a switch, a stepper or a button. */
  children: ReactNode;
}

/**
 * One control with its name in a column to its left, inside a
 * {@link ControlLineGroup}. Useful for a stack of controls the operator scans by
 * name, such as the SAS, RCS and precision switches. The control never sits
 * straight after its label's text: every line in the group starts its control
 * at the same left edge.
 *
 * @category Form
 */
export function ControlLine({ label, children, ...rest }: ControlLineProps) {
  return (
    <ControlLine__Root data-control-line="" {...rest}>
      <ReadoutCaption>{label}</ReadoutCaption>
      <ControlLine__Control>{children}</ControlLine__Control>
    </ControlLine__Root>
  );
}

/**
 * A stack of {@link ControlLine}s whose labels share one column, as wide as the
 * longest label, and whose controls share the next, so every control starts at
 * the same left edge. Useful for any widget that puts several named controls
 * one under another. Used by the Navball's SAS, RCS and precision switches, the
 * switches of a part's game window, and the robotics controls.
 *
 * At 30rem wide and over, the lines run two to a row, in two label and control
 * column pairs. Below 11rem wide each control sits under its label. Any child
 * that is not a {@link ControlLine} takes a whole row at its own width. It fills the width its
 * parent gives it.
 *
 * @category Form
 */
export function ControlLineGroup({
  children,
  ...rest
}: Readonly<HTMLAttributes<HTMLDivElement>>) {
  return (
    <ControlLineGroup__Root {...rest}>
      <ControlLineGroup__Grid>{children}</ControlLineGroup__Grid>
    </ControlLineGroup__Root>
  );
}

/* The group's width is what both breakpoints read. A query cannot style its own container, so the grid is a child of it. */
const ControlLineGroup__Root = styled.div`
  container-type: inline-size;
  min-width: 0;
`;

const ControlLineGroup__Grid = styled.div`
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  column-gap: var(--gap-related);
  row-gap: var(--gap-related-dense);
  align-items: center;
  min-width: 0;

  & > :not([data-control-line]) {
    grid-column: 1 / -1;
    justify-self: start;
  }

  @container (min-width: 30rem) {
    grid-template-columns: repeat(2, max-content minmax(0, 1fr));
  }

  @container (max-width: 11rem) {
    grid-template-columns: minmax(0, 1fr);
    row-gap: var(--gap-related);
  }
`;

/* A subgrid across one label and control column pair, so its columns are the group's. */
const ControlLine__Root = styled.div`
  display: grid;
  grid-column: span 2;
  grid-template-columns: subgrid;
  align-items: center;
  min-width: 0;

  @container (max-width: 11rem) {
    grid-column: 1 / -1;
    row-gap: var(--gap-related-dense);
  }
`;

const ControlLine__Control = styled.div`
  display: flex;
  align-items: center;
  min-width: 0;
`;
