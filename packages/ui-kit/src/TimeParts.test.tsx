import { value } from "@ksp-gonogo/sitrep-sdk";
import {
  createFakeCommand,
  render,
  screen,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatKspDate } from "./formatKspDate";
import { type KspCalendar, setKspCalendar } from "./kspTime";
import { MissionDateField, utOfParts } from "./MissionDateField";
import { UnitInput } from "./UnitInput";

const STOCK: KspCalendar = {
  minute: 60,
  hour: 3600,
  day: 21_600,
  year: 426 * 21_600,
};
const EARTH: KspCalendar = {
  minute: 60,
  hour: 3600,
  day: 86_400,
  year: 365 * 86_400,
};
const REAL_DATES: KspCalendar = { ...EARTH, epochMs: Date.UTC(1951, 0, 1) };

afterEach(() => setKspCalendar());

function Duration({
  start = null,
  onValue,
}: {
  start?: number | null;
  onValue?: (seconds: number) => void;
}) {
  const [seconds, setSeconds] = useState<number | null>(start);
  return (
    <UnitInput
      label="Wait"
      unit="s"
      rungs={["d", "h", "min", "s"]}
      value={seconds === null ? null : value("s", seconds)}
      onChange={(next) => {
        setSeconds(next.magnitude);
        onValue?.(next.magnitude);
      }}
    />
  );
}

function Instant({
  start = null,
  onValue,
}: {
  start?: number | null;
  onValue?: (ut: number) => void;
}) {
  const [ut, setUt] = useState<number | null>(start);
  return (
    <MissionDateField
      label="Ignition"
      value={ut}
      steps={[]}
      onChange={(next) => {
        setUt(next);
        onValue?.(next);
      }}
    />
  );
}

const part = (name: string) =>
  screen.getByRole("spinbutton", { name }) as HTMLInputElement;

describe.each([
  ["stock", STOCK],
  ["Earth", EARTH],
] as const)("a duration on the %s calendar", (_name, calendar) => {
  it("is typed straight through as digits, with no unit keys", async () => {
    setKspCalendar(calendar);
    const onValue = vi.fn();
    const user = userEvent.setup();
    render(<Duration onValue={onValue} />);

    await user.click(part("Wait d"));
    await user.keyboard("1 03");
    expect(part("Wait min")).toHaveFocus();
    await user.keyboard("3015");

    expect(onValue).toHaveBeenLastCalledWith(
      calendar.day + 3 * calendar.hour + 30 * calendar.minute + 15,
    );
  });

  it("replaces the whole part when it is selected with select-all and typed over", async () => {
    setKspCalendar(calendar);
    const onValue = vi.fn();
    const user = userEvent.setup();
    render(<Duration start={60} onValue={onValue} />);

    await user.click(part("Wait min"));
    await user.keyboard("7");
    await user.keyboard("{Control>}a{/Control}");
    await user.keyboard("30");

    expect(onValue).toHaveBeenLastCalledWith(30 * calendar.minute);
  });

  it("carries an arrow step into the next part on the game's day", async () => {
    setKspCalendar(calendar);
    const onValue = vi.fn();
    const user = userEvent.setup();
    const lastHour = calendar.day / calendar.hour - 1;
    render(<Duration start={lastHour * calendar.hour} onValue={onValue} />);

    await user.click(part("Wait h"));
    await user.keyboard("{ArrowUp}");

    expect(onValue).toHaveBeenLastCalledWith(calendar.day);
    expect(part("Wait d")).toHaveValue(1);
    expect(part("Wait h")).toHaveValue(0);
  });
});

describe.each([
  ["stock", STOCK],
  ["Earth", EARTH],
] as const)("an instant on the %s calendar", (_name, calendar) => {
  it("rolls a part past its range into the next one up", async () => {
    setKspCalendar(calendar);
    const onValue = vi.fn();
    const user = userEvent.setup();
    const hours = calendar.day / calendar.hour;
    render(<Instant start={0} onValue={onValue} />);

    await user.click(part("Ignition HR"));
    await user.keyboard(String(hours + 1).padStart(2, "0"));

    expect(onValue).toHaveBeenLastCalledWith(calendar.day + calendar.hour);
    expect(part("Ignition DAY")).toHaveValue(2);
    expect(part("Ignition HR")).toHaveValue(1);
  });

  it("steps back across a day and a year with the arrow keys", async () => {
    setKspCalendar(calendar);
    const onValue = vi.fn();
    const user = userEvent.setup();
    render(<Instant start={calendar.year} onValue={onValue} />);

    await user.click(part("Ignition SEC"));
    await user.keyboard("{ArrowDown}");

    expect(onValue).toHaveBeenLastCalledWith(calendar.year - 1);
    expect(part("Ignition YEAR")).toHaveValue(1);
    expect(part("Ignition DAY")).toHaveValue(calendar.year / calendar.day);
  });
});

describe("an instant in a game with a real-world epoch", () => {
  const at = (iso: string) => (Date.parse(iso) - Date.UTC(1951, 0, 1)) / 1000;

  it("shows the date printed everywhere else, as day, month and year", () => {
    setKspCalendar(REAL_DATES);
    const ut = at("1957-03-14T03:22:37Z");
    render(<Instant start={ut} />);

    expect(formatKspDate(ut)).toBe("14 Mar 1957 03:22:37");
    expect(part("Ignition DAY")).toHaveValue(14);
    expect(part("Ignition MONTH")).toHaveValue("Mar");
    expect(part("Ignition YEAR")).toHaveValue(1957);
    expect(part("Ignition HR")).toHaveValue(3);
    expect(screen.queryByText("Mar")).toBeNull();
  });

  it("types the month as digits and shows its name once it is entered", async () => {
    setKspCalendar(REAL_DATES);
    const user = userEvent.setup();
    render(<Instant start={at("1957-03-14T03:22:37Z")} />);

    await user.click(part("Ignition MONTH"));
    await user.keyboard("7");
    expect(part("Ignition MONTH")).toHaveValue("7");
    await user.keyboard("[Space]");

    expect(part("Ignition YEAR")).toHaveFocus();
    expect(part("Ignition MONTH")).toHaveValue("Jul");
  });

  it("names the month part for a screen reader and speaks the month", () => {
    setKspCalendar(REAL_DATES);
    render(<Instant start={at("1957-03-14T03:22:37Z")} />);

    expect(part("Ignition MONTH")).toHaveAttribute("aria-valuenow", "3");
    expect(part("Ignition MONTH")).toHaveAttribute(
      "aria-valuetext",
      "14 d Mar 1957 y 03 h 22 min 37 s",
    );
  });

  it("shows an unset month empty, with its unit", () => {
    setKspCalendar(REAL_DATES);
    render(<Instant />);

    expect(part("Ignition MONTH")).toHaveValue("");
    expect(screen.getByText("mon")).toBeInTheDocument();
  });

  it("writes a typed month back through the real calendar", async () => {
    setKspCalendar(REAL_DATES);
    const onValue = vi.fn();
    const user = userEvent.setup();
    render(<Instant start={at("1957-03-14T03:22:37Z")} onValue={onValue} />);

    await user.click(part("Ignition MONTH"));
    await user.keyboard("11");

    expect(onValue).toHaveBeenLastCalledWith(at("1957-11-14T03:22:37Z"));
    expect(part("Ignition YEAR")).toHaveFocus();
  });

  it("carries a month step over the end of the year", async () => {
    setKspCalendar(REAL_DATES);
    const onValue = vi.fn();
    const user = userEvent.setup();
    render(<Instant start={at("1957-12-14T00:00:00Z")} onValue={onValue} />);

    await user.click(part("Ignition MONTH"));
    await user.keyboard("{ArrowUp}");

    expect(onValue).toHaveBeenLastCalledWith(at("1958-01-14T00:00:00Z"));
  });

  it("uses the month's real length when a day rolls over", async () => {
    setKspCalendar(REAL_DATES);
    const onValue = vi.fn();
    const user = userEvent.setup();
    render(<Instant start={at("1957-02-01T00:00:00Z")} onValue={onValue} />);

    await user.click(part("Ignition DAY"));
    await user.keyboard("30");

    expect(onValue).toHaveBeenLastCalledWith(at("1957-03-02T00:00:00Z"));
  });
});

describe("keyboard operation", () => {
  it("moves early on space, colon or period", async () => {
    setKspCalendar(STOCK);
    const user = userEvent.setup();
    render(<Instant start={0} />);

    await user.click(part("Ignition YEAR"));
    for (const [key, next] of [
      [" ", "Ignition DAY"],
      [":", "Ignition HR"],
      [".", "Ignition MIN"],
    ] as const) {
      await user.keyboard(key === " " ? "[Space]" : key);
      expect(part(next)).toHaveFocus();
    }
  });

  it("moves with the left and right arrows, and back on Backspace from an empty part", async () => {
    setKspCalendar(STOCK);
    const user = userEvent.setup();
    render(<Instant />);

    await user.click(part("Ignition DAY"));
    await user.keyboard("{ArrowRight}");
    expect(part("Ignition HR")).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(part("Ignition DAY")).toHaveFocus();
    await user.keyboard("{Backspace}");
    expect(part("Ignition YEAR")).toHaveFocus();
  });

  it("refuses a letter or a sign", async () => {
    setKspCalendar(STOCK);
    const onValue = vi.fn();
    const user = userEvent.setup();
    render(<Duration start={60} onValue={onValue} />);

    await user.click(part("Wait s"));
    await user.keyboard("e+");

    expect(onValue).not.toHaveBeenCalled();
    expect(part("Wait min")).toHaveValue(1);
  });

  it("keeps a fraction on the smallest part of a duration", async () => {
    setKspCalendar(STOCK);
    const onValue = vi.fn();
    const user = userEvent.setup();
    render(<Duration start={0} onValue={onValue} />);

    await user.click(part("Wait s"));
    await user.keyboard("1.5");

    expect(onValue).toHaveBeenLastCalledWith(1.5);
  });
});

describe("a value that is not there", () => {
  it("shows every part empty, and sends nothing until a digit is typed", async () => {
    setKspCalendar(STOCK);
    const onValue = vi.fn();
    const user = userEvent.setup();
    render(<Duration onValue={onValue} />);

    for (const name of ["Wait d", "Wait h", "Wait min", "Wait s"]) {
      expect(part(name)).toHaveValue(null);
    }
    await user.click(part("Wait h"));
    await user.keyboard("{ArrowUp}");
    expect(onValue).not.toHaveBeenCalled();
    expect(part("Wait h")).toHaveValue(null);
  });

  it("puts the old value back when the digits typed over it are deleted", async () => {
    setKspCalendar(STOCK);
    const onValue = vi.fn();
    const user = userEvent.setup();
    render(<Duration start={30 * 60} onValue={onValue} />);

    await user.click(part("Wait min"));
    await user.keyboard("4{Backspace}");

    expect(part("Wait min")).toHaveValue(null);
    expect(onValue).toHaveBeenLastCalledWith(30 * 60);
    await user.click(part("Wait h"));
    expect(part("Wait min")).toHaveValue(30);
  });

  it("does not turn an emptied part into a zero", async () => {
    setKspCalendar(STOCK);
    const onValue = vi.fn();
    const user = userEvent.setup();
    render(<Duration start={90} onValue={onValue} />);

    await user.clear(part("Wait s"));

    expect(onValue).not.toHaveBeenCalled();
    expect(part("Wait s")).toHaveValue(null);
  });
});

describe("a field that sends a command", () => {
  const mount = () => {
    const fake = createFakeCommand<{ ut: number }>({ answer: "hold" });
    render(
      <>
        <MissionDateField
          label="Ignition"
          value={0}
          steps={[60]}
          command={fake.handle.toArgs((ut: number) => ({ ut }))}
        />
        <button type="button">Elsewhere</button>
      </>,
    );
    return fake;
  };

  it("sends once, when focus leaves the field, however many parts were typed", async () => {
    setKspCalendar(STOCK);
    const fake = mount();
    const user = userEvent.setup();

    await user.click(part("Ignition DAY"));
    await user.keyboard("3 02");
    await user.keyboard("05");
    expect(fake.sent).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Elsewhere" }));

    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0].args).toEqual({
      ut: 2 * STOCK.day + 2 * STOCK.hour + 5 * STOCK.minute,
    });
  });

  it("sends on Enter", async () => {
    setKspCalendar(STOCK);
    const fake = mount();
    const user = userEvent.setup();

    await user.click(part("Ignition MIN"));
    await user.keyboard("07{Enter}");

    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0].args).toEqual({ ut: 7 * STOCK.minute });
  });

  it("drops what was typed on Escape and sends nothing", async () => {
    setKspCalendar(STOCK);
    const fake = mount();
    const user = userEvent.setup();

    await user.click(part("Ignition MIN"));
    await user.keyboard("07{Escape}");
    await user.click(screen.getByRole("button", { name: "Elsewhere" }));

    expect(fake.sent).toEqual([]);
    expect(part("Ignition MIN")).toHaveValue(0);
  });

  it("nudges from what is typed, as one send", async () => {
    setKspCalendar(STOCK);
    const fake = mount();
    const user = userEvent.setup();

    await user.click(part("Ignition MIN"));
    await user.keyboard("07");
    await user.click(
      screen.getByRole("button", { name: "Ignition later by 1min" }),
    );

    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0].args).toEqual({ ut: 8 * STOCK.minute });
  });
});

describe("for a screen reader", () => {
  it("names each part, and speaks the whole instant from any part", () => {
    setKspCalendar(STOCK);
    const ut = utOfParts({ year: 1, day: 47, hour: 3, minute: 0, second: 0 });
    render(<Instant start={ut} />);

    expect(part("Ignition DAY")).toHaveAttribute("aria-valuenow", "47");
    expect(part("Ignition HR")).toHaveAttribute(
      "aria-valuetext",
      "1 Y 47 D 03 h 00 min 00 s",
    );
  });

  it("speaks a duration with its units", () => {
    setKspCalendar(STOCK);
    render(<Duration start={21_600 + 3 * 3600} />);

    expect(part("Wait h").getAttribute("aria-valuetext")).toContain("1 d");
    expect(part("Wait h").getAttribute("aria-valuetext")).toContain("03 h");
  });

  it("says a value is absent rather than speaking a number", () => {
    setKspCalendar(STOCK);
    render(<Duration />);

    expect(part("Wait h")).toHaveAttribute("aria-valuetext", "no value");
    expect(part("Wait h")).not.toHaveAttribute("aria-valuenow");
  });

  it.each([
    ["stock", STOCK],
    ["Earth", EARTH],
    ["a real-world epoch", REAL_DATES],
  ] as const)("has no accessibility violations on %s", async (_n, calendar) => {
    setKspCalendar(calendar);
    const { container } = render(
      <>
        <Instant start={calendar.day * 3} />
        <Duration start={90} />
        <Duration />
      </>,
    );

    await expectNoA11yViolations(container);
  });
});
