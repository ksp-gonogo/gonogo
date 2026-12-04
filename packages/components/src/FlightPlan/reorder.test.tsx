import { planningStepsNow, resetPlanningRun } from "@ksp-gonogo/core";
import { value } from "@ksp-gonogo/sitrep-sdk";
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emitAt, KERBIN } from "../test/bodyEmits";
import { setupStreamFixture } from "../test/setupStreamFixture";
import type { FlightPlan, PlanStep } from "./plan";
import {
  readFlightPlanSet,
  resetPlanStoreCache,
  savePlan,
  setRemoteFlightPlans,
} from "./planStore";
import { moveStep, StepList } from "./reorder";
import { applyHere, EDITOR_CRAFT, loadSave, SAVE } from "./saveScene";
import { FlightPlanSection } from "./section";

const plan: FlightPlan = {
  id: "mun",
  name: "Mun",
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

/** The step order the browser's storage holds, read back from it afresh. */
function stored(): string[] | undefined {
  resetPlanStoreCache();
  return readFlightPlanSet().plans[0]?.steps.map((s) => s.id);
}

const flown = () => planningStepsNow()?.map((s) => s.id);

async function open(scene: "Editor" | "Flight" = "Editor") {
  savePlan({ ...plan, save: SAVE });
  applyHere(scene === "Editor" ? EDITOR_CRAFT : "v1", plan.id);
  return show(scene);
}

/** The plans as a screen with no writer is told them, with the plan applied to `craft`. */
const shownOnly = (craft: string) => ({
  plans: [{ ...plan, save: SAVE }],
  applied: { [`${SAVE}/${craft}`]: plan.id },
  applies: {},
  fired: {},
});

/** The section drawn in a scene, once it shows the plan. */
async function show(scene: "Editor" | "Flight") {
  const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
  const view = render(
    <fixture.Provider>
      <ModalProvider>
        <FlightPlanSection />
      </ModalProvider>
    </fixture.Provider>,
  );
  act(() => {
    loadSave(fixture.emit);
    fixture.emit("spaceCenter.scene", { scene });
    if (scene === "Flight") {
      fixture.emit("vessel.identity", { vesselId: "v1", name: "Test" });
    }
    emitAt(fixture, KERBIN);
    fixture.emit("dv.summary", {
      stageCount: 3,
      totalDvVac: 5_000,
      totalDvAsl: 5_000,
      totalDvActual: 5_000,
    });
  });
  await screen.findByText("Transfer");
  return view;
}

const card = (name: string) => screen.getByRole("group", { name });

const cards = () =>
  screen.getAllByRole("group", { name: /^Step \d+: / }) as HTMLElement[];

/** Gives each step's card a 100 px tall box, in the order the cards stand now. */
function layOut(): void {
  cards().forEach((item, i) => {
    item.getBoundingClientRect = () =>
      ({ top: i * 100, bottom: i * 100 + 100, height: 100 }) as DOMRect;
  });
}

/** A pointer event at `y`, from a mouse unless `type` names another pointer. */
function pointer(
  event: string,
  target: Element | Window,
  y: number,
  type = "mouse",
): boolean {
  const e = new MouseEvent(event, {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX: 10,
    clientY: y,
  });
  Object.defineProperty(e, "pointerType", { value: type });
  let allowed = true;
  act(() => {
    allowed = fireEvent(target, e);
  });
  return allowed;
}

/** Puts every element's own words under the pointer between these heights. */
function wordsAt(top: number, bottom: number): void {
  const range = document.createRange();
  Object.defineProperty(range, "getClientRects", {
    value: () => [{ left: 0, right: 100, top, bottom }],
  });
  vi.spyOn(document, "createRange").mockReturnValue(range);
}

/** Holds a press still for longer than it takes to pick a step up. */
const hold = () => act(() => vi.advanceTimersByTime(450));

const touchScroll = (target: Element) =>
  fireEvent(
    target,
    new Event("touchmove", { bubbles: true, cancelable: true }),
  );

beforeEach(() => {
  setRemoteFlightPlans(undefined);
  localStorage.clear();
  resetPlanStoreCache();
  resetPlanningRun();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("moveStep", () => {
  const ids = (p: FlightPlan) => p.steps.map((s) => s.id);

  it("moves a step to the index it is given, held within the list", () => {
    expect(ids(moveStep(plan, "s3", 0))).toEqual(["s3", "s1", "s2"]);
    expect(ids(moveStep(plan, "s1", 99))).toEqual(["s2", "s3", "s1"]);
  });

  it("hands back the same plan when nothing moves", () => {
    expect(moveStep(plan, "s1", -1)).toBe(plan);
    expect(moveStep(plan, "gone", 1)).toBe(plan);
  });
});

describe("reordering the Flight Plan's steps", () => {
  it("moves a focused step with the arrow keys, keeps focus on it, announces it, and saves and predicts the new order", async () => {
    await open();
    await waitFor(() => expect(flown()).toEqual(["s1", "s2", "s3"]));
    const third = card("Step 3: Transfer");
    expect(third).toHaveAttribute("aria-keyshortcuts", "ArrowUp ArrowDown");
    expect(third).toHaveAccessibleDescription(
      "Press the up or down arrow key to move this step",
    );
    act(() => third.focus());
    fireEvent.keyDown(third, { key: "ArrowUp" });
    await waitFor(() => expect(flown()).toEqual(["s1", "s3", "s2"]));
    expect(stored()).toEqual(["s1", "s3", "s2"]);
    expect(screen.getByText(/Step 3 moved to 2/)).toHaveAttribute(
      "aria-live",
      "polite",
    );
    expect(document.activeElement).toBe(card("Step 2: Transfer"));
    fireEvent.keyDown(document.activeElement as Element, { key: "ArrowDown" });
    await waitFor(() => expect(stored()).toEqual(["s1", "s2", "s3"]));
    expect(screen.getByText(/Step 2 moved to 3/)).toBeInTheDocument();
    await act(async () => {});
  });

  it("does nothing past either end of the list, nor from a control inside a step", async () => {
    await open();
    expect(fireEvent.keyDown(card("Step 1: Launch"), { key: "ArrowUp" })).toBe(
      false,
    );
    fireEvent.keyDown(screen.getByRole("button", { name: "Transfer" }), {
      key: "ArrowUp",
    });
    expect(stored()).toEqual(["s1", "s2", "s3"]);
    await act(async () => {});
  });

  it("keeps the new order when the plan is read back from storage", async () => {
    const view = await open();
    fireEvent.keyDown(card("Step 1: Launch"), { key: "ArrowDown" });
    await act(async () => {});
    view.unmount();
    resetPlanStoreCache();
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    render(
      <fixture.Provider>
        <ModalProvider>
          <FlightPlanSection />
        </ModalProvider>
      </fixture.Provider>,
    );
    act(() => {
      loadSave(fixture.emit);
      fixture.emit("spaceCenter.scene", { scene: "Editor" });
    });
    await screen.findByText("Transfer");
    const names = screen
      .getAllByRole("button", { name: /^(Launch|Reach orbit|Transfer)$/ })
      .map((b) => b.textContent);
    expect(names).toEqual(["Reach orbit", "Launch", "Transfer"]);
    await act(async () => {});
  });

  it("drags a step by its blank ground with a mouse, the step following the pointer and its landing place marked", async () => {
    const { container } = await open();
    layOut();
    const third = card("Step 3: Transfer");
    expect(pointer("pointerdown", third, 250)).toBe(false);
    expect(container.querySelector("[data-lifted]")).toBeNull();
    pointer("pointermove", window, 230);
    pointer("pointermove", window, 120);
    const lifted = third.querySelector<HTMLElement>("[data-lifted]");
    await waitFor(() =>
      expect(lifted?.style.transform).toBe("translateY(-110px)"),
    );
    pointer("pointermove", window, 20);
    const marked = container.querySelectorAll("[data-drop]");
    expect(marked.length).toBe(1);
    expect(marked[0]).toBe(card("Step 1: Launch"));
    expect(marked[0].getAttribute("data-drop")).toBe("before");
    pointer("pointerup", window, 20);
    await waitFor(() => expect(flown()).toEqual(["s3", "s1", "s2"]));
    expect(stored()).toEqual(["s3", "s1", "s2"]);
    expect(screen.getByText(/Step 3 moved to 1/)).toBeInTheDocument();
    expect(container.querySelector("[data-drop]")).toBeNull();
    expect(container.querySelector("[data-lifted]")).toBeNull();
    await act(async () => {});
  });

  it("marks the end of the list, and drops a step there", async () => {
    const { container } = await open();
    layOut();
    pointer("pointerdown", card("Step 1: Launch"), 50);
    pointer("pointermove", window, 270);
    pointer("pointermove", window, 290);
    expect(container.querySelector('[data-drop="after"]')).toBe(
      card("Step 3: Transfer"),
    );
    pointer("pointerup", window, 290);
    await waitFor(() => expect(stored()).toEqual(["s2", "s3", "s1"]));
    await act(async () => {});
  });

  it("leaves a mouse drag across words to select them", async () => {
    const { container } = await open();
    layOut();
    wordsAt(200, 300);
    const word = within(card("Step 3: Transfer")).getByText("Mun");
    pointer("pointermove", word, 250);
    expect(card("Step 3: Transfer")).toHaveAttribute("data-over-text");
    vi.useFakeTimers();
    expect(pointer("pointerdown", word, 250)).toBe(true);
    pointer("pointermove", window, 20);
    hold();
    expect(container.querySelector("[data-lifted]")).toBeNull();
    /* The browser focuses the step it was pressed on, which would leave the arrow keys moving it. */
    const third = card("Step 3: Transfer");
    act(() => third.focus());
    pointer("pointerup", window, 20);
    expect(document.activeElement).not.toBe(third);
    expect(stored()).toEqual(["s1", "s2", "s3"]);
    vi.useRealTimers();
    await act(async () => {});
  });

  it("picks a step up by its words when the mouse is held still", async () => {
    const { container } = await open();
    layOut();
    wordsAt(200, 300);
    vi.useFakeTimers();
    pointer(
      "pointerdown",
      within(card("Step 3: Transfer")).getByText("Mun"),
      250,
    );
    pointer("pointermove", window, 253);
    expect(container.querySelector("[data-lifted]")).toBeNull();
    hold();
    expect(container.querySelector("[data-lifted]")).not.toBeNull();
    pointer("pointermove", window, 20);
    pointer("pointerup", window, 20);
    expect(stored()).toEqual(["s3", "s1", "s2"]);
    vi.useRealTimers();
    await act(async () => {});
  });

  it("picks a step up with a held finger, and then stops the touch scrolling", async () => {
    const { container } = await open();
    layOut();
    vi.useFakeTimers();
    const third = card("Step 3: Transfer");
    pointer("pointerdown", third, 250, "touch");
    expect(touchScroll(third)).toBe(true);
    hold();
    expect(container.querySelector("[data-lifted]")).not.toBeNull();
    expect(touchScroll(third)).toBe(false);
    pointer("pointermove", window, 20, "touch");
    pointer("pointerup", window, 20, "touch");
    expect(stored()).toEqual(["s3", "s1", "s2"]);
    expect(touchScroll(third)).toBe(true);
    vi.useRealTimers();
    await act(async () => {});
  });

  it("leaves a finger that moves before the hold is up to scroll", async () => {
    const { container } = await open();
    layOut();
    vi.useFakeTimers();
    const third = card("Step 3: Transfer");
    pointer("pointerdown", third, 250, "touch");
    pointer("pointermove", window, 220, "touch");
    hold();
    expect(container.querySelector("[data-lifted]")).toBeNull();
    expect(touchScroll(third)).toBe(true);
    pointer("pointerup", window, 220, "touch");
    expect(stored()).toEqual(["s1", "s2", "s3"]);
    vi.useRealTimers();
    await act(async () => {});
  });

  it("leaves a tapped step unfocused, though a tap focuses it after the finger lifts", async () => {
    await open();
    const third = card("Step 3: Transfer");
    pointer("pointerdown", third, 250, "touch");
    pointer("pointerup", window, 250, "touch");
    act(() => third.focus());
    fireEvent.click(third);
    expect(document.activeElement).not.toBe(third);
    expect(stored()).toEqual(["s1", "s2", "s3"]);
    await act(async () => {});
  });

  it("never picks a step up from a control inside it", async () => {
    const { container } = await open();
    layOut();
    vi.useFakeTimers();
    pointer(
      "pointerdown",
      screen.getByRole("button", { name: "Transfer" }),
      250,
    );
    pointer("pointermove", window, 20);
    hold();
    expect(container.querySelector("[data-lifted]")).toBeNull();
    vi.useRealTimers();
    await act(async () => {});
  });

  it("leaves the plan as it was when Escape ends a drag", async () => {
    const { container } = await open();
    layOut();
    pointer("pointerdown", card("Step 3: Transfer"), 250);
    pointer("pointermove", window, 20);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(container.querySelector("[data-drop]")).toBeNull();
    pointer("pointerup", window, 20);
    expect(stored()).toEqual(["s1", "s2", "s3"]);
    await act(async () => {});
  });

  it("offers Move up and Move down in a step's dialog, disabled at the ends", async () => {
    await open();
    expect(screen.queryByRole("button", { name: "Move up" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Transfer" }));
    /* Read afresh each time, since a button is drawn anew as it becomes disabled. */
    const button = (name: string) => screen.getByRole("button", { name });
    expect(button("Move down")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(button("Move up"));
    await waitFor(() => expect(flown()).toEqual(["s1", "s3", "s2"]));
    expect(screen.getByText(/Step 3 moved to 2/)).toHaveAttribute(
      "aria-live",
      "polite",
    );
    expect(button("Move down")).not.toHaveAttribute("aria-disabled", "true");
    fireEvent.click(button("Move up"));
    await waitFor(() => expect(stored()).toEqual(["s3", "s1", "s2"]));
    expect(button("Move up")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(button("Move up"));
    expect(stored()).toEqual(["s3", "s1", "s2"]);
    await act(async () => {});
  });

  it("moves a step of the plan being planned in flight, by key and from its dialog", async () => {
    await open("Flight");
    fireEvent.keyDown(card("Step 2: Reach orbit"), { key: "ArrowDown" });
    await waitFor(() => expect(stored()).toEqual(["s1", "s3", "s2"]));
    fireEvent.click(screen.getByRole("button", { name: "Launch" }));
    fireEvent.click(screen.getByRole("button", { name: "Move down" }));
    await waitFor(() => expect(stored()).toEqual(["s3", "s1", "s2"]));
    await act(async () => {});
  });

  it.each([
    "Editor",
    "Flight",
  ] as const)("offers no way to move a step on a screen with no writer, in the %s", async (scene) => {
    setRemoteFlightPlans(shownOnly(scene === "Editor" ? EDITOR_CRAFT : "v1"));
    const { container } = await show(scene);
    expect(screen.queryByRole("group", { name: /^Step \d+: / })).toBeNull();
    expect(container.querySelector("[data-grabbable]")).toBeNull();
    expect(container.querySelector("[aria-keyshortcuts]")).toBeNull();
    for (const name of ["Launch", "Reach orbit", "Transfer"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(screen.queryByRole("button", { name: /^Move / })).toBeNull();
    vi.useFakeTimers();
    pointer("pointerdown", screen.getByText("Transfer"), 250);
    pointer("pointermove", window, 20);
    hold();
    expect(container.querySelector("[data-lifted]")).toBeNull();
    expect(localStorage.getItem("gonogo.flightPlans")).toBeNull();
    vi.useRealTimers();
    await act(async () => {});
  });

  it("takes the move buttons out of an open dialog once the screen can no longer change plans", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Transfer" }));
    expect(screen.getByRole("button", { name: "Move up" })).toBeInTheDocument();
    act(() => setRemoteFlightPlans(shownOnly(EDITOR_CRAFT)));
    expect(screen.queryByRole("button", { name: /^Move / })).toBeNull();
    expect(screen.queryByRole("group", { name: /^Step \d+: / })).toBeNull();
    await act(async () => {});
  });

  it("leaves a pinned step where it is, and moves nothing above it", () => {
    const onMove = vi.fn();
    const steps: PlanStep[] = [
      { id: "p", kind: "manual", inputs: {}, pinned: "Set on the craft" },
      ...plan.steps,
    ];
    render(
      <StepList steps={steps} onMove={onMove} gap="related-compact">
        {(i) => <div>{steps[i].id}</div>}
      </StepList>,
    );
    expect(screen.queryByRole("group", { name: /^Step 1: / })).toBeNull();
    fireEvent.keyDown(screen.getByRole("group", { name: /^Step 2: / }), {
      key: "ArrowUp",
    });
    expect(onMove).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("group", { name: /^Step 3: / }), {
      key: "ArrowUp",
    });
    expect(onMove).toHaveBeenCalledWith("s2", 0);
  });

  it("has no accessibility violations", async () => {
    const { container } = await open();
    await expectNoA11yViolations(container);
  });

  it("has no accessibility violations in a step's dialog", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Transfer" }));
    await expectNoA11yViolations(screen.getByRole("dialog"));
  });
});
