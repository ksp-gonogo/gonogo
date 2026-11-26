import { value } from "@ksp-gonogo/sitrep-sdk";
import { render, screen } from "@ksp-gonogo/test-utils";
import { INTERVAL_DASH } from "@ksp-gonogo/ui-kit";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { DvLine, stepUsesDv } from "./dvLine";
import type { PlanLive } from "./scoring";
import { StepCard } from "./steps";

const spread = (median: number, min = median, max = median) => ({
  median,
  min,
  max,
});

describe("which steps show a Δv line", () => {
  it("shows one when some run spent Δv", () => {
    expect(stepUsesDv({ dvUsed: spread(10, 0, 20) })).toBe(true);
  });

  it("omits it when every run spent nothing", () => {
    expect(stepUsesDv({ dvUsed: spread(0), dvLeftAtStart: spread(900) })).toBe(
      false,
    );
  });

  it("omits it when no run reached the step, which is not the same as zero", () => {
    expect(stepUsesDv(undefined)).toBe(false);
    expect(stepUsesDv({})).toBe(false);
    expect(stepUsesDv({ dvLeftAtStart: spread(900) })).toBe(false);
  });
});

describe("the Δv line", () => {
  const runs = {
    dvUsed: spread(1566, 1466, 1618),
    dvLeftAtStart: spread(1900),
  };

  it("writes the range through the kit band, the unit once after it", () => {
    const { container } = render(<DvLine runs={runs} />);
    const text = container.textContent?.replace(/\s+/g, " ") ?? "";
    expect(text).toContain(INTERVAL_DASH);
    expect(text).toContain("1618 m/s");
    expect(text).not.toContain("1466 m/s");
    expect(text).toMatch(/1900 m\/s/);
  });

  it("names each icon and figure pair, and opens its tip from the keyboard", async () => {
    const { container } = render(<DvLine runs={runs} />);
    const user = userEvent.setup();
    for (const name of [
      "Expected Δv for this step",
      "Δv left at the start of this step",
    ]) {
      await user.tab();
      const pair = screen.getByRole("group", { name });
      expect(pair).toBe(document.activeElement);
      expect(
        document.body.querySelector("[data-tooltip-tip]")?.textContent,
      ).toBe(name);
    }
    await expectNoA11yViolations(container);
  });

  it("leaves out a total that is absent", () => {
    render(<DvLine runs={{ dvUsed: spread(300) }} />);
    expect(
      screen.getByRole("group", { name: "Expected Δv for this step" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("group", {
        name: "Δv left at the start of this step",
      }),
    ).toBeNull();
  });
});

describe("a step card", () => {
  const step = { id: "s", kind: "launch", inputs: { heading: value("°", 90) } };
  const draw = (runs: Parameters<typeof stepUsesDv>[0]) =>
    render(
      <StepCard
        index={0}
        scored={{
          step,
          status: { kind: "unscored" } as const,
          flagged: false,
          runs: runs && { met: 1, of: 1, ...runs },
        }}
        current={false}
        live={{} as PlanLive}
        planning
      />,
    );

  it("carries the line on a burn and none on a step that spends no Δv", () => {
    const { unmount } = draw({
      dvUsed: spread(50),
      dvLeftAtStart: spread(100),
    });
    expect(
      screen.getByRole("group", { name: "Expected Δv for this step" }),
    ).toBeTruthy();
    unmount();
    draw({ dvUsed: spread(0), dvLeftAtStart: spread(100) });
    expect(screen.queryByRole("group", { name: "Δv used" })).toBeNull();
  });
});
