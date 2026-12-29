import { DashboardItemContext } from "@ksp-gonogo/core";
import {
  clearReckoners,
  registerCoreReckoners,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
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
  value: { epoch?: number; orbit?: { epoch: number } };
};
const EMITS = fixtureJson._stream.emits as Emit[];
const START = fixtureJson._stream.pinnedUt;

describe("ManeuverPlanner rendezvous plan with the provider a sample behind", () => {
  it("keeps both burns on screen after the first answer", async () => {
    const held: Array<() => void> = [];
    const fixture = setupStreamFixture({
      suspendFrames: true,
      pathsThrough: (source) => ({
        ...source,
        paths: (asks) =>
          new Promise((resolve) => {
            held.push(() => resolve(source.paths(asks)));
          }),
      }),
    });
    const { container } = render(
      <fixture.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "mnv-late" }}>
          <ManeuverPlannerComponent
            id="mnv-late"
            config={{ defaultPreset: "hohmann-rendezvous-target" }}
          />
        </DashboardItemContext.Provider>
      </fixture.Provider>,
    );
    /* The game stamps a loaded craft's elements one physics step before the sample. */
    const sample = (ut: number) =>
      act(async () => {
        for (const { channel, value } of EMITS) {
          const stamped = structuredClone(value);
          if (channel === "vessel.orbit") stamped.epoch = ut - 0.02;
          if (stamped.orbit) stamped.orbit.epoch = ut - 0.02;
          fixture.emit(channel, stamped, { validAt: ut, deliveredAt: ut });
        }
        fixture.wall.advanceBy(1);
      });
    const release = (asks: Array<() => void>) =>
      act(async () => {
        for (const go of asks) go();
      });

    await sample(START + 0.02);
    while (held.length > 0) await release(held.splice(0));
    expect(visibleText(container)).toMatch(/Burn 2/i);

    let late: Array<() => void> = [];
    for (let i = 1; i <= 5; i++) {
      await sample(START + 0.02 + i);
      expect(visibleText(container)).toMatch(/Burn 2/i);
      await release(late);
      expect(visibleText(container)).toMatch(/Burn 2/i);
      late = held.splice(0);
    }
  });
});
