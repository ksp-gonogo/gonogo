import { clearActionHandlers, DashboardItemContext } from "@ksp-gonogo/core";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { act, render, waitFor } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it } from "vitest";

import {
  installRendezvousBox,
  installTextWidths,
  settleRendezvous,
} from "../test/rendezvousBox";
import { setupStreamFixture } from "../test/setupStreamFixture";
import dockingJson from "./__fixtures__/docking-aligned.json";
import fixtureJson from "./__fixtures__/far-approach-vessel-refused.json";
import { RendezvousComponent } from "./index";

/**
 * The circles take the whole body while the paths are given. When they are
 * refused, the words go inside an empty circle, or under the circles where the
 * large one has something drawn.
 */
let restore: Array<() => void> = [];

afterEach(() => {
  for (const undo of restore) undo();
  restore = [];
  clearActionHandlers();
});

const WORDS = fixtureJson._stream.pathsRefused;

const SIZES = [
  ["the default tile", { w: 388, h: 420 }],
  ["a compact tile", { w: 150, h: 230 }],
  ["the smallest tile", { w: 118, h: 86 }],
] as const;

async function mount({
  box,
  refused,
  docking = false,
  id,
}: {
  box: { w: number; h: number };
  refused: boolean;
  docking?: boolean;
  id: string;
}) {
  restore.push(installRendezvousBox(box), installTextWidths(3));
  const fixture = setupStreamFixture({
    pinnedUt: 0,
    suspendFrames: true,
    paths: refused
      ? {
          ...keplerSource,
          paths: (asks) =>
            Promise.resolve(
              asks.map(() => ({
                kind: "refused" as const,
                refusal: WORDS,
                stillWorking: false,
              })),
            ),
        }
      : keplerSource,
  });
  const rendered = render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: id }}>
        <RendezvousComponent id={id} w={6} h={9} />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  act(() => {
    const scene = docking ? dockingJson : fixtureJson;
    for (const { channel, value } of scene._stream.emits) {
      fixture.emit(channel, value);
    }
  });
  await settleRendezvous();
  await settleRendezvous();
  return rendered.container;
}

const levelsOf = (container: HTMLElement) =>
  container.querySelector<HTMLElement>("[data-rendezvous-levels]");

describe("Rendezvous with the paths given", () => {
  it("holds nothing back from the circles", async () => {
    const container = await mount({
      box: SIZES[0][1],
      refused: false,
      id: "refusal-none",
    });
    await waitFor(() => expect(levelsOf(container)).not.toBeNull());
    expect(levelsOf(container)?.parentElement?.childElementCount).toBe(1);
  });
});

describe("Rendezvous with the paths refused", () => {
  it.each(
    SIZES.slice(0, 2),
  )("says why inside the empty circle of %s", async (_, box) => {
    const container = await mount({
      box,
      refused: true,
      id: `refusal-far-${box.w}`,
    });
    await waitFor(() => expect(container.textContent).toContain(WORDS));
    const inCircle = container.querySelector("[data-readout-refusal]");
    expect(inCircle?.textContent).toBe(WORDS);
    expect(inCircle?.querySelector("[data-scroll-area-inner]")).not.toBeNull();
    expect(levelsOf(container)?.parentElement?.childElementCount).toBe(1);
  });

  it("says why between the name and the range in the smallest tile", async () => {
    const container = await mount({
      box: SIZES[2][1],
      refused: true,
      id: "refusal-far-stacked",
    });
    await waitFor(() => expect(container.textContent).toContain(WORDS));
    const stack = container.querySelector("[data-readout-stack]");
    const [head, words] = Array.from(stack?.children ?? []);
    expect(head.textContent).toContain("Synchronous Relay");
    expect(words.textContent).toContain(WORDS);
    expect(container.querySelector("[data-readout-refusal]")).toBeNull();
  });

  it.each(SIZES)("keeps the words off the reticle in %s", async (_, box) => {
    const container = await mount({
      box,
      refused: true,
      docking: true,
      id: `refusal-docking-${box.w}`,
    });
    await waitFor(() => expect(container.textContent).toContain(WORDS));
    expect(container.textContent).toContain("DOCKING");
    expect(container.querySelector("[data-readout-refusal]")).toBeNull();
    expect(levelsOf(container)?.textContent).not.toContain(WORDS);
  });
});
