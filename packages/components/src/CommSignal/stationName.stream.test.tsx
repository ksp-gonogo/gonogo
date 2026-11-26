import { DashboardItemContext } from "@ksp-gonogo/core";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { CommSignalComponent } from "./index";

/** A hop names a ground station by its id, and the route shows the name the network gives that id. */

function renderRoute() {
  const fixture = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
  render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "comm-station" }}>
        <CommSignalComponent id="comm-station" w={8} h={8} />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  act(() => {
    fixture.emit("comms.link", { connected: true });
    fixture.emit("vessel.comms", { connected: true, signalStrength: 0.6 });
    fixture.emit("comms.signal", { strength: 0.6, modelled: false });
    fixture.emit("comms.path", {
      hops: [
        { from: "mk1", to: "Kourou#2", toIsHome: true, kind: 0 },
        { from: "Kourou#2", to: "DSS14", toIsHome: true, kind: 0 },
      ],
    });
    fixture.emit("comms.network", {
      nodes: [
        { id: "mk1", displayName: "Mk1", kind: 1 },
        { id: "Kourou#2", displayName: "Kourou South", kind: 0 },
        { id: "DSS14", displayName: "Goldstone", kind: 0 },
      ],
      edges: [],
    });
  });
}

describe("CommSignal route names its ground stations", () => {
  it("names a stop and the centre at the end by the network's names, not their ids", async () => {
    renderRoute();

    await waitFor(() => expect(screen.getByText("Kourou South")).toBeTruthy());
    expect(screen.getByText("Goldstone")).toBeTruthy();
    expect(screen.queryByText("Kourou#2")).toBeNull();
    expect(screen.queryByText("DSS14")).toBeNull();
  });
});
