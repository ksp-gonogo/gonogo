import {
  dynamicValue,
  type Reading,
  type Value,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { act, render } from "@ksp-gonogo/sitrep-sdk/testing";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Countdown } from "./Countdown";
import { Dial } from "./Dial";
import { Meter } from "./Meter";
import { ModelledAlongside } from "./ModelledAlongside";
import { Tape } from "./Tape";
import { Unit } from "./Unit";

/**
 * A model whose figure crosses the rounding of the observation beside it many
 * times a second, as an orbit's countdowns do under a parachute. What each
 * readout draws for it changes once, and changes back only after five seconds
 * in which the two read the same.
 */

const AT = value("ut", 1_000);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** A countdown's reading, observed at 90 s, with the model's figure where there is one. */
function counting(modelled: number | undefined): Reading<Value<"s">> {
  const observed = {
    state: "observed",
    value: value("s", 90),
    atUt: AT,
  } as const;
  if (modelled === undefined)
    return { ...observed, reckoning: { status: "none" } };
  return {
    ...observed,
    reckoning: {
      status: "available",
      atUt: AT,
      beyondReceived: true,
      modelled: value("s", modelled),
      basis: "linear-dead-reckoning",
    },
  };
}

/** A level of 50 % whose model puts it `off` either side. */
function level(off: number): Reading<Value<"%">> {
  return {
    state: "held",
    value: value("%", 50),
    asOfUt: AT,
    grade: "held",
    reckoning: {
      status: "available",
      atUt: AT,
      beyondReceived: true,
      modelled: dynamicValue("%", 50),
      basis: "rate-integration",
      band: {
        value: dynamicValue("%", 50),
        lo: dynamicValue("%", 50 - off),
        hi: dynamicValue("%", 50 + off),
        kind: "bound",
      },
    },
  };
}

/** What each readout draws where its two figures stand apart, and where they read the same. */
const cases: {
  name: string;
  mark: string | ((container: HTMLElement) => boolean);
  draw: (apart: boolean) => ReactElement;
}[] = [
  {
    name: "Countdown",
    mark: "[data-held-mark]",
    draw: (apart) => <Countdown value={counting(apart ? 91 : 90)} />,
  },
  {
    name: "ModelledAlongside, a quantity",
    mark: "[data-modelled-alongside]",
    draw: (apart) => (
      <ModelledAlongside
        observed={value("m", 250_000)}
        modelled={value("m", apart ? 260_000 : 250_000)}
      />
    ),
  },
  {
    name: "ModelledAlongside, a written figure",
    mark: "[data-modelled-alongside]",
    draw: (apart) => (
      <ModelledAlongside
        observed={4}
        modelled={apart ? 5 : 4}
        write={(crew: number) => `${crew} crew`}
      />
    ),
  },
  {
    name: "Unit's band",
    mark: (container) => /±|\(/.test(container.textContent ?? ""),
    draw: (apart) => <Unit value={level(apart ? 5 : 0)} />,
  },
  {
    name: "Meter",
    mark: "[data-bound]",
    draw: (apart) => (
      <Meter
        label="Dose"
        value={level(apart ? 5 : 0)}
        capacity={value("%", 100)}
      />
    ),
  },
  {
    name: "Meter with no capacity",
    mark: "[data-bound]",
    draw: (apart) => (
      <Meter
        label="Shielding"
        value={{
          state: "held",
          value: value("ratio", 0.5),
          asOfUt: AT,
          grade: "held",
          reckoning: {
            status: "available",
            atUt: AT,
            beyondReceived: true,
            modelled: dynamicValue("ratio", 0.5),
            basis: "rate-integration",
            band: {
              value: dynamicValue("ratio", 0.5),
              lo: dynamicValue("ratio", apart ? 0.4 : 0.5),
              hi: dynamicValue("ratio", apart ? 0.6 : 0.5),
              kind: "bound",
            },
          },
        }}
      />
    ),
  },
  {
    name: "Dial",
    mark: "[data-bound]",
    draw: (apart) => (
      <Dial
        aria-label="Level"
        value={level(apart ? 5 : 0)}
        min={value("%", 0)}
        max={value("%", 100)}
      />
    ),
  },
  {
    name: "Tape",
    mark: "[data-bound]",
    draw: (apart) => (
      <Tape
        aria-label="Level"
        value={level(apart ? 5 : 0)}
        min={value("%", 0)}
        max={value("%", 100)}
      />
    ),
  },
];

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe.each(cases)("$name, its model crossing the observation's rounding", ({
  mark,
  draw,
}) => {
  const marked = (container: HTMLElement) =>
    typeof mark === "string"
      ? container.querySelector(mark) !== null
      : mark(container);

  it("changes its drawing once in ten seconds of crossings", () => {
    const { container, rerender } = render(draw(false));
    let was = marked(container);
    expect(was).toBe(false);
    let changes = 0;
    for (let tenth = 1; tenth <= 100; tenth++) {
      wait(100);
      rerender(draw(tenth % 2 === 1));
      const is = marked(container);
      if (is !== was) changes += 1;
      was = is;
    }
    expect(changes).toBe(1);
    expect(was).toBe(true);
  });

  it("takes the mark off after five seconds of agreement, and not before", () => {
    const { container, rerender } = render(draw(true));
    rerender(draw(false));
    wait(4_000);
    rerender(draw(false));
    wait(999);
    expect(marked(container)).toBe(true);
    wait(1);
    expect(marked(container)).toBe(false);
  });

  it("counts the five seconds from the last time the two stood apart", () => {
    const { container, rerender } = render(draw(true));
    rerender(draw(false));
    wait(4_000);
    rerender(draw(true));
    rerender(draw(false));
    wait(4_000);
    expect(marked(container)).toBe(true);
    wait(1_000);
    expect(marked(container)).toBe(false);
  });
});

describe("a mark whose model has gone", () => {
  it("comes off a countdown at once, and does not return with the next model that agrees", () => {
    const { container, rerender } = render(<Countdown value={counting(91)} />);
    expect(container.querySelector("[data-held-mark]")).not.toBeNull();
    rerender(<Countdown value={counting(undefined)} />);
    expect(container.querySelector("[data-held-mark]")).toBeNull();
    rerender(<Countdown value={counting(90)} />);
    expect(container.querySelector("[data-held-mark]")).toBeNull();
  });

  it("comes off the figure alongside at once", () => {
    const observed = value("m", 250_000);
    const { container, rerender } = render(
      <ModelledAlongside observed={observed} modelled={value("m", 260_000)} />,
    );
    rerender(<ModelledAlongside observed={observed} modelled={undefined} />);
    expect(container.textContent).toBe("");
  });
});

it("draws the model's figure while the mark stays on", () => {
  const { container, rerender } = render(<Countdown value={counting(91)} />);
  /* 90.4 s is written as the observation's 90 s is, and is the model's. */
  rerender(<Countdown value={counting(90.4)} />);
  expect(container.textContent).toContain("modelled to SCET");
  expect(container.textContent).toContain("1min 30s");
});
