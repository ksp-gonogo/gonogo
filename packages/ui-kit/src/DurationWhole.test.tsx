import { value } from "@ksp-gonogo/sitrep-sdk";
import { render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { describe, expect, it } from "vitest";
import { Countdown } from "./Countdown";
import { Unit } from "./Unit";
import { speakFullDuration } from "./units";

const HIDDEN = value("s", 22_645);
const WHOLE = "1 day 0 hours 17 minutes 25 seconds";

/** The elements the Tab key would stop on. */
const tabStops = (container: Element) =>
  container.querySelectorAll(
    "a[href], button, input, select, textarea, [tabindex]:not([tabindex='-1'])",
  );

describe("a duration that is written short carries its whole spelling", () => {
  it("speakFullDuration spells a duration in seconds, and nothing for any other quantity", () => {
    expect(speakFullDuration(HIDDEN)).toBe(WHOLE);
    expect(speakFullDuration(value("m", 22_645))).toBeUndefined();
    expect(speakFullDuration(value("s", 45))).toBeUndefined();
    expect(speakFullDuration(null)).toBeUndefined();
  });

  it("a table of durations adds no tab stops, and each cell is named by the whole duration", () => {
    const { container } = render(
      <table>
        <tbody>
          <tr>
            <td>
              <Unit value={HIDDEN} />
            </td>
          </tr>
          <tr>
            <td>
              <Countdown value={90_061} />
            </td>
          </tr>
          <tr>
            <td>
              <Countdown value={22_645} clock />
            </td>
          </tr>
        </tbody>
      </table>,
    );
    expect(tabStops(container)).toHaveLength(0);
    expect(screen.getByRole("cell", { name: WHOLE })).toBeInTheDocument();
    expect(
      screen.getByRole("cell", {
        name: "4 days 1 hour 1 minute 1 second",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("cell", { name: `T−${WHOLE}` }),
    ).toBeInTheDocument();
  });

  it("a Unit keeps the whole duration as its tip for the pointer", () => {
    const { container } = render(<Unit value={HIDDEN} />);
    const quantity = container.firstElementChild as HTMLElement;
    expect(quantity.getAttribute("data-tooltip")).toBe(WHOLE);
    expect(quantity.getAttribute("aria-description")).toBeNull();
    expect(
      screen.getByText("1d").closest("[aria-hidden='true']"),
    ).not.toBeNull();
  });

  it("a Unit whose written form says it all has no tip and hides nothing", () => {
    const { container } = render(<Unit value={value("s", 8_100)} />);
    const quantity = container.firstElementChild as HTMLElement;
    expect(quantity.getAttribute("data-tooltip")).toBeNull();
    expect(screen.getByText("2h 15min").closest("[aria-hidden]")).toBeNull();
  });

  it("a Countdown keeps the whole duration as its tip for the pointer", () => {
    render(<Countdown value={22_645} />);
    const written = screen.getByText("1d");
    expect(
      written.closest("[data-tooltip]")?.getAttribute("data-tooltip"),
    ).toBe(WHOLE);
    expect(written.closest("[aria-hidden='true']")).not.toBeNull();
  });

  it("a Countdown whose written form says it all hides nothing", () => {
    render(<Countdown value={8_100} />);
    expect(screen.getByText("2h 15min").closest("[aria-hidden]")).toBeNull();
  });
});
