import { DashboardItemContext } from "@ksp-gonogo/core";
import { act, render, waitFor } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { describe, expect, it } from "vitest";
import { emitJetCraft, type JetCraft } from "../test/emitJetCraft";
import { setupStreamFixture } from "../test/setupStreamFixture";
import type { DeltaVMode } from "./config";
import { FuelStatusComponent } from "./index";

const stage = (n: number, dvVac: number) => ({
  stage: n,
  dvVac,
  dvAsl: dvVac,
  dvActual: dvVac,
  burnTime: 0,
  twrVac: 0,
  twrAsl: 0,
  twrActual: 0,
});

/** The widget drawn for `craft` while the game states `gameDv` of Δv. */
async function drawn(craft: JetCraft, gameDv: number, mode: DeltaVMode) {
  const fixture = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
  const { container } = render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "fuel-jet" }}>
        <FuelStatusComponent
          id="fuel-jet"
          config={{ deltaVMode: mode }}
          w={8}
          h={14}
        />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  act(() => {
    emitJetCraft(fixture, craft);
    fixture.emit("dv.summary", {
      stageCount: 2,
      totalDvVac: gameDv,
      totalDvAsl: gameDv,
      totalDvActual: gameDv,
      totalBurnTime: 0,
    });
    fixture.emit("dv.stages", [stage(1, gameDv), stage(0, 0)]);
  });
  await waitFor(() => expect(visibleText()).toContain("Total ΔV"));
  return () => container.textContent ?? "";
}

/** How many figures are marked as worked out. */
const marks = (text: string) => text.split("predicted").length - 1;

describe("vacuum Δv on a craft whose engines breathe air", () => {
  it("counts a RAPIER on the runway on its rockets, total and stages, marked", async () => {
    const text = await drawn("rapier", 0, "vac");
    await waitFor(() => expect(marks(text())).toBeGreaterThanOrEqual(2));
    expect(text()).not.toMatch(/Total ΔV\s*0\s/);
  });

  it.each([
    ["rapier-closed", 3000],
    ["jet", 0],
    ["rocket", 3000],
  ] as const)("shows the game's figure for %s", async (craft, dv) => {
    const text = await drawn(craft, dv, "vac");
    expect(text()).toMatch(dv === 0 ? /Total ΔV\s*0\s/ : /3[, ]?000/);
    expect(marks(text())).toBe(0);
  });

  it("leaves the figure for where the craft is alone", async () => {
    const text = await drawn("rapier", 0, "actual");
    expect(text()).toMatch(/Total ΔV\s*0\s/);
    expect(marks(text())).toBe(0);
    await act(async () => {});
  });
});
