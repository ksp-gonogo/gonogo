import { useCommand } from "@ksp-gonogo/sitrep-client";
import {
  CatalogContact,
  RosterCommsControlSource,
} from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import type { FleetVessel } from "../VesselCatalog/fleet";
import { VesselInfoPanel } from "./VesselInfoPanel";

function Panel({ dismissable = true }: { dismissable?: boolean }) {
  const dismiss = useCommand("trackingStation.catalog.dismiss");
  return (
    <VesselInfoPanel
      meta={{ name: "Mun Probe", type: "Probe" }}
      vesselId="v-probe"
      onDismiss={(vessel: FleetVessel) =>
        dismissable
          ? dismiss.with({ vesselId: vessel.id }, { label: "Dismiss" })
          : null
      }
    />
  );
}

const LOST_PROBE = {
  vesselId: "v-probe",
  name: "Mun Probe",
  vesselType: 3,
  situation: 3,
  bodyIndex: 0,
  crewCount: 0,
  crewCapacity: 0,
  commsConnected: false,
  commsControlSource: RosterCommsControlSource.Full,
  commsRouteHops: 1,
  contact: CatalogContact.Lost,
  lastContactUt: 2,
  declaredLostUt: 8,
};

function mountLostProbe(dismissable: boolean) {
  const fixture = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
  render(
    <fixture.Provider>
      <Panel dismissable={dismissable} />
    </fixture.Provider>,
  );
  act(() => {
    fixture.emit("trackingStation.bodies", {
      bodies: [{ index: 0, name: "Kerbin" }],
    });
    fixture.emit("trackingStation.catalog", { entries: [LOST_PROBE] });
  });
}

describe("VesselInfoPanel for a craft declared lost", () => {
  it("puts its badge on the title line, once, with the dismissal after it", async () => {
    mountLostProbe(true);

    const badge = await screen.findByText("lost");
    expect(screen.getAllByText("lost")).toHaveLength(1);
    const dismissal = screen.getByRole("button", {
      name: "Dismiss Mun Probe from the catalog",
    });
    const titleLine = screen.getByText("Mun Probe").parentElement;
    expect(titleLine).toContainElement(badge);
    expect(titleLine).toContainElement(dismissal);
    expect(
      badge.compareDocumentPosition(dismissal) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await act(async () => {});
  });

  it("keeps the badge on the title line when there is nothing to dismiss", async () => {
    mountLostProbe(false);

    const badge = await screen.findByText("lost");
    expect(screen.getAllByText("lost")).toHaveLength(1);
    expect(screen.getByText("Mun Probe").parentElement).toContainElement(badge);
    expect(screen.queryByRole("button", { name: /^Dismiss/ })).toBeNull();
    await act(async () => {});
  });
});
