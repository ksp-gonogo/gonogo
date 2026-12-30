import { clearRegistry, DashboardItemContext } from "@ksp-gonogo/core";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { emitJetCraft, type JetCraft } from "../test/emitJetCraft";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { TransferWindowComponent } from "./index";

const SUN = {
  index: 0,
  name: "Sun",
  gravParameter: 1.32712440018e20,
  radius: 6.957e8,
};
const orbit = (sma: number) => ({
  sma,
  ecc: 0,
  inc: 0,
  lan: 0,
  argPe: 0,
  meanAnomalyAtEpoch: 0,
  epoch: 0,
});
const EARTH = {
  index: 1,
  name: "Earth",
  parentIndex: 0,
  gravParameter: 3.986004418e14,
  radius: 6.371e6,
  orbit: orbit(1.495978707e11),
};
const MARS = {
  index: 2,
  name: "Mars",
  parentIndex: 0,
  gravParameter: 4.282837e13,
  radius: 3.3895e6,
  orbit: orbit(2.279392e11),
};

// Unmounted before clearRegistry, whose notification on a mounted widget lands outside act().
let unmount: (() => void) | undefined;

afterEach(() => {
  unmount?.();
  unmount = undefined;
  clearRegistry();
});

/** The budget the widget draws for `craft` while the game states `gameDv` of vacuum Δv. */
async function budgetFor(
  craft: JetCraft,
  gameDv: number,
): Promise<HTMLElement> {
  const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
  unmount = render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "transfer-jet" }}>
        <TransferWindowComponent id="transfer-jet" config={{}} />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  ).unmount;
  act(() => {
    fixture.emit("trackingStation.bodies", { bodies: [SUN, EARTH, MARS] });
    fixture.emit("vessel.orbit", {
      ...orbit(7.071e6),
      referenceBodyIndex: 1,
      mu: EARTH.gravParameter,
    });
    fixture.emit("dv.summary", { stageCount: 2, totalDvVac: gameDv });
    emitJetCraft(fixture, craft);
  });
  await waitFor(() => expect(screen.getByText("Budget")).toBeInTheDocument());
  return screen.getByText("Budget").parentElement as HTMLElement;
}

const modelled = (el: HTMLElement) => el.textContent?.includes("predicted");

describe("the Δv budget of a craft whose engines breathe air", () => {
  it("counts a RAPIER on the runway on its rockets, marked as worked out", async () => {
    const budget = await budgetFor("rapier", 0);
    await waitFor(() => expect(modelled(budget)).toBe(true));
    expect(budget.textContent).not.toMatch(/Budget\s*0\s/);
  });

  it.each([
    ["rapier-closed", 3000, /3[, ]?000/],
    ["jet", 0, /Budget\s*0\s/],
    ["rocket", 3000, /3[, ]?000/],
  ] as const)("shows the game's figure for %s", async (craft, dv, shown) => {
    const budget = await budgetFor(craft, dv);
    expect(budget.textContent).toMatch(shown);
    expect(modelled(budget)).toBe(false);
  });
});
