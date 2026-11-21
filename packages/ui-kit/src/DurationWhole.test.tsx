import { value } from "@ksp-gonogo/sitrep-sdk";
import { render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { describe, expect, it } from "vitest";
import { Countdown } from "./Countdown";
import { Unit } from "./Unit";
import { speakFullDuration } from "./units";

const HIDDEN = value("s", 22_645);
const WHOLE = "1 day 0 hours 17 minutes 25 seconds";

describe("a duration that is written short carries its whole spelling", () => {
  it("speakFullDuration spells a duration in seconds, and nothing for any other quantity", () => {
    expect(speakFullDuration(HIDDEN)).toBe(WHOLE);
    expect(speakFullDuration(value("m", 22_645))).toBeUndefined();
    expect(speakFullDuration(value("s", 45))).toBeUndefined();
    expect(speakFullDuration(null)).toBeUndefined();
  });

  it("a Unit gives it as its description and puts it in the tab order", () => {
    const { container } = render(<Unit value={HIDDEN} />);
    const quantity = container.firstElementChild as HTMLElement;
    expect(quantity.getAttribute("aria-description")).toBe(WHOLE);
    expect(quantity.tabIndex).toBe(0);
    expect(quantity.getAttribute("data-tooltip")).toBe(WHOLE);
  });

  it("a Unit whose written form says it all has no tip and no tab stop", () => {
    const { container } = render(<Unit value={value("s", 8_100)} />);
    const quantity = container.firstElementChild as HTMLElement;
    expect(quantity.getAttribute("aria-description")).toBeNull();
    expect(quantity.getAttribute("data-tooltip")).toBeNull();
    expect(quantity.tabIndex).toBe(-1);
  });

  it("a Countdown gives it the same way", () => {
    render(<Countdown value={22_645} />);
    const written = screen.getByText("1d");
    expect(written.getAttribute("aria-description")).toBe(WHOLE);
    expect(written.tabIndex).toBe(0);
  });

  it("a Countdown whose written form says it all has none", () => {
    render(<Countdown value={8_100} />);
    const written = screen.getByText("2h 15min");
    expect(written.getAttribute("aria-description")).toBeNull();
  });
});
