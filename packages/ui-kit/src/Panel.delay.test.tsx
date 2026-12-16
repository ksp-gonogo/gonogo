import { CommandErrorCode, railTagsForCommand } from "@ksp-gonogo/sitrep-sdk";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@ksp-gonogo/sitrep-sdk/testing";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { CommandDelayHandle } from "./CommandDelay/CommandDelay";
import {
  DelayRailProvider,
  useActiveHandles,
} from "./CommandDelay/DelayRailContext";
import type { InFlightCommandLike } from "./CommandDelay/toInFlightListItems";
import { useRailEntry } from "./CommandDelay/useRailEntry";
import { Panel } from "./Panel";

// Rail axes from the production derivations, so a fixture cannot drift from them.
const RAIL_DISCRETE = railTagsForCommand("vessel.control.setSasMode");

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

const HANDLE: CommandDelayHandle = {
  inFlight: IN_FLIGHT,
  tags: RAIL_DISCRETE,
  effectiveDelaySeconds: 5,
};

/** A widget body contributing a rail entry, no explicit prop to the rail. */
function CommandBody() {
  useRailEntry(HANDLE);
  return <div>controls</div>;
}

const REFUSED: CommandDelayHandle = {
  inFlight: [],
  refusals: [
    {
      id: "r",
      command: "ksp.flyVessel",
      label: "Fly MkI",
      errorCode: CommandErrorCode.NotFound,
    },
  ],
  tags: RAIL_DISCRETE,
  effectiveDelaySeconds: null,
};

/** A widget whose last command was refused, above a control of its own. */
function RefusedBody() {
  useRailEntry(REFUSED);
  return <button type="button">Fly vessel</button>;
}

/** Long enough for a tooltip's open delay to run out. */
async function rest(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 700));
  });
}

/**
 * The rail travels with the header: one sticky element holds both. jsdom runs
 * no layout, so this asserts the containment and the declaration.
 */
describe("the rail travels with the header", () => {
  it("puts the rail and the header in ONE sticky element inside the scroller", () => {
    render(
      <DelayRailProvider>
        <Panel panelTitle="Nav">
          <CommandBody />
        </Panel>
      </DelayRailProvider>,
    );
    const scroller = document.querySelector("[data-panel-body]") as HTMLElement;
    const unit = document.querySelector(
      "[data-panel-sticky-top]",
    ) as HTMLElement;
    expect(scroller.firstElementChild).toBe(unit);
    expect(getComputedStyle(unit).position).toBe("sticky");
    // Both halves, in that order: the band above the title.
    const rail = unit.querySelector("[data-panel-rail-frame]") as HTMLElement;
    const header = unit.querySelector("[data-panel-header]") as HTMLElement;
    expect(rail).not.toBeNull();
    expect(header).not.toBeNull();
    expect(
      rail.compareDocumentPosition(header) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("travels with the header on an UNTITLED panel too", () => {
    render(
      <DelayRailProvider>
        <Panel>
          <CommandBody />
        </Panel>
      </DelayRailProvider>,
    );
    const unit = document.querySelector(
      "[data-panel-sticky-top]",
    ) as HTMLElement;
    expect(unit).not.toBeNull();
    expect(unit.querySelector("[data-panel-rail-frame]")).not.toBeNull();
  });

  it("does not let body content read through the rail", () => {
    // The rail band is transparent so the top glow shows through it, so the sticky unit holding it is the opaque backing.
    render(
      <DelayRailProvider>
        <Panel panelTitle="Nav">
          <CommandBody />
        </Panel>
      </DelayRailProvider>,
    );
    const unit = document.querySelector(
      "[data-panel-sticky-top]",
    ) as HTMLElement;
    expect(getComputedStyle(unit).background).toContain(
      "--color-surface-panel",
    );
  });
});

describe("Panel.Delay wiring", () => {
  it("renders the delay rail as the first in-flow child of the body, above the header", () => {
    // The delay store is provided above the Panel, so an entry from the widget body reaches it.
    render(
      <DelayRailProvider>
        <Panel panelTitle="Nav">
          <CommandBody />
        </Panel>
      </DelayRailProvider>,
    );
    // The discrete handle renders as the height-graph strip, named "In-flight commands".
    const rail = screen.getByLabelText(/^In-flight commands/);
    const title = screen.getByText("Nav");
    // Rail precedes the header/title in DOM order (first child of the scroller).
    expect(
      rail.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("renders no rail element for a panel with no command in flight (DOM unchanged)", () => {
    render(
      <Panel panelTitle="Nav">
        <div>static body</div>
      </Panel>,
    );
    expect(document.querySelector("[data-panel-rail]")).toBeNull();
    expect(screen.queryByLabelText("In-flight commands")).toBeNull();
  });

  it("Panel.Delay is attached to the compound component", () => {
    expect(Panel.Delay).toBeTypeOf("function");
  });

  it("an entry and the rail read a DelayRailProvider provided above the Panel (the GridItemContent pattern)", () => {
    function Probe() {
      const active = useActiveHandles();
      return <output data-testid="count">{active.length}</output>;
    }
    // A contributor and a reader under the same DelayRailProvider, above the Panel, see the handle.
    render(
      <DelayRailProvider>
        <CommandBody />
        <Probe />
      </DelayRailProvider>,
    );
    expect(screen.getByTestId("count")).toHaveTextContent("1");
  });
});

describe("pointing at the failed-command count", () => {
  const openTip = () => document.querySelector("[data-tooltip-tip]");

  function refusedPanel() {
    render(
      <DelayRailProvider>
        <Panel panelTitle="Launch & Recovery">
          <RefusedBody />
        </Panel>
      </DelayRailProvider>,
    );
    return screen.getByRole("button", { name: /signal-delay detail/i });
  }

  it("leaves no tooltip behind once the pointer moves off the opened rail", async () => {
    const user = userEvent.setup();
    const count = refusedPanel();

    await user.hover(count);
    await rest();
    expect(
      screen.getByRole("list", { name: "Refused commands" }),
    ).toBeVisible();

    await user.hover(screen.getByRole("button", { name: "Fly vessel" }));
    await rest();
    expect(screen.queryByRole("list", { name: "Refused commands" })).toBeNull();
    expect(openTip()).toBeNull();
  });

  it("opens no tooltip after a pointer that only passed over the count", async () => {
    const user = userEvent.setup();
    const count = refusedPanel();

    await user.hover(count);
    await user.hover(screen.getByRole("button", { name: "Fly vessel" }));
    await rest();

    expect(openTip()).toBeNull();
  });

  it("still gives the reason to keyboard focus, and closes it on a press elsewhere", async () => {
    const user = userEvent.setup();
    const count = refusedPanel();

    act(() => count.focus());
    expect(openTip()).toHaveTextContent(/Fly MkI refused/);

    await user.click(screen.getByRole("button", { name: "Fly vessel" }));
    await waitFor(() => expect(openTip()).toBeNull());
  });
});

describe("the grown rail over the title and body", () => {
  /** Renders the panel with its body given `bodyHeight` px, which jsdom does not lay out, then grows the rail by hover. */
  function growOn(bodyHeight: number, widget = <CommandBody />) {
    render(
      <DelayRailProvider>
        <Panel panelTitle="Action Group">{widget}</Panel>
      </DelayRailProvider>,
    );
    const body = document.querySelector("[data-panel-body]") as HTMLElement;
    Object.defineProperty(body, "clientHeight", {
      configurable: true,
      value: bodyHeight,
    });
    const frame = document.querySelector(
      "[data-panel-rail-frame]",
    ) as HTMLElement;
    fireEvent.mouseEnter(frame);
    return frame;
  }

  it("lies over the body, capped at a share of its height, instead of pushing it down", () => {
    const frame = growOn(112);

    expect(
      frame.querySelector("[data-panel-rail]")?.getAttribute("data-grown"),
    ).toBe("true");
    expect(frame).toHaveAttribute("data-overlays");
    expect(frame.style.getPropertyValue("--panel-rail-overlay-height")).toBe(
      "78px",
    );
    const opening = frame.querySelector("[data-panel-rail]")
      ?.parentElement as HTMLElement;
    expect(getComputedStyle(opening).position).toBe("absolute");
    expect(getComputedStyle(opening).overflowY).toBe("auto");
  });

  it("lays the refused commands over the body below the strip, in the same scrolling box", () => {
    const frame = growOn(112, <RefusedBody />);

    const list = screen.getByRole("list", { name: "Refused commands" });
    const rail = frame.querySelector("[data-panel-rail]") as HTMLElement;
    const laidOver = list.parentElement as HTMLElement;
    expect(laidOver).toContainElement(rail);
    expect(getComputedStyle(laidOver).position).toBe("absolute");
    expect(getComputedStyle(laidOver).overflowY).toBe("auto");
    // An absolute strip would leave the flow and cover the top of the list.
    expect(getComputedStyle(rail).position).not.toBe("absolute");
  });

  it("lies over a tall panel too while the pointer only rests on it, so nothing moves", () => {
    const frame = growOn(600, <RefusedBody />);

    const list = screen.getByRole("list", { name: "Refused commands" });
    expect(frame).toHaveAttribute("data-overlays");
    expect(getComputedStyle(list.parentElement as HTMLElement).position).toBe(
      "absolute",
    );
    expect(frame.style.getPropertyValue("--panel-rail-overlay-height")).toBe(
      "420px",
    );
  });

  it("pushes the title and body down on a tall panel once it is clicked open", () => {
    const frame = growOn(600, <RefusedBody />);
    const toggle = screen.getByRole("button", { name: /signal-delay detail/i });

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(frame).not.toHaveAttribute("data-overlays");
    const opening = frame.querySelector("[data-panel-rail]")
      ?.parentElement as HTMLElement;
    expect(getComputedStyle(opening).position).not.toBe("absolute");
  });

  it("stays over a short panel when it is clicked open", () => {
    const frame = growOn(112, <RefusedBody />);

    fireEvent.click(
      screen.getByRole("button", { name: /signal-delay detail/i }),
    );

    expect(frame).toHaveAttribute("data-overlays");
  });

  it("goes back to the band when it collapses", () => {
    const frame = growOn(112);

    fireEvent.mouseLeave(frame);

    expect(frame).not.toHaveAttribute("data-overlays");
  });
});
