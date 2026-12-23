import { DashboardItemContext } from "@ksp-gonogo/core";
import {
  CatalogContact,
  RosterCommsControlSource,
} from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { describe, expect, it } from "vitest";
import { VesselInfoPanel } from "../TrackingStation/VesselInfoPanel";
import { setupStreamFixture } from "../test/setupStreamFixture";

/** The Link row says how the craft's link reaches the ground, which its control level does not. */

function craft(fields: Record<string, unknown>): Record<string, unknown> {
  return {
    vesselId: "v-probe",
    name: "Munar Relay Probe",
    vesselType: 3,
    situation: 3,
    bodyIndex: 0,
    commsConnected: true,
    contact: CatalogContact.InContact,
    ...fields,
  };
}

function mount(entry: Record<string, unknown>) {
  const fixture = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
  const view = render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "route-test" }}>
        <VesselInfoPanel meta={{ name: "Probe" }} vesselId="v-probe" />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  act(() => {
    fixture.emit("trackingStation.bodies", {
      bodies: [{ index: 0, name: "Mun" }],
    });
    fixture.emit("trackingStation.catalog", { entries: [entry] });
  });
  return view;
}

describe("the Link row's route", () => {
  it("reads a direct link with partial control as direct", async () => {
    const { container } = mount(
      craft({
        commsControlSource: RosterCommsControlSource.Partial,
        commsRouteHops: 1,
      }),
    );

    expect(await screen.findByText("DIRECT · 1 HOP")).toBeInTheDocument();
    expect(screen.queryByText(/RELAY/)).toBeNull();
    await expectNoA11yViolations(container);
  });

  it("reads a relayed link with full control as relayed, with its hops", async () => {
    mount(
      craft({
        commsControlSource: RosterCommsControlSource.Full,
        commsRouteHops: 2,
      }),
    );

    expect(await screen.findByText("RELAY · 2 HOPS")).toBeInTheDocument();
  });

  it("says only that a craft is linked where no route is reported, whatever its control", async () => {
    mount(craft({ commsControlSource: RosterCommsControlSource.Partial }));

    expect(await screen.findByText("LINKED")).toBeInTheDocument();
    expect(screen.queryByText(/DIRECT|RELAY/)).toBeNull();
  });

  it.each([
    ["no link home", { commsConnected: false }],
    ["out of contact", { contact: CatalogContact.Silent }],
  ])("reads no link for a craft with %s, whatever route it last reported", async (_, fields) => {
    mount(craft({ commsRouteHops: 2, ...fields }));

    expect(await screen.findByText("NONE")).toBeInTheDocument();
    expect(screen.queryByText(/HOP/)).toBeNull();
  });
});
