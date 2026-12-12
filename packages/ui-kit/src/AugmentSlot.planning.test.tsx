import {
  type TelemetryOverlay,
  TelemetryOverlayProvider,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AugmentSlot } from "./AugmentSlot";
import { clearAugments, registerAugment, type SlotProps } from "./augments";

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

/* One array for as long as the overlay stands, as a layer's runs are. */
const RUNS = [
  {
    weight: 1,
    landed: false,
    samples: [
      {
        validAt: 1,
        payload: { latitude: 0, longitude: 0, altitudeAsl: 80_000 },
      },
      {
        validAt: 2,
        payload: { latitude: 0, longitude: 1, altitudeAsl: 80_000 },
      },
    ],
  },
];

const overlay = (mode: string): TelemetryOverlay =>
  ({
    mode,
    topics: [],
    client: undefined as never,
    store: undefined as never,
    runs: () => RUNS,
    subsolar: [{ ut: 1, latitude: 0, longitude: 10 }],
  }) as TelemetryOverlay;

describe("an augment with a planning component", () => {
  beforeEach(() => {
    clearAugments();
    registerAugment({
      id: "demo",
      augments: "ground-track.overlay",
      component: () => <div>live</div>,
      planning: ({ plan, width }) => (
        <div>
          planned {plan.runs.length} run, width {width}, sun{" "}
          {plan.subsolarAt(1)?.longitude}
        </div>
      ),
    });
    registerAugment({
      id: "plain",
      augments: "ground-track.overlay",
      component: () => <div>plain</div>,
    });
  });
  afterEach(() => {
    act(() => clearAugments());
  });

  it("is drawn by that component, given the slot's props and the plan, while the screen is in planning mode", () => {
    render(
      <TelemetryOverlayProvider overlay={overlay("planning")}>
        <AugmentSlot name="ground-track.overlay" props={MAP_OVERLAY} />
      </TelemetryOverlayProvider>,
    );
    expect(
      screen.getByText("planned 1 run, width 320, sun 10"),
    ).toBeInTheDocument();
    expect(screen.queryByText("live")).toBeNull();
  });

  it("is drawn by its own component in any other mode, and with no overlay", () => {
    const { unmount } = render(
      <TelemetryOverlayProvider overlay={overlay("replay")}>
        <AugmentSlot name="ground-track.overlay" props={MAP_OVERLAY} />
      </TelemetryOverlayProvider>,
    );
    expect(screen.getByText("live")).toBeInTheDocument();
    unmount();
    render(<AugmentSlot name="ground-track.overlay" props={MAP_OVERLAY} />);
    expect(screen.getByText("live")).toBeInTheDocument();
  });

  it("leaves an augment with no planning component as it is in planning mode", () => {
    render(
      <TelemetryOverlayProvider overlay={overlay("planning")}>
        <AugmentSlot name="ground-track.overlay" props={MAP_OVERLAY} />
      </TelemetryOverlayProvider>,
    );
    expect(screen.getByText("plain")).toBeInTheDocument();
  });
});
