import { type ValueCommand, value } from "@ksp-gonogo/sitrep-sdk";
import { useId, useState } from "react";
import styled from "styled-components";
import { Button } from "./Button";
import { Cluster } from "./Cluster";
import {
  type CommandInputState,
  useCommandInput,
} from "./CommandButton/commandInput";
import { kspCalendar } from "./kspTime";
import { LiveRegion } from "./LiveRegion";
import { NULL_DISPLAY } from "./NullValue";
import { Stack } from "./Stack";
import { Text } from "./Text";
import { instantParts, TimePartsField } from "./TimeParts";
import { Tooltip } from "./Tooltip";
import { writeQuantity } from "./units";

/**
 * The props every {@link MissionDateField} takes, whether it changes an instant
 * the caller holds or sends a command. Useful for naming the instant and
 * choosing the coarse steps. Taken by both forms of {@link MissionDateField}.
 *
 * @category Form
 */
export interface MissionDateFieldBaseProps {
  /**
   * The instant being edited, in seconds since the game's epoch, or `null` when
   * there is none: a reading that did not arrive, a field the producer withheld.
   *
   * A non-finite number is read as `null` too, rather than clamped to the epoch.
   */
  value: number | null;

  /** Names the whole group for a screen reader: "Ignition", "Plan end". */
  label: string;

  /**
   * The coarse steps offered, in seconds, smallest first. Rendered as a minus
   * button and a plus button per entry. Defaults to a minute, ten minutes, an
   * hour and a day of the live calendar.
   *
   * An empty list removes the row entirely, for a caller with another nudge
   * control beside this one.
   */
  steps?: number[];
}

/**
 * The props of a {@link MissionDateField} that changes an instant the caller
 * holds.
 *
 * @category Form
 */
export interface PlainMissionDateFieldProps extends MissionDateFieldBaseProps {
  /** Called with the new instant, in whole seconds since the game's epoch. */
  onChange: (ut: number) => void;

  /** Greys the field and its buttons out and ignores input. */
  disabled?: boolean;

  command?: never;
  unavailable?: never;
}

/**
 * The props of a {@link MissionDateField} that sends a command. `value` is the
 * instant the vessel is commanded to hold. A nudge sends at once, a typed field
 * sends when the operator leaves it or presses Enter, and a word over the top
 * right of the group says what became of the send.
 *
 * @category Form
 */
export interface CommandedMissionDateFieldProps
  extends MissionDateFieldBaseProps {
  /** The command a change sends, made with `toArgs` on a `useCommand` handle and given the instant in seconds since the game's epoch. */
  // biome-ignore lint/suspicious/noExplicitAny: a command of any argument and reply types
  command: ValueCommand<number, any, any>;

  /** Why the field cannot be used now. It is drawn dimmed with this as its tip and nothing is sent. */
  unavailable?: string | null;

  onChange?: never;
  disabled?: never;
}

/**
 * Props for {@link MissionDateField}. Useful for letting the operator enter an
 * instant on the game's calendar. Taken by {@link MissionDateField}.
 *
 * @category Form
 */
export type MissionDateFieldProps =
  | PlainMissionDateFieldProps
  | CommandedMissionDateFieldProps;

/**
 * The five components of an instant on the game's own calendar: year, day,
 * hour, minute and second. Useful for the fields the operator types an instant
 * into. Used by {@link MissionDateField}.
 *
 * @category Form
 */
export interface MissionDateParts {
  /** The year, one-based: UT zero is Year 1. */
  year: number;
  /** The day of the year, one-based: UT zero is Day 1. */
  day: number;
  /** The hour of the day, from zero. */
  hour: number;
  /** The minute of the hour, from zero. */
  minute: number;
  /** The second of the minute, from zero. */
  second: number;
}

/**
 * The calendar components of a UT (seconds since the game's epoch). Years and
 * days are one-based, as in every other date this kit renders: UT zero is Year
 * 1 Day 1. Useful for showing the operator a UT as year, day, hour, minute and
 * second. Used by {@link MissionDateField}.
 *
 * A non-finite or negative UT gives the epoch. Check for an absent instant
 * before calling this rather than showing it as the epoch.
 *
 * @category Form
 */
export function partsOfUt(ut: number): MissionDateParts {
  const { year: YEAR, day: DAY, hour: HOUR, minute: MINUTE } = kspCalendar();
  const clamped = Number.isFinite(ut) ? Math.max(0, ut) : 0;

  const year = Math.floor(clamped / YEAR) + 1;
  const inYear = clamped % YEAR;
  const day = Math.floor(inYear / DAY) + 1;
  const inDay = inYear % DAY;

  return {
    year,
    day,
    hour: Math.floor(inDay / HOUR),
    minute: Math.floor((inDay % HOUR) / MINUTE),
    second: Math.floor(inDay % MINUTE),
  };
}

/**
 * The UT (seconds since the game's epoch) of a set of calendar components.
 * Useful for turning the year, day, hour, minute and second the operator typed
 * into an instant. Used by {@link MissionDateField}.
 *
 * Does not clamp an out-of-range component: an hour of 30 rolls into the next
 * day, so the operator never does the carry.
 *
 * @category Form
 */
export function utOfParts(parts: MissionDateParts): number {
  const { year: YEAR, day: DAY, hour: HOUR, minute: MINUTE } = kspCalendar();
  return (
    (parts.year - 1) * YEAR +
    (parts.day - 1) * DAY +
    parts.hour * HOUR +
    parts.minute * MINUTE +
    parts.second
  );
}

/**
 * A coarse step's label, written by the kit's duration formatter on the live
 * calendar's tiers, so a day's worth of seconds reads as a day.
 */
function stepLabel(seconds: number): string {
  return writeQuantity(value("s", seconds));
}

/**
 * A universal time entered as a calendar instant in one box of parts: year,
 * day, hour, minute and second, or day, month and year where the game has a
 * real-world epoch, plus coarse steps. Useful for letting the operator type an
 * instant they know, or step to one they are looking for. Used by the warp
 * control to warp to a chosen time.
 *
 * Digits are typed straight through: a full part moves to the next, and space,
 * colon or period moves early. The up and down arrow keys step the focused part
 * and carry into the larger ones.
 *
 * Calendar lengths come from the running game's calendar, so day 300 means
 * what the game's own clock calls day 300. Edits round to the second, so the
 * field never shows one instant and holds another.
 *
 * An instant nobody stated is not the epoch (UT 0, the start of the game's
 * calendar): `null` comes up empty with {@link NULL_DISPLAY}, the dash that
 * stands for no value, and nothing is committed until a component is typed.
 *
 * Given a `command`, a nudge sends at once and typed parts send together when
 * focus leaves the field or the operator presses Enter. Escape drops them.
 *
 * {@link UnitInput} with a `ut` unit renders this for you and emits a `Value`;
 * use this directly when you hold the instant as a bare number of seconds.
 *
 * @category Form
 */
export function MissionDateField(props: MissionDateFieldProps) {
  if (props.command) {
    return <CommandedMissionDateField {...props} command={props.command} />;
  }
  return (
    <MissionDateFieldView
      value={props.value}
      label={props.label}
      steps={props.steps}
      onChange={props.onChange}
      disabled={props.disabled}
    />
  );
}

function CommandedMissionDateField({
  command,
  unavailable,
  ...props
}: CommandedMissionDateFieldProps) {
  const input = useCommandInput({ command, unavailable });
  return (
    <MissionDateFieldView
      value={props.value}
      label={props.label}
      steps={props.steps}
      onChange={input.send}
      disabled={input.inert}
      input={input}
    />
  );
}

/*
 * Drawn over the top right of the group rather than in the flow, so the field
 * is the same size at rest and in every phase.
 */
const MissionDateField__Word = styled.span`
  position: absolute;
  inset-block-start: 0;
  inset-inline-end: 0;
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

const MissionDateField__Frame = styled.div`
  position: relative;
`;

function MissionDateFieldView({
  value,
  onChange,
  label,
  disabled,
  steps,
  input,
}: {
  value: number | null;
  onChange: (ut: number) => void;
  label: string;
  disabled?: boolean;
  steps?: number[];
  input?: CommandInputState<number>;
}) {
  const groupId = useId();
  const absentId = `${groupId}-absent`;
  // A non-finite number is the same absence as a null, reached by a different route.
  const instant = value !== null && Number.isFinite(value) ? value : null;
  const calendar = kspCalendar();
  // The edge without the phase, which would pad each box for a word it does not draw.
  const { "data-command-phase": _phase, ...edge } = input?.edge ?? {
    "data-command-phase": "",
  };
  const coarse = steps ?? [
    calendar.minute,
    10 * calendar.minute,
    calendar.hour,
    calendar.day,
  ];

  /*
   * A commanded field holds what is typed across its parts and sends it once,
   * on Enter or when focus leaves the field, so moving between parts sends
   * nothing.
   */
  const [held, setHeld] = useState<number | null>(null);
  const shown = input && held !== null ? held : instant;

  const commit = () => {
    if (held === null) return;
    setHeld(null);
    if (held !== instant) onChange(held);
  };

  const nudge = (step: number) => {
    if (shown === null) return;
    setHeld(null);
    onChange(shown + step);
  };

  const group = (
    <Stack
      gap="related-dense"
      role="group"
      aria-label={label}
      onBlur={(event) => {
        if (input && !event.currentTarget.contains(event.relatedTarget)) {
          commit();
        }
      }}
      onKeyDown={(event) => {
        if (!input) return;
        if (event.key === "Enter") commit();
        if (event.key === "Escape") setHeld(null);
      }}
    >
      <TimePartsField
        label={label}
        parts={instantParts()}
        value={shown}
        disabled={disabled}
        describedBy={absentId}
        labelParts
        edge={edge}
        onChange={(next) => (input ? setHeld(next) : onChange(next))}
      />
      {/* Words as well as the token, since the dash carries the absence only to an eye. */}
      {shown === null && (
        <Text id={absentId} level="muted" size="sm">
          {`${NULL_DISPLAY} no ${label.toLowerCase()} to show. Type one to state it.`}
        </Text>
      )}
      {coarse.length === 0 ? null : (
        <Cluster gap="related-packed" wrap justify="start">
          <Text level="faint" size="sm">
            NUDGE
          </Text>
          {/* Disabled over an absent instant: a step is relative, and there is nothing to step from. */}
          {coarse.map((step) => (
            <Button
              variant="ghost"
              size="sm"
              key={`minus-${step}`}
              disabled={disabled || shown === null}
              aria-label={`${label} earlier by ${stepLabel(step)}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => nudge(-step)}
            >
              {`-${stepLabel(step)}`}
            </Button>
          ))}
          {coarse.map((step) => (
            <Button
              variant="ghost"
              size="sm"
              key={`plus-${step}`}
              disabled={disabled || shown === null}
              aria-label={`${label} later by ${stepLabel(step)}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => nudge(step)}
            >
              {`+${stepLabel(step)}`}
            </Button>
          ))}
        </Cluster>
      )}
    </Stack>
  );

  if (!input) return group;
  return (
    <Tooltip text={input.tip}>
      <MissionDateField__Frame>
        {group}
        <MissionDateField__Word aria-hidden="true">
          {input.word}
        </MissionDateField__Word>
        <LiveRegion visuallyHidden>{input.announce}</LiveRegion>
      </MissionDateField__Frame>
    </Tooltip>
  );
}
