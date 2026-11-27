import type { Tone } from "@ksp-gonogo/sitrep-sdk";
import { type KeyboardEvent, useRef } from "react";
import styled from "styled-components";
import { Tooltip } from "./Tooltip";
import { statusFill } from "./tone";

/**
 * One side of a {@link Paddle}: the value it stands for, the word on it, and
 * the fill it takes while chosen. Listed in a {@link PaddleProps}'s `options`.
 *
 * @category Form
 */
export interface PaddleOption<Choice extends string> {
  /** The setting this side stands for, which `onChange` is called with when the operator chooses it. */
  value: Choice;
  /** The word on this side of the paddle. */
  label: string;
  /** The fill while this side is chosen. Defaults to `neutral`. */
  tone?: Tone;
}

/**
 * Props for {@link Paddle}. Useful for letting the operator choose between two
 * settings while seeing both. Taken by {@link Paddle}.
 *
 * @category Form
 */
export interface PaddleProps<Choice extends string> {
  /** The two sides, in the order drawn. */
  options: readonly [PaddleOption<Choice>, PaddleOption<Choice>];
  /** The side chosen now. The paddle is controlled: it shows this and changes only when the caller changes it. */
  value: Choice;
  /** Called with the side the operator chose. */
  onChange: (value: Choice) => void;
  /** The paddle's accessible name, for a paddle whose row shows its own label. Give this or `aria-labelledby`. */
  "aria-label"?: string;
  /** The id of the element that names the paddle. */
  "aria-labelledby"?: string;
  /** Why the paddle cannot be moved now. It is drawn dimmed with this as its tip, and neither side can be chosen. */
  disabledReason?: string;
}

/**
 * A two-position switch with both of its settings written on it, as two
 * buttons side by side in one well, and the chosen one lit in its own tone.
 * Useful for a choice between two named settings where the operator should
 * see the one not chosen as well, such as whether the craft fires a plan step
 * itself. Used by the Flight Plan's Action group step dialog.
 *
 * It only shows and changes a value its caller holds, and sends nothing to
 * the craft.
 *
 * A radio group of two: the chosen side is the tab stop, and the arrow keys
 * move to the other side.
 *
 * @category Form
 */
export function Paddle<Choice extends string>({
  options,
  value,
  onChange,
  disabledReason,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
}: PaddleProps<Choice>) {
  const disabled = disabledReason !== undefined && disabledReason !== "";
  const sides = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key))
      return;
    e.preventDefault();
    if (disabled) return;
    const other = index === 0 ? 1 : 0;
    onChange(options[other].value);
    sides.current[other]?.focus();
  };
  return (
    <Tooltip text={disabled ? disabledReason : undefined}>
      <Paddle__Track
        role="radiogroup"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-disabled={disabled || undefined}
        $disabled={disabled}
      >
        {options.map((option, index) => {
          const chosen = option.value === value;
          return (
            <Paddle__Side
              key={option.value}
              ref={(el) => {
                sides.current[index] = el;
              }}
              type="button"
              role="radio"
              aria-checked={chosen}
              aria-disabled={disabled || undefined}
              tabIndex={chosen ? 0 : -1}
              $chosen={chosen}
              $tone={option.tone ?? "neutral"}
              onClick={() => {
                if (!disabled && !chosen) onChange(option.value);
              }}
              onKeyDown={(e) => onKeyDown(e, index)}
            >
              {option.label}
            </Paddle__Side>
          );
        })}
      </Paddle__Track>
    </Tooltip>
  );
}

const Paddle__Track = styled.div<{ $disabled: boolean }>`
  display: inline-flex;
  align-self: flex-start;
  width: fit-content;
  padding: var(--inset-segment-track);
  gap: var(--gap-related-dense);
  border-radius: var(--radius-regular);
  border: var(--border-width-hairline) solid var(--color-border-subtle);
  background: var(--color-surface-sunken);
  opacity: ${({ $disabled }) => ($disabled ? 0.55 : 1)};
`;

const Paddle__Side = styled.button<{ $chosen: boolean; $tone: Tone }>`
  border: none;
  border-radius: var(--radius-regular);
  padding: var(--inset-control);
  font: inherit;
  font-size: var(--font-size-compact);
  cursor: pointer;
  background: transparent;
  color: var(--color-text-muted);
  transition: background var(--duration-base) var(--ease-standard), color var(--duration-base) var(--ease-standard);
  ${({ $chosen, $tone }) => ($chosen ? statusFill($tone) : "")}

  &[aria-disabled="true"] {
    cursor: not-allowed;
  }

  &:focus-visible {
    outline: 2px solid var(--color-focus);
    outline-offset: 2px;
  }

  @media (pointer: coarse) {
    min-height: 44px;
  }
`;
