import type { ReactNode } from "react";
import styled from "styled-components";
import { GAP_VAR, type GapToken } from "./scales";

/**
 * Props for {@link HeadedGroup}. Useful for putting a heading over content that
 * may draw nothing. Taken by {@link HeadedGroup}.
 *
 * @category Layout
 */
export interface HeadedGroupProps {
  /** The heading drawn above the content, for example the name of the mod a set of figures comes from. Without one the content is drawn alone. */
  heading?: ReactNode;
  /** The content under the heading, any of which may render no DOM nodes. */
  children?: ReactNode;
  /** Gap between the heading and the content. Defaults to `related-compact`. */
  gap?: GapToken;
}

const Group = styled.div<{ $gap: GapToken }>`
  display: flex;
  flex-direction: column;
  gap: ${({ $gap }) => GAP_VAR[$gap]};

  &:has(> [data-headed-group-heading]:only-child) {
    display: none;
  }
`;

/**
 * A heading over a column of content that hides the whole column, heading
 * included, when the content renders no DOM nodes. Useful where the operator
 * should never see a heading with nothing under it, such as a mod's name over
 * charts that have no data. Used by the step detail of the flight plan.
 *
 * @category Layout
 */
export function HeadedGroup({
  heading,
  children,
  gap = "related-compact",
}: HeadedGroupProps) {
  return (
    <Group $gap={gap}>
      {heading ? <div data-headed-group-heading="">{heading}</div> : null}
      {children}
    </Group>
  );
}
