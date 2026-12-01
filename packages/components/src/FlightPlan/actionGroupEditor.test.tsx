import { value } from "@ksp-gonogo/sitrep-sdk";
import { render, screen } from "@ksp-gonogo/test-utils";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { EditActionGroup } from "./actionGroupEditor";
import type { PlanStep } from "./plan";

const step = (inputs: PlanStep["inputs"]): PlanStep => ({
  id: "g",
  kind: "action-group",
  inputs,
});

const dialog = (s: PlanStep, onSave = vi.fn()) =>
  render(
    <EditActionGroup
      groups={[{ index: 2, name: "AG2" }]}
      step={s}
      onSave={onSave}
      onRemove={() => {}}
      onCancel={() => {}}
    />,
  );

describe("the Action group step dialog", () => {
  it("starts a new step Advisory, and saves it armed once the paddle is thrown to Armed", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const { container } = dialog(step({ group: 2, label: "Decouple" }), onSave);
    const paddle = screen.getByRole("radiogroup", { name: "Armed" });
    expect(paddle).toHaveTextContent("Advisory");
    expect(paddle).toHaveTextContent("Armed");
    expect(screen.getByRole("radio", { name: "Advisory" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await user.click(screen.getByRole("radio", { name: "Armed" }));
    expect(screen.getByRole("radio", { name: "Armed" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave.mock.calls[0][0].inputs).toMatchObject({
      armed: "yes",
      when: "none",
    });
    await expectNoA11yViolations(container);
  });

  it("suggests the chosen group's own name as its label, and advises on a group the craft does not list while keeping it", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(
      <EditActionGroup
        groups={[
          { index: 1, name: "AG1" },
          { index: 37, name: "Solar" },
        ]}
        step={step({ group: 37, label: "" })}
        onSave={onSave}
        onRemove={() => {}}
        onCancel={() => {}}
      />,
    );
    await user.click(screen.getByRole("combobox", { name: "Label" }));
    expect(screen.getByRole("option", { name: "Solar" })).toBeTruthy();
    expect(screen.queryByText(/The craft has no action group/)).toBeNull();
    dialog(step({ group: 12 }), onSave);
    expect(screen.getByText("The craft has no action group 12")).toBeTruthy();
    expect(screen.getAllByRole("combobox", { name: "Group" })[1]).toHaveValue(
      "12",
    );
  });

  it("says beside Also wait for that the step watches it only once it is active", () => {
    dialog(step({ group: 2 }));
    expect(
      screen.getByRole("img", { name: "When this is watched" }),
    ).toHaveAccessibleDescription(
      "The step waits until it is active, when the step before it ends. Only then does it watch this condition.",
    );
  });

  it("offers nothing more or telemetry to wait for, and no time after lift-off or Fires on", () => {
    dialog(step({ group: 2 }));
    const wait = screen.getByRole("combobox", { name: "Also wait for" });
    expect(
      [...wait.querySelectorAll("option")].map((o) => o.textContent),
    ).toEqual(["Nothing", "Telemetry"]);
    expect(screen.queryByText("Fires on")).toBeNull();
    expect(screen.queryByText(/lift-off/)).toBeNull();
  });

  it("says what it fires on once the step before ends", () => {
    dialog(
      step({
        group: 2,
        armed: "yes",
        when: "threshold",
        reading: "vessel.flight.altitudeAsl",
        op: ">=",
        limit: value("m", 55_000),
      }),
    );
    expect(screen.getByText("Fires when")).toBeInTheDocument();
    expect(
      screen.getByText(
        /^The step before ends and Altitude \(sea level\) >= 55/,
      ),
    ).toBeInTheDocument();
  });

  it("reads a step saved to fire at a time after lift-off as waiting for nothing more", () => {
    dialog(step({ group: 2, when: "time", after: 30 }));
    expect(screen.getByRole("combobox", { name: "Also wait for" })).toHaveValue(
      "none",
    );
    expect(screen.getByText("The step before ends")).toBeInTheDocument();
  });

  it("leaves a step the craft cannot follow Advisory, with the reason on the paddle it cannot move", () => {
    render(
      <EditActionGroup
        groups={[{ index: 2, name: "AG2" }]}
        step={step({ group: 2, armed: "yes" })}
        blind="Follows step 2, which the craft cannot see"
        onSave={() => {}}
        onRemove={() => {}}
        onCancel={() => {}}
      />,
    );
    const paddle = screen.getByRole("radiogroup", { name: "Armed" });
    expect(paddle).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("radio", { name: "Advisory" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(paddle).toHaveAccessibleDescription(
      "Follows step 2, which the craft cannot see",
    );
  });
});
