import {
  clearBodies,
  DashboardItemContext,
  type DataSource,
  getComponent,
  registerDataSource,
  registerStockBodies,
} from "@ksp-gonogo/core";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { installFixedSizeResizeObserver } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RequiresGuard } from "../shared/RequiresGuard";
import {
  type StreamFixture,
  setupStreamFixture,
} from "../test/setupStreamFixture";
import "./index";

/** A connected host, without which the gate shows "No telemetry host" first. */
const CONNECTED_HOST: DataSource = {
  id: "sitrep",
  name: "Sitrep Stream",
  status: "connected",
  connect: async () => {},
  disconnect: () => {},
  schema: () => [],
  subscribe: () => () => {},
  configSchema: () => [],
  getConfig: () => ({}),
  configure: () => {},
  onStatusChange: () => () => {},
};

/** The vessel Topics the mod sends with no value while the game has no active vessel. */
const WITHDRAWN = [
  "ksp.activeVessel",
  "vessel.flight",
  "vessel.orbit",
  "vessel.identity",
  "vessel.maneuver",
] as const;

const SOLAR_SYSTEM = {
  bodies: [
    { index: 0, name: "Sun", parentIndex: null, radius: 261_600_000 },
    {
      index: 1,
      name: "Kerbin",
      parentIndex: 0,
      radius: 600_000,
      isHome: true,
      visited: true,
    },
    {
      index: 2,
      name: "Mun",
      parentIndex: 1,
      radius: 200_000,
      isHome: false,
      visited: true,
    },
  ],
};

const LAUNCH_PAD = {
  id: "ksc-launchpad",
  kind: "ksc",
  bodyIndex: 1,
  latitude: -0.0972,
  longitude: -74.5577,
  label: "Launch Pad",
  status: "info",
};

const CRAFT_AT_THE_MUN = {
  vesselId: "v1",
  name: "Kerbal X",
  vesselType: 0,
  situation: 5,
  parentBodyIndex: 2,
  launchUt: 0,
};

/** Ground Track as the dashboard mounts it: the registered definition behind the dashboard's own gate. */
function mountTile() {
  const def = getComponent("ground-track");
  if (!def) throw new Error("ground-track is not registered");
  const GroundTrack = def.component;
  const fixture = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
  const view = render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "map-test" }}>
        <RequiresGuard
          channels={def.channels}
          optionalChannels={def.optionalChannels}
          families={def.channelFamilies}
          optionalFamilies={def.optionalChannelFamilies}
          commands={def.commands}
          title={def.name}
        >
          <GroundTrack
            id="map-test"
            config={def.defaultConfig}
            w={def.defaultSize?.w}
            h={def.defaultSize?.h}
          />
        </RequiresGuard>
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  return { ...view, fixture };
}

function emitWorld(fixture: StreamFixture, scene: string) {
  fixture.emit("system.uplink.delays", {
    activeVessel: ["vessel.target.set"],
    elsewhere: [],
  });
  fixture.emit("spaceCenter.scene", { scene });
  fixture.emit("trackingStation.bodies", SOLAR_SYSTEM);
  fixture.emit("spaceCenter.pois", [LAUNCH_PAD]);
}

async function settle() {
  await act(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
  });
}

describe("Ground Track on the dashboard with no active vessel", () => {
  let restoreResizeObserver: () => void = () => {};

  beforeEach(() => {
    clearBodies();
    registerStockBodies();
    registerDataSource(CONNECTED_HOST);
    restoreResizeObserver = installFixedSizeResizeObserver({
      width: 600,
      height: 300,
    });
  });

  afterEach(() => {
    restoreResizeObserver();
  });

  it("shows the home body's map at the Space Center", async () => {
    const { fixture, container } = mountTile();
    await settle();
    act(() => {
      emitWorld(fixture, "SpaceCenter");
      for (const topic of WITHDRAWN) fixture.emit(topic, null);
    });
    await settle();

    expect(screen.queryByText("No active vessel")).toBeNull();
    expect(screen.getByText("Kerbin")).toBeInTheDocument();
    expect(screen.getByTestId("ground-track-base-canvas")).toBeInTheDocument();
    expect(screen.queryByText("No position data")).toBeNull();
    expect(container.querySelector("[data-vessel-marker]")).toBeNull();
  });

  it("goes back to the home body when the game leaves a craft at another one", async () => {
    const { fixture } = mountTile();
    await settle();
    act(() => {
      emitWorld(fixture, "Flight");
      fixture.emit("ksp.activeVessel", { vesselId: "v1" });
      fixture.emit("vessel.identity", CRAFT_AT_THE_MUN);
    });
    await waitFor(() => expect(screen.getByText("Mun")).toBeInTheDocument());

    act(() => {
      fixture.emit("spaceCenter.scene", { scene: "SpaceCenter" });
      for (const topic of WITHDRAWN) fixture.emit(topic, null);
    });
    await settle();

    expect(screen.queryByText("No active vessel")).toBeNull();
    expect(screen.getByText("Kerbin")).toBeInTheDocument();
    expect(screen.queryByText("Mun")).toBeNull();
  });
});
