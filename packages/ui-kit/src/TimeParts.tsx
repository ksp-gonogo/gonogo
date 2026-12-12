import {
  type FocusEvent,
  type KeyboardEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import styled from "styled-components";
import { commandEdge } from "./commandEdge";
import { focusRing } from "./focusRing";
import { kspCalendar } from "./kspTime";
import { NULL_DISPLAY } from "./NullValue";
import { VisuallyHidden } from "./VisuallyHidden";

/** One typed part of a time: a calendar component of an instant, or one rung of a duration. */
export interface TimePart {
  key: string;
  /** The word a screen reader hears after the field's name, such as `DAY`. */
  name: string;
  /** The unit drawn beside the digits. */
  suffix: (total: number | null) => string;
  /** Shows the part as a word, such as a month's name, whenever it is not being typed. It is still typed as digits. */
  word?: (total: number) => string;
  /** Digits that fill the part and move on to the next. */
  width: number;
  /** Zero-padded to this many digits when it is not being typed. */
  pad: number;
  /** The lowest number typing can state: a one-based date part cannot be zero. */
  min: number;
  /** Keeps a fraction, on the smallest rung of a duration. */
  fraction: boolean;
  read: (total: number) => number;
  /** The total with this part set to `n`. An `n` outside the part's range carries into the larger parts. */
  write: (total: number | null, n: number) => number;
}

/** The parts of a duration over rungs of the given sizes in seconds, largest first. */
export function durationParts(
  symbols: readonly string[],
  sizes: readonly number[],
): TimePart[] {
  const split = (total: number) => {
    let rest = total;
    return sizes.map((size, index) => {
      const whole =
        index === sizes.length - 1 ? rest / size : Math.trunc(rest / size);
      rest -= whole * size;
      return whole;
    });
  };
  return symbols.map((symbol, index) => {
    const read = (total: number) => split(total)[index];
    return {
      key: symbol,
      name: symbol,
      suffix: () => symbol,
      // The largest rung has no upper limit, so it is left with a separator key.
      width: index === 0 ? 4 : 2,
      pad: index === 0 ? 1 : 2,
      min: 0,
      fraction: index === symbols.length - 1,
      read,
      write: (total, n) => (total ?? 0) + (n - read(total ?? 0)) * sizes[index],
    };
  });
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** The parts of an instant on the running game's calendar: a real date where the game has an epoch, else year and day. */
export function instantParts(): TimePart[] {
  const { epochMs } = kspCalendar();
  return epochMs === undefined ? gameDateParts() : realDateParts(epochMs);
}

function gameDateParts(): TimePart[] {
  const c = kspCalendar();
  const inYear = (ut: number) => Math.max(0, ut) % c.year;
  const inDay = (ut: number) => inYear(ut) % c.day;
  const part = (
    key: string,
    name: string,
    suffix: string,
    width: number,
    pad: number,
    min: number,
    size: number,
    read: (ut: number) => number,
  ): TimePart => ({
    key,
    name,
    suffix: () => suffix,
    width,
    pad,
    min,
    fraction: false,
    read,
    write: (total, n) => {
      const from = Math.floor(Math.max(0, total ?? 0));
      return from + (n - read(from)) * size;
    },
  });
  return [
    part("year", "YEAR", "Y", 4, 1, 1, c.year, (ut) => {
      return Math.floor(Math.max(0, ut) / c.year) + 1;
    }),
    part(
      "day",
      "DAY",
      "D",
      String(Math.ceil(c.year / c.day)).length,
      1,
      1,
      c.day,
      (ut) => Math.floor(inYear(ut) / c.day) + 1,
    ),
    part("hour", "HR", "h", 2, 2, 0, c.hour, (ut) =>
      Math.floor(inDay(ut) / c.hour),
    ),
    part("minute", "MIN", "min", 2, 2, 0, c.minute, (ut) =>
      Math.floor((inDay(ut) % c.hour) / c.minute),
    ),
    part("second", "SEC", "s", 2, 2, 0, 1, (ut) =>
      Math.floor(inDay(ut) % c.minute),
    ),
  ];
}

/*
 * Read and written in UTC, as formatKspDate reads them, so the parts agree with
 * the date printed everywhere else. `setUTCFullYear` rather than `Date.UTC`,
 * which maps years 0 to 99 onto the 1900s.
 */
function realDateParts(epochMs: number): TimePart[] {
  const at = (ut: number) => new Date(epochMs + Math.max(0, ut) * 1000);
  const fields = (d: Date) => [
    d.getUTCDate(),
    d.getUTCMonth(),
    d.getUTCFullYear(),
    d.getUTCHours(),
    d.getUTCMinutes(),
    d.getUTCSeconds(),
  ];
  const part = (
    key: string,
    name: string,
    suffix: (total: number | null) => string,
    width: number,
    pad: number,
    min: number,
    index: number,
    shown: number,
    word?: (total: number) => string,
  ): TimePart => ({
    key,
    name,
    suffix,
    word,
    width,
    pad,
    min,
    fraction: false,
    read: (ut) => fields(at(ut))[index] + shown,
    write: (total, n) => {
      const next = fields(at(total ?? 0));
      next[index] = n - shown;
      const date = new Date(0);
      date.setUTCFullYear(next[2], next[1], next[0]);
      date.setUTCHours(next[3], next[4], next[5], 0);
      return Math.round((date.getTime() - epochMs) / 1000);
    },
  });
  return [
    part("day", "DAY", () => "d", 2, 2, 1, 0, 0),
    part(
      "month",
      "MONTH",
      (total) => (total === null ? "mon" : ""),
      2,
      2,
      1,
      1,
      1,
      (total) => MONTHS[at(total).getUTCMonth()],
    ),
    part("year", "YEAR", () => "y", 4, 1, 1, 2, 0),
    part("hour", "HR", () => "h", 2, 2, 0, 3, 0),
    part("minute", "MIN", () => "min", 2, 2, 0, 4, 0),
    part("second", "SEC", () => "s", 2, 2, 0, 5, 0),
  ];
}

function digitsIn(text: string): number {
  return text.replace(/\D/g, "").length;
}

function shownNumber(part: TimePart, n: number): string {
  const trimmed = Math.round(n * 1e6) / 1e6;
  const [whole, rest] = String(trimmed).split(".");
  const padded = whole.padStart(part.pad, "0");
  return rest === undefined ? padded : `${padded}.${rest}`;
}

function isNumber(text: string): boolean {
  return text.trim() !== "" && Number.isFinite(Number(text));
}

function restingText(part: TimePart, total: number): string {
  return part.word?.(total) ?? shownNumber(part, part.read(total));
}

const SEPARATORS = new Set([" ", ":", "."]);

export interface TimePartsFieldProps {
  /** Names each part for a screen reader, as `<label> <part name>`. */
  label: string;
  parts: readonly TimePart[];
  /** The total, or null for no value, which shows every part empty. */
  value: number | null;
  onChange: (next: number) => void;
  disabled?: boolean;
  /** Written to each part so an absent value is spoken on focus. */
  describedBy?: string;
  /** Gives each part a real `<label>` with its bare name, beside the group's own. */
  labelParts?: boolean;
  /** The id of a visible name, which makes the box a named group of its parts. */
  labelledBy?: string;
  /** Command-state attributes, drawn on the box and carried by each part. */
  edge?: Record<string, string | boolean | undefined>;
  onBlur?: (event: FocusEvent<HTMLDivElement>) => void;
}

/**
 * One box of number parts that are typed straight through: a full part moves to
 * the next, a separator key moves early, and the arrow keys step a part and
 * carry into the larger ones on the game's calendar.
 */
export function TimePartsField({
  label,
  parts,
  value,
  onChange,
  disabled,
  describedBy,
  labelParts = false,
  labelledBy,
  edge,
  onBlur,
}: Readonly<TimePartsFieldProps>) {
  const id = useId();
  const fields = useRef<Record<string, HTMLInputElement | null>>({});
  const reselect = useRef<string | null>(null);
  /* The part the operator selected with select-all, whose next digit or deletion replaces it rather than extending the draft. */
  const allSelected = useRef<string | null>(null);
  const [draft, setDraft] = useState<{
    key: string;
    text: string;
    /** The total the part was first typed over. */
    from: number | null;
    /** The total this draft produced, which it stands against. */
    against: number | null;
  } | null>(null);

  /* Selected after the commit, because writing a new value into a focused field drops its selection. */
  useLayoutEffect(() => {
    if (reselect.current === null) return;
    const field = fields.current[reselect.current];
    reselect.current = null;
    if (field && document.activeElement === field) field.select();
  });

  const typedTotal = (part: TimePart, text: string, from: number | null) => {
    const typed = Number(text);
    const whole = part.fraction ? typed : Math.round(typed);
    return Math.max(0, part.write(from, Math.max(part.min, whole)));
  };

  /* A draft stands only while the value is the one it produced: a move from anywhere else shows through. */
  const standing = (part: TimePart) => {
    if (draft === null || draft.key !== part.key) return null;
    return Object.is(draft.against, value) ? draft : null;
  };

  const focusPart = (key: string | undefined) => {
    if (key === undefined) return;
    reselect.current = key;
    fields.current[key]?.focus();
  };

  const type = (index: number, text: string, target: HTMLInputElement) => {
    const part = parts[index];
    const from = standing(part)?.from ?? value;
    if (!isNumber(text)) {
      // Deleting what was typed puts back the value it was typed over, so an emptied part is never a zero or a stray digit.
      const restore = text.trim() === "" && from !== null && from !== value;
      setDraft({
        key: part.key,
        text,
        from,
        against: restore ? from : value,
      });
      if (restore) onChange(from);
      return;
    }
    const next = typedTotal(part, text, from);
    const full = !text.includes(".") && digitsIn(text) >= part.width;
    setDraft(full ? null : { key: part.key, text, from, against: next });
    onChange(next);
    if (full && document.activeElement === target) {
      focusPart(parts[index + 1]?.key ?? part.key);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>, index: number) => {
    const part = parts[index];
    const { key } = event;
    const replacing = allSelected.current === part.key;
    allSelected.current = null;
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      key.toLowerCase() === "a"
    ) {
      allSelected.current = part.key;
      return;
    }
    if (key === "ArrowUp" || key === "ArrowDown") {
      event.preventDefault();
      if (value === null) return;
      setDraft(null);
      reselect.current = part.key;
      const step = key === "ArrowUp" ? 1 : -1;
      onChange(Math.max(0, part.write(value, part.read(value) + step)));
      return;
    }
    if (key === "ArrowLeft" || key === "ArrowRight") {
      event.preventDefault();
      focusPart(parts[index + (key === "ArrowLeft" ? -1 : 1)]?.key);
      return;
    }
    /*
     * Digits and deletion are applied here rather than left to the browser: a
     * number input exposes no caret, and whether its selection survives a
     * re-render differs by engine. The first digit in a part replaces it.
     */
    const typing = replacing ? null : standing(part);
    if (key === "Backspace") {
      event.preventDefault();
      if (typing === null && value !== null) {
        setDraft({ key: part.key, text: "", from: value, against: value });
        return;
      }
      if (typing !== null && typing.text !== "") {
        type(index, typing.text.slice(0, -1), event.currentTarget);
        return;
      }
      focusPart(parts[index - 1]?.key);
      return;
    }
    if (key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    event.preventDefault();
    if (/\d/.test(key)) {
      type(index, `${typing?.text ?? ""}${key}`, event.currentTarget);
      return;
    }
    if (key === "." && part.fraction) {
      const whole =
        typing?.text ??
        (value === null ? "" : shownNumber(part, part.read(value)));
      if (!whole.includes(".")) type(index, `${whole}.`, event.currentTarget);
      return;
    }
    if (SEPARATORS.has(key)) focusPart(parts[index + 1]?.key);
  };

  const spoken =
    value === null
      ? "no value"
      : parts
          .map((p) => `${restingText(p, value)} ${p.suffix(value)}`.trim())
          .join(" ");

  return (
    <TimeParts__Box
      {...edge}
      role={labelledBy ? "group" : undefined}
      aria-labelledby={labelledBy}
      data-disabled={disabled ? "" : undefined}
      onBlur={onBlur}
    >
      {parts.map((part, index) => {
        const held = standing(part);
        const text =
          held !== null
            ? held.text
            : value === null
              ? ""
              : restingText(part, value);
        const fieldId = `${id}-${part.key}`;
        return (
          <TimeParts__Part key={part.key}>
            {labelParts ? (
              <VisuallyHidden as="label" htmlFor={fieldId}>
                {part.name}
              </VisuallyHidden>
            ) : null}
            <TimeParts__Digits
              {...edge}
              ref={(node) => {
                fields.current[part.key] = node;
              }}
              id={fieldId}
              /* A number input cannot hold a month's name. */
              type={part.word ? "text" : "number"}
              role={part.word ? "spinbutton" : undefined}
              inputMode={part.fraction ? "decimal" : "numeric"}
              aria-label={`${label} ${part.name}`}
              aria-describedby={value === null ? describedBy : undefined}
              aria-valuenow={value === null ? undefined : part.read(value)}
              aria-valuetext={spoken}
              min={part.word ? undefined : part.min}
              step={part.word ? undefined : part.fraction ? "any" : 1}
              disabled={disabled}
              placeholder={value === null ? NULL_DISPLAY : undefined}
              style={{ width: `${Math.max(part.pad, text.length, 1)}ch` }}
              /* A number input refuses a trailing point, so it is held in the draft until its digit arrives. */
              value={text.endsWith(".") ? text.slice(0, -1) : text}
              onFocus={(event) => event.currentTarget.select()}
              onMouseUp={(event) => event.preventDefault()}
              onBlur={() => {
                allSelected.current = null;
                setDraft(null);
              }}
              onKeyDown={(event) => onKeyDown(event, index)}
              onChange={(event) =>
                type(
                  index,
                  part.word
                    ? event.target.value.replace(/\D/g, "")
                    : event.target.value,
                  event.currentTarget,
                )
              }
            />
            {part.suffix(value) === "" ? null : (
              <TimeParts__Suffix aria-hidden="true">
                {part.suffix(value)}
              </TimeParts__Suffix>
            )}
          </TimeParts__Part>
        );
      })}
    </TimeParts__Box>
  );
}

const TimeParts__Box = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  column-gap: var(--gap-related-dense);
  background: var(--color-surface-raised);
  border: var(--border-width-hairline) solid var(--color-border-strong);
  border-radius: var(--radius-regular);
  padding: var(--inset-field);
  min-height: var(--control-height);
  min-width: 0;
  ${commandEdge}

  &[data-disabled] {
    opacity: 0.5;
  }
`;

const TimeParts__Part = styled.span`
  display: inline-flex;
  align-items: baseline;
  gap: var(--gap-unit-suffix);
`;

const TimeParts__Digits = styled.input`
  appearance: textfield;
  -moz-appearance: textfield;
  background: transparent;
  border: 0;
  padding: 0;
  margin: 0;
  color: var(--color-text-primary);
  font-family: inherit;
  font-size: var(--font-size-compact);
  font-variant-numeric: tabular-nums;
  text-align: right;

  &::-webkit-outer-spin-button,
  &::-webkit-inner-spin-button {
    appearance: none;
    margin: 0;
  }

  &::placeholder {
    color: var(--color-text-faint);
  }

  ${focusRing}

  @media (pointer: coarse) {
    /* 16px stops iOS Safari zooming on focus, and the ladder's largest step is 16px. */
    font-size: var(--font-size-lg);
  }
`;

const TimeParts__Suffix = styled.span`
  font-size: var(--font-size-caption);
  color: var(--color-text-faint);
`;
