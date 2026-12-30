import { clearActionHandlers, DashboardItemContext } from "@ksp-gonogo/core";
import { ManeuverFrame } from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { renderWidget, visibleText } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, describe, expect, it } from "vitest";
import { emitJetCraft, type JetCraft } from "../test/emitJetCraft";
import { ANALYTIC_UNBOUNDED_HORIZON } from "../test/orbitHorizon";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { ManeuverPlannerComponent } from "./index";
import { wideTileForTests } from "./wideTile";

wideTileForTests();

afterEach(() => {
  clearActionHandlers();
});

type Fixture = ReturnType<typeof setupStreamFixture>;

/** A craft in orbit with a 30 m/s node ahead, while the game states `gameDv` of vacuum Δv. */
function emitCraft(fixture: Fixture, craft: JetCraft, gameDv: number) {
  fixture.emit("vessel.orbit", {
    referenceBodyIndex: 1,
    sma: 700000,
    ecc: 0.01,
    inc: 0,
    lan: 0,
    argPe: 0,
    meanAnomalyAtEpoch: 0,
    epoch: 1_000_000,
    mu: 3.5316e12,
    horizon: ANALYTIC_UNBOUNDED_HORIZON,
  });
  fixture.emit("trackingStation.bodies", {
    bodies: [{ index: 1, name: "Kerbin", radius: 600000 }],
  });
  fixture.emit("vessel.maneuver", {
    nodes: [
      {
        id: "node-1",
        ut: 1_000_120,
        dvRadial: 0,
        dvNormal: 0,
        dvPrograde: 30,
        dvTotal: 30,
        frame: ManeuverFrame.RadialNormalPrograde,
        patches: [],
      },
    ],
  });
  emitJetCraft(fixture, craft);
  fixture.emit("dv.summary", {
    stageCount: 2,
    totalDvVac: gameDv,
    totalDvAsl: gameDv,
    totalDvActual: gameDv,
  });
}

async function availableRow(craft: JetCraft, gameDv: number) {
  const fixture = setupStreamFixture({
    pinnedUt: 1_000_000,
    suspendFrames: true,
  });
  render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "mnv-jet" }}>
        <ManeuverPlannerComponent id="mnv-jet" config={{}} />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  act(() => emitCraft(fixture, craft, gameDv));
  const label = await screen.findByText("Available (VAC)");
  return () => label.nextElementSibling?.textContent ?? "";
}

describe("the Δv a burn is checked against on a craft whose engines breathe air", () => {
  it("counts a RAPIER on the runway on its rockets, marked as worked out", async () => {
    const row = await availableRow("rapier", 0);
    await waitFor(() => expect(row()).toContain("predicted"));
    expect(row()).toContain("OK");
    expect(screen.queryByText("SHORT")).toBeNull();
    await act(async () => {});
  });

  it.each([
    ["rapier-closed", 3000, /3[, ]?000.*OK/],
    ["jet", 0, /^0\s.*SHORT/],
    ["rocket", 3000, /3[, ]?000.*OK/],
  ] as const)("checks against the game's figure for %s", async (craft, dv, shown) => {
    const row = await availableRow(craft, dv);
    await waitFor(() => expect(row()).toMatch(shown));
    expect(row()).not.toContain("predicted");
    await act(async () => {});
  });

  it("gives the tiny tile the same figure, marked", async () => {
    const fixture = setupStreamFixture({
      pinnedUt: 1_000_000,
      suspendFrames: true,
    });
    renderWidget("maneuver-planner", { w: 3, h: 3, wrapper: fixture.Provider });
    act(() => emitCraft(fixture, "rapier", 0));
    await waitFor(() =>
      expect(document.body.textContent).toContain("predicted"),
    );
    expect(visibleText()).not.toMatch(/Avail \(VAC\)\s*0\s/);
    await act(async () => {});
  });
});
