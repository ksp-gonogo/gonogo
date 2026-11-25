import {
  CommandErrorCode,
  railTagsForCommand,
  railTagsForControlAxis,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { act, fireEvent, render, screen } from "@ksp-gonogo/sitrep-sdk/testing";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emittedRuleFor } from "../test/emittedRule";
import {
  type CommandHandle,
  createDelayRailStore,
  DelayRailContext,
} from "./DelayRailContext";
import { PanelDelayRail } from "./PanelDelayRail";
import { SETTLE_FADE_MS } from "./settle";
import type { InFlightCommandLike } from "./toInFlightListItems";

// The rail axes come from the production derivations, so the fixtures follow them rather than asserting stale literals.
const RAIL_DISCRETE = railTagsForCommand("vessel.control.setSasMode");
const RAIL_CONTINUOUS = railTagsForControlAxis("vessel.control.setAxes");

const IN_FLIGHT: InFlightCommandLike[] = [
  {
    id: "a",
    label: "Launch",
    command: "ksp.launch",
    reachEtaSeconds: 5,
    replyEtaSeconds: 9,
    predictedPhase: "in-transit",
  },
];

function handle(id: string): CommandHandle {
  return {
    id,
    inFlight: IN_FLIGHT,
    tags: RAIL_DISCRETE,
    effectiveDelaySeconds: 5,
  };
}

/** The rail's off-screen announcer, a bare `aria-live` region. */
function railAnnouncer(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-live-region]");
}

/** The rail box around the disclosure button, which carries the grow state. */
function railOf(btn: HTMLElement): HTMLElement {
  return btn.closest("[data-panel-rail]") as HTMLElement;
}

/** The pinned rail's collapse hint, its one pointer target. */
function collapseHint(container: HTMLElement): HTMLElement {
  return container.querySelector(
    "[data-panel-rail] button > span",
  ) as HTMLElement;
}

/** The rail with a store above it, which is all it needs. */
function inPanel(rail: JSX.Element, store = createDelayRailStore()) {
  return render(
    <DelayRailContext.Provider value={store}>{rail}</DelayRailContext.Provider>,
  );
}

describe("PanelDelayRail", () => {
  it("renders the delay UI for an active handle in context", () => {
    const store = createDelayRailStore();
    store.register(handle("cmd"));
    const { container } = inPanel(<PanelDelayRail />, store);
    // The rail renders a discrete handle as the glow-band strip, not the monospace list.
    expect(
      container.querySelector('[aria-label^="In-flight commands"]'),
    ).not.toBeNull();
    expect(container.querySelector('[data-role="glow"]')).not.toBeNull();
  });

  it("renders the rail chrome strip element for an active handle", () => {
    const store = createDelayRailStore();
    store.register(handle("cmd"));
    const { container } = inPanel(<PanelDelayRail />, store);
    expect(container.querySelector("[data-panel-rail]")).not.toBeNull();
  });

  it("has no axe violations with an active handle", async () => {
    const store = createDelayRailStore();
    store.register(handle("cmd"));
    const { container } = inPanel(<PanelDelayRail />, store);
    await expectNoA11yViolations(container);
  });

  it("announces an outcome that arrives after the command registered, in a region that was already there", () => {
    const store = createDelayRailStore();
    store.register(handle("cmd"));
    inPanel(<PanelDelayRail />, store);
    const announcer = railAnnouncer();
    expect(announcer).toBeEmptyDOMElement();

    act(() => {
      store.update("cmd", {
        ...handle("cmd"),
        inFlight: [],
        losses: [{ id: "cmd-l0", command: "vessel.control.setRcs", label: "" }],
      });
    });

    expect(railAnnouncer()).toBe(announcer);
    expect(announcer).toHaveTextContent(/no reply\. May have run\./);
    expect(announcer).toHaveAttribute("aria-atomic", "false");
  });

  it("gives a widget that commands nothing no announcer", () => {
    inPanel(<PanelDelayRail />);
    expect(railAnnouncer()).toBeNull();
  });

  it("does not tell assistive tech the rail expanded when a hover only previews it", async () => {
    const user = userEvent.setup();
    const store = createDelayRailStore();
    store.register(handle("cmd"));
    inPanel(<PanelDelayRail />, store);
    const btn = screen.getByRole("button", { name: /signal-delay detail/i });
    await user.hover(btn);
    expect(railOf(btn)).toHaveAttribute("data-grown", "true");
    expect(btn).toHaveAttribute("aria-expanded", "false");
  });

  it("has no axe violations grown with a command in flight", async () => {
    const user = userEvent.setup();
    const store = createDelayRailStore();
    store.register(handle("cmd"));
    const { container } = inPanel(<PanelDelayRail />, store);
    await user.click(
      screen.getByRole("button", { name: /signal-delay detail/i }),
    );
    expect(
      railOf(screen.getByRole("button", { name: /signal-delay detail/i })),
    ).toHaveAttribute("data-grown", "true");
    await expectNoA11yViolations(container);
  });

  it("renders no rail chrome when no handles are active (the band stands empty)", () => {
    const { container } = inPanel(<PanelDelayRail />);
    expect(container.querySelector("[data-panel-rail]")).toBeNull();
    expect(
      container.querySelector('[aria-label="In-flight commands"]'),
    ).toBeNull();
  });

  it("renders nothing for a registered but idle/instant handle (empty inFlight, nothing to draw)", () => {
    // An idle command registers but its CommandDelay would draw nothing, so the rail stays absent.
    const store = createDelayRailStore();
    store.register({
      id: "instant",
      inFlight: [],
      tags: RAIL_DISCRETE,
      effectiveDelaySeconds: 0,
    });
    const { container } = inPanel(<PanelDelayRail />, store);
    expect(container.querySelector("[data-panel-rail]")).toBeNull();
  });

  it("renders nothing for a delayed stream handle with no buffers to draw", () => {
    // A stream-shaped command with no `streams` draws nothing, so the rail must not mount around it.
    const store = createDelayRailStore();
    store.register({
      id: "bufferless-stream",
      inFlight: [],
      tags: RAIL_CONTINUOUS,
      effectiveDelaySeconds: 1.6,
    });
    const { container } = inPanel(<PanelDelayRail />, store);
    expect(container.querySelector("[data-panel-rail]")).toBeNull();
  });

  /*
   * The band is the widget's, not the traffic's. jsdom runs no layout, so the
   * reservation is pinned structurally: the box is there with no chrome in it,
   * in normal flow, pulled up into the container's inset by exactly the band.
   */
  describe("the band is reserved, not taken", () => {
    function railButton(): HTMLButtonElement {
      return screen.getByRole("button", {
        name: /signal-delay detail/i,
      }) as HTMLButtonElement;
    }

    it("stands the band up for a widget with nothing in flight at all", () => {
      const { container } = inPanel(<PanelDelayRail />);
      // The band with no rail chrome inside it.
      expect(container.querySelector("[data-panel-rail-frame]")).not.toBeNull();
      expect(container.querySelector("[data-panel-rail]")).toBeNull();
    });

    it("costs the panel nothing collapsed: it pulls up into the container's inset by exactly the band", () => {
      const { container } = inPanel(<PanelDelayRail />);
      const frame = container.querySelector(
        "[data-panel-rail-frame]",
      ) as HTMLElement;
      const style = getComputedStyle(frame);
      // Reserved, not taken: the box is the band tall and sits in room the container already made.
      expect(style.minHeight).toContain("--panel-rail-band");
      expect(style.marginTop).toContain("--panel-rail-band");
    });

    it("keeps the collapsed rail in normal flow inside that band, covering nothing", () => {
      const store = createDelayRailStore();
      store.register(handle("cmd"));
      inPanel(<PanelDelayRail />, store);
      // Not `absolute`: an out-of-flow band would draw over the sticky header and take its clicks.
      expect(getComputedStyle(railOf(railButton())).position).toBe("relative");
    });

    it("stays opaque with an empty band outside a tiny panel, unlike the `tiny` case below", () => {
      const { container } = inPanel(<PanelDelayRail />);
      const frame = container.querySelector(
        "[data-panel-rail-frame]",
      ) as HTMLElement;
      expect(emittedRuleFor(frame)).toContain(
        "background:var(--color-surface-panel)",
      );
    });

    it("paints no background for a tiny panel's empty band, so nothing covers the panel's own focus ring", () => {
      const { container } = inPanel(<PanelDelayRail tiny />);
      const frame = container.querySelector(
        "[data-panel-rail-frame]",
      ) as HTMLElement;
      expect(emittedRuleFor(frame)).toContain("background:transparent");
    });

    it("still paints the opaque backing in a tiny panel once it has real content to protect", () => {
      const store = createDelayRailStore();
      store.register(handle("cmd"));
      const { container } = inPanel(<PanelDelayRail tiny />, store);
      const frame = container.querySelector(
        "[data-panel-rail-frame]",
      ) as HTMLElement;
      expect(emittedRuleFor(frame)).toContain(
        "background:var(--color-surface-panel)",
      );
    });
  });

  describe("pin-to-grow (v4)", () => {
    function railButton(): HTMLButtonElement {
      return screen.getByRole("button", {
        name: /signal-delay detail/i,
      }) as HTMLButtonElement;
    }

    it("is a disclosure button, collapsed by default, showing the rail summary not the detail list", () => {
      const store = createDelayRailStore();
      store.register(handle("cmd"));
      const { container } = inPanel(<PanelDelayRail />, store);
      const btn = railButton();
      expect(btn).toHaveAttribute("aria-expanded", "false");
      expect(railOf(btn)).toHaveAttribute("data-pinned", "false");
      // Collapsed = the grazing-glow summary, not the detail list.
      expect(container.querySelector('[data-role="glow"]')).not.toBeNull();
      expect(container.textContent).not.toContain("Launch");
    });

    it("pins on activation and grows the detail IN PLACE (the inline list), unpins on Escape", async () => {
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register(handle("cmd"));
      const { container } = inPanel(<PanelDelayRail />, store);
      const btn = railButton();

      await user.click(btn);
      expect(btn).toHaveAttribute("aria-expanded", "true");
      // Grown: the queue square opens below, and the mark stays on the top edge.
      expect(container.querySelectorAll('[data-role="glow"]')).toHaveLength(1);
      // The command's label rides the queue square's accessible name.
      expect(container.querySelector('[aria-label*="Launch"]')).not.toBeNull();
      expect(container.querySelector("[data-delay-float]")).toBeNull();

      await user.keyboard("{Escape}");
      expect(btn).toHaveAttribute("aria-expanded", "false");
      expect(container.querySelector('[data-role="glow"]')).not.toBeNull();
      expect(btn).toHaveFocus();
    });

    it("names the commands in flight on the closed rail's button, and on each mark once opened", async () => {
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register(handle("cmd"));
      const { container } = inPanel(<PanelDelayRail />, store);
      const btn = railButton();
      expect(btn).toHaveAttribute("data-tooltip", "In flight: Launch");

      await user.click(btn);
      const mark = screen.getByRole("img", { name: "Launch, in transit" });
      expect(mark).toHaveAttribute("tabindex", "0");
      expect(mark).toHaveAttribute("data-tooltip", "Launch, in transit");
      expect(container.querySelectorAll("[data-command-list]")).toHaveLength(1);
    });

    it("re-activating collapses it again (toggle)", async () => {
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register(handle("cmd"));
      inPanel(<PanelDelayRail />, store);
      const btn = railButton();
      await user.click(btn);
      expect(btn).toHaveAttribute("aria-expanded", "true");
      await user.keyboard("{Enter}");
      expect(btn).toHaveAttribute("aria-expanded", "false");
    });

    it("controls a detail region beside it, so the expanded contents are not button label text", async () => {
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register(handle("cmd"));
      inPanel(<PanelDelayRail />, store);
      const btn = railButton();
      await user.click(btn);

      const detailId = btn.getAttribute("aria-controls");
      expect(detailId).toBeTruthy();
      const detail = document.getElementById(detailId as string);
      expect(detail).not.toBeNull();
      const square = detail?.querySelector('[aria-label*="Launch"]');
      expect(square).not.toBeNull();
      expect(btn.contains(square as Element)).toBe(false);
      expect(btn).toHaveAccessibleName("Signal-delay detail");
    });

    it("stays pinned when the expanded detail itself is clicked", async () => {
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register(handle("cmd"));
      const { container } = inPanel(<PanelDelayRail />, store);
      const btn = railButton();
      await user.click(btn);

      await user.click(
        container.querySelector('[aria-label*="Launch"]') as HTMLElement,
      );
      expect(btn).toHaveAttribute("aria-expanded", "true");
      expect(railOf(btn)).toHaveAttribute("data-grown", "true");
    });

    it("un-pins from the collapse hint", async () => {
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register(handle("cmd"));
      const { container } = inPanel(<PanelDelayRail />, store);
      const btn = railButton();
      await user.click(btn);

      await user.click(collapseHint(container));
      expect(btn).toHaveAttribute("aria-expanded", "false");
    });

    it("shows a sighted arrow-only collapse hint while pinned, hidden again once un-pinned; aria-expanded carries the state for assistive tech", async () => {
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register(handle("cmd"));
      const { container } = inPanel(<PanelDelayRail />, store);
      const btn = railButton();

      expect(collapseHint(container)).not.toBeVisible();

      await user.click(btn);
      const hint = collapseHint(container);
      expect(hint).toBeVisible();
      expect(hint).toHaveAttribute("aria-hidden", "true");
      expect(hint.textContent).toBe("▲");

      await user.keyboard("{Enter}");
      expect(collapseHint(container)).not.toBeVisible();
    });

    it("un-pinning via click suppresses the CSS hover-preview immediately (data-suppress-hover), the pointer having never left", async () => {
      // Un-pinning with the pointer still resting on the rail must not leave it stuck open; jsdom sees only the attribute.
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register(handle("cmd"));
      const { container } = inPanel(<PanelDelayRail />, store);
      const btn = railButton();

      await user.click(btn); // pin
      expect(railOf(btn)).toHaveAttribute("data-suppress-hover", "false");

      await user.click(collapseHint(container)); // un-pin, pointer still over the rail
      expect(railOf(btn)).toHaveAttribute("data-pinned", "false");
      expect(railOf(btn)).toHaveAttribute("data-suppress-hover", "true");
      expect(collapseHint(container)).not.toBeVisible();
    });

    it("clears the hover-preview suppression on the pointer's next genuine entry, not on its exit", async () => {
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register(handle("cmd"));
      const { container } = inPanel(<PanelDelayRail />, store);
      const btn = railButton();

      await user.click(btn);
      await user.click(collapseHint(container));
      expect(railOf(btn)).toHaveAttribute("data-suppress-hover", "true");

      await user.unhover(btn);
      // Only a fresh entry clears it, never leaving.
      expect(railOf(btn)).toHaveAttribute("data-suppress-hover", "true");

      await user.hover(btn);
      expect(railOf(btn)).toHaveAttribute("data-suppress-hover", "false");
    });

    it("has no axe violations while pinned/grown", async () => {
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register(handle("cmd"));
      const { container } = inPanel(<PanelDelayRail />, store);
      await user.click(railButton());
      await expectNoA11yViolations(container);
    });

    it("draws the graph's T and 2T marks and zone labels over command presses when opened, and none on the closed strip", async () => {
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register(handle("press"));
      const { container } = inPanel(<PanelDelayRail />, store);
      expect(container.querySelectorAll("[data-divider]")).toHaveLength(0);
      await user.click(railButton());
      const marks = Array.from(container.querySelectorAll("[data-divider]"));
      expect(marks.map((m) => m.getAttribute("data-divider"))).toEqual([
        "t",
        "2t",
      ]);
      expect(marks.every((m) => m.closest("svg"))).toBe(true);
      expect(container.textContent).toContain("outgoing");
      expect(container.textContent).toContain("confirmed");
      expect(container.querySelector("[data-command-list] svg")).toBeNull();
    });

    it("pinned with a stream AND a multi-command discrete handle grows every command", async () => {
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register({
        id: "stream",
        inFlight: [],
        tags: RAIL_CONTINUOUS,
        effectiveDelaySeconds: 1.6,
        streams: [
          {
            id: "throttle",
            label: "Throttle",
            oneWaySeconds: 1.6,
            inTransit: [{ age: 0, value: 0.5 }],
            echo: [],
            current: 0.5,
            tags: RAIL_CONTINUOUS,
          },
        ],
      });
      store.register({
        id: "discrete",
        inFlight: [
          { ...IN_FLIGHT[0], id: "d1", label: "SAS Prograde" },
          { ...IN_FLIGHT[0], id: "d2", label: "Stage" },
        ],
        tags: RAIL_DISCRETE,
        effectiveDelaySeconds: 3,
      });
      const { container } = inPanel(<PanelDelayRail />, store);
      await user.click(railButton());
      // Both discrete commands render as queue squares, labels on their accessible names.
      const labels = Array.from(
        container.querySelectorAll('[role="listitem"][data-phase]'),
      ).map((t) => t.getAttribute("aria-label") ?? "");
      expect(labels.some((l) => l.includes("SAS Prograde"))).toBe(true);
      expect(labels.some((l) => l.includes("Stage"))).toBe(true);
    });
  });

  const refusal = (id: string) => ({
    id,
    errorCode: CommandErrorCode.AlreadyAtMaximum,
    command: "career.facility.upgrade",
    args: { facilityId: "LaunchPad" },
    breach: {
      facility: "LaunchPad",
      facilityName: "Launch Pad",
      facilityLevel: value("ratio", 1),
      quantity: "tier",
      limit: 3,
      actual: 3,
      unit: "count",
    },
  });

  function refusedHandle(
    id: string,
    count: number,
    dismiss?: (id: string) => void,
  ): CommandHandle {
    return {
      id,
      // Nothing in flight: a refusal is terminal.
      inFlight: [],
      tags: RAIL_DISCRETE,
      effectiveDelaySeconds: 5,
      refusals: Array.from({ length: count }, (_, i) => refusal(`${id}-r${i}`)),
      dismiss,
    };
  }

  describe("a command the game refused", () => {
    it("mounts the rail for a handle carrying only refusals", () => {
      const store = createDelayRailStore();
      store.register(refusedHandle("cmd", 1));
      const { container } = inPanel(<PanelDelayRail />, store);
      expect(container.querySelector("[data-panel-rail]")).not.toBeNull();
    });

    it("says how many failed in the collapsed strip, singular and plural", () => {
      const store = createDelayRailStore();
      store.register(refusedHandle("one", 1));
      const { unmount } = inPanel(<PanelDelayRail />, store);
      expect(screen.getByText("1 command failed")).toBeTruthy();
      unmount();

      const many = createDelayRailStore();
      many.register(refusedHandle("three", 3));
      inPanel(<PanelDelayRail />, many);
      expect(screen.getByText("3 commands failed")).toBeTruthy();
    });

    it("writes the count in a short form in a tiny panel, where the sentence would leave the tile", () => {
      const store = createDelayRailStore();
      store.register(refusedHandle("three", 3));
      inPanel(<PanelDelayRail tiny />, store);
      expect(screen.getByText("3 failed")).toBeTruthy();
      expect(screen.queryByText("3 commands failed")).toBeNull();
    });

    it("draws the count in the warning colour made for text on the panel, not the one made for text on amber", () => {
      const store = createDelayRailStore();
      store.register(refusedHandle("one", 1));
      inPanel(<PanelDelayRail />, store);
      const rule = emittedRuleFor(screen.getByText("1 command failed"));
      expect(rule).toContain("var(--color-warn-text)");
    });

    it("stands the collapsed strip the whole band tall, so the count centres in the band instead of hugging the panel's top edge", () => {
      const store = createDelayRailStore();
      store.register(refusedHandle("cmd", 1));
      const { container } = inPanel(<PanelDelayRail />, store);
      const rail = container.querySelector("[data-panel-rail]") as HTMLElement;
      expect(emittedRuleFor(rail)).toContain(
        "min-height:var(--panel-rail-band)",
      );
    });

    it("stays open while the pointer moves from the strip onto the refusal list", async () => {
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register(refusedHandle("cmd", 1));
      inPanel(<PanelDelayRail />, store);
      const btn = screen.getByRole("button", { name: "Signal-delay detail" });

      await user.hover(btn);
      expect(railOf(btn)).toHaveAttribute("data-grown", "true");
      const sentence = screen.getByText(
        "Upgrade Launch Pad refused: it is already at tier 3 of 3.",
        { ignore: "script, style, [data-live-region] *" },
      );

      // A browser names the element the pointer came from and the one it went to; user-event's hover names neither, which reads as leaving the window.
      fireEvent.mouseOut(btn, { relatedTarget: sentence });
      fireEvent.mouseOver(sentence, { relatedTarget: btn });

      expect(railOf(btn)).toHaveAttribute("data-grown", "true");
      expect(sentence.isConnected).toBe(true);
    });

    it("gives the collapsed strip's button the reason, so the count can be pointed at and read", () => {
      const store = createDelayRailStore();
      store.register(refusedHandle("cmd", 1));
      inPanel(<PanelDelayRail />, store);

      expect(
        screen.getByRole("button", { name: /Signal-delay/ }),
      ).toHaveAttribute(
        "data-tooltip",
        "Upgrade Launch Pad refused: it is already at tier 3 of 3.",
      );
    });

    it("keeps the reason out of the collapsed strip and shows it once expanded", async () => {
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register(refusedHandle("cmd", 1));
      inPanel(<PanelDelayRail />, store);

      const sentence =
        "Upgrade Launch Pad refused: it is already at tier 3 of 3.";
      // The sentence cannot fit the band; the off-screen announcer carries it.
      const drawn = { ignore: "script, style, [data-live-region] *" };
      expect(screen.queryByText(sentence, drawn)).toBeNull();

      await user.click(screen.getByRole("button", { name: /Signal-delay/ }));
      expect(screen.getByText(sentence, drawn)).toBeTruthy();
      expect(screen.queryByText("1 command failed")).toBeNull();
    });

    it("counts once, and clears through every handle, a refusal two handles of one command both hold", async () => {
      const user = userEvent.setup();
      const dismissed: string[] = [];
      const store = createDelayRailStore();
      const sent = refusedHandle("cmd", 1, (id) =>
        dismissed.push(`sent:${id}`),
      );
      store.register(sent);
      // The other handle heard of it from the centre, under the same id.
      store.register({
        ...refusedHandle("other", 0, (id) => dismissed.push(`other:${id}`)),
        refusals: sent.refusals,
      });
      inPanel(<PanelDelayRail />, store);
      expect(screen.getByText("1 command failed")).toBeTruthy();

      await user.click(screen.getByRole("button", { name: /Signal-delay/ }));
      await user.click(
        screen.getByRole("button", { name: "Dismiss Upgrade Launch Pad" }),
      );
      expect(dismissed).toEqual(["sent:cmd-r0", "other:cmd-r0"]);
    });

    it("clears a refusal through the handle that owns it", async () => {
      const user = userEvent.setup();
      const dismissed: string[] = [];
      const store = createDelayRailStore();
      store.register(refusedHandle("cmd", 1, (id) => dismissed.push(id)));
      inPanel(<PanelDelayRail />, store);

      await user.click(screen.getByRole("button", { name: /Signal-delay/ }));
      await user.click(
        screen.getByRole("button", { name: "Dismiss Upgrade Launch Pad" }),
      );
      expect(dismissed).toEqual(["cmd-r0"]);
    });

    it("has no axe violations collapsed or expanded", async () => {
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register(refusedHandle("cmd", 2, () => {}));
      const { container } = inPanel(<PanelDelayRail />, store);
      await expectNoA11yViolations(container);
      await user.click(screen.getByRole("button", { name: /Signal-delay/ }));
      await expectNoA11yViolations(container);
    });

    it("says nothing failed for a handle that only has commands in flight", () => {
      // The negative, so the suite fails if every command were called a failure.
      const store = createDelayRailStore();
      store.register(handle("cmd"));
      inPanel(<PanelDelayRail />, store);
      expect(screen.queryByText(/command(s)? failed/)).toBeNull();
    });

    it("never reads a lost command as refused", async () => {
      // A lost command may have executed; the game never refused it.
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register({
        id: "lost",
        inFlight: [
          {
            id: "l1",
            label: "Launch",
            command: "ksp.launch",
            reachEtaSeconds: null,
            replyEtaSeconds: null,
            predictedPhase: "lost",
          },
        ],
        tags: RAIL_DISCRETE,
        effectiveDelaySeconds: 5,
      });
      inPanel(<PanelDelayRail />, store);
      expect(screen.queryByText(/command(s)? failed/)).toBeNull();
      await user.click(screen.getByRole("button", { name: /Signal-delay/ }));
      expect(screen.queryByText(/refused/)).toBeNull();
      // It IS still shown, as what it is.
      expect(
        screen.getByRole("listitem", { name: /Launch, unconfirmed/ }),
      ).toBeTruthy();
    });
  });

  describe("a command nothing ever answered", () => {
    // The comms-loss drop happens before a pending entry exists, so there is nothing in flight and no refusal.
    function droppedHandle(
      id: string,
      count: number,
      dismiss?: (id: string) => void,
    ): CommandHandle {
      return {
        id,
        inFlight: [],
        tags: RAIL_DISCRETE,
        effectiveDelaySeconds: 5,
        losses: Array.from({ length: count }, (_, i) => ({
          id: `${id}-l${i}`,
          command: "vessel.control.setSas",
          args: { enabled: true },
          label: "",
        })),
        dismiss,
      };
    }

    it("mounts the rail for a handle carrying only losses", () => {
      const store = createDelayRailStore();
      store.register(droppedHandle("cmd", 1));
      const { container } = inPanel(<PanelDelayRail />, store);
      expect(container.querySelector("[data-panel-rail]")).not.toBeNull();
    });

    it("counts a loss in the collapsed strip as unconfirmed, apart from a refusal", () => {
      const store = createDelayRailStore();
      store.register(droppedHandle("dropped", 1));
      store.register(refusedHandle("refused", 1));
      inPanel(<PanelDelayRail />, store);
      expect(screen.getByText("1 unconfirmed, 1 failed command")).toBeTruthy();
      expect(screen.queryByText("1 command failed")).toBeNull();
    });

    it("reads a loss and several refusals as one line in a tiny panel too", () => {
      const store = createDelayRailStore();
      store.register(droppedHandle("dropped", 1));
      store.register(refusedHandle("refused", 2));
      inPanel(<PanelDelayRail tiny />, store);
      expect(screen.getByText("1 no reply, 2 failed")).toBeTruthy();
    });

    it("never counts a loss as failed, and draws its count in the warning colour", () => {
      const store = createDelayRailStore();
      store.register(droppedHandle("dropped", 2));
      inPanel(<PanelDelayRail />, store);
      expect(screen.queryByText(/command(s)? failed/)).toBeNull();
      const rule = emittedRuleFor(screen.getByText("2 commands unconfirmed"));
      expect(rule).toContain("var(--color-warn-text)");
    });

    it("says the command got no reply once expanded, and never that it worked", async () => {
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register(droppedHandle("cmd", 1));
      inPanel(<PanelDelayRail />, store);

      await user.click(screen.getByRole("button", { name: /Signal-delay/ }));
      const list = screen.getByRole("list", { name: /no reply/i });
      expect(list.textContent).toMatch(/no reply/i);
      // Never "refused": nothing was decided, and the command may have executed.
      expect(list.textContent).not.toMatch(/refused/i);
    });

    it("clears a loss through the handle that owns it", async () => {
      const user = userEvent.setup();
      const dismissed: string[] = [];
      const store = createDelayRailStore();
      store.register(droppedHandle("cmd", 1, (id) => dismissed.push(id)));
      inPanel(<PanelDelayRail />, store);

      await user.click(screen.getByRole("button", { name: /Signal-delay/ }));
      await user.click(
        screen.getByRole("button", { name: /Dismiss Set Sas/i }),
      );
      expect(dismissed).toEqual(["cmd-l0"]);
    });

    it("has no axe violations collapsed or expanded", async () => {
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register(droppedHandle("cmd", 2, () => {}));
      const { container } = inPanel(<PanelDelayRail />, store);
      await expectNoA11yViolations(container);
      await user.click(screen.getByRole("button", { name: /Signal-delay/ }));
      await expectNoA11yViolations(container);
    });
  });

  describe("a lost command that answered after all", () => {
    // `lost` means unknown, not did-not-happen: the transport re-sends, so the command can turn up executed.
    function foundHandle(
      id: string,
      outcome: "ran" | "refused" | "errored",
      dismiss?: (id: string) => void,
    ): CommandHandle {
      return {
        id,
        inFlight: [],
        tags: RAIL_DISCRETE,
        effectiveDelaySeconds: 5,
        founds: [
          {
            id: `${id}-f0`,
            command: "vessel.control.setSas",
            args: { enabled: true },
            label: "",
            outcome,
            ...(outcome === "refused"
              ? { errorCode: CommandErrorCode.WrongState }
              : {}),
            ...(outcome === "errored"
              ? { error: { code: "E_HANDLER", message: "the handler threw" } }
              : {}),
          },
        ],
        dismiss,
      };
    }

    it("mounts the rail for a handle carrying only founds", () => {
      const store = createDelayRailStore();
      store.register(foundHandle("cmd", "ran"));
      const { container } = inPanel(<PanelDelayRail />, store);
      expect(container.querySelector("[data-panel-rail]")).not.toBeNull();
    });

    it("counts a found as its own state in the one line, never in the unconfirmed or failed count", () => {
      const store = createDelayRailStore();
      store.register(foundHandle("found", "ran"));
      store.register({
        id: "dropped",
        inFlight: [],
        tags: RAIL_DISCRETE,
        effectiveDelaySeconds: 5,
        losses: [
          {
            id: "dropped-l0",
            command: "vessel.control.setRcs",
            args: { enabled: true },
            label: "",
          },
        ],
      });
      inPanel(<PanelDelayRail />, store);
      expect(
        screen.getByText("1 unconfirmed, 1 answered command"),
      ).toBeTruthy();
    });

    it("announces a found politely, never assertively", () => {
      const store = createDelayRailStore();
      store.register(foundHandle("cmd", "ran"));
      inPanel(<PanelDelayRail />, store);
      const announcer = railAnnouncer();
      expect(announcer).toHaveTextContent(/ ran\./i);
      // Polite: assertive is reserved for ABORT.
      expect(announcer).toHaveAttribute("aria-live", "polite");
    });

    it("keeps a space between the announced sentences of two answered commands", () => {
      const store = createDelayRailStore();
      store.register(foundHandle("first", "ran"));
      store.register(foundHandle("second", "ran"));
      inPanel(<PanelDelayRail />, store);
      expect(railAnnouncer()?.textContent).toMatch(/ran\. \S.* ran\./);
      expect(railAnnouncer()?.textContent).not.toMatch(/ran\.\S/);
    });

    it("says it was called lost and that it RAN, and never says confirmed", async () => {
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register(foundHandle("cmd", "ran"));
      inPanel(<PanelDelayRail />, store);

      await user.click(screen.getByRole("button", { name: /Signal-delay/ }));
      const list = screen.getByRole("list", { name: /answered/i });
      expect(list.textContent).toMatch(/ ran\./i);
      // Not "confirmed": an operator who re-sent it needs the two to read differently.
      expect(list.textContent).not.toMatch(/confirmed/i);
    });

    it("keeps a late REFUSAL apart from a late success", async () => {
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register(foundHandle("cmd", "refused"));
      inPanel(<PanelDelayRail />, store);

      await user.click(screen.getByRole("button", { name: /Signal-delay/ }));
      const list = screen.getByRole("list", { name: /answered/i });
      expect(list.textContent).toMatch(/was refused/i);
      expect(list.textContent).not.toMatch(/ ran\./i);
    });

    it("says a late error reached the game, which a loss never could", async () => {
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register(foundHandle("cmd", "errored"));
      inPanel(<PanelDelayRail />, store);

      await user.click(screen.getByRole("button", { name: /Signal-delay/ }));
      const list = screen.getByRole("list", { name: /answered/i });
      expect(list.textContent).toMatch(/failed: the handler threw/i);
      expect(list.textContent).toMatch(/the handler threw/i);
    });

    it("clears a found through the handle that owns it", async () => {
      const user = userEvent.setup();
      const dismissed: string[] = [];
      const store = createDelayRailStore();
      store.register(foundHandle("cmd", "ran", (id) => dismissed.push(id)));
      inPanel(<PanelDelayRail />, store);

      await user.click(screen.getByRole("button", { name: /Signal-delay/ }));
      await user.click(
        screen.getByRole("button", { name: /Dismiss Set Sas/i }),
      );
      expect(dismissed).toEqual(["cmd-f0"]);
    });

    it("has no axe violations collapsed or expanded", async () => {
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register(foundHandle("cmd", "refused", () => {}));
      const { container } = inPanel(<PanelDelayRail />, store);
      await expectNoA11yViolations(container);
      await user.click(screen.getByRole("button", { name: /Signal-delay/ }));
      await expectNoA11yViolations(container);
    });
  });

  describe("a command that never left this machine", () => {
    // The other way a loss ends: the transport gave up, so the rail can say the command did not run.
    function unsentHandle(
      id: string,
      count: number,
      dismiss?: (id: string) => void,
    ): CommandHandle {
      return {
        id,
        inFlight: [],
        tags: RAIL_DISCRETE,
        effectiveDelaySeconds: 5,
        undelivered: Array.from({ length: count }, (_, i) => ({
          id: `${id}-u${i}`,
          command: "vessel.control.setSas",
          args: { enabled: true },
          label: "",
        })),
        dismiss,
      };
    }

    it("mounts the rail for a handle carrying only undelivered commands", () => {
      const store = createDelayRailStore();
      store.register(unsentHandle("cmd", 1));
      const { container } = inPanel(<PanelDelayRail />, store);
      expect(container.querySelector("[data-panel-rail]")).not.toBeNull();
    });

    it("counts WITH the failures, so promoting a loss does not drop the count", () => {
      // Counted with the failures, since it confirms one.
      const store = createDelayRailStore();
      store.register(unsentHandle("unsent", 1));
      store.register(refusedHandle("refused", 1));
      inPanel(<PanelDelayRail />, store);
      expect(screen.getByText("2 commands failed")).toBeTruthy();
      expect(screen.queryByText(/found/)).toBeNull();
    });

    it("says it never left and that a re-send is safe, once expanded", async () => {
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register(unsentHandle("cmd", 1));
      inPanel(<PanelDelayRail />, store);

      await user.click(screen.getByRole("button", { name: /Signal-delay/ }));
      const list = screen.getByRole("list", { name: /never sent/i });
      expect(list.textContent).toMatch(/never sent/i);
      expect(list.textContent).toMatch(/safe to re-send/i);
      // No doubt carried over from the loss: this command provably did not run.
      expect(list.textContent).not.toMatch(/unknown/i);
    });

    it("clears an undelivered command through the handle that owns it", async () => {
      const user = userEvent.setup();
      const dismissed: string[] = [];
      const store = createDelayRailStore();
      store.register(unsentHandle("cmd", 1, (id) => dismissed.push(id)));
      inPanel(<PanelDelayRail />, store);

      await user.click(screen.getByRole("button", { name: /Signal-delay/ }));
      await user.click(
        screen.getByRole("button", { name: /Dismiss Set Sas/i }),
      );
      expect(dismissed).toEqual(["cmd-u0"]);
    });

    it("has no axe violations collapsed or expanded", async () => {
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register(unsentHandle("cmd", 2, () => {}));
      const { container } = inPanel(<PanelDelayRail />, store);
      await expectNoA11yViolations(container);
      await user.click(screen.getByRole("button", { name: /Signal-delay/ }));
      await expectNoA11yViolations(container);
    });
  });

  describe("a command the mod answered with a fault", () => {
    function faultedHandle(id: string, dismiss?: (id: string) => void) {
      return {
        id,
        inFlight: [],
        tags: RAIL_DISCRETE,
        effectiveDelaySeconds: 5,
        failures: [
          {
            id: `${id}-f0`,
            command: "vessel.control.setActionGroup",
            args: { group: 3, state: true },
            label: "AG3 on",
            code: "undoneByLoad",
          },
        ],
        dismiss,
      };
    }

    it("counts with the failures and says what became of it, once expanded", async () => {
      const user = userEvent.setup();
      const store = createDelayRailStore();
      store.register(faultedHandle("cmd"));
      inPanel(<PanelDelayRail />, store);
      expect(screen.getByText("1 command failed")).toBeTruthy();

      await user.click(screen.getByRole("button", { name: /Signal-delay/ }));
      const list = screen.getByRole("list", { name: /failed/i });
      expect(list.textContent).toMatch(
        /AG3 on: failed, a game load undid it before it ran\./,
      );
    });

    it("clears it through the handle that owns it", async () => {
      const user = userEvent.setup();
      const dismissed: string[] = [];
      const store = createDelayRailStore();
      store.register(faultedHandle("cmd", (id) => dismissed.push(id)));
      inPanel(<PanelDelayRail />, store);

      await user.click(screen.getByRole("button", { name: /Signal-delay/ }));
      await user.click(screen.getByRole("button", { name: /Dismiss AG3 on/i }));
      expect(dismissed).toEqual(["cmd-f0"]);
    });
  });

  it("does not start the next command's rail already pinned", async () => {
    const user = userEvent.setup();
    const store = createDelayRailStore();
    const deregister = store.register(handle("cmd"));
    const { container } = inPanel(<PanelDelayRail />, store);
    await user.click(
      screen.getByRole("button", { name: /signal-delay detail/i }),
    );
    expect(container.querySelector("[data-panel-rail]")).toHaveAttribute(
      "data-pinned",
      "true",
    );
    act(() => deregister());
    expect(container.querySelector("[data-panel-rail]")).toBeNull();

    act(() => {
      store.register(handle("next"));
    });
    expect(container.querySelector("[data-panel-rail]")).toHaveAttribute(
      "data-pinned",
      "false",
    );
  });

  it("keeps the band when the last command completes under an open rail, and gives the detail back", async () => {
    const user = userEvent.setup();
    const store = createDelayRailStore();
    const deregister = store.register(handle("cmd"));
    const { container } = inPanel(<PanelDelayRail />, store);
    await user.click(
      screen.getByRole("button", { name: /signal-delay detail/i }),
    );
    expect(container.querySelector('[aria-label*="Launch"]')).not.toBeNull();
    // The rail chrome goes when the command completes; the band stays.
    act(() => deregister());
    expect(container.querySelector("[data-panel-rail]")).toBeNull();
    expect(container.querySelector("[data-panel-rail-frame]")).not.toBeNull();
  });
});

describe("PanelDelayRail across senders", () => {
  it("draws a command found by two handles of one panel once", () => {
    const store = createDelayRailStore();
    store.register(handle("first"));
    store.register(handle("second"));
    const { container } = inPanel(<PanelDelayRail />, store);
    expect(container.querySelectorAll('[data-role="glow"]')).toHaveLength(1);
  });

  it("counts a warning in the strip, says it, and lists it once when grown", async () => {
    const store = createDelayRailStore();
    const warned = {
      command: "vessel.control.setThrottle",
      label: "Throttle",
      warning: "lost if it has to wait at Duna Relay",
    };
    store.register({
      id: "throttle",
      inFlight: [],
      tags: RAIL_CONTINUOUS,
      effectiveDelaySeconds: 20,
      warnings: [
        { ...warned, id: "c1" },
        { ...warned, id: "c2" },
      ],
    });
    const { container } = inPanel(<PanelDelayRail />, store);
    expect(screen.getByText("1 warning")).toBeTruthy();
    expect(railAnnouncer()?.textContent).toContain(
      "lost if it has to wait at Duna Relay",
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Signal-delay detail" }),
    );
    const list = screen.getByRole("list", {
      name: "Commands likely to be lost",
    });
    expect(list.querySelectorAll('[role="listitem"]')).toHaveLength(1);
    expect(list.textContent).toContain("lost if it has to wait at Duna Relay");
    await expectNoA11yViolations(container);
  });
});

describe("PanelDelayRail when a command leaves", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("answered, carries it on to the end at its own pace, then lets it go", () => {
    vi.useFakeTimers();
    const store = createDelayRailStore();
    store.register(handle("cmd"));
    const { container } = inPanel(<PanelDelayRail />, store);
    expect(container.querySelectorAll('[data-role="glow"]')).toHaveLength(1);

    act(() => store.update("cmd", { ...handle("cmd"), inFlight: [] }));
    expect(container.querySelector('[data-role="glow"]')).toBeNull();
    const settling = container.querySelector('[data-role="settling"]');
    expect(settling?.getAttribute("data-settling")).toBe("confirmed");

    // Sent 0 s ago with a 4 s leg: the whole rail is 12 s, then the fade.
    act(() => {
      vi.advanceTimersByTime(12_000);
    });
    expect(container.querySelector('[data-role="settling"]')).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(SETTLE_FADE_MS);
    });
    expect(container.querySelector('[data-role="settling"]')).toBeNull();
    expect(container.querySelector("[data-panel-rail]")).toBeNull();
  });

  it("refused, fades it where it was", () => {
    vi.useFakeTimers();
    const store = createDelayRailStore();
    store.register(handle("cmd"));
    const { container } = inPanel(<PanelDelayRail />, store);

    act(() =>
      store.update("cmd", {
        ...handle("cmd"),
        inFlight: [],
        refusals: [
          {
            id: "a",
            command: "ksp.launch",
            args: undefined,
            label: "Launch",
            errorCode: "modeUnavailable",
          },
        ],
      }),
    );
    const settling = container.querySelector('[data-role="settling"]');
    expect(settling?.getAttribute("data-settling")).toBe("failed");
    act(() => {
      vi.advanceTimersByTime(SETTLE_FADE_MS);
    });
    expect(container.querySelector('[data-role="settling"]')).toBeNull();
  });
});
