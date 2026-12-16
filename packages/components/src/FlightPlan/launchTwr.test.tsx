import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { NULL_DISPLAY } from "@ksp-gonogo/ui-kit";
import { describe, expect, it } from "vitest";
import { TwrComponent } from "../Twr";
import { emitAt, KERBIN, MUN, type TestBody } from "../test/bodyEmits";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { LaunchTwr } from "./launchTwr";

const LAUNCH = {
  stepId: "up",
  kind: "launch",
  label: "Launch",
  from: 10,
  to: 40,
};
const AT = (validAt: number) => ({ validAt, deliveredAt: validAt * 1_000 });

const stage = (n: number, thrustActual: number, startMass: number) => ({
  stage: n,
  thrustActual,
  startMass,
});

/** A craft on the pad of `body` at 10 s, and burning its first stage half a second later, with the moment on screen at `viewUt`. */
function renderBoth(body: TestBody | undefined, viewUt: number) {
  const fixture = setupStreamFixture({ pinnedUt: viewUt, suspendFrames: true });
  render(
    <fixture.Provider>
      <div data-testid="row">
        <LaunchTwr phase={LAUNCH} />
      </div>
      <TwrComponent config={{}} id="twr" w={4} h={5} />
    </fixture.Provider>,
  );
  act(() => {
    if (body) emitAt(fixture, body, undefined, 10);
    fixture.emit("vessel.structure", { currentStage: 2 }, AT(10));
    fixture.emit("dv.stages", [stage(1, 200, 10), stage(0, 60, 3)], AT(10));
    fixture.emit(
      "vessel.propulsion",
      { totalMass: 10, dryMass: 4, currentThrust: 0, availableThrust: 0 },
      AT(10),
    );
    fixture.emit("dv.stages", [stage(1, 210, 9), stage(0, 60, 3)], AT(10.5));
    fixture.emit(
      "vessel.propulsion",
      { totalMass: 9, dryMass: 4, currentThrust: 210, availableThrust: 210 },
      AT(10.5),
    );
  });
  return screen.getByTestId("row");
}

describe("the Launch step's TWR", () => {
  it.each([
    [KERBIN, "2.04"],
    [MUN, "12.29"],
  ])("is the TWR widget's own figure on the pad of $name", async (body, figure) => {
    const row = renderBoth(body, 10);
    await waitFor(() => expect(row.textContent).toContain(figure));
    expect(screen.getByLabelText(`TWR ${figure}`)).toBeTruthy();
  });

  it("stays the figure at ignition when the timeline is scrubbed on", async () => {
    const row = renderBoth(KERBIN, 30);
    await waitFor(() => expect(row.textContent).toContain("2.04"));
    expect(screen.getByLabelText("TWR 2.38")).toBeTruthy();
  });

  it("gives no figure while the launch body's gravity is not known", async () => {
    const row = renderBoth(undefined, 10);
    await act(async () => {});
    expect(row.textContent).toBe(`TWR${NULL_DISPLAY}`);
  });
});
