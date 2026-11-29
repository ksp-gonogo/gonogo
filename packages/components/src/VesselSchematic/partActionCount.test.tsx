import { act, render, screen } from "@ksp-gonogo/test-utils";
import { NULL_DISPLAY } from "@ksp-gonogo/ui-kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { PartActionCount } from "./PartActionMenu";

/** Past the window the client waits for a subscribe to be acknowledged before it calls a topic unowned. */
const PAST_OWNERSHIP_WINDOW_MS = 11_000;

function renderCount() {
  const fixture = setupStreamFixture({
    pinnedUt: 10,
    suspendFrames: true,
    decidesTopicOwnership: true,
  });
  render(
    <fixture.Provider>
      <PartActionCount flightId={42} />
    </fixture.Provider>,
  );
  return fixture;
}

describe("PartActionCount", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("says it is checking while the part's actions are on their way", () => {
    vi.useFakeTimers();
    renderCount();

    expect(screen.getByText("checking...")).toBeInTheDocument();
  });

  it("stops checking once nothing publishes the part's actions, and shows no reading", () => {
    vi.useFakeTimers();
    const fixture = renderCount();

    act(() => {
      vi.advanceTimersByTime(PAST_OWNERSHIP_WINDOW_MS);
      fixture.emitFrame();
    });

    expect(screen.queryByText("checking...")).toBeNull();
    expect(screen.getByText(NULL_DISPLAY)).toBeInTheDocument();
  });
});
