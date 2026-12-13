import { render } from "@ksp-gonogo/sitrep-sdk/testing";
import { beforeEach, describe, expect, it } from "vitest";
import { AugmentSlot } from "./AugmentSlot";
import { clearAugments, registerAugment, type SlotProps } from "./augments";

beforeEach(() => clearAugments());

const MAP_OVERLAY: SlotProps<"ground-track.overlay"> = {
  width: 320,
  height: 160,
  camera: { zoom: 1, panX: 0, panY: 0 },
  worldW: 640,
  worldH: 320,
  bodyName: "Kerbin",
  bodyRadius: 600_000,
  project: () => ({ x: 0, y: 0 }),
  vesselLat: undefined,
  vesselLon: undefined,
  held: undefined,
};

describe("an augment in a slot", () => {
  it("is not drawn again when its slot is drawn again with the same props", () => {
    let draws = 0;
    registerAugment({
      id: "counted",
      augments: "ground-track.overlay",
      component: () => {
        draws++;
        return null;
      },
    });
    const view = render(
      <AugmentSlot name="ground-track.overlay" props={{ ...MAP_OVERLAY }} />,
    );
    expect(draws).toBe(1);
    view.rerender(
      <AugmentSlot name="ground-track.overlay" props={{ ...MAP_OVERLAY }} />,
    );
    expect(draws).toBe(1);
    view.rerender(
      <AugmentSlot
        name="ground-track.overlay"
        props={{ ...MAP_OVERLAY, width: 400 }}
      />,
    );
    expect(draws).toBe(2);
  });
});
