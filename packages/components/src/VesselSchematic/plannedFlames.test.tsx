import { TelemetryOverlayProvider } from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render, waitFor } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import engineBurning from "./__fixtures__/probe/engine-burning.json";
import { VesselSchematicComponent } from "./index";

const TOPICS = [
  "vessel.parts",
  "vessel.structure",
  "vessel.control",
  "vessel.propulsion",
];

/** The craft of the burning-engine fixture as a prediction's own values, under a live craft that says nothing. */
function renderPlanned() {
  const live = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
  const run = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
  const { container } = render(
    <live.Provider>
      <run.Provider>
        <span />
      </run.Provider>
      <TelemetryOverlayProvider
        overlay={{
          mode: "planning",
          topics: TOPICS,
          wholeCraft: true,
          client: run.client,
          store: run.store,
        }}
      >
        <VesselSchematicComponent id="vessel-schematic-planned" w={8} h={10} />
      </TelemetryOverlayProvider>
    </live.Provider>,
  );
  act(() => {
    for (const { channel, value } of engineBurning._stream.emits)
      run.emit(channel, value);
  });
  const flames = () =>
    container.querySelectorAll('[data-role="engine-flame"]').length;
  return { run, flames };
}

describe("VesselSchematic: a planned flight's engines", () => {
  it("draws a flame while the prediction burns the engine, and none once it throttles down", async () => {
    const { run, flames } = renderPlanned();
    await waitFor(() => expect(flames()).toBe(1));
    act(() => run.emit("vessel.control", { throttle: 0 }));
    await waitFor(() => expect(flames()).toBe(0));
  });
});
