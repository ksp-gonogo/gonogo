import {
  type ComponentDefinition,
  ContributionsProvider,
  clearActionHandlers,
  DashboardItemContext,
  type DataSource,
  getComponents,
  registerDataSource,
  WidgetMetaContext,
} from "@ksp-gonogo/core";
import { TargetKind, UnlockKind } from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import "../index";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { RequiresGuard } from "./RequiresGuard";

/** A tech lock on one Topic replaces the part of a widget that needs it, and leaves the rest drawing. */

/* The guard draws nothing of a widget with no telemetry host connected. */
const HOST: DataSource = {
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
registerDataSource(HOST);

/** The widget behind the guard the dashboard puts round it, in a save that has not unlocked `topic`. */
function renderLocked(widgetId: string, topic: string, tech: string) {
  const def = getComponents().find(
    (d) => d.id === widgetId,
  ) as ComponentDefinition;
  const Widget = def.component as React.ComponentType<{
    id: string;
    w: number;
    h: number;
    config: object;
  }>;
  const fixture = setupStreamFixture({ pinnedUt: 100, suspendFrames: true });
  render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: widgetId }}>
        <WidgetMetaContext.Provider
          value={{ componentId: widgetId, contributionSlots: [] }}
        >
          <ContributionsProvider>
            <RequiresGuard
              channels={def.channels}
              optionalChannels={def.optionalChannels}
              dataRequirements={def.dataRequirements}
              commands={def.commands}
              title={def.name}
            >
              <Widget
                id={widgetId}
                w={8}
                h={12}
                config={def.defaultConfig ?? {}}
              />
            </RequiresGuard>
          </ContributionsProvider>
        </WidgetMetaContext.Provider>
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  const lock = () =>
    fixture.emit("system.uplink.gates", {
      gates: [],
      channels: [
        {
          topic,
          verdict: {
            outcome: 1,
            errorCode: "notUnlocked",
            detail: "",
            missing: [{ kind: UnlockKind.Tech, id: tech, name: tech }],
          },
        },
      ],
    });
  return { fixture, lock };
}

const DRILL = {
  partId: "101",
  partTitle: "Drill-O-Matic",
  resource: "Ore",
  running: true,
};
const CONVERTER = {
  partId: "201",
  partTitle: "Fuel Cell",
  running: true,
  inputs: [{ resource: "LiquidFuel", rate: 0.5 }],
  outputs: [{ resource: "ElectricCharge", rate: 1.5 }],
};

describe("a widget with one tech-locked Topic", () => {
  afterEach(() => {
    clearActionHandlers();
  });

  it("keeps Resource Ops' converters where drills are not researched", async () => {
    const { fixture, lock } = renderLocked(
      "resource-ops",
      "isru.drills",
      "Advanced Science Tech",
    );
    act(() => {
      lock();
      fixture.emit("isru.converters", [CONVERTER]);
    });

    expect(await screen.findByText("Fuel Cell")).toBeTruthy();
    expect(
      screen.getByText("Missing tech: Advanced Science Tech"),
    ).toBeTruthy();
  });

  it("keeps Resource Ops' drills where converters are not researched", async () => {
    const { fixture, lock } = renderLocked(
      "resource-ops",
      "isru.converters",
      "Electrics",
    );
    act(() => {
      lock();
      fixture.emit("isru.drills", [DRILL]);
    });

    expect(await screen.findByText("Drill-O-Matic")).toBeTruthy();
    expect(screen.getByText("Missing tech: Electrics")).toBeTruthy();
  });

  it("keeps Rendezvous' range to the target where docking is not researched", async () => {
    const { fixture, lock } = renderLocked(
      "rendezvous",
      "vessel.dock",
      "Miniaturization",
    );
    act(() => {
      lock();
      fixture.emit("vessel.target", {
        name: "Station",
        kind: 0,
        relativePosition: { x: 12_000, y: 0, z: 0 },
        relativeVelocity: { x: -10, y: 0, z: 0 },
      });
    });
    await act(async () => {});

    expect(screen.getAllByText(/Station/).length).toBeGreaterThan(0);
    expect(screen.queryByText("Missing tech: Miniaturization")).toBeNull();
  });

  it("says on Rendezvous' missing docking data that docking is not researched", async () => {
    const { fixture, lock } = renderLocked(
      "rendezvous",
      "vessel.dock",
      "Miniaturization",
    );
    act(() => {
      lock();
      fixture.emit("vessel.target", {
        name: "Station",
        kind: TargetKind.Part,
        relativePosition: { x: 0, y: 0, z: 60 },
        relativeVelocity: { x: 0, y: 0, z: -0.4 },
      });
    });

    expect(await screen.findByText("No docking data")).toBeTruthy();
    expect(
      await screen.findByText("Missing tech: Miniaturization"),
    ).toBeVisible();
  });
});
