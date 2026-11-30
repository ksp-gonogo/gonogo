import {
  clearActionHandlers,
  DashboardItemContext,
  PerfBudget,
  setPathSource,
} from "@ksp-gonogo/core";
import type { CoastAsk, PathSource } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ANALYTIC_UNBOUNDED_HORIZON } from "../test/orbitHorizon";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { ManeuverPlannerComponent } from "./index";
import { wideTileForTests } from "./wideTile";

wideTileForTests();

afterEach(() => {
  clearActionHandlers();
  act(() => setPathSource(undefined));
});

const NOW = 1_000_000;

function mount(source: PathSource | undefined) {
  const fixture = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
  setPathSource(source);
  fixture.transport.setCommandHandler(vi.fn(() => ({ ok: true })));
  render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "mnv-burn" }}>
        <ManeuverPlannerComponent id="mnv-burn" config={{}} />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  act(() => {
    fixture.emit("trackingStation.bodies", {
      bodies: [
        {
          index: 1,
          name: "Kerbin",
          parentIndex: null,
          radius: 600_000,
          gravParameter: 3.5316e12,
          sphereOfInfluence: null,
          orbit: null,
        },
      ],
    });
    fixture.emit("vessel.orbit", {
      referenceBodyIndex: 1,
      sma: 700_000,
      ecc: 0.1,
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: 0.4,
      epoch: NOW,
      mu: 3.5316e12,
      horizon: ANALYTIC_UNBOUNDED_HORIZON,
    });
  });
  return fixture;
}

async function pickCustomUt() {
  const user = userEvent.setup();
  await user.selectOptions(
    await screen.findByRole("combobox", { name: "Maneuver preset" }),
    "custom-ut",
  );
  return user;
}

describe("Maneuver Planner burn at an instant projected from the provider's path", () => {
  it("projects nothing while no propagation provider is set, and says it is waiting", async () => {
    mount(undefined);
    await pickCustomUt();
    expect(
      await screen.findByText(
        "Nothing is set to work out where the craft goes",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Where the craft goes is not known yet, so no burn is projected.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add node" })).toBeNull();
  });

  it("shows the provider's own words when it refuses the craft's path", async () => {
    mount({
      ...keplerSource,
      paths: async (asks) =>
        asks.map(() => ({
          kind: "refused" as const,
          refusal: "Orbit Lab's build is not available to integrate this.",
          stillWorking: false,
        })),
    });
    await pickCustomUt();
    expect(
      await screen.findByText(
        "Orbit Lab's build is not available to integrate this.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText("The game could not plan this"),
    ).toBeInTheDocument();
  });

  it("asks the path once however the burn is moved, and keeps the handle live", async () => {
    const asked: CoastAsk[] = [];
    const budget = PerfBudget.getAll().find((b) =>
      b.name.startsWith("Burn path asks"),
    );
    if (!budget) throw new Error("the burn path budget is not registered");
    mount({
      ...keplerSource,
      paths: async (asks) => {
        asked.push(...asks);
        return keplerSource.paths(asks);
      },
    });
    const user = await pickCustomUt();
    await user.click(await screen.findByRole("button", { name: "at UT" }));
    const field = (await screen.findAllByLabelText(/^At UT/)).find(
      (e): e is HTMLInputElement =>
        e instanceof HTMLInputElement && e.type !== "range",
    );
    if (!field) throw new Error("no At UT field");
    await waitFor(() =>
      expect(screen.queryByText("Waiting for the game")).toBeNull(),
    );
    const afterFirst = asked.length;
    expect(afterFirst).toBeGreaterThan(0);
    for (const seconds of ["1000300", "1000400", "1000500", "1000650"]) {
      await user.clear(field);
      await user.type(field, seconds);
      await user.tab();
    }
    expect(asked).toHaveLength(afterFirst);
    expect(asked.every((a) => a.analytic === true)).toBe(true);
    budget.reset();
  });
});
