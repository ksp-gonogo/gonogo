import { Situation, value } from "@ksp-gonogo/sitrep-sdk";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { describe, expect, it } from "vitest";
import { emitAt, KERBIN } from "../test/bodyEmits";
import { ANALYTIC_UNBOUNDED_HORIZON } from "../test/orbitHorizon";
import { setupStreamFixture } from "../test/setupStreamFixture";
import type { FlightPlan } from "./plan";
import { savePlan } from "./planStore";
import { applyHere, EDITOR_CRAFT, loadSave } from "./saveScene";
import { FlightPlanSection } from "./section";

const planNamed = (id: string, name: string): FlightPlan => ({
  id,
  name,
  reserve: 0.1,
  steps: [{ id: "s1", kind: "launch", inputs: { heading: value("°", 90) } }],
});

const TO_THE_MUN: FlightPlan = {
  id: "mun",
  name: "To the Mun",
  reserve: 0.1,
  steps: [
    { id: "s1", kind: "launch", inputs: { heading: value("°", 90) } },
    {
      id: "s2",
      kind: "reach-orbit",
      inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
      needsDv: value("m/s", 3_400),
    },
    {
      id: "s3",
      kind: "transfer",
      inputs: { to: "Mun" },
      needsDv: value("m/s", 860),
    },
  ],
};

type Fixture = ReturnType<typeof setupStreamFixture>;

function emitVessel(
  fixture: Fixture,
  { situation, dv }: { situation: Situation; dv: number },
) {
  emitAt(fixture, KERBIN);
  fixture.emit("vessel.identity", {
    vesselId: "v1",
    name: "Kerbal X",
    vesselType: 0,
    situation,
    parentBodyIndex: KERBIN.index,
    launchUt: situation === Situation.PreLaunch ? null : 0,
  });
  fixture.emit("dv.summary", {
    stageCount: 3,
    totalDvVac: dv,
    totalDvAsl: dv,
    totalDvActual: dv,
  });
}

/** The craft in a 157 by 89 km orbit of Kerbin, with `dv` left. */
function emitInOrbit(fixture: Fixture, dv: number) {
  emitVessel(fixture, { situation: Situation.Orbiting, dv });
  fixture.emit("vessel.flight", { altitudeAsl: 120_000 });
  const apoapsis = 683_000;
  const periapsis = 679_000;
  fixture.emit("vessel.orbit", {
    referenceBodyIndex: KERBIN.index,
    sma: (apoapsis + periapsis) / 2,
    ecc: (apoapsis - periapsis) / (apoapsis + periapsis),
    inc: 0,
    lan: 0,
    argPe: 0,
    meanAnomalyAtEpoch: 0,
    epoch: 600,
    mu: 3.5316e12,
    patches: [],
    horizon: ANALYTIC_UNBOUNDED_HORIZON,
  });
}

function renderInFlight() {
  savePlan(TO_THE_MUN);
  applyHere("v1", TO_THE_MUN.id);
  const fixture = setupStreamFixture({ pinnedUt: 600, suspendFrames: true });
  render(
    <fixture.Provider>
      <ModalProvider>
        <FlightPlanSection />
      </ModalProvider>
    </fixture.Provider>,
  );
  act(() => {
    loadSave(fixture.emit);
    fixture.emit("spaceCenter.scene", { scene: "Flight" });
  });
  return fixture;
}

async function openSheet() {
  fireEvent.click(await screen.findByRole("button", { name: "Apply plan" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(
    within(dialog).getByRole("button", { name: TO_THE_MUN.name }),
  );
  return dialog;
}

describe("the Apply plan sheet", () => {
  it("lists the saved plans as buttons a keyboard reaches, the chosen one pressed", async () => {
    savePlan(planNamed("orbit", "Orbit"));
    savePlan(planNamed("hop", "Hop"));
    applyHere(EDITOR_CRAFT, "orbit");
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    render(
      <fixture.Provider>
        <ModalProvider>
          <FlightPlanSection />
        </ModalProvider>
      </fixture.Provider>,
    );
    act(() => loadSave(fixture.emit));
    act(() => {
      fixture.emit("spaceCenter.scene", { scene: "Editor" });
      emitAt(fixture, KERBIN);
    });

    fireEvent.click(await screen.findByRole("button", { name: "Apply plan" }));
    const dialog = await screen.findByRole("dialog");
    const orbit = within(dialog).getByRole("button", { name: "Orbit" });
    const hop = within(dialog).getByRole("button", { name: "Hop" });
    expect(orbit).toHaveAttribute("aria-pressed", "true");
    expect(hop).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(hop);
    expect(hop).toHaveAttribute("aria-pressed", "true");
    expect(orbit).toHaveAttribute("aria-pressed", "false");
    await act(async () => {});
  });

  it("opens on the plan the craft has, though another is listed first", async () => {
    savePlan(planNamed("orbit", "Orbit"));
    savePlan(planNamed("hop", "Hop"));
    applyHere(EDITOR_CRAFT, "hop");
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    render(
      <fixture.Provider>
        <ModalProvider>
          <FlightPlanSection />
        </ModalProvider>
      </fixture.Provider>,
    );
    act(() => loadSave(fixture.emit));
    act(() => {
      fixture.emit("spaceCenter.scene", { scene: "Editor" });
      emitAt(fixture, KERBIN);
    });

    fireEvent.click(await screen.findByRole("button", { name: "Apply plan" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "Hop" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await act(async () => {});
  });

  it("counts the steps the craft has flown as done and asks Δv only of the step ahead", async () => {
    const fixture = renderInFlight();
    act(() => emitInOrbit(fixture, 2_470));
    await waitFor(() => expect(visibleText()).toContain("Done"));

    const dialog = await openSheet();
    const text = () => visibleText(dialog);
    expect(within(dialog).getAllByText("Done")).toHaveLength(2);
    expect(within(dialog).queryByText("Short")).toBeNull();
    expect(within(dialog).getAllByText("Met")).toHaveLength(1);
    expect(text()).toMatch(/Needs\s*860 m\/s/);
    expect(text()).toMatch(/Has\s*2470 m\/s/);
    await act(async () => {});
  });

  it("asks of a step part flown only what the pane says it still needs", async () => {
    const fixture = renderInFlight();
    act(() =>
      emitVessel(fixture, { situation: Situation.PreLaunch, dv: 5_000 }),
    );
    act(() => emitInOrbit(fixture, 1_100));
    await waitFor(() => expect(visibleText()).toContain("Done"));

    const dialog = await openSheet();
    expect(visibleText(dialog)).toMatch(/Needs\s*360 m\/s/);
    expect(within(dialog).queryByText("Short")).toBeNull();
    await act(async () => {});
  });
});
