import { DashboardItemContext } from "@ksp-gonogo/core";
import { CatalogContact } from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { formatMissionTime } from "./flightFigures";
import { LaunchDirectorComponent } from "./index";

const NOW_UT = 1000;
const LAUNCH_UT = 100;
const LAST_CONTACT_UT = 400;

async function flying(contact: CatalogContact, catalogVesselId = "probe") {
  const stream = setupStreamFixture({ pinnedUt: NOW_UT, suspendFrames: true });
  render(
    <stream.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "ld-lost" }}>
        <LaunchDirectorComponent id="ld-lost" w={7} h={10} />
      </DashboardItemContext.Provider>
    </stream.Provider>,
  );
  act(() => {
    stream.emit("spaceCenter.scene", {
      scene: "Flight",
      launchSite: "LaunchPad",
    });
    stream.emit("vessel.identity", {
      vesselId: "probe",
      name: "Relay One",
      vesselType: 0,
      situation: 0,
      parentBodyIndex: 1,
      launchUt: LAUNCH_UT,
    });
    stream.emit("trackingStation.catalog", {
      entries: [
        {
          vesselId: catalogVesselId,
          name: "Relay One",
          contact,
          lastContactUt: LAST_CONTACT_UT,
          expectedReturnUt: 500,
          overdueAfterUt: 600,
        },
      ],
    });
  });
  await waitFor(() => expect(screen.getByText("Mission time")).toBeVisible());
  await act(async () => {});
}

const counting = formatMissionTime(NOW_UT - LAUNCH_UT);
const atLastContact = formatMissionTime(LAST_CONTACT_UT - LAUNCH_UT);

describe("Launch & Recovery for a craft the centre has stopped hearing", () => {
  it("badges a craft declared lost and stops its mission time at the last contact", async () => {
    await flying(CatalogContact.Lost);

    expect(screen.getByText("lost")).toBeVisible();
    expect(screen.getByText(atLastContact)).toBeVisible();
    expect(screen.queryByText(counting)).toBeNull();
    expect(visibleText()).toContain("Relay One");
    expect(visibleText()).not.toContain("In flight");
  });

  it.each([
    ["in contact", CatalogContact.InContact],
    ["silent", CatalogContact.Silent],
    ["overdue", CatalogContact.Overdue],
  ])("is unchanged for a craft that is %s", async (_, contact) => {
    await flying(contact);

    expect(screen.queryByText("lost")).toBeNull();
    expect(screen.getByText(counting)).toBeVisible();
    expect(visibleText()).toContain("In flight: Relay One");
  });

  it("is unchanged when the craft declared lost is another one", async () => {
    await flying(CatalogContact.Lost, "other");

    expect(screen.queryByText("lost")).toBeNull();
    expect(screen.getByText(counting)).toBeVisible();
  });
});
