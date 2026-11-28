import type { Tone } from "@ksp-gonogo/sitrep-sdk";
import { type KeyboardEvent, useRef } from "react";
import styled from "styled-components";
import { slidingTransition, useSlidingIndicator } from "./slidingIndicator";
import { Tooltip } from "./Tooltip";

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
  const track = useRef<HTMLDivElement | null>(null);
  const chosenIndex = options.findIndex((o) => o.value === value);
  const fill = useSlidingIndicator(
    () => track.current,
    () => sides.current[chosenIndex],
    String(chosenIndex),
    true,
  );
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
        ref={track}
        role="radiogroup"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-disabled={disabled || undefined}
        $disabled={disabled}
      >
        {fill && chosenIndex >= 0 && (
          <Paddle__Fill
            aria-hidden="true"
            $tone={options[chosenIndex].tone ?? "neutral"}
            style={{ left: fill.left, width: fill.width }}
          />
        )}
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

export const Paddle__Track = styled.div<{ $disabled: boolean }>`
  position: relative;
  display: inline-flex;
  align-self: flex-start;
  width: fit-content;
  padding: var(--inset-segment-track);
  gap: var(--gap-related);
  border-radius: var(--radius-regular);
  border: var(--border-width-hairline) solid var(--color-border-subtle);
  background: var(--color-surface-sunken);
  opacity: ${({ $disabled }) => ($disabled ? 0.55 : 1)};
`;

/*
 * The chosen side's fill and the words drawn on it, as the Tabs selection is
 * an accent fill under inverse words. The fill holds no words of its own, so it
 * has to stand out from the sunken track. Each pair is a tone's status fill
 * and its on-status text, which the theme holds to 4.5:1 against each other,
 * and the fill is whichever half of the pair clears 3:1 on the track: the
 * status colour for the bright tones, the on-status colour for the dark ones.
 */
const CHOSEN_FILL: Readonly<Record<Tone, string>> = {
  neutral: "var(--color-neutral-on-status)",
  info: "var(--color-info-status)",
  go: "var(--color-go-on-status)",
  caution: "var(--color-caution-status)",
  warn: "var(--color-warn-status)",
  nogo: "var(--color-nogo-status)",
  offline: "var(--color-offline-on-status)",
};

const CHOSEN_WORDS: Readonly<Record<Tone, string>> = {
  neutral: "var(--color-neutral-status)",
  info: "var(--color-info-on-status)",
  go: "var(--color-go-status)",
  caution: "var(--color-caution-on-status)",
  warn: "var(--color-warn-on-status)",
  nogo: "var(--color-nogo-on-status)",
  offline: "var(--color-offline-status)",
};

/* The chosen side's fill, which slides to the other side when the choice changes. The sides come after it, so DOM order alone puts their words over it. */
export const Paddle__Fill = styled.span<{ $tone: Tone }>`
  position: absolute;
  top: var(--inset-segment-track);
  bottom: var(--inset-segment-track);
  border-radius: var(--radius-regular);
  background: ${({ $tone }) => CHOSEN_FILL[$tone]};
  ${slidingTransition("background")}
`;

export const Paddle__Side = styled.button<{ $chosen: boolean; $tone: Tone }>`
  position: relative;
  border: none;
  border-radius: var(--radius-regular);
  padding: var(--inset-control);
  font: inherit;
  font-size: var(--font-size-compact);
  cursor: pointer;
  background: transparent;
  color: var(--color-text-muted);
  transition: color var(--duration-base) var(--ease-standard);
  ${({ $chosen, $tone }) =>
    $chosen
      ? `background: ${CHOSEN_FILL[$tone]}; color: ${CHOSEN_WORDS[$tone]};`
      : ""}
  /* The fill behind the chosen side is its background, so the side itself takes only the words' colour. */
  background: transparent;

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
