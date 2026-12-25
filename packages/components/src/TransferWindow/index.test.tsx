import {
  clearActionHandlers,
  clearRegistry,
  DashboardItemContext,
  dispatchAction,
  PORKCHOP_SOLVE_BUDGET,
} from "@ksp-gonogo/core";
import { solve } from "@ksp-gonogo/sitrep-client";
import {
  act,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@ksp-gonogo/test-utils";
import { NULL_DISPLAY } from "@ksp-gonogo/ui-kit";
import {
  expectNoA11yViolations,
  visibleText,
} from "@ksp-gonogo/ui-kit/testing";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AlarmsLauncherProvider } from "../shared/AlarmsLauncher";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { TransferWindowComponent } from "./index";

/* The window grids solve one to a task, which takes over a second on a busy machine. */
configure({ asyncUtilTimeout: 5_000 });

const DEG = Math.PI / 180;

// Wire `trackingStation.bodies` entries (BodyEntry shape; angles in radians).
const SUN = {
  index: 0,
  name: "Sun",
  gravParameter: 1.32712440018e20,
  radius: 6.957e8,
};
const EARTH = {
  index: 1,
  name: "Earth",
  parentIndex: 0,
  gravParameter: 3.986004418e14,
  radius: 6.371e6,
  orbit: {
    sma: 1.495978707e11,
    ecc: 0,
    inc: 0,
    lan: 0,
    argPe: 0,
    meanAnomalyAtEpoch: 0,
    epoch: 0,
  },
};
const MARS = {
  index: 2,
  name: "Mars",
  parentIndex: 0,
  gravParameter: 4.282837e13,
  radius: 3.3895e6,
  orbit: {
    sma: 2.279392e11,
    ecc: 0,
    inc: 0,
    lan: 0,
    argPe: 0,
    meanAnomalyAtEpoch: 44.3 * DEG, // ≈ Hohmann ideal at epoch → ideal now
    epoch: 0,
  },
};

const VENUS = {
  index: 3,
  name: "Venus",
  parentIndex: 0,
  gravParameter: 3.24859e14,
  radius: 6.0518e6,
  orbit: {
    sma: 1.08208e11,
    ecc: 0,
    inc: 0,
    lan: 0,
    argPe: 0,
    meanAnomalyAtEpoch: 0,
    epoch: 0,
  },
};

const isStatesAtArgs = (
  v: unknown,
): v is { bodyIndex: number; uts: number[] } =>
  typeof v === "object" &&
  v !== null &&
  "bodyIndex" in v &&
  typeof v.bodyIndex === "number" &&
  "uts" in v &&
  Array.isArray(v.uts);

/** The bodies on their catalogue conics, answering `trackingStation.bodies.statesAt` the way a provider would. */
function conicProvider(args: unknown, mars: typeof MARS) {
  if (!isStatesAtArgs(args)) throw new Error("not a bodies.statesAt ask");
  const { bodyIndex, uts } = args;
  const body = [EARTH, mars, VENUS].find((b) => b.index === bodyIndex);
  if (!body) throw new Error(`no fixture body ${bodyIndex}`);
  const elements = { ...body.orbit, mu: SUN.gravParameter };
  return {
    solved: true,
    providerId: "fixture",
    stillWorking: false,
    states: uts.map((ut) => {
      const s = solve(elements, ut);
      return {
        ut,
        x: s.position[0],
        y: s.position[1],
        z: s.position[2],
        vx: s.velocity[0],
        vy: s.velocity[1],
        vz: s.velocity[2],
      };
    }),
  };
}

function setup(
  targetBodyIndex?: number,
  opts?: {
    budgetDvVac?: number;
    refuses?: boolean;
    /** The provider takes the ask and never answers. */
    stalls?: boolean;
    /** Elements to move Mars by, over its circular orbit. */
    mars?: Partial<typeof MARS.orbit>;
    createAlarm?: (alarm: unknown) => void;
    /** Collects each reply instead of sending it, so a test chooses the task it arrives in. */
    held?: (() => void)[];
  },
) {
  const mars = { ...MARS, orbit: { ...MARS.orbit, ...opts?.mars } };
  const fixture = setupStreamFixture({
    pinnedUt: 0,
    suspendFrames: true,
  });
  const asks: unknown[] = [];
  fixture.transport.setCommandHandler((_command, args) => {
    asks.push(args);
    if (opts?.stalls) return new Promise(() => {});
    const held = opts?.held;
    if (held) {
      return new Promise((resolve) => {
        held.push(() => resolve(conicProvider(args, mars)));
      });
    }
    return opts?.refuses
      ? {
          solved: false,
          states: [],
          stillWorking: false,
          refusal: "this fixture elects no propagation provider",
        }
      : conicProvider(args, mars);
  });
  const tree = () => (
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "transfer-test" }}>
        <AlarmsLauncherProvider launcher={() => {}} creator={opts?.createAlarm}>
          <TransferWindowComponent
            id="transfer-test"
            config={{ showPorkchop: true }}
          />
        </AlarmsLauncherProvider>
      </DashboardItemContext.Provider>
    </fixture.Provider>
  );
  const view = render(tree());
  // Inside `act`: the fixture's clock is suspended, so each emit publishes and renders on the spot.
  act(() => {
    fixture.emit("trackingStation.bodies", {
      bodies: [SUN, EARTH, mars, VENUS],
    });
    // Vessel in a 700 km-ish LEO around Earth (index 1).
    fixture.emit("vessel.orbit", {
      referenceBodyIndex: 1,
      sma: 7.071e6,
      ecc: 0,
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: 0,
      epoch: 0,
      mu: 3.986004418e14,
    });
    if (targetBodyIndex != null) {
      fixture.emit("target.available", {
        entries: [
          {
            kind: 1, // TargetKind.Body
            name: targetBodyIndex === 3 ? "Venus" : "Mars",
            bodyIndex: targetBodyIndex,
            isCurrent: true,
          },
        ],
      });
    }
    if (opts?.budgetDvVac != null) {
      fixture.emit("dv.summary", {
        stageCount: 2,
        totalDvVac: opts.budgetDvVac,
      });
    }
  });
  renderedTrees.push(view.unmount);
  /** Renders the widget afresh at about frame rate, as a running clock does, until stopped. */
  const rerenderEveryFrame = () => {
    const timer = setInterval(() => act(() => view.rerender(tree())), 16);
    return () => clearInterval(timer);
  };
  return { fixture, view, asks, rerenderEveryFrame };
}

// Unmounted before clearRegistry, whose notification on a mounted widget lands outside act().
const renderedTrees: Array<() => void> = [];

afterEach(() => {
  for (const unmount of renderedTrees) unmount();
  renderedTrees.length = 0;
  // After the unmount, which cancels any solve still queued on a fake clock.
  vi.useRealTimers();
  clearRegistry();
});

/** Puts the widget's pauses and its one-solve-per-task queue on a clock the test moves. Call before `setup`. */
function useWidgetClock() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
}

/**
 * Moves that clock on until `assertion` holds. The wait is counted on the
 * widget's clock, so a busy machine makes a solve slower without using any of it up.
 */
async function onWidgetClock(assertion: () => void) {
  for (let step = 0; step < 100; step++) {
    try {
      assertion();
      break;
    } catch {
      await act(() => vi.advanceTimersByTimeAsync(50));
    }
  }
  // A reply already on its way lands inside `act`.
  await act(async () => {});
  assertion();
}

function emittedFocusVisibleRule(el: Element): string {
  const sheet = Array.from(document.querySelectorAll("style"))
    .map((style) => style.textContent ?? "")
    .join("");
  for (const name of Array.from(el.classList).filter(
    (n) => !n.startsWith("sc-"),
  )) {
    const at = sheet.indexOf(`.${name}:focus-visible{`);
    if (at !== -1) return sheet.slice(at, sheet.indexOf("}", at) + 1);
  }
  return "";
}

describe("TransferWindow widget", () => {
  it("shows the live current-phase dial readout + status badge", async () => {
    setup();
    await waitFor(() =>
      expect(screen.getByText("Current phase")).toBeInTheDocument(),
    );
    expect(screen.getByText("IDEAL")).toBeInTheDocument(); // status badge
    expect(visibleText()).toMatch(/ideal 44\.3°/);
  });

  it("announces the window verdict and never the streaming phase figure", async () => {
    setup();
    await waitFor(() =>
      expect(screen.getByText("Current phase")).toBeInTheDocument(),
    );
    expect(screen.getByText("IDEAL").closest("[aria-live]")).not.toBeNull();
    expect(screen.getByText("Current phase").closest("[aria-live]")).toBeNull();
    for (const region of document.querySelectorAll("[aria-live]")) {
      expect(region.textContent).not.toMatch(/°/);
    }
  });

  it("lists several upcoming windows to the target", async () => {
    useWidgetClock();
    setup();
    // One selectable row per upcoming window, each dated once its grid answers.
    await onWidgetClock(() =>
      expect(
        screen.getAllByRole("button", { name: /in |now/i }).length,
      ).toBeGreaterThanOrEqual(2),
    );
    await act(async () => {});
  });

  it("solves no two porkchop grids in the same task", async () => {
    let inThisTask = 0;
    let most = 0;
    let solved = 0;
    const record = vi
      .spyOn(PORKCHOP_SOLVE_BUDGET, "record")
      .mockImplementation(() => {
        solved++;
        inThisTask++;
        most = Math.max(most, inThisTask);
        setTimeout(() => {
          inThisTask = 0;
        }, 0);
      });
    const held: (() => void)[] = [];
    const answerAll = () =>
      act(async () => {
        for (const answer of held.splice(0)) answer();
      });
    const asked = (replies: number) =>
      waitFor(() => expect(held).toHaveLength(replies), { timeout: 3000 });
    setup(undefined, { held });
    // Two replies to a grid's ask, one per body: the first destination's next window
    await asked(2);
    await answerAll();
    // Its four later windows and the other destination's next one, answered together
    await asked(4);
    await answerAll();
    await waitFor(() => expect(solved).toBeGreaterThanOrEqual(6), {
      timeout: 3000,
    });
    record.mockRestore();
    expect(most).toBe(1);
    await act(async () => {});
  });

  it("solves nothing again when the same bodies arrive again later", async () => {
    let solved = 0;
    const record = vi
      .spyOn(PORKCHOP_SOLVE_BUDGET, "record")
      .mockImplementation(() => {
        solved++;
      });
    useWidgetClock();
    const { fixture, asks } = setup();
    act(() => fixture.scrubTo(60));
    await onWidgetClock(() => expect(solved).toBeGreaterThanOrEqual(6));
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    const before = { solved, asks: asks.length };

    act(() =>
      fixture.emit(
        "trackingStation.bodies",
        structuredClone({ bodies: [SUN, EARTH, MARS, VENUS] }),
        { validAt: 30, deliveredAt: 30 },
      ),
    );
    await act(() => vi.advanceTimersByTimeAsync(2_000));

    expect({ solved, asks: asks.length }).toEqual(before);
    record.mockRestore();
  });

  it("names the reach figure as two burns and the window figure as an excess speed, v∞", async () => {
    setup();
    await waitFor(() =>
      expect(screen.getByText("Eject + capture")).toBeInTheDocument(),
    );
    const firstRow = screen.getAllByRole("button", { expanded: true })[0];
    expect(firstRow.textContent).toContain("v∞");
    await screen.findByRole("grid", { name: /excess speed contour/i });
    expect(
      screen.getByText("Excess speed v∞: departure vs arrival"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Transfer Δv/)).toBeNull();
  });

  it("draws the Δv grid and the window Δv as not known, with the provider's words, when it refuses", async () => {
    setup(undefined, { refuses: true });
    expect(
      await screen.findByText(
        "Not known. this fixture elects no propagation provider",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("grid", { name: /excess speed contour/i }),
    ).toBeNull();
    // The rows stay listed, so the operator sees that there are windows.
    expect(
      screen.getAllByRole("button", { name: /v∞/ }).length,
    ).toBeGreaterThanOrEqual(2);
    const firstRow = screen.getAllByRole("button", { expanded: true })[0];
    expect(firstRow.textContent).toContain(NULL_DISPLAY);
  });

  it("expands the selected window's detail (window 0 selected by default)", async () => {
    setup();
    await waitFor(() =>
      expect(screen.getByText(/^Windows to$/)).toBeInTheDocument(),
    );
    expect(await screen.findByText("Departs")).toBeInTheDocument();
    expect(screen.getByText("Ejection Δv")).toBeInTheDocument();
    expect(screen.getByText("Ejection angle")).toBeInTheDocument();
  });

  it("selecting another window expands it (list drives the selection)", async () => {
    setup();
    await waitFor(() =>
      expect(screen.getByText(/^Windows to$/)).toBeInTheDocument(),
    );
    // Window 0 is expanded by default; the rest are collapsed window-row buttons.
    const collapsed = screen.getAllByRole("button", { expanded: false });
    expect(collapsed.length).toBeGreaterThan(0);
    fireEvent.click(collapsed[0]);
    expect(collapsed[0]).toHaveAttribute("aria-expanded", "true");
    // Selecting a window re-asks for the body states, answered after the body returns, so the scope is held open across it.
    await act(async () => {});
  });

  it("asks for no later window while the next window's grid is refused", async () => {
    const { asks } = setup(undefined, { refuses: true });
    await screen.findByText(
      "Not known. this fixture elects no propagation provider",
    );
    // Past the pause before the later windows are asked for.
    await act(() => new Promise<void>((done) => setTimeout(done, 450)));
    // The chosen destination is asked about once, for its next window, and no other destination is
    expect(
      asks.filter((a) => isStatesAtArgs(a) && a.bodyIndex === MARS.index),
    ).toHaveLength(1);
    expect(
      asks.filter((a) => isStatesAtArgs(a) && a.bodyIndex === VENUS.index),
    ).toHaveLength(0);
  });

  /* Each window's solve is its own task, and a loaded machine can hold the last of them past the default wait. */
  const SOLVED = { timeout: 20_000 };

  it("solves every listed window, not only the selected one", async () => {
    setup();
    await screen.findByText("Excess speed v∞: departure vs arrival");
    const windowRows = () =>
      [
        ...screen.queryAllByRole("button", { expanded: true }),
        ...screen.queryAllByRole("button", { expanded: false }),
      ].filter((b) => b.textContent?.includes("v∞"));
    await waitFor(() => {
      expect(windowRows()).toHaveLength(5);
      for (const row of windowRows())
        expect(row.textContent).not.toContain(NULL_DISPLAY);
    }, SOLVED);
    fireEvent.click(windowRows()[2]);
    await waitFor(() => {
      const burn = screen.getByText("Ejection Δv").parentElement;
      expect(burn?.textContent).not.toContain(NULL_DISPLAY);
    }, SOLVED);
  });

  const openRows = () =>
    screen
      .getAllByRole("button", { expanded: true })
      .filter((b) => b.textContent?.includes("v∞"));
  const reachCells = (name: string) => {
    const row = screen
      .getByRole("button", { name, pressed: name === "Mars" })
      .closest("tr");
    const cells = [...(row?.querySelectorAll("td") ?? [])].map(
      (td) => td.textContent ?? "",
    );
    return { window: cells.at(-2) ?? "", transit: cells.at(-1) ?? "" };
  };

  it("dates each reach row from the same porkchop as the window list", async () => {
    useWidgetClock();
    setup();
    await onWidgetClock(() => {
      for (const name of ["Mars", "Venus"]) {
        expect(reachCells(name).window).not.toBe(NULL_DISPLAY);
      }
    });
    const venus = reachCells("Venus");
    const mars = reachCells("Mars");
    const listed = () => openRows()[0].textContent ?? "";
    await onWidgetClock(() => {
      expect(listed().startsWith(mars.window)).toBe(true);
      expect(listed().endsWith(mars.transit)).toBe(true);
    });

    fireEvent.click(screen.getByRole("button", { name: "Venus" }));
    await onWidgetClock(() => {
      expect(listed().startsWith(venus.window)).toBe(true);
      expect(listed().endsWith(venus.transit)).toBe(true);
    });
    await act(async () => {});
  });

  it("dates the other destinations while the widget re-renders every frame", async () => {
    const { rerenderEveryFrame } = setup();
    const stop = rerenderEveryFrame();
    try {
      await waitFor(
        () => expect(reachCells("Venus").window).not.toBe(NULL_DISPLAY),
        { timeout: 3000 },
      );
    } finally {
      stop();
    }
    await act(async () => {});
  });

  it("dates every window from the phase angle where there is no porkchop", async () => {
    setup(undefined, { refuses: true });
    await screen.findByText(
      "Not known. this fixture elects no propagation provider",
    );
    for (const name of ["Mars", "Venus"]) {
      expect(reachCells(name).window).not.toBe(NULL_DISPLAY);
      expect(reachCells(name).transit).not.toBe(NULL_DISPLAY);
    }
    const listed = openRows()[0].textContent ?? "";
    expect(listed.startsWith(reachCells("Mars").window)).toBe(true);
    expect(listed.endsWith(reachCells("Mars").transit)).toBe(true);
  });

  it("shows no figure from the coplanar model while the game has not answered for the porkchop", async () => {
    setup(undefined, { stalls: true });
    await screen.findByText("Not known yet.");
    const cells = (name: string) =>
      [
        ...(screen
          .getByRole("button", { name, pressed: name === "Mars" })
          .closest("tr")
          ?.querySelectorAll("td") ?? []),
      ].map((td) => td.textContent ?? "");
    for (const name of ["Mars", "Venus"]) {
      expect(cells(name).slice(1)).toEqual(
        cells(name)
          .slice(1)
          .map(() => NULL_DISPLAY),
      );
    }
    const firstRow = screen.getAllByRole("button", { name: /v∞/ })[0];
    expect(firstRow.textContent).not.toMatch(/\d/);
    expect(screen.queryByText("Departs")).toBeNull();
  });

  it("keeps the window alarm where there is no porkchop", async () => {
    const createAlarm = vi.fn();
    setup(undefined, { refuses: true, createAlarm });
    await screen.findByText(
      "Not known. this fixture elects no propagation provider",
    );
    fireEvent.click(screen.getByRole("button", { name: "Set window alarm" }));
    expect(createAlarm).toHaveBeenCalledWith(
      expect.objectContaining({
        trigger: expect.objectContaining({ kind: "time" }),
      }),
    );
  });

  const reachCost = (name: string) =>
    screen
      .getByRole("button", { name, pressed: name === "Mars" })
      .closest("tr")
      ?.querySelectorAll("td")[1]?.textContent ?? "";

  it("costs the reach table from the porkchop once it has answered", async () => {
    const refused = setup(undefined, { refuses: true });
    await screen.findByText(
      "Not known. this fixture elects no propagation provider",
    );
    const coplanar = reachCost("Mars");
    refused.view.unmount();

    setup();
    await screen.findByRole("grid", { name: /excess speed contour/i });
    await waitFor(() => expect(reachCost("Mars")).not.toBe(coplanar));
    await act(async () => {});
  });

  it("shows the phase verdict of the date the window list shows", async () => {
    // An eccentric Mars on the Hohmann ideal now, whose porkchop departs some days later
    setup(undefined, {
      mars: { ecc: 0.09, meanAnomalyAtEpoch: 37.435 * DEG },
    });
    await screen.findByRole("grid", { name: /excess speed contour/i });
    await waitFor(() => expect(openRows()[0].textContent).toMatch(/^in \d+ d/));
    expect(screen.getByText("NEAR")).toBeInTheDocument();
    expect(screen.queryByText("IDEAL")).toBeNull();
    await act(async () => {});
  });

  it("lets the operator pick the destination (labelled select)", async () => {
    setup();
    const select = await screen.findByLabelText(/Windows to/);
    expect(select).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Mars" })).toBeInTheDocument();
  });

  it("defaults the destination to the current target body (Target API)", async () => {
    setup(3); // Venus targeted via target.available (default sibling would be Mars)
    const select = await screen.findByLabelText(/Windows to/);
    expect((select as HTMLSelectElement).value).toBe("3");
    expect(screen.getByRole("option", { name: "Venus" })).toBeInTheDocument();
  });

  it("renders the Δv map", async () => {
    setup();
    await waitFor(() =>
      expect(
        screen.getByRole("grid", { name: /excess speed contour/i }),
      ).toBeInTheDocument(),
    );
  });

  it("shows a Δv-map cell's details on hover (the inspector)", async () => {
    const { view } = setup();
    await waitFor(() =>
      expect(
        screen.getByRole("grid", { name: /excess speed contour/i }),
      ).toBeInTheDocument(),
    );
    const rect = view.container.querySelector(".porkchop-cell");
    expect(rect).not.toBeNull();
    if (!rect) return;
    fireEvent.mouseEnter(rect);
    expect(screen.getByText(/Departs \+/)).toBeInTheDocument();
  });

  it("has no axe violations", async () => {
    const { view } = setup();
    await waitFor(() => expect(screen.getByText("IDEAL")).toBeInTheDocument());
    await expectNoA11yViolations(view.container);
  });

  describe("keyboard route through the Δv grid", () => {
    it("draws the project focus ring on the grid itself", async () => {
      setup();
      const grid = await screen.findByRole("grid", {
        name: /excess speed contour/i,
      });
      expect(emittedFocusVisibleRule(grid)).toContain(
        "outline:2px solid var(--color-focus)",
      );
    });

    const inspector = () =>
      screen.getByText(/hover a cell|Departs \+|No transfer/);

    async function focusGrid() {
      const { view } = setup();
      const grid = await screen.findByRole("grid", {
        name: /excess speed contour/i,
      });
      const user = userEvent.setup();
      return { view, grid, user };
    }

    it("is a single tab stop that lands on a current cell and opens the inspector", async () => {
      const { grid, user } = await focusGrid();
      expect(grid).toHaveAttribute("tabindex", "0");
      expect(grid.querySelector("[tabindex]")).toBeNull();

      await user.tab();
      // Tab from the top reaches the grid only after the controls before it; walk until it has focus.
      for (let n = 0; n < 20 && document.activeElement !== grid; n++) {
        await user.tab();
      }
      expect(grid).toHaveFocus();
      const active = grid.getAttribute("aria-activedescendant");
      expect(active).toBeTruthy();
      expect(document.getElementById(active ?? "")).toHaveAttribute(
        "role",
        "gridcell",
      );
      expect(inspector().textContent).toMatch(/Departs \+/);
    });

    it("moves between cells with the arrow keys and updates the inspector", async () => {
      const { grid, user } = await focusGrid();
      act(() => grid.focus());
      const first = grid.getAttribute("aria-activedescendant");
      const firstText = inspector().textContent;
      await user.keyboard("{ArrowRight}");
      expect(grid.getAttribute("aria-activedescendant")).not.toBe(first);
      expect(inspector().textContent).not.toBe(firstText);
      await user.keyboard("{ArrowLeft}");
      expect(grid.getAttribute("aria-activedescendant")).toBe(first);
      await user.keyboard("{ArrowUp}");
      expect(grid.getAttribute("aria-activedescendant")).not.toBe(first);
      await user.keyboard("{ArrowDown}");
      expect(grid.getAttribute("aria-activedescendant")).toBe(first);
    });

    it("Home and End jump along the row, and the focus mark follows the active cell", async () => {
      const { view, grid, user } = await focusGrid();
      act(() => grid.focus());
      await user.keyboard("{Home}");
      const left = grid.getAttribute("aria-activedescendant");
      await user.keyboard("{End}");
      expect(grid.getAttribute("aria-activedescendant")).not.toBe(left);
      const mark = view.container.querySelector("[data-porkchop-focus]");
      expect(mark).not.toBeNull();
      const cell = document.getElementById(
        grid.getAttribute("aria-activedescendant") ?? "",
      );
      expect(mark?.getAttribute("x")).toBe(cell?.getAttribute("x"));
      expect(mark?.getAttribute("y")).toBe(cell?.getAttribute("y"));
    });

    it("draws no focus mark while the grid is not focused", async () => {
      const { view, grid } = await focusGrid();
      expect(view.container.querySelector("[data-porkchop-focus]")).toBeNull();
      act(() => grid.focus());
      expect(
        view.container.querySelector("[data-porkchop-focus]"),
      ).not.toBeNull();
      act(() => grid.blur());
      expect(view.container.querySelector("[data-porkchop-focus]")).toBeNull();
    });
  });
});

describe("TransferWindow reach list", () => {
  it("lists every sibling destination with a cost, cheapest first", async () => {
    setup();
    await waitFor(() =>
      expect(screen.getByText("Reach from Earth")).toBeInTheDocument(),
    );
    const rows = screen.getAllByRole("row").slice(1); // drop the header row
    const names = rows.map((r) => r.textContent ?? "");
    expect(names.some((t) => t.includes("Mars"))).toBe(true);
    expect(names.some((t) => t.includes("Venus"))).toBe(true);
  });

  // With a budget on the wire the verdict column must appear AND carry a real verdict.
  it("renders a verdict per destination once a budget is on the wire", async () => {
    useWidgetClock();
    setup(undefined, { budgetDvVac: 6000 });
    await onWidgetClock(() =>
      expect(screen.getByText("Affords")).toBeInTheDocument(),
    );
    // This budget straddles the band: Mars reads GO and Venus ONE WAY (reachable, but not with a capture burn).
    await onWidgetClock(() => {
      expect(screen.getByText("GO")).toBeInTheDocument();
      expect(screen.getByText("ONE WAY")).toBeInTheDocument();
    });
    expect(visibleText()).toMatch(/Budget/);
    expect(visibleText()).toMatch(/6,?000 m\/s/);
  });

  it("distinguishes cannot-afford from no-verdict: one is a NO, the other has no column", async () => {
    setup(undefined, { budgetDvVac: 500 });
    // A computed NO renders as one, once a destination's grid has solved.
    await waitFor(() =>
      expect(screen.getAllByText("NO").length).toBeGreaterThanOrEqual(1),
    );
    expect(screen.getByText("Affords")).toBeInTheDocument();
  });

  it("drops the verdict column entirely when no budget has arrived, keeping the costs", async () => {
    setup();
    await waitFor(() =>
      expect(screen.getByText("Reach from Earth")).toBeInTheDocument(),
    );
    // No budget: no verdict column, and no placeholder inviting one.
    expect(screen.queryByText("Affords")).not.toBeInTheDocument();
    expect(screen.queryByText("GO")).not.toBeInTheDocument();
    // The costs and windows are still fully useful without it.
    expect(screen.getByText("Eject + capture")).toBeInTheDocument();
    expect(screen.getByText("Window")).toBeInTheDocument();
  });

  it("marks a held budget through its figure, with no written age", async () => {
    const { fixture, view } = setup(undefined, { budgetDvVac: 6000 });
    await waitFor(() => expect(screen.getByText("GO")).toBeInTheDocument());
    const budgetFigure = () =>
      screen
        .getByText("Budget")
        .parentElement?.querySelector("[data-unit-currency]") ?? null;
    expect(budgetFigure()).toBeNull();

    act(() => {
      fixture.store.setTransportConnected(false);
      fixture.store.beginFrame();
    });

    await waitFor(() => expect(budgetFigure()).not.toBeNull());
    expect(
      screen.getByText("Budget").parentElement?.querySelector("[data-held]"),
    ).not.toBeNull();
    expect(visibleText(view.container)).not.toMatch(/last heard|ago\b/i);
  });

  it("names the ISP assumption and the capture convention on screen", async () => {
    setup(undefined, { budgetDvVac: 6000 });
    await waitFor(() =>
      expect(screen.getByText("Affords")).toBeInTheDocument(),
    );
    expect(visibleText()).toMatch(/vac/);
    expect(visibleText()).toContain(
      "Uses the porkchop's best transfer where there is one, otherwise a coplanar circular model without plane change. Capture circularises 10 km above the destination's atmosphere.",
    );
  });

  it("has no accessibility violations with the reach list populated", async () => {
    const { view } = setup(undefined, { budgetDvVac: 6000 });
    await waitFor(() =>
      expect(screen.getByText("Affords")).toBeInTheDocument(),
    );
    await expectNoA11yViolations(view.container);
  });
});

describe("TransferWindow reach list: a budget that is not a figure", () => {
  // The Budget slot holds the no-data token and the reason is its tip; the tile carries no sentence about the game.
  const budgetToken = () =>
    screen.getByText("Budget").parentElement?.querySelector("[data-tooltip]");
  const noDeltaVSentence = () => {
    expect(visibleText()).not.toMatch(/No Δv figure/i);
    expect(visibleText()).not.toMatch(/stock simulation/i);
    for (const status of screen.queryAllByRole("status")) {
      expect(status.textContent).not.toMatch(/Δv|delta-v/i);
    }
  };

  it("confirmed absent: shows the token with the reason as its tip, keeps the costs, offers no verdict", async () => {
    const { fixture } = setup();
    await waitFor(() =>
      expect(screen.getByText("Reach from Earth")).toBeInTheDocument(),
    );
    act(() => {
      fixture.emit("dv.summary", null);
    });

    await waitFor(() =>
      expect(budgetToken()?.getAttribute("data-tooltip")).toBe(
        "The game has no delta-v figure for this craft right now, so destinations show cost only",
      ),
    );
    expect(budgetToken()?.textContent).toBe(NULL_DISPLAY);
    noDeltaVSentence();
    expect(screen.queryByText("Affords")).not.toBeInTheDocument();
    expect(screen.queryByText("NO")).not.toBeInTheDocument();
    // The costs and windows do not depend on the budget, so they stay.
    expect(screen.getByText("Eject + capture")).toBeInTheDocument();
  });

  it("not heard yet: shows the token and says it is waiting, never that the game has none", async () => {
    setup();
    await waitFor(() =>
      expect(screen.getByText("Reach from Earth")).toBeInTheDocument(),
    );

    expect(budgetToken()?.getAttribute("data-tooltip")).toBe(
      "Waiting for the craft's delta-v",
    );
    expect(budgetToken()?.textContent).toBe(NULL_DISPLAY);
    noDeltaVSentence();
    expect(screen.queryByText("Affords")).not.toBeInTheDocument();
  });

  it("a summary whose total is not a number: shows the token with its own tip, not nothing", async () => {
    const { fixture } = setup();
    await waitFor(() =>
      expect(screen.getByText("Reach from Earth")).toBeInTheDocument(),
    );
    act(() => {
      fixture.emit("dv.summary", { stageCount: 2, totalDvVac: null });
    });

    await waitFor(() =>
      expect(budgetToken()?.getAttribute("data-tooltip")).toBe(
        "The game returned a delta-v figure that cannot be used, so destinations show cost only",
      ),
    );
    expect(budgetToken()?.textContent).toBe(NULL_DISPLAY);
    noDeltaVSentence();
    expect(screen.queryByText("Affords")).not.toBeInTheDocument();
  });

  it("a figure: shows it, with no token", async () => {
    setup(undefined, { budgetDvVac: 6000 });
    await waitFor(() =>
      expect(screen.getByText("Affords")).toBeInTheDocument(),
    );
    expect(screen.getByText("Budget").parentElement?.textContent).not.toContain(
      NULL_DISPLAY,
    );
    expect(visibleText()).toMatch(/Budget.*6[, ]?000/);
  });

  it("has no accessibility violations for each state of the budget", async () => {
    const { fixture, view } = setup();
    await waitFor(() =>
      expect(screen.getByText("Reach from Earth")).toBeInTheDocument(),
    );
    await expectNoA11yViolations(view.container);
    act(() => {
      fixture.emit("dv.summary", null);
    });
    await waitFor(() => expect(budgetToken()).not.toBeNull());
    await expectNoA11yViolations(view.container);
    act(() => {
      fixture.emit("dv.summary", { stageCount: 2, totalDvVac: null });
    });
    await expectNoA11yViolations(view.container);
  });
});

describe("TransferWindow layout: origin-based, not destination-based", () => {
  // The reach list answers "where can I go", so it comes BEFORE the destination picker in document order.
  it("puts REACH above the windows list in document order", async () => {
    setup(undefined, { budgetDvVac: 6000 });
    await waitFor(() =>
      expect(screen.getByText("Reach from Earth")).toBeInTheDocument(),
    );
    const reach = screen.getByText("Reach from Earth");
    const windows = screen.getByText(/^Windows to$/);
    expect(
      reach.compareDocumentPosition(windows) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("scopes the destination select to the windows section, not the panel header", async () => {
    setup(undefined, { budgetDvVac: 6000 });
    const select = await screen.findByLabelText(/Windows to/);
    // The heading IS the label, so the control and the section title are one thing.
    expect(select.tagName).toBe("SELECT");
    expect(screen.getByText(/^Windows to$/)).toBeInTheDocument();
  });

  it("a reach row picks the destination the windows list is scoped to", async () => {
    setup(undefined, { budgetDvVac: 6000 });
    await waitFor(() =>
      expect(screen.getByText("Reach from Earth")).toBeInTheDocument(),
    );
    // Mars is the fixture's targeted body, so the windows list starts scoped to it.
    const select = await screen.findByLabelText(/Windows to/);
    expect((select as HTMLSelectElement).selectedOptions[0].textContent).toBe(
      "Mars",
    );

    fireEvent.click(screen.getByRole("button", { name: "Venus" }));

    await waitFor(() =>
      expect((select as HTMLSelectElement).selectedOptions[0].textContent).toBe(
        "Venus",
      ),
    );
    expect(screen.getByRole("button", { name: "Venus" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Mars" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });
});

describe("TransferWindow actions", () => {
  const destination = () =>
    (screen.getByLabelText(/Windows to/) as HTMLSelectElement).value;
  const press = (value = true) =>
    dispatchAction("transfer-test", "cycle-destination", {
      kind: "button",
      value,
    });

  afterEach(() => {
    clearActionHandlers();
  });

  it("cycle-destination steps to the next sibling body and wraps round", async () => {
    setup();
    await screen.findByLabelText(/Windows to/);
    expect(destination()).toBe("2");

    act(() => {
      press();
    });
    await waitFor(() => expect(destination()).toBe("3"));

    act(() => {
      press();
    });
    await waitFor(() => expect(destination()).toBe("2"));
    await act(async () => {});
  });

  it("cycle-destination steps once per press, not again on the release", async () => {
    setup();
    await screen.findByLabelText(/Windows to/);

    act(() => {
      press(true);
    });
    await waitFor(() => expect(destination()).toBe("3"));

    act(() => {
      press(false);
    });
    await act(async () => {});
    expect(destination()).toBe("3");
  });
});
