import { value } from "@ksp-gonogo/sitrep-sdk";
import { render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { StrictMode } from "react";
import { describe, expect, it } from "vitest";
import { Band, INTERVAL_DASH } from "./Band";
import { NULL_DISPLAY } from "./NullValue";

/** The text a sighted reader gets: everything but the visually hidden spans, which are positioned out of view. */
function visibleText(root: HTMLElement): string {
  for (const el of root.querySelectorAll("*"))
    if (getComputedStyle(el).position === "absolute")
      el.setAttribute("data-offscreen", "");
  const clone = root.cloneNode(true) as HTMLElement;
  for (const el of clone.querySelectorAll("[data-offscreen]")) el.remove();
  return (clone.textContent ?? "").trim();
}

describe("Band", () => {
  // At a length's default single decimal both ends would print `6.7 Mm`.
  it("widens the digits until the two ends read differently", () => {
    const { container } = render(
      <Band min={value("m", 6_700_000)} max={value("m", 6_710_000)} />,
    );
    expect(container.textContent).toContain("6.70");
    expect(container.textContent).toContain("6.71");
    expect(container.textContent).toContain("Mm");
  });

  // A duration is written to two units, so two ends in the same hour print alike until a third unit is written.
  it("writes more units of a duration until the two ends read differently", () => {
    const { container } = render(
      <Band min={value("s", 26_884.6)} max={value("s", 28_697.9)} />,
    );
    expect(container.textContent).toContain("1d 1h 28min");
    expect(container.textContent).toContain("1d 1h 58min");
  });

  it("leaves two durations that already differ at two units", () => {
    const { container } = render(
      <Band min={value("s", 26_884.6)} max={value("s", 50_000)} />,
    );
    expect(visibleText(container)).toContain("1d 1h");
    expect(visibleText(container)).toContain("2d");
    expect(visibleText(container)).not.toContain("min");
  });

  // `47` to `48` also separates, but states an interval far wider than the model claims.
  it("widens rather than coarsens when a coarser count would also separate", () => {
    const { container } = render(
      <Band
        min={value("units", 47.471_132_486_540_52)}
        max={value("units", 47.528_867_513_459_48)}
      />,
    );
    expect(container.textContent).toContain("47.47");
    expect(container.textContent).toContain("47.53");
    expect(container.textContent).not.toContain("48 units");
  });

  it("writes both ends in one unit when they straddle a rung boundary", () => {
    const { container } = render(
      <Band min={value("m", 999)} max={value("m", 1000)} />,
    );
    // Both on the larger end's rung, with digits widened so the ends still differ.
    expect(container.textContent).toContain("0.999");
    expect(container.textContent).toContain("1.000");
    expect(screen.getByText("0.999 kilometres")).toBeInTheDocument();
    expect(screen.getAllByText("kilometres")).toHaveLength(1);
  });

  it("leaves the kind's own precision alone when the ends already differ", () => {
    const { container } = render(
      <Band min={value("m", 1200)} max={value("m", 8400)} />,
    );
    expect(container.textContent).toContain("1.2");
    expect(container.textContent).toContain("8.4");
  });

  it("does not widen a band of zero width", () => {
    const { container } = render(
      <Band min={value("m", 6_700_000)} max={value("m", 6_700_000)} />,
    );
    expect(container.textContent).not.toContain("6.7000");
  });

  it("draws ONE approximate figure when both ends would print the same text", () => {
    const { container } = render(
      <Band min={value("m", 6_700_000)} max={value("m", 6_700_000)} />,
    );

    expect(container.textContent).toContain("~");
    expect(container.textContent).not.toContain(INTERVAL_DASH);
    expect(container.textContent?.match(/6\.7/g)).toHaveLength(1);
  });

  // Two ends one ULP apart are different doubles that no decimal count can show apart.
  it("draws one approximate figure for ends a single ULP apart", () => {
    const nextAfter = (v: number): number => {
      const buf = new Float64Array([v]);
      new BigUint64Array(buf.buffer)[0] += 1n;
      return buf[0];
    };
    const low = 65_286.8;

    const { container } = render(
      <Band min={value("m", low)} max={value("m", nextAfter(low))} />,
    );

    expect(container.textContent).toContain("~");
    expect(container.textContent).not.toContain(INTERVAL_DASH);
    expect(container.textContent).not.toContain("65.286800");
  });

  // A held craft's altitude band is about a micrometre wide, whose ends round apart or together depending on where the noise falls.
  it.each([
    [73.977_533, 73.977_534],
    [73.977_533_4, 73.977_533_6],
    [73.977_532_9, 73.977_534_1],
  ])("draws one approximate figure for a micrometre band around 74 m (%d to %d)", (low, high) => {
    const { container } = render(
      <Band min={value("m", low)} max={value("m", high)} />,
    );

    expect(container.textContent).toContain("~");
    expect(container.textContent).not.toContain(INTERVAL_DASH);
    expect(container.textContent?.match(/74\.0/g)).toHaveLength(1);
  });

  // Strict mode detaches and re-attaches the group while the ends report, so a first draw must still settle.
  it("draws one approximate figure on a first draw under strict mode", () => {
    const { container } = render(
      <StrictMode>
        <Band min={value("m", 74)} max={value("m", 74)} />
      </StrictMode>,
    );

    expect(container.textContent).toContain("~");
    expect(container.textContent).not.toContain(INTERVAL_DASH);
    expect(container.textContent?.match(/74\.0/g)).toHaveLength(1);
  });

  it.each([
    ["format", { format: "km" }],
    ["as", { as: "km" }],
    ["decimals", { decimals: 1 }],
  ] as const)("draws one approximate figure for equal ends under a pinned %s", (_pin, pins) => {
    const { container } = render(
      <Band min={value("m", 65_300)} max={value("m", 65_300)} {...pins} />,
    );

    expect(container.textContent).toContain("~");
    expect(container.textContent).not.toContain(INTERVAL_DASH);
    expect(container.textContent?.match(/65\.3/g)).toHaveLength(1);
  });

  it("still widens the digits of a pinned band until its ends read apart", () => {
    const { container } = render(
      <Band min={value("m", 65_300)} max={value("m", 65_340)} format="km" />,
    );

    expect(container.textContent).not.toContain("~");
    expect(container.textContent).toContain("65.30");
    expect(container.textContent).toContain("65.34");
  });

  it("leaves a band whose ends print differently completely alone", () => {
    const { container } = render(
      <Band min={value("m", 6_700_000)} max={value("m", 6_710_000)} />,
    );

    expect(container.textContent).not.toContain("~");
    expect(container.textContent).toContain("6.70");
    expect(container.textContent).toContain("6.71");
  });

  it("says the approximation in words for the accessibility tree", () => {
    const { container } = render(
      <Band min={value("m", 6_700_000)} max={value("m", 6_700_000)} />,
    );

    expect(container.textContent).toContain("approximately");
    const hidden = container.querySelector('[aria-hidden="true"]');
    expect(hidden?.textContent).toBe("~");
  });

  it("hides its dash from the accessibility tree and says 'to' in words, spacing the ends by its own gap and not by text", () => {
    const { container } = render(
      <Band min={value("m", 6_700_000)} max={value("m", 6_710_000)} />,
    );

    const dash = [...container.querySelectorAll('[aria-hidden="true"]')].find(
      (e) => e.textContent === INTERVAL_DASH,
    );
    expect(dash).toBeDefined();
    const heard = container.cloneNode(true) as HTMLElement;
    for (const hidden of heard.querySelectorAll('[aria-hidden="true"]'))
      hidden.remove();
    expect(heard.textContent).not.toContain(INTERVAL_DASH);
    expect(heard.textContent).toContain(" to ");
    /* The dash carries no space of its own: the gap between the two ends is the element's own. */
    expect(dash?.textContent).not.toMatch(/\s/);
  });

  // One end alone would read as a scalar.
  it("shows a half-read band as absent rather than as a number", () => {
    const { container } = render(<Band min={value("m", 100)} max={null} />);
    expect(container.textContent).toBe(NULL_DISPLAY);
  });

  it("shows nothing at all as absent", () => {
    const { container } = render(<Band />);
    expect(container.textContent).toBe(NULL_DISPLAY);
  });

  // Spanning half the turn or more, every angle is inside the band, so there is no interval left.
  it("says a modular quantity precessed instead of printing a full turn", () => {
    render(<Band min={value("°", 0)} max={value("°", 359)} wrapsAt={360} />);
    expect(screen.getByText("(precesses)")).toBeInTheDocument();
  });

  it("keeps a narrow modular band as an interval", () => {
    const { container } = render(
      <Band min={value("°", 44)} max={value("°", 46)} wrapsAt={360} />,
    );
    expect(container.textContent).not.toContain("precesses");
    expect(container.textContent).toContain("44");
    expect(container.textContent).toContain("46");
  });
});

describe("Band unit drawn once", () => {
  it("draws the unit after the high end only, as in 1466 to 1618 m/s", () => {
    const { container } = render(
      <Band min={value("m/s", 1466)} max={value("m/s", 1618)} decimals={0} />,
    );
    expect(visibleText(container)).toMatch(
      new RegExp(`^1466\\s*${INTERVAL_DASH}\\s*1618\\s*m/s$`),
    );
  });

  it("draws a degree range with the mark after the high end only", () => {
    const { container } = render(
      <Band min={value("°", 44)} max={value("°", 46)} wrapsAt={360} />,
    );
    expect(visibleText(container)).toMatch(
      new RegExp(`^44\\.00\\s*${INTERVAL_DASH}\\s*46\\.00°$`),
    );
  });

  it("still speaks both ends with their unit", () => {
    render(
      <Band min={value("m/s", 1466)} max={value("m/s", 1618)} decimals={0} />,
    );
    expect(screen.getByText(/^1466 metres per second$/)).toBeInTheDocument();
    expect(screen.getByText(/^to$/)).toBeInTheDocument();
  });
});

describe("Band read aloud", () => {
  it("joins its two ends with a word, since the dash between them is silent", () => {
    const { container } = render(
      <Band min={value("m", 6_700_000)} max={value("m", 6_900_000)} />,
    );
    expect(container.textContent).toMatch(/ to /);
  });
});
