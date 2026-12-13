import type { AnyBoundCommand } from "@ksp-gonogo/sitrep-sdk";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import styled, { css } from "styled-components";
import { useBoundCommandInput } from "./CommandButton/commandInput";
import { commandOutlineEdge } from "./commandEdge";
import { focusRing } from "./focusRing";
import { LiveRegion } from "./LiveRegion";
import { GAP_VAR, type GapToken, RADIUS_VAR } from "./scales";
import { Tooltip } from "./Tooltip";
import { statusFill } from "./tone";

/**
 * Props for {@link SelectableRow}. Any other `button` attribute passes through,
 * except `type`, which is always `button`. Useful for letting the operator
 * choose one entry from a list. Taken by {@link SelectableRow}.
 *
 * @category FilterList
 */
export interface SelectableRowProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
  /**
   * Highlights the row as the active pick in a select-one list (a tracked
   * rotor, a targeted servo). Drives the go-toned fill and defaults
   * `aria-pressed`, so a caller sets the boolean once.
   */
  selected: boolean;
  /**
   * Gap between the stacked lines of content (a name line over a muted meta
   * line). Defaults to `caption`.
   */
  gap?: GapToken;
  /**
   * How the children sit. `stack` (default) is a column of lines. `split` is
   * one line whose first child takes the free width and whose other children
   * keep their own, for a name with a figure or tag trailing it. In a row too
   * narrow for both, the trailing children move to the next line.
   */
  layout?: "stack" | "split";
  /**
   * How `selected` reads. `fill` (default) floods the row in the go tone.
   * `outline` keeps the row's content on a raised ground edged in the accent,
   * for a row whose text should stay readable as it is.
   */
  selectedLook?: "fill" | "outline";
  /**
   * The command pressing the row sends, made with `with` on a `useCommand`
   * handle. A word at the row's end says what became of the press: "SENT"
   * while it is unanswered, then "Refused", "No reply" or "Found". A row that
   * closes its list on the press leaves the outcome to the delay rail.
   */
  command?: AnyBoundCommand;
  /** Why a command row cannot be pressed now. It is drawn dimmed with this as its tip and a press sends nothing. */
  unavailable?: string;
  /** What the row shows. */
  children?: ReactNode;
}

/**
 * A real `<button>` drawn as a full-width, left-aligned list row, for one
 * option in a pick-one list. Useful for letting the operator choose one entry,
 * such as a vessel or a radio channel, from a list. Used by the communications
 * inbox.
 *
 * Given a `command`, pressing the row sends it and a word over the row says
 * what became of the press.
 *
 * It stacks its children vertically (typically a name line over a muted meta
 * line) and fills in the go tone while `selected`. Text inherits the row's
 * colour, so plain spans inside pick up the selected tint. `aria-pressed`
 * follows `selected`.
 *
 * @example
 * ```tsx
 * import { SelectableRow, Stack, Text } from "@ksp-gonogo/ui-kit";
 *
 * interface Servo {
 *   id: string;
 *   name: string;
 *   group: string;
 * }
 *
 * function ServoList(props: {
 *   servos: readonly Servo[];
 *   selectedId: string | null;
 *   select: (id: string) => void;
 * }) {
 *   return (
 *     <Stack gap="rows">
 *       {props.servos.map((s) => (
 *         <SelectableRow
 *           key={s.id}
 *           selected={s.id === props.selectedId}
 *           onClick={() => props.select(s.id)}
 *         >
 *           <span>{s.name}</span>
 *           <Text level="muted" size="xs">{s.group}</Text>
 *         </SelectableRow>
 *       ))}
 *     </Stack>
 *   );
 * }
 * ```
 *
 * @category FilterList
 */
export function SelectableRow(props: SelectableRowProps) {
  if (props.command) {
    return <CommandedSelectableRow {...props} command={props.command} />;
  }
  const { command: _command, unavailable: _unavailable, ...rest } = props;
  return <PlainSelectableRow {...rest} />;
}

function CommandedSelectableRow({
  command,
  unavailable,
  children,
  onClick,
  ...rest
}: SelectableRowProps & { command: AnyBoundCommand }) {
  const input = useBoundCommandInput({ command, unavailable });
  return (
    <>
      <Tooltip text={input.tip}>
        <PlainSelectableRow
          {...rest}
          {...input.edge}
          onClick={(e) => {
            if (input.inert) return;
            input.send();
            onClick?.(e);
          }}
        >
          {children}
          <SelectableRow__Word aria-hidden="true">
            {input.word}
          </SelectableRow__Word>
        </PlainSelectableRow>
      </Tooltip>
      <LiveRegion visuallyHidden>{input.announce}</LiveRegion>
    </>
  );
}

function PlainSelectableRow({
  selected,
  gap = "caption",
  layout = "stack",
  selectedLook = "fill",
  children,
  ...rest
}: Omit<SelectableRowProps, "command" | "unavailable">) {
  return (
    <SelectableRow__Root
      type="button"
      aria-pressed={rest["aria-expanded"] === undefined ? selected : undefined}
      $selected={selected}
      $gap={gap}
      $layout={layout}
      $look={selectedLook}
      {...rest}
    >
      {children}
    </SelectableRow__Root>
  );
}

/*
 * Drawn over the end of the row rather than beside its content, so the row is
 * the same size at rest and in every phase.
 */
const SelectableRow__Word = styled.span`
  position: absolute;
  inset-inline-end: var(--gap-related);
  top: 50%;
  transform: translateY(-50%);
  padding-inline: var(--gap-related-dense);
  background: var(--color-surface-sunken);
  color: var(--color-text-muted);
  pointer-events: none;
  &:empty {
    display: none;
  }
  font-size: var(--font-size-caption);
  letter-spacing: calc(0.08em * var(--tracking-scale));
`;

const SelectableRow__Root = styled.button<{
  $selected: boolean;
  $gap: GapToken;
  $layout: "stack" | "split";
  $look: "fill" | "outline";
}>`
  display: flex;
  ${({ $layout }) =>
    $layout === "split"
      ? css`
          justify-content: space-between;
          align-items: baseline;
          /* A trailing figure that would squeeze the name below its longest word drops to the next line instead of printing over it. */
          flex-wrap: wrap;
          > :first-child {
            flex: 1 1 0;
            min-width: min-content;
          }
        `
      : css`
          flex-direction: column;
        `}
  gap: ${({ $gap }) => GAP_VAR[$gap]};
  width: 100%;
  text-align: left;
  padding: var(--inset-selectable-row);
  border-radius: ${RADIUS_VAR.regular};
  border: var(--border-width-hairline) solid
    ${({ $selected, $look }) =>
      !$selected
        ? "var(--color-border-subtle)"
        : $look === "outline"
          ? "var(--color-accent-fg)"
          : "transparent"};
  ${({ $selected, $look }) =>
    !$selected
      ? "background: transparent; color: inherit;"
      : $look === "outline"
        ? "background: var(--color-surface-raised); color: inherit;"
        : statusFill("go")}
  cursor: pointer;
  font-family: inherit;

  ${({ $selected }) =>
    $selected
      ? ""
      : css`
          @media (hover: hover) {
            &:hover:not(:disabled):not([aria-disabled="true"]) {
              border-color: var(--color-border-strong);
            }
          }
        `}

  &:disabled,
  &[aria-disabled="true"] {
    opacity: 0.4;
    cursor: not-allowed;
  }

  ${focusRing}

  &[data-command-phase] {
    position: relative;
  }

  ${commandOutlineEdge}
`;
