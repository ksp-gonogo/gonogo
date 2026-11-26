import { render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { describe, expect, it } from "vitest";
import { MapLegend, MapLegendKey } from "./MapLegend";

describe("MapLegend", () => {
  it("reads a key's label once, or the swatch's own words when it has them", () => {
    render(
      <MapLegend>
        <MapLegendKey label="Predicted path" shape="line" background="red" />
        <MapLegendKey
          label="Predicted landing zone"
          shape="ramp"
          background="linear-gradient(red, blue)"
          swatchLabel="Predicted landing zone, low to high"
        />
      </MapLegend>,
    );

    expect(screen.getByText("Predicted path")).toBeTruthy();
    expect(
      screen.getByRole("img", { name: "Predicted landing zone, low to high" }),
    ).toBeTruthy();
    expect(
      screen.queryByText("Predicted landing zone")?.getAttribute("aria-hidden"),
    ).toBe("true");
  });
});
