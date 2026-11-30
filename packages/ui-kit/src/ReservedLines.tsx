import type { ReactNode } from "react";
import styled from "styled-components";
import { Tooltip } from "./Tooltip";

const LINE_HEIGHT = 1.3;

const ReservedLines__Box = styled.div<{ $lines: number }>`
  flex: none;
  font-size: var(--font-size-value);
  line-height: ${LINE_HEIGHT};
  height: ${({ $lines }) => $lines * LINE_HEIGHT}em;
  overflow: hidden;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: ${({ $lines }) => $lines};
`;

/**
 * Props for {@link ReservedLines}.
 *
 * @category Layout
 */
export interface ReservedLinesProps {
  /** How many lines of the `sm` text step the block's height holds. */
  lines: number;
  /** The words drawn, or nothing while there are none. */
  children?: ReactNode;
  /** The full words as a tooltip, for a sentence longer than the lines held. */
  title?: string;
}

/**
 * A block that always takes the height of `lines` lines of the `sm` text step,
 * with words in it or without, and ends what runs past them with an ellipsis. Useful for a
 * caution that comes and goes under a figure, so its arrival moves nothing
 * else in the widget. Used by the Rendezvous widget's refusal caution.
 *
 * @example
 * ```tsx
 * import { ReservedLines, Text } from "@ksp-gonogo/ui-kit";
 *
 * function Caution(props: { words?: string }) {
 *   return (
 *     <ReservedLines lines={2} title={props.words}>
 *       {props.words !== undefined && <Text size="sm" tone="caution">{props.words}</Text>}
 *     </ReservedLines>
 *   );
 * }
 * ```
 *
 * @category Layout
 */
export function ReservedLines({
  lines,
  children,
  title,
}: Readonly<ReservedLinesProps>) {
  return (
    <Tooltip text={title}>
      <ReservedLines__Box $lines={lines}>{children}</ReservedLines__Box>
    </Tooltip>
  );
}
