import {
  applyPlanningInput,
  DashboardItemContext,
  hostPlanning,
  planningStepsNow,
  resetPlanningRun,
} from "@ksp-gonogo/core";
import { value } from "@ksp-gonogo/sitrep-sdk";
import {
  enterScreenMode,
  resetScreenModeForTests,
  TelemetryOverlayProvider,
} from "@ksp-gonogo/sitrep-sdk/spine";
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emitAt, KERBIN } from "../test/bodyEmits";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { FlightPlanComponent } from "./index";
import type { FlightPlan } from "./plan";
import {
  noteEditorCraft,
  readFlightPlanSet,
  resetPlanStoreCache,
  savePlan,
  setFlightPlanWriter,
  setRemoteFlightPlans,
  updatePlan,
} from "./planStore";
import { applyHere, EDITOR_CRAFT, loadSave, SAVE } from "./saveScene";
import { FlightPlanSection } from "./section";
import { FlightPlanUpkeep } from "./upkeep";

const plan: FlightPlan = {
  id: "mun-east",
  name: "Mun landing, east",
  reserve: 0.1,
  steps: [
    {
      id: "s1",
      kind: "launch",
      inputs: { heading: value("°", 90) },
    },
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
    {
      id: "s4",
      kind: "land",
      inputs: { on: "Mun" },
      needsDv: value("m/s", 890),
    },
  ],
};

function renderSection(fixture: ReturnType<typeof setupStreamFixture>) {
  const view = render(
    <fixture.Provider>
      <ModalProvider>
        <FlightPlanUpkeep />
        <FlightPlanSection />
      </ModalProvider>
    </fixture.Provider>,
  );
  act(() => loadSave(fixture.emit));
  return view;
}

function emitCraft(fixture: ReturnType<typeof setupStreamFixture>, dv: number) {
  emitAt(fixture, KERBIN);
  fixture.emit("dv.summary", {
    stageCount: 3,
    totalDvVac: dv,
    totalDvAsl: dv,
    totalDvActual: dv,
  });
}

/** The steps the store holds for the plan, by id. */
/** The ids of the steps stored for the plan with this id, read back from storage rather than the store's cache. */
function storedStepIds(id: string): string[] {
  resetPlanStoreCache();
  return (
    readFlightPlanSet()
      .plans.find((p) => p.id === id)
      ?.steps.map((x) => x.id) ?? []
  );
}

const extraStep = {
  id: "added-elsewhere",
  kind: "land",
  inputs: { on: "Kerbin" },
} as const;

describe("FlightPlanSection", () => {
  it("offers a new plan or a saved one when none is applied", async () => {
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    renderSection(fixture);
    act(() => emitCraft(fixture, 5_030));
    await waitFor(() => expect(visibleText()).toContain("No plan applied"));
    expect(
      screen.getByRole("button", { name: "New plan" }),
    ).toBeInTheDocument();
  });

  it("says a stored plan could not be read, by name, until it is discarded", async () => {
    localStorage.setItem(
      "gonogo.flightPlans",
      JSON.stringify([{ id: "old", name: "Old ascent" }]),
    );
    resetPlanStoreCache();
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    renderSection(fixture);
    act(() => emitCraft(fixture, 5_030));
    await waitFor(() =>
      expect(visibleText()).toContain(
        "Stored plan “Old ascent” could not be read",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(visibleText()).not.toContain("could not be read");
    expect(localStorage.getItem("gonogo.flightPlans")).toBe("[]");
  });

  it("starts a new plan from the pad with Launch alone", async () => {
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    renderSection(fixture);
    act(() => emitCraft(fixture, 5_030));
    fireEvent.click(await screen.findByRole("button", { name: "New plan" }));
    resetPlanStoreCache();
    const made = readFlightPlanSet().plans;
    expect(made.map((p) => p.steps.map((x) => x.kind))).toEqual([["launch"]]);
    /* The plan it made is stored, and the tests after this one start with none. */
    act(() => {
      localStorage.clear();
      resetPlanStoreCache();
    });
  });

  it.each([
    ["on the pad before launch", 2, ["launch"]],
    ["flying", 5, []],
    ["in orbit", 3, []],
    ["landed after a flight", 0, []],
  ] as const)("starts a new plan for a craft %s with the steps still ahead of it", async (_where, situation, kinds) => {
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    renderSection(fixture);
    act(() => {
      emitCraft(fixture, 5_030);
      fixture.emit("spaceCenter.scene", { scene: "Flight" });
      fixture.emit("vessel.identity", {
        vesselId: "v1",
        name: "Active Vessel",
        vesselType: 0,
        situation,
        parentBodyIndex: KERBIN.index,
        launchUt: 0,
      });
    });
    fireEvent.click(await screen.findByRole("button", { name: "New plan" }));
    resetPlanStoreCache();
    expect(
      readFlightPlanSet().plans.map((p) => p.steps.map((x) => x.kind)),
    ).toEqual([kinds]);
    act(() => {
      localStorage.clear();
      resetPlanStoreCache();
    });
  });

  it("opens the new plan on the craft without sending it, and offers no second New plan", async () => {
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    renderSection(fixture);
    act(() => {
      fixture.emit("spaceCenter.scene", { scene: "Editor" });
      emitCraft(fixture, 5_030);
    });
    fireEvent.click(await screen.findByRole("button", { name: "New plan" }));
    const send = await screen.findByRole("button", { name: "Send to craft" });
    expect(send).not.toHaveAttribute("aria-disabled", "true");
    expect(visibleText()).not.toContain("No plan applied");
    expect(screen.queryByRole("button", { name: "New plan" })).toBeNull();
    resetPlanStoreCache();
    const held = readFlightPlanSet();
    expect(held.plans.map((p) => p.name)).toEqual(["New plan"]);
    expect(Object.values(held.applied)).toEqual([held.plans[0].id]);
    expect(held.sent).toEqual({});
    act(() => {
      localStorage.clear();
      resetPlanStoreCache();
    });
  });

  describe("New plan on a screen joined to the main screen", () => {
    afterEach(() => {
      act(() => {
        setFlightPlanWriter(undefined);
        setRemoteFlightPlans(undefined);
      });
    });

    function joinedWith(blocked: () => string | undefined) {
      const sent: string[] = [];
      const listeners = new Set<() => void>();
      setRemoteFlightPlans({
        plans: [],
        applied: {},
        applies: {},
        fired: {},
      });
      setFlightPlanWriter({
        save: (p) => sent.push(`save ${p.id}`),
        remove: () => {},
        apply: (_craft, id, unsent) =>
          sent.push(`apply ${id}${unsent ? " unsent" : ""}`),
        send: () => {},
        carry: () => {},
        launch: () => {},
        blocked,
        onBlockedChange: (cb) => {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
      });
      return {
        sent,
        changed: () => {
          for (const cb of listeners) cb();
        },
      };
    }

    it("is disabled with the reason as its tooltip while the link is down, and sends nothing when pressed", async () => {
      const link = joinedWith(() => "Not connected to the host");
      const fixture = setupStreamFixture({
        pinnedUt: 112,
        suspendFrames: true,
      });
      renderSection(fixture);
      act(() => emitCraft(fixture, 5_030));
      const button = await screen.findByRole("button", { name: "New plan" });
      expect(button).toHaveAttribute("aria-disabled", "true");
      expect(button.getAttribute("data-tooltip")).toBe(
        "Not connected to the host",
      );
      fireEvent.click(button);
      expect(link.sent).toEqual([]);
    });

    it("sends the new plan to the main screen with an apply that leaves it unsent, once the link is up", async () => {
      let reason: string | undefined = "Not connected to the host";
      const link = joinedWith(() => reason);
      const fixture = setupStreamFixture({
        pinnedUt: 112,
        suspendFrames: true,
      });
      renderSection(fixture);
      act(() => emitCraft(fixture, 5_030));
      await screen.findByRole("button", { name: "New plan" });
      reason = undefined;
      act(() => link.changed());
      const button = screen.getByRole("button", { name: "New plan" });
      expect(button).not.toHaveAttribute("aria-disabled", "true");
      fireEvent.click(button);
      expect(link.sent).toEqual([
        expect.stringMatching(/^save plan-/),
        expect.stringMatching(/^apply plan-.* unsent$/),
      ]);
    });

    it("says it is waiting for the plans when the main screen has not yet told them", async () => {
      joinedWith(() => undefined);
      setRemoteFlightPlans(undefined);
      const fixture = setupStreamFixture({
        pinnedUt: 112,
        suspendFrames: true,
      });
      renderSection(fixture);
      act(() => emitCraft(fixture, 5_030));
      const button = await screen.findByRole("button", { name: "New plan" });
      expect(button.getAttribute("data-tooltip")).toBe(
        "Waiting for the host's plans",
      );
    });

    it("offers no step removal on a screen with no writer, and its plan controls say the screen only shows plans", async () => {
      setRemoteFlightPlans({
        plans: [{ ...plan, save: "Apollo" }],
        applied: { [`Apollo/${EDITOR_CRAFT}`]: plan.id },
        applies: {},
        fired: {},
      });
      const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
      renderSection(fixture);
      act(() => {
        fixture.emit("spaceCenter.scene", { scene: "Editor" });
        emitCraft(fixture, 5_030);
      });
      for (const name of ["Save plan", "Apply plan", "+ Maneuver"]) {
        const button = await screen.findByRole("button", { name });
        expect(button).toHaveAttribute("aria-disabled", "true");
        expect(button.getAttribute("data-tooltip")).toBe(
          "This screen only shows plans",
        );
      }
      expect(
        screen.queryAllByRole("button", { name: /^Remove step \d+$/ }),
      ).toEqual([]);
      expect(localStorage.getItem("gonogo.flightPlans")).toBeNull();
    });

    it("says the screen only shows plans when it has no writer", async () => {
      setRemoteFlightPlans({
        plans: [],
        applied: {},
        applies: {},
        fired: {},
      });
      const fixture = setupStreamFixture({
        pinnedUt: 112,
        suspendFrames: true,
      });
      renderSection(fixture);
      act(() => emitCraft(fixture, 5_030));
      const button = await screen.findByRole("button", { name: "New plan" });
      expect(button.getAttribute("data-tooltip")).toBe(
        "This screen only shows plans",
      );
    });
  });

  it("disables New plan with a reason while no craft is known to apply it to", async () => {
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    renderSection(fixture);
    const button = await screen.findByRole("button", { name: "New plan" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button.getAttribute("data-tooltip")).toBe(
      "No craft to apply a plan to",
    );
    fireEvent.click(button);
    expect(localStorage.getItem("gonogo.flightPlans")).toBeNull();
  });

  it.each([
    ["flying", 5, false],
    ["on the pad before launch", 2, true],
  ] as const)("offers a craft %s every step kind still ahead of it, adds one and opens it to be changed", async (_where, situation, startsOffered) => {
    savePlan({ ...plan, steps: [] });
    applyHere("v1", plan.id);
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    renderSection(fixture);
    act(() => {
      emitCraft(fixture, 5_030);
      fixture.emit("spaceCenter.scene", { scene: "Flight" });
      fixture.emit("vessel.identity", {
        vesselId: "v1",
        name: "Active Vessel",
        vesselType: 0,
        situation,
        parentBodyIndex: KERBIN.index,
        launchUt: 0,
      });
    });
    for (const name of [
      "+ Reach orbit",
      "+ Transfer",
      "+ Pick target",
      "+ Land",
      "+ Manual",
      "+ Action group",
      "+ Wait",
      "+ Stage",
      "+ Maneuver",
    ]) {
      expect(await screen.findByRole("button", { name })).toBeTruthy();
    }
    for (const name of ["+ Launch", "+ Take off"]) {
      expect(screen.queryAllByRole("button", { name }).length).toBe(
        startsOffered ? 1 : 0,
      );
    }

    fireEvent.click(screen.getByRole("button", { name: "+ Land" }));
    await waitFor(() => expect(storedStepIds(plan.id).length).toBe(1));
    fireEvent.click(await screen.findByRole("button", { name: "Land" }));
    expect(await screen.findByRole("dialog", { name: "Land" })).toBeTruthy();
    await act(async () => {});
  });

  it("lists every step with its state and names the m/s a step is short", async () => {
    savePlan(plan);
    applyHere("v1", plan.id);
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    renderSection(fixture);
    act(() => emitCraft(fixture, 2_000));
    await waitFor(() => expect(visibleText()).toContain("Reach orbit"));
    expect(visibleText()).toContain("Land");
    expect(visibleText()).toMatch(/-\d+ m\/s/);
  });

  it("opens the save sheet with the plan's steps and no choice of save", async () => {
    savePlan(plan);
    applyHere("v1", plan.id);
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    renderSection(fixture);
    act(() => emitCraft(fixture, 5_620));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Save plan" }),
      ).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save plan" }));
    expect(
      await screen.findByRole("dialog", { name: "Save plan" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Every save" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "This save" }),
    ).not.toBeInTheDocument();
    await act(async () => {});
  });
  it("keeps a step added elsewhere while the save sheet was open", async () => {
    savePlan(plan);
    applyHere("v1", plan.id);
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    renderSection(fixture);
    act(() => emitCraft(fixture, 5_620));
    fireEvent.click(await screen.findByRole("button", { name: "Save plan" }));
    const dialog = await screen.findByRole("dialog", { name: "Save plan" });
    act(() => savePlan({ ...plan, steps: [...plan.steps, extraStep] }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(storedStepIds(plan.id)).toContain(extraStep.id);
    await act(async () => {});
  });
});

describe("FlightPlanSection in the editor", () => {
  it("edits the plan as step cards and adds a step from Add step", async () => {
    savePlan(plan);
    applyHere(EDITOR_CRAFT, plan.id);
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
      emitCraft(fixture, 5_030);
    });
    fireEvent.click(await screen.findByRole("button", { name: "+ Land" }));
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "Land" }).length).toBe(2),
    );
    await act(async () => {});
  });

  it("adds a manual step with no time set, and keeps a time only when one is typed", async () => {
    savePlan(plan);
    applyHere(EDITOR_CRAFT, plan.id);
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
      emitCraft(fixture, 5_030);
    });
    fireEvent.click(await screen.findByRole("button", { name: "+ Manual" }));
    const saved = () => {
      const plans: {
        id: string;
        steps: { kind: string; inputs: Record<string, unknown> }[];
      }[] = JSON.parse(localStorage.getItem("gonogo.flightPlans") ?? "[]");
      return plans
        .find((p) => p.id === plan.id)
        ?.steps.find((x) => x.kind === "manual");
    };
    expect(saved()?.inputs).toEqual({ label: "Manual step" });
    fireEvent.click(await screen.findByRole("button", { name: "Manual" }));
    const time = await screen.findByLabelText("Time s");
    /* The game time is typed as a game date, not as a number of seconds. */
    expect((await screen.findAllByLabelText(/year/i)).length).toBeGreaterThan(
      0,
    );
    expect((time as HTMLInputElement).value).toBe("");
    fireEvent.change(time, { target: { value: "90" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(saved()?.inputs).toEqual({
        label: "Manual step",
        duration: expect.objectContaining({ magnitude: 90, unit: "s" }),
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Manual" }));
    fireEvent.click(await screen.findByRole("button", { name: "Clear Time" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(saved()?.inputs).toEqual({ label: "Manual step" }),
    );
    await act(async () => {});
  });

  it("removes a step from the control at the left of its card, and a manual step has no intents", async () => {
    savePlan(plan);
    applyHere(EDITOR_CRAFT, plan.id);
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
      emitCraft(fixture, 5_030);
    });
    fireEvent.click(await screen.findByRole("button", { name: "+ Manual" }));
    fireEvent.click(await screen.findByRole("button", { name: "Manual" }));
    await screen.findByLabelText("Label");
    expect(screen.queryByRole("button", { name: "+ Intent" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    const count = () => {
      const plans: { id: string; steps: unknown[] }[] = JSON.parse(
        localStorage.getItem("gonogo.flightPlans") ?? "[]",
      );
      return plans.find((p) => p.id === plan.id)?.steps.length;
    };
    const before = count();
    const remove = screen.getAllByRole("button", { name: /^Remove step \d+$/ });
    /* A step's number stands where its remove control is drawn, and nowhere else in its row. */
    for (const [i, button] of remove.entries()) {
      const gutter = button.parentElement?.parentElement as HTMLElement;
      const number = String(i + 1);
      expect(gutter.textContent).toBe(number);
      const shown = within(gutter.parentElement as HTMLElement).getAllByText(
        number,
      );
      /* The gutter's, and the card's own for a screen with no pointer, where the gutter holds the control alone. */
      expect(shown).toHaveLength(2);
      expect(getComputedStyle(shown[1] as HTMLElement).display).toBe("none");
      /* A row that is already called "Step N" does not have its number read again. */
      for (const copy of shown)
        expect(copy.getAttribute("aria-hidden") === "true").toBe(
          gutter.closest('[aria-label^="Step "]') !== null,
        );
    }
    for (const row of screen.getAllByRole("group", { name: /^Step \d+: / })) {
      const number = String(row.getAttribute("aria-label")?.match(/\d+/)?.[0]);
      for (const copy of within(row).getAllByText(number))
        expect(copy).toHaveAttribute("aria-hidden", "true");
    }
    fireEvent.click(remove[remove.length - 1]);
    await waitFor(() => expect(count()).toBe((before ?? 0) - 1));
    await act(async () => {});
  });

  it("keeps a step added elsewhere while a step's dialog was open", async () => {
    savePlan(plan);
    applyHere(EDITOR_CRAFT, plan.id);
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    renderSection(fixture);
    act(() => {
      fixture.emit("spaceCenter.scene", { scene: "Editor" });
      emitCraft(fixture, 5_030);
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "+ Action group" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Action group" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Action group" });
    act(() =>
      updatePlan(plan.id, (p) => ({ ...p, steps: [...p.steps, extraStep] })),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(storedStepIds(plan.id)).toContain(extraStep.id);
    await act(async () => {});
  });

  it("adds an Advisory Action group step whose dialog offers a threshold with the alarms editor's controls, and keeps what it was given", async () => {
    savePlan(plan);
    applyHere(EDITOR_CRAFT, plan.id);
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    renderSection(fixture);
    act(() => {
      fixture.emit("spaceCenter.scene", { scene: "Editor" });
      emitCraft(fixture, 5_030);
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "+ Action group" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Action group" }),
    );
    expect(
      screen
        .getByRole("radio", { name: "Advisory" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(screen.queryByLabelText("Operator")).toBeNull();
    fireEvent.change(await screen.findByLabelText("Also wait for"), {
      target: { value: "threshold" },
    });
    expect(screen.queryByText("Fires on")).toBeNull();
    expect(screen.getByLabelText("Operator")).toBeTruthy();
    expect(screen.getByLabelText("Sustain")).toBeTruthy();
    expect(screen.getByText("0 = fire on first match.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      const plans: {
        id: string;
        steps: { kind: string; inputs: Record<string, unknown> }[];
      }[] = JSON.parse(localStorage.getItem("gonogo.flightPlans") ?? "[]");
      const saved = plans
        .find((p) => p.id === plan.id)
        ?.steps.find((x) => x.kind === "action-group");
      expect(saved?.inputs).toMatchObject({
        armed: "no",
        when: "threshold",
        op: ">=",
      });
      expect(saved?.inputs).not.toHaveProperty("vantage");
    });
    await act(async () => {});
  });

  it("sends the craft its plan only when an edit has left the craft with an older one", async () => {
    savePlan(plan);
    applyHere(EDITOR_CRAFT, plan.id);
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    renderSection(fixture);
    act(() => {
      fixture.emit("spaceCenter.scene", { scene: "Editor" });
      emitCraft(fixture, 5_030);
    });
    const send = await screen.findByRole("button", { name: "Send to craft" });
    expect(send).toHaveAttribute("aria-disabled", "true");
    expect(send).toHaveAccessibleDescription("The craft has this plan");

    act(() => savePlan({ ...plan, steps: plan.steps.slice(1) }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Send to craft" }),
      ).not.toHaveAttribute("aria-disabled", "true"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Send to craft" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Send to craft" }),
      ).toHaveAttribute("aria-disabled", "true"),
    );
    await act(async () => {});
  });

  it("narrows Add step's open list to the kinds the filter names", async () => {
    savePlan(plan);
    applyHere(EDITOR_CRAFT, plan.id);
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
      emitCraft(fixture, 5_030);
    });
    expect(await screen.findByRole("button", { name: "+ Wait" })).toBeTruthy();
    fireEvent.change(screen.getByRole("searchbox", { name: "Add step" }), {
      target: { value: "wait" },
    });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "+ Launch" })).toBeNull(),
    );
    expect(screen.getByRole("button", { name: "+ Wait" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "+ Land" })).toBeNull();
    await act(async () => {});
  });

  it("lists every group the craft's backend lists in an Action group step's group picker, in a dialog drawn outside the telemetry provider, and saves one above ten", async () => {
    savePlan(plan);
    applyHere(EDITOR_CRAFT, plan.id);
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    render(
      <ModalProvider>
        <fixture.Provider>
          <FlightPlanSection />
        </fixture.Provider>
      </ModalProvider>,
    );
    act(() => loadSave(fixture.emit));
    act(() => {
      fixture.emit("spaceCenter.scene", { scene: "Editor" });
      emitCraft(fixture, 5_030);
      fixture.emit("editor.craft", {
        revision: 1,
        facility: 1,
        name: "Test craft",
        mass: 10,
        dryMass: 8,
        centreOfMass: null,
        dvReady: true,
        dvBody: "Kerbin",
        dvAltitude: 0,
        stages: [],
        deltaV: null,
        actionGroups: [],
        customGroups: [
          { index: 1, name: "Landing", state: null },
          { index: 37, name: "Solar", state: null },
        ],
      });
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "+ Action group" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Action group" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Action group" });
    const picker = within(dialog).getByLabelText("Group");
    const options = within(picker as HTMLElement)
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(options).toContain("37: Solar");
    expect(options).toContain("1: Landing");
    expect(options).toContain("AG10");
    fireEvent.change(picker, { target: { value: "37" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => {
      const plans: {
        id: string;
        steps: { kind: string; inputs: Record<string, unknown> }[];
      }[] = JSON.parse(localStorage.getItem("gonogo.flightPlans") ?? "[]");
      const saved = plans
        .find((p) => p.id === plan.id)
        ?.steps.find((x) => x.kind === "action-group");
      expect(saved?.inputs.group).toBe(37);
    });
    await act(async () => {});
  });

  it("edits a quantity input in the unit its kind declares and saves it with that unit", async () => {
    savePlan(plan);
    applyHere(EDITOR_CRAFT, plan.id);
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
      emitCraft(fixture, 5_030);
    });
    fireEvent.click(await screen.findByRole("button", { name: "Reach orbit" }));
    const step = await screen.findByRole("dialog", { name: "Reach orbit" });
    const periapsis = within(step).getByLabelText("Periapsis");
    expect(periapsis).toHaveValue(80);
    fireEvent.change(periapsis, { target: { value: "90" } });
    fireEvent.click(within(step).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(
        JSON.parse(localStorage.getItem("gonogo.flightPlans") ?? "[]")[0]
          .steps[1].inputs.periapsis,
      ).toEqual({ magnitude: 90, unit: "km" }),
    );
    await act(async () => {});
  });

  it("shows no Δv figure for a step no predicted run has reached, whatever the craft holds on the pad", async () => {
    savePlan(plan);
    applyHere(EDITOR_CRAFT, plan.id);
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
      emitCraft(fixture, 5_030);
    });
    await waitFor(() => expect(visibleText()).toContain("Reach orbit"));
    expect(screen.queryAllByRole("meter")).toHaveLength(0);
    expect(visibleText()).not.toContain("Δv left at end");
    expect(visibleText()).not.toMatch(/\d m\/s of \d+\s*m\/s/);
    await act(async () => {});
  });
});

describe("FlightPlanSection after a launch from the editor", () => {
  beforeEach(() => {
    localStorage.clear();
    resetPlanStoreCache();
  });

  function emitVessel(
    fixture: ReturnType<typeof setupStreamFixture>,
    vesselId: string,
    situation: number,
  ) {
    emitCraft(fixture, 5_620);
    fixture.emit("spaceCenter.scene", { scene: "Flight" });
    fixture.emit("vessel.identity", {
      vesselId,
      name: "Test craft",
      vesselType: 0,
      situation,
      parentBodyIndex: KERBIN.index,
      launchUt: 0,
    });
  }
  const applied = () =>
    JSON.parse(localStorage.getItem("gonogo.flightPlans.applied") ?? "{}");

  it("gives the vessel on the pad the plan applied in the editor, which the editor keeps", async () => {
    savePlan(plan);
    applyHere(EDITOR_CRAFT, plan.id);
    noteEditorCraft(SAVE, EDITOR_CRAFT);
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    renderSection(fixture);
    act(() => emitVessel(fixture, "pad-1", 2));
    await waitFor(() => expect(visibleText()).toContain("Reach orbit"));
    expect(applied()["Apollo/pad-1"]).toBe(plan.id);
    expect(applied()[`Apollo/${EDITOR_CRAFT}`]).toBe(plan.id);
  });

  it("leaves the editor's plan alone for a vessel already flying", async () => {
    savePlan(plan);
    applyHere(EDITOR_CRAFT, plan.id);
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    renderSection(fixture);
    act(() => emitVessel(fixture, "flying-1", 1));
    await waitFor(() => expect(visibleText()).toContain("No plan applied"));
    expect(applied()["Apollo/flying-1"]).toBeUndefined();
    expect(applied()[`Apollo/${EDITOR_CRAFT}`]).toBe(plan.id);
  });
});

describe("a new plan in a second game save", () => {
  it("takes an id no save's plan has, so the first save keeps its plan", async () => {
    localStorage.clear();
    resetPlanStoreCache();
    savePlan({ ...plan, id: "plan-1", name: "Apollo ascent", save: "Apollo" });
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    renderSection(fixture);
    act(() => {
      fixture.emit("spaceCenter.scene", { scene: "Editor" });
      fixture.emit("ksp.saves", {
        save: "Gemini",
        quicksave: null,
        previousQuicksave: null,
      });
      emitCraft(fixture, 5_030);
    });
    fireEvent.click(await screen.findByRole("button", { name: "New plan" }));
    resetPlanStoreCache();
    const stored = readFlightPlanSet().plans;
    expect(stored.map((p) => [p.save, p.name])).toEqual([
      ["Apollo", "Apollo ascent"],
      ["Gemini", "New plan"],
    ]);
    expect(new Set(stored.map((p) => p.id)).size).toBe(2);
    await act(async () => {});
  });
});

describe("the applied plan of each game save", () => {
  const switchTo = (
    fixture: ReturnType<typeof setupStreamFixture>,
    save: string | null,
  ) =>
    act(() =>
      fixture.emit(
        "ksp.saves",
        save === null
          ? null
          : { save, quicksave: null, previousQuicksave: null },
      ),
    );

  const inScene = (scene: "Editor" | "Flight") => {
    localStorage.clear();
    resetPlanStoreCache();
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    renderSection(fixture);
    act(() => {
      fixture.emit("spaceCenter.scene", { scene });
      emitCraft(fixture, 5_030);
      if (scene === "Flight") {
        fixture.emit("vessel.identity", {
          vesselId: "copied-vessel",
          name: "Mun Hopper",
          vesselType: 0,
          situation: 2,
          parentBodyIndex: KERBIN.index,
          launchUt: 0,
        });
      }
    });
    return fixture;
  };

  it.each([
    ["the editor's craft", "Editor"],
    ["a vessel a copied save shares", "Flight"],
  ] as const)("keeps a plan applied to %s in the save it was applied in", async (_craft, scene) => {
    const fixture = inScene(scene);
    switchTo(fixture, "Apollo");
    act(() => {
      savePlan(plan);
      applyHere(scene === "Editor" ? EDITOR_CRAFT : "copied-vessel", plan.id);
    });
    await waitFor(() => expect(visibleText()).not.toContain("No plan applied"));

    switchTo(fixture, "Gemini");
    await waitFor(() => expect(visibleText()).toContain("No plan applied"));

    switchTo(fixture, "Apollo");
    await waitFor(() => expect(visibleText()).not.toContain("No plan applied"));
    await act(async () => {});
  });

  it("shows no applied plan while the loaded save is not known", async () => {
    const fixture = inScene("Editor");
    switchTo(fixture, "Apollo");
    act(() => {
      savePlan(plan);
      applyHere(EDITOR_CRAFT, plan.id);
    });
    await waitFor(() => expect(visibleText()).not.toContain("No plan applied"));

    switchTo(fixture, null);
    await waitFor(() => expect(visibleText()).toContain("No plan applied"));
    await act(async () => {});
  });
});

describe("the steps Planning flies while the craft is in flight", () => {
  const identify = (
    fixture: ReturnType<typeof setupStreamFixture>,
    vesselId: string | null,
  ) =>
    fixture.emit(
      "vessel.identity",
      vesselId === null
        ? null
        : {
            vesselId,
            name: "Mun Hopper",
            vesselType: 0,
            situation: 32,
            parentBodyIndex: KERBIN.index,
            launchUt: 0,
          },
    );

  async function planningOn(craft: string) {
    resetPlanStoreCache();
    localStorage.clear();
    resetPlanningRun();
    resetScreenModeForTests();
    savePlan(plan);
    applyHere(craft, plan.id);
    enterScreenMode({
      mode: "planning",
      name: "Planning",
      answers: "craft",
      modelled: true,
    });
    const fixture = setupStreamFixture({ pinnedUt: 100, suspendFrames: true });
    renderSection(fixture);
    act(() => {
      emitCraft(fixture, 5_620);
      fixture.emit("spaceCenter.scene", { scene: "Flight" });
      identify(fixture, craft);
    });
    await waitFor(() => expect(planningStepsNow()).toHaveLength(4));
    return fixture;
  }

  it("keeps the steps, the same list, while the craft is not known, so no prediction restarts", async () => {
    const fixture = await planningOn("craft-a");
    const flying = planningStepsNow();
    await act(async () => identify(fixture, null));
    await act(async () => {});
    expect(planningStepsNow()).toBe(flying);
    await act(async () => identify(fixture, "craft-a"));
    await act(async () => {});
    expect(planningStepsNow()).toBe(flying);
    act(() => {
      resetScreenModeForTests();
      resetPlanningRun();
    });
  });

  it("keeps this screen's steps over another screen's, on the screen that flies the prediction", async () => {
    await planningOn("craft-a");
    const unhost = hostPlanning();
    const flying = planningStepsNow();
    act(() =>
      applyPlanningInput({ kind: "steps", steps: [extraStep], firstStep: 1 }),
    );
    expect(planningStepsNow()).toBe(flying);
    act(() => {
      unhost();
      resetScreenModeForTests();
      resetPlanningRun();
    });
  });

  it("does not carry one craft's plan onto another that has none", async () => {
    const fixture = await planningOn("craft-a");
    await act(async () => identify(fixture, null));
    await act(async () => identify(fixture, "craft-b"));
    await waitFor(() => expect(planningStepsNow()).toBeUndefined());
    act(() => {
      resetScreenModeForTests();
      resetPlanningRun();
    });
  });
});

/*
 * The whole path an operator takes: apply a plan in the VAB's planning pane, launch,
 * and find it on the Flight Plan tile in flight, where the pane is gone.
 */
describe("a plan applied in the VAB, after launch", () => {
  const LAUNCH_UT = 77_563;

  function inTheVab(fixture: ReturnType<typeof setupStreamFixture>) {
    emitCraft(fixture, 5_620);
    fixture.emit(
      "spaceCenter.scene",
      { scene: "Editor" },
      { validAt: LAUNCH_UT - 60, deliveredAt: LAUNCH_UT - 60 },
    );
  }

  function launched(
    fixture: ReturnType<typeof setupStreamFixture>,
    vesselId: string,
    situation: number,
    launchUt: number | null,
  ) {
    fixture.emit(
      "spaceCenter.scene",
      { scene: "Flight" },
      { validAt: LAUNCH_UT, deliveredAt: LAUNCH_UT },
    );
    fixture.emit(
      "vessel.identity",
      {
        vesselId,
        name: "Test craft",
        vesselType: 0,
        situation,
        parentBodyIndex: KERBIN.index,
        launchUt,
      },
      { validAt: LAUNCH_UT, deliveredAt: LAUNCH_UT },
    );
  }

  async function applyInTheVab() {
    resetPlanStoreCache();
    localStorage.clear();
    const vab = setupStreamFixture({ suspendFrames: true });
    const pane = renderSection(vab);
    act(() => inTheVab(vab));
    await screen.findByRole("button", { name: "New plan" });
    act(() => {
      savePlan(plan);
      applyHere(EDITOR_CRAFT, plan.id);
    });
    await waitFor(() => expect(visibleText()).toContain("Launch"));
    expect(localStorage.getItem("gonogo.flightPlans.editorOpenAt/Apollo")).toBe(
      String(LAUNCH_UT - 60),
    );
    pane.unmount();
  }

  function renderTile(fixture: ReturnType<typeof setupStreamFixture>) {
    const view = render(
      <fixture.Provider>
        <FlightPlanUpkeep />
        <DashboardItemContext.Provider value={{ instanceId: "plan-tile" }}>
          <FlightPlanComponent id="plan-tile" h={12} />
        </DashboardItemContext.Provider>
      </fixture.Provider>,
    );
    act(() => loadSave(fixture.emit));
    return view;
  }

  it("is on the Flight Plan tile once the craft is on the pad", async () => {
    await applyInTheVab();
    const flight = setupStreamFixture({ suspendFrames: true });
    renderTile(flight);
    act(() => launched(flight, "pad-1", 2, null));
    await waitFor(() => expect(visibleText()).not.toContain("No plan applied"));
    expect(visibleText()).toContain("Launch");
  });

  it("is on the tile when the pad frame never arrives and the craft left the pad after the plan was applied", async () => {
    await applyInTheVab();
    const flight = setupStreamFixture({ suspendFrames: true });
    renderTile(flight);
    act(() => launched(flight, "boosted-1", 5, LAUNCH_UT));
    await waitFor(() => expect(visibleText()).not.toContain("No plan applied"));
  });

  it("stays on the editor's craft after it has flown and been reverted, across a reload, and is given to no later craft", async () => {
    await applyInTheVab();
    const flight = setupStreamFixture({ suspendFrames: true });
    const tile = renderTile(flight);
    act(() => launched(flight, "pad-1", 2, null));
    await waitFor(() => expect(visibleText()).not.toContain("No plan applied"));
    tile.unmount();

    /* The page is loaded again in the editor with the craft reverted to it. */
    resetPlanStoreCache();
    const vab = setupStreamFixture({ suspendFrames: true });
    renderTile(vab);
    act(() => inTheVab(vab));
    await waitFor(() => expect(visibleText()).not.toContain("No plan applied"));
    expect(visibleText()).toContain("Launch");
  });

  it("is given again to the craft launched a second time after a revert to the editor", async () => {
    await applyInTheVab();
    const first = setupStreamFixture({ suspendFrames: true });
    const one = renderTile(first);
    act(() => launched(first, "pad-1", 2, null));
    await waitFor(() => expect(visibleText()).not.toContain("No plan applied"));
    one.unmount();

    const vab = setupStreamFixture({ suspendFrames: true });
    const reverted = renderTile(vab);
    act(() => inTheVab(vab));
    await waitFor(() => expect(visibleText()).not.toContain("No plan applied"));
    reverted.unmount();

    const second = setupStreamFixture({ suspendFrames: true });
    renderTile(second);
    act(() => launched(second, "pad-2", 2, null));
    await waitFor(() => expect(visibleText()).not.toContain("No plan applied"));
    expect(visibleText()).toContain("Launch");
  });

  it("is not given to a craft that left the pad before the plan was applied", async () => {
    await applyInTheVab();
    const flight = setupStreamFixture({ suspendFrames: true });
    renderTile(flight);
    act(() => launched(flight, "old-1", 5, LAUNCH_UT - 3_600));
    await waitFor(() => expect(visibleText()).toContain("No plan applied"));
    await act(async () => {});
  });
});

describe("the plan's verdict in the vehicle editor, part-way through a predicted flight", () => {
  it("is one verdict in the pane and on the tile, from the craft's Δv on the pad", async () => {
    savePlan(plan);
    applyHere(EDITOR_CRAFT, plan.id);
    const game = setupStreamFixture({ pinnedUt: 300, suspendFrames: true });
    const predicted = setupStreamFixture({
      pinnedUt: 300,
      suspendFrames: true,
    });
    const reported = vi.fn();
    render(
      <game.Provider>
        <predicted.Provider>
          <span />
        </predicted.Provider>
        <TelemetryOverlayProvider
          overlay={{
            mode: "planning",
            topics: ["vessel", "dv"],
            client: predicted.client,
            store: predicted.store,
          }}
        >
          <ModalProvider>
            <FlightPlanSection reportStatus={reported} />
          </ModalProvider>
          <DashboardItemContext.Provider value={{ instanceId: "plan-tile" }}>
            <FlightPlanComponent config={{}} id="plan-tile" h={12} />
          </DashboardItemContext.Provider>
        </TelemetryOverlayProvider>
      </game.Provider>,
    );
    act(() => loadSave(game.emit));
    const dv = (total: number, validAt: number) =>
      predicted.emit(
        "dv.summary",
        {
          stageCount: 3,
          totalDvVac: total,
          totalDvAsl: total,
          totalDvActual: total,
        },
        { validAt, deliveredAt: validAt * 1000 },
      );
    act(() => {
      game.emit("spaceCenter.scene", { scene: "Editor" });
      emitAt(game, KERBIN);
      emitAt(predicted, KERBIN);
      // 5030 m/s on the pad, and 832 m/s left 300 s into the predicted flight.
      dv(5_030, 0);
      dv(832, 300);
    });
    /*
     * The plan needs 5150 m/s and the craft starts with 5030 m/s, so it fails
     * at the landing, by 120 m/s. Weighed against the 832 m/s left at the
     * moment on screen it would fail at step 2.
     */
    await waitFor(() =>
      expect(reported).toHaveBeenLastCalledWith({
        label: "Exp. fail at step 4",
        tone: expect.anything(),
        detail: undefined,
        progress: "",
      }),
    );
    // The pane's verdict goes to its heading through `reportStatus`, so the one on screen is the tile's.
    expect(await screen.findByText("Exp. fail at step 4")).toBeInTheDocument();
    expect(visibleText()).not.toContain("Exp. fail at step 2");
    await act(async () => {});
  });
});
