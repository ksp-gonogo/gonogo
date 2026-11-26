import { render, screen } from "@ksp-gonogo/test-utils";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { EditActionGroup } from "./actionGroupEditor";
import type { PlanStep } from "./plan";

const step = (inputs: PlanStep["inputs"]): PlanStep => ({
  id: "g",
  kind: "action-group",
  inputs,
});

const timedStep = () => step({ group: 2, label: "Decouple", when: "time" });

describe("the Action group step dialog", () => {
  it("refuses to save a step set to fire at a time before a time is typed, and says why", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(
      <EditActionGroup
        groups={[{ index: 2, name: "AG2" }]}
        step={timedStep()}
        onSave={onSave}
        onRemove={() => {}}
        onCancel={() => {}}
      />,
    );
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toHaveAttribute("aria-disabled", "true");
    expect(save).toHaveAccessibleDescription(
      "A time after lift-off needs a time",
    );
    await user.click(save);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("saves a typed time of 0 s as a time", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(
      <EditActionGroup
        groups={[{ index: 2, name: "AG2" }]}
        step={timedStep()}
        onSave={onSave}
        onRemove={() => {}}
        onCancel={() => {}}
      />,
    );
    await user.type(
      screen.getByRole("spinbutton", { name: "Time after lift-off s" }),
      "0",
    );
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).not.toHaveAttribute("aria-disabled", "true");
    expect(save).not.toHaveAccessibleDescription(
      "A time after lift-off needs a time",
    );
    await user.click(save);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0].inputs.after).toMatchObject({
      unit: "s",
    });
    expect(onSave.mock.calls[0][0].inputs.after.valueOf()).toBe(0);
  });
});
