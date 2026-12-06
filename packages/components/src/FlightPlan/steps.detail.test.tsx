import { CORE_UPLINK_CLIENT } from "@ksp-gonogo/core";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { fireEvent, render, screen } from "@ksp-gonogo/test-utils";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { describe, expect, it } from "vitest";
import { stepTargetHint } from "./format";
import type { PlanStep } from "./plan";
import type { PlanLive } from "./scoring";
import { StepCard } from "./steps";

const step: PlanStep = {
  id: "s1",
  kind: "launch",
  inputs: { heading: value("°", 90) },
};
const scored = {
  step,
  status: { kind: "unscored" } as const,
  flagged: false,
};

function card(extra: Partial<Parameters<typeof StepCard>[0]> = {}) {
  return render(
    <StepCard
      index={0}
      scored={scored}
      current={false}
      live={{} as PlanLive}
      planning
      {...extra}
    />,
  );
}

describe("a step that opens to its figures", () => {
  it("has no control to open it when nothing is given to show under it", () => {
    card();
    expect(screen.queryByRole("button", { name: /figures/ })).toBeNull();
  });

  it("opens and closes under its row, and says which it is", async () => {
    const { container } = card({ detail: <p>Altitude chart</p> });
    const control = screen.getByRole("button", {
      name: "Open step 1 figures",
    });
    expect(control.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Altitude chart")).toBeNull();

    fireEvent.click(control);
    const opened = screen.getByRole("button", { name: "Close step 1 figures" });
    expect(opened.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Altitude chart")).not.toBeNull();
    expect(opened.getAttribute("aria-controls")).toBe(
      screen.getByText("Altitude chart").parentElement?.id,
    );
    await expectNoA11yViolations(container);

    fireEvent.click(opened);
    expect(screen.queryByText("Altitude chart")).toBeNull();
  });

  it("shows a compact figure at the end of its row, opened or not", () => {
    card({
      detail: <p>Altitude chart</p>,
      trail: <span>TWR 1.21</span>,
    });
    expect(screen.getByText("TWR 1.21")).not.toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Open step 1 figures" }),
    );
    expect(screen.getByText("TWR 1.21")).not.toBeNull();
  });
});

describe("a wait written short", () => {
  it("has a screen reader read its whole duration, with no tab stop", () => {
    const wait: PlanStep = {
      id: "w",
      kind: "wait",
      inputs: { duration: value("s", 22_645) },
    };
    card({ scored: { ...scored, step: wait } });
    const target = screen.getByText("1d");
    expect(target.closest("[aria-hidden='true']")).not.toBeNull();
    expect(
      screen.getByText("1 day 0 hours 17 minutes 25 seconds"),
    ).toBeInTheDocument();
    expect(document.querySelectorAll("span[tabindex]")).toHaveLength(0);
  });
});

CORE_UPLINK_CLIENT.registerContribution({
  id: "test-card-device",
  contributes: "flight-plan.steps",
  compute: () => [
    {
      id: "test.device",
      name: "Switch a device",
      inputs: {
        device: { label: "Device", default: "" },
        state: { label: "State", default: "Off", options: ["On", "Off"] },
      },
      setsDevice: true,
    },
  ],
});

describe("a step that only reminds the operator to switch a device", () => {
  it("is badged Advisory, as an Action group step the operator fires is", () => {
    const reminder: PlanStep = {
      id: "d1",
      kind: "test.device",
      inputs: { device: "Radar scanner", state: "Off" },
    };
    card({ scored: { ...scored, step: reminder } });
    expect(screen.getByText("Advisory")).toBeTruthy();
  });

  it("carries no badge on a step of another kind", () => {
    card();
    expect(screen.queryByText("Advisory")).toBeNull();
  });
});

describe("the current step's progress toward its goal", () => {
  it("shows a Launch step's altitude against the height it clears", () => {
    card({
      current: true,
      planning: false,
      live: { altitude: value("m", 4_000) } as PlanLive,
    });
    expect(screen.getByText("Altitude")).not.toBeNull();
    expect(screen.getByText(/of 10 km/)).not.toBeNull();
  });

  it("shows a Land step's body and whether it is landed", () => {
    render(
      <StepCard
        index={0}
        scored={{
          ...scored,
          step: { id: "l", kind: "land", inputs: { on: "Mun" } },
        }}
        current
        live={{ body: "Kerbin", landed: false } as PlanLive}
      />,
    );
    expect(screen.getByText("Kerbin")).not.toBeNull();
    expect(screen.queryByText(/ of Mun/)).toBeNull();
    expect(screen.getByText("No")).not.toBeNull();
  });

  it("shows nothing on a step that is not the current one", () => {
    card({ live: { altitude: value("m", 4_000) } as PlanLive });
    expect(screen.queryByText("Altitude")).toBeNull();
  });
});
