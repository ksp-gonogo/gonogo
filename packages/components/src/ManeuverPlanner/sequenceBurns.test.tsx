import { DashboardItemContext } from "@ksp-gonogo/core";
import {
  clearReckoners,
  registerCoreReckoners,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { beforeAll, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import fixtureJson from "./__fixtures__/kerbin-rendezvous-target.json";
import { ManeuverPlannerComponent } from "./index";
import { wideTileForTests } from "./wideTile";

wideTileForTests();

beforeAll(() => {
  clearReckoners();
  registerCoreReckoners();
});

type Emit = {
  channel: string;
  value: { orbit?: { inc: number; lan: number } };
  meta?: { validAt: number };
};
const EMITS = fixtureJson._stream.emits as Emit[];

async function mount(inPlane: boolean) {
  const fixture = setupStreamFixture({
    pinnedUt: fixtureJson._stream.pinnedUt,
  });
  const view = render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "mnv-burns" }}>
        <ManeuverPlannerComponent
          id="mnv-burns"
          config={{ defaultPreset: "hohmann-rendezvous-target" }}
        />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  await act(async () => {
    for (const emit of EMITS) {
      const sent = structuredClone(emit.value);
      /* The craft's own plane, so no plane match is planned. */
      if (inPlane && emit.channel === "vessel.target" && sent.orbit) {
        sent.orbit.inc = 0.35;
        sent.orbit.lan = 12;
      }
      fixture.emit(emit.channel, sent, emit.meta);
    }
  });
  await screen.findByText("Burn 2");
  return { fixture, ...view };
}

function sizes(text: string) {
  const total = text.match(/Total ΔV\s*([\d.]+)\s*m\/s/);
  const burns = [
    ...text.matchAll(
      /Burn \d\s*ΔV\s*([\d.]+)\s*m\/s\s*(antinormal|normal|prograde|retrograde)/g,
    ),
  ];
  return {
    total: Number(total?.[1]),
    burns: burns.map((m) => Number(m[1])),
    directions: burns.map((m) => m[2]),
  };
}

describe("a sequence's burns", () => {
  it.each([
    [2, true, /^prograde,prograde$/],
    [3, false, /^(anti)?normal,prograde,prograde$/],
  ])("shows %i burns whose sizes add up to the total", async (count, inPlane, directions) => {
    const { container } = await mount(inPlane);
    const shown = sizes(visibleText(container));
    expect(shown.burns).toHaveLength(count);
    /* Each figure is rounded to a tenth. */
    expect(
      Math.abs(shown.burns.reduce((a, b) => a + b, 0) - shown.total),
    ).toBeLessThanOrEqual(0.05 * (count + 1));
    expect(shown.directions.join()).toMatch(directions);
    await act(async () => {});
  });

  it("adds a node for each of three burns", async () => {
    const { fixture } = await mount(false);
    const user = userEvent.setup();
    fixture.transport.setCommandHandler(() => ({ success: true }));
    await user.click(screen.getByRole("button", { name: "Add 3 nodes" }));
    await waitFor(() => {
      expect(
        fixture.transport.sentCommands.filter(
          (c) => c.command === "vessel.maneuver.add",
        ),
      ).toHaveLength(3);
    });
    await act(async () => {});
  });
});
