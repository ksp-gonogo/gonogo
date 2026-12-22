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
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { beforeEach, describe, expect, it } from "vitest";
import { emitAt, KERBIN } from "../test/bodyEmits";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { FlightPlanComponent } from "./index";
import type { FlightPlan } from "./plan";
import {
  readFlightPlanSet,
  resetPlanStoreCache,
  savePlan,
  setRemoteFlightPlans,
  updatePlan,
} from "./planStore";
import { applyHere, EDITOR_CRAFT, loadSave, SAVE } from "./saveScene";
import { FlightPlanSection } from "./section";

const planNamed = (id: string, name: string, steps = 1): FlightPlan => ({
  id,
  name,
  reserve: 0.1,
  steps: Array.from({ length: steps }, (_, i) => ({
    id: `s${i + 1}`,
    kind: "launch",
    inputs: { heading: value("°", 90 + i) },
  })),
});

type Fixture = ReturnType<typeof setupStreamFixture>;
type View = "pane" | "widget";

function mount(fixture: Fixture, view: View) {
  return render(
    <fixture.Provider>
      <ModalProvider>
        {view === "pane" ? (
          <FlightPlanSection />
        ) : (
          <FlightPlanComponent config={{}} id="plan-tile" h={12} />
        )}
      </ModalProvider>
    </fixture.Provider>,
  );
}

function inEditor(view: View = "pane") {
  const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
  const rendered = mount(fixture, view);
  act(() => loadSave(fixture.emit));
  act(() => {
    fixture.emit("spaceCenter.scene", { scene: "Editor" });
    emitAt(fixture, KERBIN);
  });
  return { fixture, ...rendered };
}

function inFlight(view: View = "pane") {
  const fixture = setupStreamFixture({ pinnedUt: 600, suspendFrames: true });
  const rendered = mount(fixture, view);
  act(() => {
    loadSave(fixture.emit);
    fixture.emit("spaceCenter.scene", { scene: "Flight" });
    emitAt(fixture, KERBIN);
    fixture.emit("vessel.identity", {
      vesselId: "v1",
      name: "Kerbal X",
      vesselType: 0,
      situation: Situation.Orbiting,
      parentBodyIndex: KERBIN.index,
      launchUt: 0,
    });
    fixture.emit("dv.summary", {
      stageCount: 3,
      totalDvVac: 3_000,
      totalDvAsl: 3_000,
      totalDvActual: 3_000,
    });
  });
  return { fixture, ...rendered };
}

async function openPlans() {
  fireEvent.click(await screen.findByRole("button", { name: "Plans" }));
  return screen.findByRole("dialog", { name: "Plans" });
}

const stored = () => {
  resetPlanStoreCache();
  return readFlightPlanSet();
};

beforeEach(() => {
  localStorage.clear();
  resetPlanStoreCache();
  setRemoteFlightPlans(undefined);
});

describe.each(["pane"] as const)("the Plans dialog on the %s", (view) => {
  it("heads the plan with its name as a title and lists every plan with its step count, the craft's marked", async () => {
    savePlan(planNamed("orbit", "Orbit", 2));
    savePlan(planNamed("hop", "Hop", 1));
    applyHere(EDITOR_CRAFT, "orbit");
    inEditor(view);
    const dialog = await openPlans();
    const orbit = within(dialog).getByRole("group", { name: "Orbit" });
    const hop = within(dialog).getByRole("group", { name: "Hop" });
    expect(within(orbit).getByText("2 steps")).toBeVisible();
    expect(within(hop).getByText("1 step")).toBeVisible();
    expect(within(orbit).getByText("On craft")).toBeVisible();
    expect(within(hop).queryByText("On craft")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save plan" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Apply plan" })).toBeNull();
    await act(async () => {});
  });

  it("uses another plan on the craft", async () => {
    savePlan(planNamed("orbit", "Orbit"));
    savePlan(planNamed("hop", "Hop"));
    applyHere(EDITOR_CRAFT, "orbit");
    inEditor(view);
    const dialog = await openPlans();
    const hop = within(dialog).getByRole("group", { name: "Hop" });
    fireEvent.click(within(hop).getByRole("button", { name: "Use" }));
    const set = stored();
    expect(set.applied[`${SAVE}/${EDITOR_CRAFT}`]).toBe("hop");
    expect(set.sent?.[`${SAVE}/${EDITOR_CRAFT}`]?.id).toBe("hop");
    expect(
      within(within(dialog).getByRole("group", { name: "Orbit" })).getByRole(
        "button",
        { name: "Use" },
      ),
    ).toBeEnabled();
    await act(async () => {});
  });

  it("starts a new plan from New, opened on the craft and not sent", async () => {
    savePlan(planNamed("orbit", "Orbit"));
    applyHere(EDITOR_CRAFT, "orbit");
    inEditor(view);
    const dialog = await openPlans();
    fireEvent.click(within(dialog).getByRole("button", { name: "New" }));
    const set = stored();
    expect(set.plans).toHaveLength(2);
    const made = set.plans.find((p) => p.id !== "orbit");
    expect(set.applied[`${SAVE}/${EDITOR_CRAFT}`]).toBe(made?.id);
    expect(set.sent?.[`${SAVE}/${EDITOR_CRAFT}`]?.id).toBe("orbit");
    await act(async () => {});
  });

  it("duplicates a plan, opening the copy on the craft and leaving the original", async () => {
    savePlan(planNamed("orbit", "Orbit", 2));
    applyHere(EDITOR_CRAFT, "orbit");
    inEditor(view);
    const dialog = await openPlans();
    fireEvent.click(within(dialog).getByRole("button", { name: "Duplicate" }));
    const set = stored();
    const copy = set.plans.find((p) => p.id !== "orbit");
    expect(copy?.name).toBe("Orbit copy");
    expect(copy?.steps).toEqual(set.plans.find((p) => p.id === "orbit")?.steps);
    expect(set.applied[`${SAVE}/${EDITOR_CRAFT}`]).toBe(copy?.id);
    await act(async () => {});
  });

  it("edits the title in place: Enter keeps the name, Escape and an empty name do not", async () => {
    savePlan(planNamed("orbit", "Orbit"));
    applyHere(EDITOR_CRAFT, "orbit");
    inEditor(view);
    fireEvent.click(await screen.findByRole("button", { name: "Orbit" }));
    const field = screen.getByLabelText("Plan name");
    await waitFor(() => expect(field).toHaveFocus());
    fireEvent.change(field, { target: { value: "Low orbit" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.queryByLabelText("Plan name")).toBeNull();
    expect(stored().plans.map((p) => p.name)).toEqual(["Orbit"]);

    fireEvent.click(screen.getByRole("button", { name: "Orbit" }));
    fireEvent.change(screen.getByLabelText("Plan name"), {
      target: { value: "  " },
    });
    fireEvent.submit(screen.getByLabelText("Plan name"));
    expect(stored().plans.map((p) => p.name)).toEqual(["Orbit"]);

    fireEvent.click(screen.getByRole("button", { name: "Orbit" }));
    fireEvent.change(screen.getByLabelText("Plan name"), {
      target: { value: "Low orbit" },
    });
    fireEvent.submit(screen.getByLabelText("Plan name"));
    expect(stored().plans.map((p) => p.name)).toEqual(["Low orbit"]);
    expect(
      await screen.findByRole("button", { name: "Low orbit" }),
    ).toBeVisible();
    await act(async () => {});
  });

  it("starts, duplicates and deletes from the icons beside the title", async () => {
    savePlan(planNamed("orbit", "Orbit", 2));
    applyHere(EDITOR_CRAFT, "orbit");
    inEditor(view);
    fireEvent.click(await screen.findByRole("button", { name: "New plan" }));
    expect(stored().plans).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Duplicate plan" }));
    expect(stored().plans).toHaveLength(3);
    expect(stored().plans.map((p) => p.name)).toContain("New plan copy");
    fireEvent.click(screen.getByRole("button", { name: "Delete plan" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete plan" });
    expect(
      within(dialog).getByText(
        "New plan copy is the plan on this craft. Deleting it leaves the craft with no plan.",
      ),
    ).toBeVisible();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(stored().plans).toHaveLength(2);
    await act(async () => {});
  });

  it("says so before the icon deletes the plan the craft carries", async () => {
    savePlan(planNamed("orbit", "Orbit"));
    applyHere(EDITOR_CRAFT, "orbit");
    inEditor(view);
    fireEvent.click(await screen.findByRole("button", { name: "Delete plan" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete plan" });
    expect(
      within(dialog).getByText(
        "Orbit is the plan on this craft. Deleting it leaves the craft with no plan.",
      ),
    ).toBeVisible();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(stored().plans).toEqual([]);
    expect(stored().applied[`${SAVE}/${EDITOR_CRAFT}`]).toBeUndefined();
    await act(async () => {});
  });

  it("deletes a plan the craft does not carry without a warning", async () => {
    savePlan(planNamed("orbit", "Orbit"));
    savePlan(planNamed("hop", "Hop"));
    applyHere(EDITOR_CRAFT, "orbit");
    inEditor(view);
    const dialog = await openPlans();
    const hop = within(dialog).getByRole("group", { name: "Hop" });
    fireEvent.click(within(hop).getByRole("button", { name: "Delete" }));
    expect(within(dialog).getByText("Delete Hop?")).toBeVisible();
    fireEvent.click(
      within(dialog)
        .getAllByRole("button", { name: "Delete" })
        .at(-1) as HTMLElement,
    );
    const set = stored();
    expect(set.plans.map((p) => p.id)).toEqual(["orbit"]);
    expect(set.applied[`${SAVE}/${EDITOR_CRAFT}`]).toBe("orbit");
    await act(async () => {});
  });

  it("says so before deleting the plan the craft carries, and takes it off the craft", async () => {
    savePlan(planNamed("orbit", "Orbit"));
    applyHere(EDITOR_CRAFT, "orbit");
    inEditor(view);
    const dialog = await openPlans();
    const row = within(dialog).getByRole("group", { name: "Orbit" });
    fireEvent.click(within(row).getByRole("button", { name: "Delete" }));
    expect(
      within(dialog).getByText(
        "Orbit is the plan on this craft. Deleting it leaves the craft with no plan.",
      ),
    ).toBeVisible();
    expect(stored().plans).toHaveLength(1);
    fireEvent.click(
      within(dialog)
        .getAllByRole("button", { name: "Delete" })
        .at(-1) as HTMLElement,
    );
    const set = stored();
    expect(set.plans).toEqual([]);
    expect(set.applied[`${SAVE}/${EDITOR_CRAFT}`]).toBeUndefined();
    await act(async () => {});
  });

  it("keeps the plan when the delete is cancelled", async () => {
    savePlan(planNamed("orbit", "Orbit"));
    applyHere(EDITOR_CRAFT, "orbit");
    inEditor(view);
    const dialog = await openPlans();
    const row = within(dialog).getByRole("group", { name: "Orbit" });
    fireEvent.click(within(row).getByRole("button", { name: "Delete" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(stored().plans).toHaveLength(1);
    await act(async () => {});
  });

  it("offers the Plans and New plan icons and no Apply plan where none is applied", async () => {
    savePlan(planNamed("orbit", "Orbit"));
    inEditor(view);
    expect(await screen.findByText("No plan applied")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Apply plan" })).toBeNull();
    const dialog = await openPlans();
    const row = within(dialog).getByRole("group", { name: "Orbit" });
    fireEvent.click(within(row).getByRole("button", { name: "Use" }));
    expect(stored().applied[`${SAVE}/${EDITOR_CRAFT}`]).toBe("orbit");
    await act(async () => {});
  });

  it("has no accessibility violations", async () => {
    savePlan(planNamed("orbit", "Orbit"));
    applyHere(EDITOR_CRAFT, "orbit");
    const { container } = inEditor(view);
    const dialog = await openPlans();
    await expectNoA11yViolations(dialog);
    await expectNoA11yViolations(container);
    await act(async () => {});
  });
});

describe.each(["pane"] as const)("sending the plan on the %s", (view) => {
  it("shows On craft while the craft has the plan, and Send changes once it differs", async () => {
    savePlan(planNamed("orbit", "Orbit", 2));
    applyHere("v1", "orbit");
    inFlight(view);
    expect(await screen.findByText("On craft")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Send changes" }),
    ).toHaveAttribute("aria-disabled", "true");

    act(() => updatePlan("orbit", (p) => ({ ...p, steps: p.steps.slice(1) })));
    const send = await screen.findByRole("button", { name: "Send changes" });
    await waitFor(() => expect(send).not.toHaveAttribute("aria-disabled"));
    expect(screen.queryByText("On craft")).toBeNull();
    fireEvent.click(send);
    await waitFor(() => expect(screen.getByText("On craft")).toBeVisible());
    expect(
      screen.getByRole("button", { name: "Send changes" }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(stored().sent?.[`${SAVE}/v1`]?.steps).toHaveLength(1);
    await act(async () => {});
  });

  it("offers Send changes for a plan opened with New, which the craft has not been sent", async () => {
    savePlan(planNamed("orbit", "Orbit"));
    applyHere("v1", "orbit");
    inFlight(view);
    const dialog = await openPlans();
    fireEvent.click(within(dialog).getByRole("button", { name: "New" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    const send = await screen.findByRole("button", { name: "Send changes" });
    await waitFor(() => expect(send).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(send);
    const set = stored();
    expect(set.sent?.[`${SAVE}/v1`]?.name).toBe("New plan");
    await act(async () => {});
  });

  it("has no accessibility violations in flight", async () => {
    savePlan(planNamed("orbit", "Orbit", 2));
    applyHere("v1", "orbit");
    const { container } = inFlight(view);
    await screen.findByText("On craft");
    await expectNoA11yViolations(container);
    await act(async () => {});
  });
});

describe("the widget head", () => {
  const noEditing = () => {
    for (const name of [
      "New plan",
      "Duplicate plan",
      "Delete plan",
      "Send changes",
    ])
      expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.queryByLabelText("Plan name")).toBeNull();
    expect(screen.queryByText("On craft")).toBeNull();
    expect(screen.queryByText("Changes not sent")).toBeNull();
  };

  it("shows the plan name as plain text beside a Plans button in the editor", async () => {
    savePlan(planNamed("orbit", "Orbit", 2));
    applyHere(EDITOR_CRAFT, "orbit");
    inEditor("widget");
    expect(await screen.findByText("Orbit")).toBeVisible();
    expect(screen.getByRole("button", { name: "Plans" })).toBeVisible();
    noEditing();
    await act(async () => {});
  });

  it("offers no chooser in flight, and follows an edit made in Planning", async () => {
    savePlan(planNamed("orbit", "Orbit", 2));
    applyHere("v1", "orbit");
    inFlight("widget");
    expect(await screen.findByText("Orbit")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Plans" })).toBeNull();
    noEditing();
    act(() => updatePlan("orbit", (p) => ({ ...p, steps: p.steps.slice(1) })));
    await act(async () => {});
    noEditing();
    await act(async () => {});
  });

  it("offers no chooser in flight while the craft's situation has not been heard", async () => {
    savePlan(planNamed("orbit", "Orbit", 2));
    applyHere(EDITOR_CRAFT, "orbit");
    const fixture = setupStreamFixture({ pinnedUt: 600, suspendFrames: true });
    mount(fixture, "widget");
    act(() => {
      loadSave(fixture.emit);
      fixture.emit("spaceCenter.scene", { scene: "Flight" });
    });
    expect(await screen.findByText("No flight plan")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Plans" })).toBeNull();
    await act(async () => {});
  });

  it("closes the open pick list when the craft launches", async () => {
    savePlan(planNamed("orbit", "Orbit", 2));
    savePlan(planNamed("lander", "Lander", 3));
    applyHere("v1", "orbit");
    const fixture = setupStreamFixture({ pinnedUt: 600, suspendFrames: true });
    mount(fixture, "widget");
    const craft = (situation: Situation) =>
      act(() =>
        fixture.emit("vessel.identity", {
          vesselId: "v1",
          name: "Kerbal X",
          vesselType: 0,
          situation,
          parentBodyIndex: KERBIN.index,
        }),
      );
    act(() => {
      loadSave(fixture.emit);
      fixture.emit("spaceCenter.scene", { scene: "Flight" });
    });
    craft(Situation.PreLaunch);
    await openPlans();
    craft(Situation.Flying);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await act(async () => {});
  });

  it("chooses a saved plan for the craft in one action, with no unsent state", async () => {
    savePlan(planNamed("orbit", "Orbit", 2));
    savePlan(planNamed("lander", "Lander", 3));
    applyHere(EDITOR_CRAFT, "orbit");
    inEditor("widget");
    const dialog = await openPlans();
    expect(within(dialog).queryByText("New")).toBeNull();
    expect(within(dialog).queryByText("Delete")).toBeNull();
    expect(
      within(within(dialog).getByRole("group", { name: "Orbit" })).getByRole(
        "button",
        { name: "Use" },
      ),
    ).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(
      within(within(dialog).getByRole("group", { name: "Lander" })).getByRole(
        "button",
        { name: "Use" },
      ),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("Lander")).toBeVisible();
    noEditing();
    await act(async () => {});
  });

  it("filters the pick list by name as the operator types, with focus in the field", async () => {
    savePlan(planNamed("orbit", "Orbit", 2));
    savePlan(planNamed("lander", "Lander", 3));
    savePlan(planNamed("flyby", "Mun flyby", 4));
    applyHere(EDITOR_CRAFT, "orbit");
    inEditor("widget");
    const dialog = await openPlans();
    const field = within(dialog).getByRole("searchbox", {
      name: "Filter plans",
    });
    await waitFor(() => expect(field).toHaveFocus());
    fireEvent.change(field, { target: { value: "LAND" } });
    expect(within(dialog).getByRole("group", { name: "Lander" })).toBeVisible();
    expect(within(dialog).queryByRole("group", { name: "Orbit" })).toBeNull();
    expect(
      within(dialog).queryByRole("group", { name: "Mun flyby" }),
    ).toBeNull();
    fireEvent.change(field, { target: { value: "zzz" } });
    expect(within(dialog).getByText("No plans match")).toBeVisible();
    await act(async () => {});
  });

  it("is an empty state that offers the chooser where no plan is applied", async () => {
    savePlan(planNamed("orbit", "Orbit"));
    inEditor("widget");
    expect(await screen.findByText("No flight plan")).toBeVisible();
    expect(screen.getByRole("button", { name: "Plans" })).toBeVisible();
    noEditing();
    await act(async () => {});
  });

  it("has no accessibility violations", async () => {
    savePlan(planNamed("orbit", "Orbit", 2));
    applyHere(EDITOR_CRAFT, "orbit");
    const { container } = inEditor("widget");
    await screen.findByText("Orbit");
    await expectNoA11yViolations(container);
    await act(async () => {});
  });
});

describe("the editor", () => {
  it("has no send button", async () => {
    savePlan(planNamed("orbit", "Orbit", 2));
    applyHere(EDITOR_CRAFT, "orbit");
    inEditor("pane");
    expect(
      await screen.findByRole("button", { name: "Duplicate plan" }),
    ).toBeVisible();
    act(() => updatePlan("orbit", (p) => ({ ...p, steps: p.steps.slice(1) })));
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Send changes" })).toBeNull();
    expect(screen.queryByText("On craft")).toBeNull();
  });
});
