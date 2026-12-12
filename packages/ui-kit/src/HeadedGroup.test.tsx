import { render } from "@ksp-gonogo/sitrep-sdk/testing";
import { describe, expect, it } from "vitest";
import { HeadedGroup } from "./HeadedGroup";

describe("HeadedGroup", () => {
  it("draws the heading over its content", () => {
    const { container } = render(
      <HeadedGroup heading="Telemetry">
        <p>Radiation</p>
      </HeadedGroup>,
    );
    expect(container.textContent).toBe("TelemetryRadiation");
  });

  it("draws no heading element without one", () => {
    const { container } = render(
      <HeadedGroup>
        <p>Radiation</p>
      </HeadedGroup>,
    );
    expect(container.querySelector("[data-headed-group-heading]")).toBeNull();
  });
});
