import { clearBodies, registerStockBodies } from "@ksp-gonogo/core";
import { installFixedSizeResizeObserver } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acrossSceneLoad } from "../test/acrossSceneLoad";
import { AtmosphereProfileComponent } from "./index";

const emits = [
  {
    channel: "trackingStation.bodies",
    value: {
      bodies: [
        {
          index: 1,
          name: "Kerbin",
          parentIndex: 0,
          radius: 600_000,
          orbit: null,
        },
      ],
    },
  },
  { channel: "vessel.identity", value: { parentBodyIndex: 1 } },
  {
    channel: "vessel.flight",
    value: {
      altitudeAsl: 20_000,
      atmDensity: 0.098,
      atmosphericTemperature: 217,
      externalTemperature: 400,
    },
  },
];

describe("Atmosphere Profile while the game loads a scene", () => {
  let restoreResizeObserver: () => void = () => {};

  beforeEach(() => {
    clearBodies();
    registerStockBodies();
    // The chart measures itself before drawing, and the chip is size-gated
    restoreResizeObserver = installFixedSizeResizeObserver({
      width: 400,
      height: 300,
    });
  });

  afterEach(() => {
    clearBodies();
    restoreResizeObserver();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps the air figures, marked held", () => {
    const { container, load } = acrossSceneLoad(
      <AtmosphereProfileComponent config={{}} id="a" w={12} h={16} />,
      emits,
    );
    expect(container.textContent).toContain("Density");

    load();

    expect(container.textContent).toContain("Density");
    expect(container.textContent).toContain("Skin");
    expect(container.textContent).toMatch(/, loading/i);
  });
});
