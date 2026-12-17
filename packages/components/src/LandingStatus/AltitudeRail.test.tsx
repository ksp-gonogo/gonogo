import { type Reading, type Value, value } from "@ksp-gonogo/sitrep-sdk";
import { render, screen } from "@ksp-gonogo/test-utils";
import { NULL_DISPLAY, Tape } from "@ksp-gonogo/ui-kit";
import {
  expectNoA11yViolations,
  visibleText,
} from "@ksp-gonogo/ui-kit/testing";
import { describe, expect, it } from "vitest";
import { drawnProps } from "../test/drawnProps";
import { AltitudeRail } from "./AltitudeRail";

const AT = value("ut", 12_000);

function observed(m: number): Reading<Value<"m">> {
  return {
    state: "observed",
    value: value("m", m),
    atUt: AT,
    reckoning: { status: "none" },
  };
}

describe("AltitudeRail", () => {
  const descending = {
    agl: observed(1200),
    verticalSpeed: null,
    ignitionAltitude: 300,
    suicideBurnCountdown: 8,
  };

  it("renders the altitude ladder as a meter reporting AGL", () => {
    render(<AltitudeRail {...descending} />);
    const ladder = screen.getByRole("meter", {
      name: /altitude above terrain/i,
    });
    expect(ladder).toHaveAttribute("aria-valuenow", "1200");
  });

  it("draws the scale again only when a figure on it moves", () => {
    const at = (m: number) => (
      <AltitudeRail
        {...descending}
        agl={observed(m)}
        prediction={{ value: value("m", 900) }}
      />
    );
    const { container, rerender } = render(at(1200));
    const [before] = drawnProps(container, Tape);
    rerender(at(1200));
    expect(drawnProps(container, Tape)[0]).toBe(before);
    rerender(at(1190));
    expect(drawnProps(container, Tape)[0]).not.toBe(before);
  });

  it("holds the scale at a floor height, so a short tile scrolls instead of painting it onto the ignition cue", () => {
    render(<AltitudeRail {...descending} />);
    const scale = screen.getByRole("meter").closest("[style*='min-height']");
    expect(scale).not.toBeNull();
    expect(
      Number.parseFloat((scale as HTMLElement).style.minHeight),
    ).toBeGreaterThanOrEqual(100);
  });

  it("draws a prediction beside the pointer with no text on the rail, and none without one", () => {
    const { container, rerender } = render(<AltitudeRail {...descending} />);
    expect(container.querySelector('[data-marker="prediction"]')).toBeNull();
    rerender(
      <AltitudeRail {...descending} prediction={{ value: value("m", 900) }} />,
    );
    expect(
      container.querySelector('[data-marker="prediction"]'),
    ).not.toBeNull();
    expect(container.textContent).not.toMatch(/prediction|burn/);
    const ladder = screen.getByRole("meter", {
      name: /altitude above terrain/i,
    });
    expect(ladder).toHaveAttribute("aria-valuenow", "1200");
    expect(ladder).toHaveAttribute(
      "aria-valuetext",
      expect.stringMatching(/prediction 900\.0 metres/),
    );
  });

  it("draws the model's interval with the bounds a Meter draws, and says it", () => {
    const { container } = render(
      <AltitudeRail
        {...descending}
        prediction={{
          value: value("m", 900),
          bounds: { lo: value("m", 880), hi: value("m", 925) },
        }}
      />,
    );
    expect(container.querySelectorAll("[data-bound]")).toHaveLength(2);
    expect(
      screen.getByRole("meter", { name: /altitude above terrain/i }),
    ).toHaveAttribute(
      "aria-valuetext",
      expect.stringMatching(
        /prediction 900\.0 metres, between 880\.0 metres and 925\.0 metres/,
      ),
    );
  });

  it("runs the scale down to sea level when the ground stands above it", () => {
    render(<AltitudeRail {...descending} seaLevel={value("m", -3000)} />);
    expect(
      screen.getByRole("meter", { name: /altitude above terrain/i }),
    ).toHaveAttribute("aria-valuemin", "-3000");
  });

  it("ends the scale at the ground for a craft that rests on it, however far down sea level lies", () => {
    const { container } = render(
      <AltitudeRail
        agl={observed(0)}
        verticalSpeed={null}
        ignitionAltitude={null}
        suicideBurnCountdown={null}
        seaLevel={value("m", -3000)}
        landed
      />,
    );
    const meter = screen.getByRole("meter", {
      name: /altitude above terrain/i,
    });
    expect(meter).toHaveAttribute("aria-valuemin", "0");
    expect(visibleText(container)).not.toMatch(/-\d/);
    expect(
      container
        .querySelector('[data-level="sea"]')
        ?.querySelector("[data-off-scale]"),
    ).not.toBeNull();
  });

  it("keeps the ground and sea level on the rail, pinning sea level to the top when the craft is below it", () => {
    const { container } = render(
      <AltitudeRail {...descending} seaLevel={value("m", 5000)} />,
    );
    expect(container.querySelector('[data-level="ground"]')).not.toBeNull();
    const sea = container.querySelector('[data-level="sea"]');
    expect(sea?.querySelector("[data-off-scale]")).not.toBeNull();
    expect(
      container
        .querySelector('[data-level="ground"]')
        ?.querySelector("[data-off-scale]"),
    ).toBeNull();
  });

  describe("the scale follows height and vertical speed", () => {
    const meter = () =>
      screen.getByRole("meter", { name: /altitude above terrain/i });

    it("opens a window below the craft as far as it falls in twenty seconds", () => {
      render(
        <AltitudeRail
          {...descending}
          agl={observed(5000)}
          verticalSpeed={100}
        />,
      );
      expect(meter()).toHaveAttribute("aria-valuemin", "3000");
    });

    it("tightens as the craft slows toward the ground", () => {
      render(
        <AltitudeRail
          {...descending}
          agl={observed(5000)}
          verticalSpeed={20}
        />,
      );
      expect(meter()).toHaveAttribute("aria-valuemin", "4500");
    });

    it("keeps a tenth of the height below a craft that is hovering", () => {
      render(
        <AltitudeRail {...descending} agl={observed(100)} verticalSpeed={0} />,
      );
      expect(meter()).toHaveAttribute("aria-valuemin", "90");
    });

    it("reaches the ground once the craft is within twenty seconds of it", () => {
      render(
        <AltitudeRail
          {...descending}
          agl={observed(1200)}
          verticalSpeed={100}
        />,
      );
      expect(meter()).toHaveAttribute("aria-valuemin", "0");
    });

    it("pins the ground to the bottom edge while the window sits above it", () => {
      const { container } = render(
        <AltitudeRail
          {...descending}
          agl={observed(5000)}
          verticalSpeed={100}
        />,
      );
      expect(
        container
          .querySelector('[data-level="ground"]')
          ?.querySelector("[data-off-scale]"),
      ).not.toBeNull();
    });

    it("reaches no lower than sea level when it lies below the ground", () => {
      render(
        <AltitudeRail
          {...descending}
          agl={observed(1200)}
          verticalSpeed={300}
          seaLevel={value("m", -3000)}
        />,
      );
      expect(meter()).toHaveAttribute("aria-valuemin", "-3000");
    });

    it("opens the window above a rising craft by the same reach", () => {
      render(
        <AltitudeRail
          {...descending}
          agl={observed(1000)}
          verticalSpeed={-50}
        />,
      );
      expect(
        Number(meter().getAttribute("aria-valuemax")),
      ).toBeGreaterThanOrEqual(2000);
    });
  });

  it("names the root-part datum when the lowest point is unavailable", () => {
    render(<AltitudeRail {...descending} centreOfMass />);
    expect(
      screen.getByRole("meter", {
        name: "Root-part altitude above terrain",
      }),
    ).toHaveAttribute("aria-valuenow", "1200");
  });

  it("shows the ignition cue when a burn is pending", () => {
    render(<AltitudeRail {...descending} />);
    expect(visibleText()).toMatch(/ignite in 8s/i);
  });

  describe("once the engines are lit", () => {
    it("says so, rather than counting down to an ignition that has happened", () => {
      render(<AltitudeRail {...descending} burning />);
      expect(screen.getByText(/^burning$/i)).toBeInTheDocument();
      expect(visibleText()).not.toMatch(/ignite in/i);
    });

    it("says so past the ignition altitude too, where it would read 'past ignition'", () => {
      render(<AltitudeRail {...descending} suicideBurnCountdown={0} burning />);
      expect(screen.getByText(/^burning$/i)).toBeInTheDocument();
      expect(screen.queryByText(/past ignition/i)).toBeNull();
    });

    it("keeps the countdown when the engines are off or not known to be lit", () => {
      render(<AltitudeRail {...descending} burning={false} />);
      expect(visibleText()).toMatch(/ignite in 8s/i);
    });
  });

  describe("the cue under the rail", () => {
    it("is not written while the link is live, where the headline counts down to the same burn", () => {
      const { container } = render(<AltitudeRail {...descending} live />);
      expect(visibleText()).not.toMatch(/ignite in/i);
      // The scale is the rail's only row, so it takes the cue's height.
      const rail = container.firstElementChild as HTMLElement;
      expect(rail.children).toHaveLength(1);
    });

    it("counts down to ignition under delay", () => {
      render(<AltitudeRail {...descending} live={false} />);
      expect(visibleText()).toMatch(/ignite in 8s/i);
    });

    it("is not written under delay when there is no burn to describe", () => {
      const { container } = render(
        <AltitudeRail {...descending} suicideBurnCountdown={null} />,
      );
      expect(visibleText()).not.toMatch(/no burn|ignite in/i);
      const rail = container.firstElementChild as HTMLElement;
      expect(rail.children).toHaveLength(1);
    });
  });

  it("reads 'past ignition' once the burn window has opened", () => {
    render(<AltitudeRail {...descending} suicideBurnCountdown={-1} />);
    expect(screen.getByText(/past ignition/i)).toBeInTheDocument();
  });

  it("draws the null token rather than a height of zero before data arrives", () => {
    render(
      <AltitudeRail
        agl={{ state: "pending", reckoning: { status: "none" } }}
        verticalSpeed={null}
        ignitionAltitude={null}
        suicideBurnCountdown={null}
      />,
    );
    expect(screen.queryByRole("meter")).toBeNull();
    expect(
      screen.getByRole("img", {
        name: `Altitude above terrain: ${NULL_DISPLAY}`,
      }),
    ).toBeInTheDocument();
    expect(visibleText()).not.toMatch(/no burn|ignite in/i);
  });

  it("holds a height that has stopped arriving and says so on the rail", () => {
    render(
      <AltitudeRail
        {...descending}
        agl={{
          state: "held",
          value: value("m", 1200),
          asOfUt: AT,
          grade: "held",
          reckoning: { status: "none" },
        }}
      />,
    );
    const ladder = screen.getByRole("meter", {
      name: /^Altitude above terrain, HELD/,
    });
    expect(ladder).toHaveAttribute("aria-valuenow", "1200");
  });

  it("has no axe violations", async () => {
    const { container } = render(<AltitudeRail {...descending} />);
    await expectNoA11yViolations(container);
  });
});
