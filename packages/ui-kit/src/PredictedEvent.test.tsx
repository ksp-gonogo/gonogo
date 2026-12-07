import { value } from "@ksp-gonogo/sitrep-sdk";
import { render } from "@ksp-gonogo/sitrep-sdk/testing";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { describe, expect, it } from "vitest";
import { PredictedEvent } from "./PredictedEvent";

describe("PredictedEvent", () => {
  it("writes what is at risk, then the subject and the time under one modelled mark", async () => {
    const { container } = render(
      <PredictedEvent
        label="Overheating risk"
        subject="Heat Shield (2.5m)"
        in={value("s", 38)}
      />,
    );
    expect(container.textContent).toBe(
      "Overheating riskHeat Shield (2.5m) · 38s, predicted",
    );
    const marks = container.querySelectorAll("[data-reckoning-mark]");
    expect(marks).toHaveLength(1);
    expect(marks[0].getAttribute("data-reckoning-mark")).toBe("modelled");
    expect(marks[0].parentElement?.textContent).toContain(
      "Heat Shield (2.5m) · 38s",
    );
    await expectNoA11yViolations(container);
  });
});
