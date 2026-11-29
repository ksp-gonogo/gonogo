import type { VesselTopology } from "@ksp-gonogo/core";
import { TelemetryOverlayProvider } from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { NULL_DISPLAY } from "@ksp-gonogo/ui-kit";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { topologyToVesselPartsWire } from "../test/topologyToVesselPartsWire";
import fuellinePostStage2 from "./__fixtures__/fuelline-tester-poststage2.json";
import { VesselSchematicComponent } from "./index";

/** A part's hover card and window where no part actions are going to arrive: each says its final word and never that it is still waiting. */

const TOPOLOGY = fuellinePostStage2["v.topology"] as VesselTopology;
const PART = TOPOLOGY.parts[0];
const ONLY_IN_FLIGHT = "Part actions are available only in flight.";

async function findPart() {
  return waitFor(() => {
    const found = screen
      .getAllByRole("button")
      .find((el) =>
        (el.getAttribute("aria-label") ?? "").includes(PART.title ?? PART.name),
      );
    if (!found)
      throw new Error("no focusable part matched the fixture's title");
    return found;
  });
}

function renderInEditor() {
  const fixture = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
  render(
    <fixture.Provider>
      <VesselSchematicComponent id="vessel-schematic-editor" w={8} h={10} />
    </fixture.Provider>,
  );
  act(() => {
    fixture.emit("spaceCenter.scene", { scene: "Editor" });
    fixture.emit("vessel.parts", topologyToVesselPartsWire(TOPOLOGY));
  });
}

/** A mode that answers for the whole craft and holds no part actions, as a prediction does. */
function renderUnderPrediction() {
  const live = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
  const run = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
  render(
    <live.Provider>
      <run.Provider>
        <span />
      </run.Provider>
      <TelemetryOverlayProvider
        overlay={{
          mode: "planning",
          topics: ["vessel.parts"],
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
    live.emit("spaceCenter.scene", { scene: "Flight" });
    run.emit("vessel.parts", topologyToVesselPartsWire(TOPOLOGY));
  });
}

describe("VesselSchematic: part actions that are not coming", () => {
  it("says on the editor's hover card what its window says", async () => {
    renderInEditor();

    await userEvent.setup().hover(await findPart());

    expect(screen.getByText(ONLY_IN_FLIGHT)).toBeTruthy();
    expect(screen.queryByText("checking...")).toBeNull();
    expect(screen.queryByText("Open to see this part's window")).toBeNull();
  });

  it("gives no reading on the hover card of a predicted craft", async () => {
    renderUnderPrediction();

    await userEvent.setup().hover(await findPart());

    const row = screen.getByText("actions").parentElement;
    expect(row?.textContent).toBe(`actions${NULL_DISPLAY}`);
  });

  it("does not wait for actions in a predicted craft's part window", async () => {
    renderUnderPrediction();

    await userEvent
      .setup()
      .pointer({ keys: "[MouseRight]", target: await findPart() });

    const opened = await screen.findByRole("region", { name: /window/ });
    expect(screen.queryByText("Awaiting actions...")).toBeNull();
    expect(opened.textContent).toContain(NULL_DISPLAY);
  });
});
