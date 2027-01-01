import { type Reading, type Value, value } from "@ksp-gonogo/sitrep-sdk";
import { render } from "@ksp-gonogo/sitrep-sdk/testing";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { describe, expect, it } from "vitest";
import { Countdown } from "./Countdown";
import { NULL_DISPLAY } from "./NullValue";

/**
 * Which number a clock draws: it advances only where a model is carrying the
 * value, freezes otherwise, and marks a held reading either way. The
 * difference is invisible in a single render.
 */

const AT = value("ut", 1_000);

/** Observed, with a model that has carried the value on to `modelled`. */
function reckoned(
  observed: Value<"s">,
  modelled: Value<"s">,
): Reading<Value<"s">> {
  return {
    state: "observed",
    value: observed,
    atUt: AT,
    reckoning: {
      status: "available",
      atUt: value("ut", 0),
      beyondReceived: false,
      modelled,
      basis: "linear-dead-reckoning",
    },
  };
}

/** Held, and nothing is carrying it. */
function frozen(observed: Value<"s">): Reading<Value<"s">> {
  return {
    state: "held",
    value: observed,
    asOfUt: AT,
    grade: "held",
    reckoning: { status: "none" },
  };
}

describe("Countdown, handed a Reading", () => {
  it("draws a bare duration exactly as it always did", () => {
    const asReading = render(
      <Countdown
        value={{
          state: "observed",
          value: value("s", 90),
          atUt: AT,
          reckoning: { status: "none" },
        }}
      />,
    );
    const asValue = render(<Countdown value={value("s", 90)} />);
    expect(asReading.container.innerHTML).toBe(asValue.container.innerHTML);
  });

  it("ADVANCES on the model's answer where one is carrying it", () => {
    // The observation is 90s and the model says 42s; drawing 90 would count down to an instant already passed.
    const { container } = render(
      <Countdown value={reckoned(value("s", 90), value("s", 42))} />,
    );
    expect(container.textContent).toContain("42s");
    expect(container.textContent).not.toContain("1min 30s");
  });

  it("FREEZES on the last observation where nothing is carrying it", () => {
    const { container } = render(<Countdown value={frozen(value("s", 90))} />);
    // The OBSERVATION, not a model's later answer.
    expect(container.textContent).toContain("1min 30s");
  });

  it("marks a held reading, whether it froze or advanced", () => {
    const held = render(<Countdown value={frozen(value("s", 90))} />);
    expect(held.container.querySelector("[data-held-mark]")).not.toBeNull();

    const carried = render(
      <Countdown
        value={{
          ...reckoned(value("s", 90), value("s", 42)),
          state: "held",
          asOfUt: AT,
          grade: "held",
        }}
      />,
    );
    expect(carried.container.querySelector("[data-held-mark]")).not.toBeNull();
    // Still the model's number: staleness marks it, it does not freeze it.
    expect(carried.container.textContent).toContain("42");
  });

  it("adds no mark while the reading is current", () => {
    const { container } = render(
      <Countdown value={reckoned(value("s", 90), value("s", 42))} />,
    );
    expect(container.querySelector("[data-held-mark]")).toBeNull();
  });

  it("keeps the clock prefix and the sub-second rung working", () => {
    const { container } = render(
      <Countdown value={frozen(value("s", 90))} clock />,
    );
    expect(container.textContent).toMatch(/T[−-]/);
  });

  it("renders the null token for a reading carrying no duration", () => {
    const { container } = render(
      <Countdown value={{ state: "pending", reckoning: { status: "none" } }} />,
    );
    expect(container.textContent).toBe(NULL_DISPLAY);
  });

  it("has no axe violations with the mark drawn", async () => {
    const { container } = render(<Countdown value={frozen(value("s", 90))} />);
    await expectNoA11yViolations(container);
  });
});

describe("Countdown under signal delay", () => {
  /** Current, and carried by a model across the light-time to the craft's present. */
  function carriedToScet(
    observed: Value<"s">,
    modelled: Value<"s">,
  ): Reading<Value<"s">> {
    const reading = reckoned(observed, modelled);
    if (reading.reckoning.status !== "available") return reading;
    return {
      ...reading,
      reckoning: { ...reading.reckoning, beyondReceived: true },
    };
  }

  it("draws the model's figure alone with the modelled mark, in the place of the observation", () => {
    const { container } = render(
      <Countdown value={carriedToScet(value("s", 90), value("s", 42))} />,
    );
    expect(container.querySelector("[data-held]")?.textContent).toContain(
      "42s",
    );
    expect(container.querySelector("[data-held-mark]")).not.toBeNull();
    const tip = container
      .querySelector("[data-held]")
      ?.getAttribute("data-tooltip");
    expect(tip).toContain("modelled to SCET");
    expect(tip).toContain("1min 30s");
  });

  it("draws the observation alone, unmarked, where the model reads the same", () => {
    const { container } = render(
      <Countdown value={carriedToScet(value("s", 90), value("s", 90.4))} />,
    );
    expect(container.textContent).toBe("1min 30s");
    expect(container.querySelector("[data-held-mark]")).toBeNull();
  });

  it("reads the same only at the precision drawn, so a precise clock draws the model", () => {
    const reading = carriedToScet(value("s", 0.9), value("s", 0.4));
    const whole = render(<Countdown value={reading} />).container;
    const precise = render(<Countdown value={reading} precise />).container;
    expect(whole.querySelector("[data-held-mark]")).toBeNull();
    expect(precise.querySelector("[data-held-mark]")).not.toBeNull();
  });

  it("draws the observation unmarked for a model that stays at the received edge", () => {
    const { container } = render(
      <Countdown value={reckoned(value("s", 90), value("s", 42))} />,
    );
    expect(container.querySelector("[data-held-mark]")).toBeNull();
  });

  it("has no axe violations with the modelled figure drawn", async () => {
    const { container } = render(
      <Countdown value={carriedToScet(value("s", 90), value("s", 42))} />,
    );
    await expectNoA11yViolations(container);
  });

  it.each([
    "pending",
    "unowned",
    "absent",
  ] as const)("draws nothing modelled for a %s reading", (state) => {
    const withModel = {
      state,
      reckoning: {
        status: "available",
        atUt: value("ut", 0),
        beyondReceived: true,
        modelled: value("s", 42),
        basis: "linear-dead-reckoning",
      },
    } as const satisfies Reading<Value<"s">>;
    const { container } = render(<Countdown value={withModel} />);
    expect(container.textContent).toBe(NULL_DISPLAY);
  });
});

describe("Countdown, where one of the two figures is null", () => {
  /** Current, and carried past the newest data received, with either figure null where nothing can state it. */
  function carried(
    observed: Value<"s"> | null,
    modelled: Value<"s"> | null,
  ): Reading<Value<"s">> {
    const reading: Reading<Value<"s"> | null> = {
      state: "observed",
      value: observed,
      atUt: AT,
      reckoning: {
        status: "available",
        atUt: value("ut", 0),
        beyondReceived: true,
        modelled,
        basis: "linear-dead-reckoning",
      },
    };
    // The one cast: a topic field's reading can hold null, and its type drops it.
    return reading as Reading<Value<"s">>;
  }

  it("draws the observation alone where the model has no figure", () => {
    const { container } = render(
      <Countdown value={carried(value("s", 90), null)} />,
    );
    expect(container.textContent).toBe("1min 30s");
    expect(container.querySelector("[data-held-mark]")).toBeNull();
  });

  it("draws the model's figure with its mark, and claims no received one, where the observation is null", () => {
    const { container } = render(
      <Countdown value={carried(null, value("s", 42))} />,
    );
    expect(container.querySelector("[data-held]")?.textContent).toContain(
      "42s",
    );
    expect(container.querySelector("[data-held-mark]")).not.toBeNull();
    expect(
      container.querySelector("[data-held]")?.getAttribute("data-tooltip"),
    ).toBe("modelled to SCET");
  });

  it("draws the null token where neither has a figure", () => {
    const { container } = render(<Countdown value={carried(null, null)} />);
    expect(container.textContent).toBe(NULL_DISPLAY);
  });

  it("keeps the held observation, marked held, where the model has no figure", () => {
    const { container } = render(
      <Countdown
        value={{
          ...carried(value("s", 90), null),
          state: "held",
          asOfUt: AT,
          grade: "held",
        }}
      />,
    );
    expect(container.textContent).toContain("1min 30s");
    expect(container.querySelector('[data-reckoned="held"]')).not.toBeNull();
  });

  it("says a held model's figure is modelled and nothing more, where no observation is behind it", () => {
    const { container } = render(
      <Countdown
        value={{
          ...carried(null, value("s", 42)),
          state: "held",
          asOfUt: AT,
          grade: "held",
        }}
      />,
    );
    expect(container.querySelector("[data-held]")?.textContent).toContain(
      "42s",
    );
    expect(
      container.querySelector("[data-held]")?.getAttribute("data-tooltip"),
    ).toBe("modelled");
  });
});

describe("Countdown's held caption", () => {
  it("reaches the accessibility tree, not only the hover", () => {
    const { container } = render(<Countdown value={frozen(value("s", 90))} />);
    const host = container.querySelector("[data-held]");
    const caption = host?.getAttribute("data-tooltip");
    expect(caption).toBeTruthy();
    expect(container.textContent).toContain(`, ${caption}`);
  });
});
