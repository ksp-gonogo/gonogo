import { clearActionHandlers, DashboardItemContext } from "@ksp-gonogo/core";
import { act, render } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, describe, expect, it } from "vitest";
import { drawnProps } from "../test/drawnProps";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { ContractBriefing } from "./ContractBriefing";
import { ContractDeadline } from "./ContractCardParts";
import { ContractManagerComponent } from "./index";

afterEach(() => {
  clearActionHandlers();
});

/** The time the first frame is drawn for. */
const NOW = 1000;
const FRAME = 1 / 64;

function contract(id: string, times: Record<string, number>) {
  return {
    id,
    title: `Contract ${id}`,
    agent: "Kerbin Space Program",
    fundsAdvance: 0,
    fundsCompletion: 8500,
    scienceCompletion: 5,
    reputationCompletion: 3,
    dateDeadline: 0,
    parameters: [],
    ...times,
  };
}

/** The board with one contract due and one offer closing, `left` seconds after `NOW`. */
function mountBoard(left: { deadline: number; offer: number }) {
  const fixture = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
  const { container, unmount } = render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "cm-idle" }}>
        <ContractManagerComponent id="cm-idle" w={8} h={10} />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  act(() => {
    fixture.emit("career.status", {
      balances: null,
      facilities: null,
      contracts: {
        active: [contract("due", { dateDeadline: NOW + left.deadline })],
        offered: [contract("offer", { dateExpire: NOW + left.offer })],
        completedRecent: [],
      },
      strategies: null,
      tech: null,
    });
  });
  return { fixture, container, unmount };
}

/** How often `component` was drawn again over `frames` frames from `from`. */
function drawsOver(
  { fixture, container }: ReturnType<typeof mountBoard>,
  component: Parameters<typeof drawnProps>[1],
  from: number,
  frames: number,
) {
  let draws = 0;
  let before = drawnProps(container, component)[0];
  for (let i = 1; i <= frames; i++) {
    act(() => fixture.scrubTo(from + i * FRAME));
    const after = drawnProps(container, component)[0];
    if (after !== before) draws++;
    before = after;
  }
  return draws;
}

describe("ContractManager across frames", () => {
  it("draws no card again while only the time moves", () => {
    const board = mountBoard({ deadline: 200_000, offer: 90_000 });

    expect(drawsOver(board, ContractBriefing, NOW, 128)).toBe(0);
    expect(drawsOver(board, ContractDeadline, NOW + 2, 128)).toBe(0);
  });

  it("counts both times down with the board standing still, on the frame each changes", () => {
    const board = mountBoard({ deadline: 200, offer: 260 });
    const seen: string[] = [];
    for (let i = 0; i <= 64 * 5; i++) {
      const ut = NOW + i * FRAME;
      act(() => board.fixture.scrubTo(ut));
      seen.push(visibleText(board.container));
      if (i % 16 !== 0) continue;
      const opened = mountBoard({
        deadline: 200 - i * FRAME,
        offer: 260 - i * FRAME,
      });
      expect(seen[i]).toBe(visibleText(opened.container));
      opened.unmount();
    }
    expect(new Set(seen).size).toBeGreaterThanOrEqual(5);
  });

  it("says a contract is expired and an offer withdrawn on the frame each runs out", () => {
    const board = mountBoard({ deadline: 100, offer: 100 });
    act(() => board.fixture.scrubTo(NOW + 100 - FRAME));
    expect(visibleText(board.container)).toMatch(/1m\S* left/);

    act(() => board.fixture.scrubTo(NOW + 100));
    expect(visibleText(board.container)).toContain("expired");
    expect(visibleText(board.container)).toContain("offer withdrawn");
  });
});
