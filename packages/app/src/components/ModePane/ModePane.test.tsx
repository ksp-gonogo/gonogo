import { CORE_UPLINK_CLIENT, registerAugment } from "@ksp-gonogo/core";
import { setModeLayer } from "@ksp-gonogo/sitrep-client";
import type {
  ModeDefinition,
  ModeSectionProps,
  ModeTimeline,
} from "@ksp-gonogo/sitrep-sdk";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GRID_GAP } from "../Dashboard/gridMetrics";
import { ModePane } from "./ModePane";

/** The work under way the test plan section reports beside its verdict, or none. */
let progress: string | undefined;
/** The test plan section's verdict. */
let verdict = "Fails at step 3";

function Plan({ reportStatus }: ModeSectionProps) {
  useEffect(
    () =>
      reportStatus({
        label: verdict,
        tone: "nogo",
        ...(progress !== undefined ? { progress } : {}),
      }),
    [reportStatus],
  );
  return <p>Steps here</p>;
}

for (const mode of ["planning", "live"] as const) {
  registerAugment({
    id: `test-plan.${mode}`,
    augments: `mode-sections.${mode}`,
    label: "Test Plan",
    component: Plan,
  });
}

registerAugment({
  id: "test-boot",
  augments: "mode-sections.planning",
  label: "Test Boot",
  priority: 10,
  component: () => <p>boot/ascent.ks</p>,
});

const DESIGN: ModeDefinition = {
  id: "planning",
  name: "Planning",
  useActive: () => true,
  useTimeline: () => undefined,
  noTimeline: "No predicted run",
};

const DEFAULT: ModeDefinition = {
  id: "live",
  name: "Default",
  useActive: () => true,
};

const REPLAY: ModeDefinition = {
  id: "replay",
  name: "Replay",
  useActive: () => true,
};

function mockWidth(narrow: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: narrow,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

afterEach(() => {
  progress = undefined;
  verdict = "Fails at step 3";
  vi.unstubAllGlobals();
  localStorage.clear();
});

function renderPane(mode: ModeDefinition) {
  return render(
    <ModalProvider>
      <ModePane mode={mode} title="Mun Hopper rev 15" />
    </ModalProvider>,
  );
}

describe("ModePane", () => {
  it("starts level with the first tile row: the grid's own top inset under the grid, none under the list", () => {
    mockWidth(false);
    const wide = renderPane(DESIGN);
    expect(
      wide.container.querySelector<HTMLElement>("[data-mode]")?.style.cssText,
    ).toContain(`--mode-tiles-inset: ${GRID_GAP}px`);
    wide.unmount();
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("pointer: coarse"),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const list = renderPane(DESIGN);
    expect(
      list.container.querySelector<HTMLElement>("[data-mode]")?.style.cssText,
    ).toContain("--mode-tiles-inset: 0px");
  });

  it("follows the header as the page scrolls without restyling the page or the pane's sections", async () => {
    mockWidth(false);
    const header = document.createElement("div");
    header.setAttribute("data-app-header", "");
    let bottom = 48;
    header.getBoundingClientRect = () => ({ bottom }) as DOMRect;
    document.body.append(header);
    try {
      const { container } = renderPane(DESIGN);
      const placed = () =>
        [...document.querySelectorAll<HTMLElement>("*")].filter(
          (el) => el.style.getPropertyValue("--mode-top") !== "",
        );
      const pieces = [
        ...container.querySelectorAll<HTMLElement>("[data-under-header]"),
      ];
      expect(pieces).toHaveLength(5);
      expect(placed()).toEqual(pieces);
      bottom = 12;
      fireEvent.scroll(window);
      await waitFor(() =>
        expect(pieces[0].style.getPropertyValue("--mode-top")).toBe("12px"),
      );
      expect(placed()).toEqual(pieces);
      expect(
        [...document.querySelectorAll("style")]
          .map((style) => style.textContent)
          .join(""),
      ).toMatch(/@property --mode-top\s*\{[^}]*inherits:\s*false/);
    } finally {
      header.remove();
    }
  });

  it("docks every section of the mode at the side on a wide screen, with no row for the pane's own name above them", async () => {
    mockWidth(false);
    const { container } = renderPane(DESIGN);
    expect(
      screen.getByRole("complementary", { name: "Mun Hopper rev 15 pane" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Mun Hopper rev 15")).toBeNull();
    expect(
      screen.getByRole("heading", { name: /Test Plan/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: /Test Boot/ }),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Fails at step 3")).toHaveLength(1);
    await expectNoA11yViolations(container);
  });

  it("gives a section that reports a verdict its second heading row even when it reports no detail", () => {
    mockWidth(false);
    renderPane(DESIGN);
    const heading = screen.getByRole("heading", { name: /Test Plan/ });
    // The title, the verdict and the detail row, which is there empty so the heading's height does not depend on the plan.
    expect(heading.children).toHaveLength(3);
    expect(heading.lastElementChild).toBeEmptyDOMElement();
    const bare = screen.getByRole("heading", { name: /Test Boot/ });
    expect(bare.children).toHaveLength(1);
  });

  it("puts the work under way in the heading's badge slot, ahead of the verdict, and shows nothing there while there is none", () => {
    mockWidth(false);
    progress = "Simulating 3 %";
    const { unmount } = renderPane(DESIGN);
    const heading = screen.getByRole("heading", { name: /Test Plan/ });
    const chip = heading.querySelector("[data-progress]");
    expect(chip).toHaveTextContent("Simulating 3 %");
    expect(chip?.parentElement).toHaveAttribute("data-status");
    expect(chip?.nextElementSibling).toHaveTextContent("Fails at step 3");
    unmount();
    progress = "";
    renderPane(DESIGN);
    expect(
      screen
        .getByRole("heading", { name: /Test Plan/ })
        .querySelector("[data-progress]"),
    ).toBeNull();
  });

  it("draws no badge for a section that reports no state in words, and keeps its detail row", () => {
    mockWidth(false);
    verdict = "";
    renderPane(DESIGN);
    const heading = screen.getByRole("heading", { name: /Test Plan/ });
    expect(heading.querySelector("[data-status]")).toBeEmptyDOMElement();
    expect(heading.children).toHaveLength(3);
  });

  it("gives no place to work under way for a section that reports none", () => {
    mockWidth(false);
    progress = undefined;
    renderPane(DESIGN);
    const heading = screen.getByRole("heading", { name: /Test Plan/ });
    expect(heading.querySelector("[data-progress]")).toBeNull();
  });

  it("keeps the Timeline on screen in planning mode, saying so while there is no run", () => {
    mockWidth(false);
    renderPane(DESIGN);
    const bar = screen.getByRole("region", { name: "Timeline" });
    expect(bar).toHaveTextContent("No predicted run");
  });

  it("shows no Timeline for a live flight, and a Timeline with no pane for a recording", () => {
    mockWidth(false);
    const { unmount } = renderPane(DEFAULT);
    expect(screen.queryByRole("region", { name: "Timeline" })).toBeNull();
    unmount();
    const seek = vi.fn();
    const recording: ModeTimeline = {
      start: 100,
      end: 254,
      at: 161,
      seek,
      playback: {
        playing: false,
        rate: 1,
        rates: [1, 2],
        play: () => {},
        pause: () => {},
        setRate: () => {},
        exit: () => {},
      },
    };
    renderPane({ ...REPLAY, useTimeline: () => recording });
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(screen.getByRole("button", { name: /Exit replay/ })).toBeVisible();
    fireEvent.change(screen.getByRole("slider", { name: "Timeline" }), {
      target: { value: "200" },
    });
    expect(seek).toHaveBeenLastCalledWith(200);
  });

  it("gives the default mode a pane once a section is bound to its slot", () => {
    mockWidth(false);
    renderPane(DEFAULT);
    expect(
      screen.getByRole("complementary", { name: "Mun Hopper rev 15 pane" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Timeline" })).toBeNull();
  });

  it("shows only the sections bound to the mode's slot", () => {
    mockWidth(false);
    renderPane(DEFAULT);
    expect(
      screen.getByRole("heading", { name: /Test Plan/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /Test Boot/ })).toBeNull();
  });

  it("draws nothing for a mode with no pane and no Timeline", () => {
    mockWidth(false);
    const { container } = renderPane(REPLAY);
    expect(container).toBeEmptyDOMElement();
  });

  it("has no control to close or collapse it on a wide screen", () => {
    mockWidth(false);
    renderPane(DESIGN);
    expect(
      screen.queryByRole("button", { name: /collapse|close|open/i }),
    ).toBeNull();
  });

  it("is a bottom sheet on a phone, minimised to its title row and Timeline until lifted", () => {
    mockWidth(true);
    renderPane(DESIGN);
    expect(screen.getByText("Mun Hopper rev 15")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Timeline" })).toBeVisible();
    expect(screen.getByText("Steps here")).not.toBeVisible();
    // The state shows once on screen: on the minimised sheet's title row.
    const shown = screen
      .getAllByText("Fails at step 3")
      .filter((el) => el.closest("[hidden]") === null);
    expect(shown).toHaveLength(1);
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Raise pane" }));
    });
    expect(screen.getByText("Steps here")).toBeInTheDocument();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Raise pane" }));
    });
    expect(
      screen.getAllByRole("button", { name: "Lower pane" }).length,
    ).toBeGreaterThan(0);
  });
});

describe("a pane led by one section", () => {
  it("draws the lead first under its own heading, and every other section in one tab group below it", async () => {
    mockWidth(false);
    render(
      <ModalProvider>
        <ModePane
          mode={DESIGN}
          title="Mun Hopper rev 15"
          lead="test-plan.planning"
        />
      </ModalProvider>,
    );
    const lead = screen.getByRole("region", { name: "Test Plan" });
    expect(lead.textContent).toContain("Steps here");
    const tabs = screen.getByRole("tablist", { name: "More sections" });
    const named = [...tabs.querySelectorAll('[role="tab"]')].map(
      (t) => t.textContent,
    );
    expect(named).toContain("Test Boot");
    expect(named).not.toContain("Test Plan");
    fireEvent.click(screen.getByRole("tab", { name: "Test Boot" }));
    expect(screen.getByText("boot/ascent.ks")).toBeTruthy();
    /* The lead comes before the group in the pane's order. */
    expect(
      lead.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await act(async () => {});
  });

  it("lets only the lead give way, so a lead taller than the pane leaves the tab group its height and the group fills the rest", async () => {
    mockWidth(false);
    const { container } = render(
      <ModalProvider>
        <ModePane
          mode={DESIGN}
          title="Mun Hopper rev 15"
          lead="test-plan.planning"
        />
      </ModalProvider>,
    );
    const tabs = screen.getByRole("tablist", { name: "More sections" });
    const lead = screen.getByRole("region", { name: "Test Plan" });
    const led = container.querySelector('[data-grouped="true"]');
    const boxes = [...(led?.children ?? [])];
    const group = boxes.find((box) => box.contains(tabs));
    const leading = boxes.find((box) => box.contains(lead));
    if (!group || !leading) throw new Error("the pane has no lead and group");
    expect(getComputedStyle(group).flexShrink).toBe("0");
    expect(getComputedStyle(group).flexGrow).toBe("1");
    expect(getComputedStyle(group).minHeight).toBe("40%");
    expect(getComputedStyle(leading).flexShrink).toBe("1");
    await act(async () => {});
  });
});

describe("whole-plan figures in a planning pane", () => {
  it("add one tab a contributed category after the other sections", async () => {
    CORE_UPLINK_CLIENT.registerContribution({
      id: "test-plan-figures",
      contributes: "flight-plan.plan-figures",
      compute: () => [
        {
          category: "Guidance",
          subject: "signal",
          series: [
            {
              id: "signal",
              label: "Signal",
              source: { topic: "vessel.comms", field: "signal" },
            },
          ],
        },
      ],
    });
    mockWidth(false);
    render(
      <ModalProvider>
        <ModePane
          mode={DESIGN}
          title="Mun Hopper rev 15"
          lead="test-plan.planning"
        />
      </ModalProvider>,
    );
    const tabs = screen.getByRole("tablist", { name: "More sections" });
    const named = [...tabs.querySelectorAll('[role="tab"]')].map(
      (t) => t.textContent,
    );
    expect(named.at(-1)).toBe("Guidance");
    expect(named.indexOf("Test Boot")).toBeLessThan(named.indexOf("Guidance"));
    await act(async () => {});
  });

  it("leaves out a category tab when a section already has the category's name, which the section draws itself", async () => {
    CORE_UPLINK_CLIENT.registerContribution({
      id: "test-plan-figures-named",
      contributes: "flight-plan.plan-figures",
      compute: () => [
        {
          category: "Test Boot",
          subject: "boot",
          series: [
            {
              id: "boot",
              label: "Boot",
              source: { topic: "vessel.comms", field: "signal" },
            },
          ],
        },
      ],
    });
    mockWidth(false);
    render(
      <ModalProvider>
        <ModePane
          mode={DESIGN}
          title="Mun Hopper rev 15"
          lead="test-plan.planning"
        />
      </ModalProvider>,
    );
    const tabs = screen.getByRole("tablist", { name: "More sections" });
    const named = [...tabs.querySelectorAll('[role="tab"]')].map(
      (t) => t.textContent,
    );
    expect(named.filter((n) => n === "Test Boot")).toHaveLength(1);
    await act(async () => {});
  });
});

describe("a pane whose section reports a new status", () => {
  it("leaves the other sections as they were", () => {
    mockWidth(false);
    let renders = 0;
    let flip: (label: string) => void = () => {};
    registerAugment({
      id: "test-status-count.planning",
      augments: "mode-sections.planning",
      label: "Test Status Count",
      priority: 21,
      component: () => {
        renders++;
        return <p>other section</p>;
      },
    });
    registerAugment({
      id: "test-status-flip.planning",
      augments: "mode-sections.planning",
      label: "Test Status Flip",
      priority: 22,
      component: ({ reportStatus }: ModeSectionProps) => {
        flip = (label) => reportStatus({ label, tone: "neutral" });
        return <p>flips</p>;
      },
    });
    renderPane(DESIGN);
    act(() => flip("Simulating 1%"));
    const before = renders;
    act(() => flip("Simulating 2%"));
    act(() => flip("Simulating 3%"));
    expect(renders - before).toBe(0);
  });
});

describe("a pane whose layer is sent again", () => {
  it("leaves its sections as they were while the bands are the same, and draws them again when a band moves", () => {
    mockWidth(false);
    let renders = 0;
    registerAugment({
      id: "test-count.planning",
      augments: "mode-sections.planning",
      label: "Test Count",
      priority: 20,
      component: () => {
        renders++;
        return <p>counted</p>;
      },
    });
    const layer = (hi: number) => ({
      mode: "planning" as const,
      entry: 1,
      modelled: true,
      frames: [],
      revision: 1,
      bands: [
        { startUt: 0, endUt: 10, tone: "caution" as const, label: String(hi) },
      ],
    });
    renderPane(DESIGN);
    act(() => setModeLayer(layer(1) as never));
    const before = renders;
    act(() => setModeLayer(layer(1) as never));
    expect(renders - before).toBe(0);
    act(() => setModeLayer(layer(2) as never));
    expect(renders - before).toBeGreaterThan(0);
    act(() => setModeLayer(undefined));
  });
});
