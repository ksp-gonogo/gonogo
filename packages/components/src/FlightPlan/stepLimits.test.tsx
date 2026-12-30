import { type PlanStepValue, value } from "@ksp-gonogo/sitrep-sdk";
import { act, fireEvent, render, screen, within } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { savePlan } from "./planStore";
import { applyHere, EDITOR_CRAFT, loadSave } from "./saveScene";
import { FlightPlanSection } from "./section";
import { withinLimits } from "./stepLimits";

const KERBIN = { radius: 600_000, soi: 84_159_286 };

const storedInputs = (): Record<string, { magnitude: number }> => {
  const plans: {
    id: string;
    steps: { inputs: Record<string, { magnitude: number }> }[];
  }[] = JSON.parse(localStorage.getItem("gonogo.flightPlans") ?? "[]");
  return plans.find((p) => p.id === "limited")?.steps[0]?.inputs ?? {};
};

/** Opens the editor of the one step of a plan, holding `inputs`. */
async function opened(
  kind: string,
  name: string,
  inputs: Record<string, PlanStepValue>,
) {
  savePlan({
    id: "limited",
    name: "Limited",
    reserve: 0.1,
    steps: [{ id: "s1", kind, inputs }],
  });
  applyHere(EDITOR_CRAFT, "limited");
  const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
  render(
    <fixture.Provider>
      <ModalProvider>
        <FlightPlanSection />
      </ModalProvider>
    </fixture.Provider>,
  );
  act(() => loadSave(fixture.emit));
  act(() => fixture.emit("spaceCenter.scene", { scene: "Editor" }));
  fireEvent.click(await screen.findByRole("button", { name }));
  return screen.findByRole("dialog", { name });
}

const saveIn = (dialog: HTMLElement) =>
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

describe("a plan step's number fields", () => {
  it("shows a heading past a full turn as a full turn once the field is left, and saves that", async () => {
    const dialog = await opened("launch", "Launch", {
      heading: value("°", 90),
      clearAltitude: value("km", 10),
    });
    const heading = within(dialog).getByRole("spinbutton", {
      name: /Heading/,
    }) as HTMLInputElement;
    fireEvent.focus(heading);
    fireEvent.change(heading, { target: { value: "999999999999" } });
    fireEvent.blur(heading);
    expect(heading.value).toMatch(/^360/);
    saveIn(dialog);
    expect(storedInputs().heading.magnitude).toBe(360);
    await act(async () => {});
  });

  it("saves a number typed and saved without leaving the field at its limit", async () => {
    const dialog = await opened("launch", "Launch", {
      heading: value("°", 90),
      clearAltitude: value("km", 10),
    });
    const heading = within(dialog).getByRole("spinbutton", { name: /Heading/ });
    fireEvent.focus(heading);
    fireEvent.change(heading, { target: { value: "999999999999" } });
    fireEvent.keyDown(heading, { key: "Enter" });
    expect(storedInputs().heading.magnitude).toBe(360);
    await act(async () => {});
  });

  it("corrects an impossible value a plan already holds when the step is saved", async () => {
    const dialog = await opened("take-off", "Take off", {
      pitch: value("°", 12),
      until: value("m", -5),
    });
    saveIn(dialog);
    expect(storedInputs().until.magnitude).toBeGreaterThan(0);
    expect(storedInputs().pitch.magnitude).toBe(12);
    await act(async () => {});
  });
});

describe("what an input of a step is limited to", () => {
  const magnitude = (
    kind: string,
    key: string,
    v: Parameters<typeof withinLimits>[2],
    body?: typeof KERBIN | { radius: number; soi: null },
  ) => (withinLimits(kind, key, v, body) as { magnitude: number }).magnitude;

  it("keeps an orbit's periapsis between sea level and the edge of the body's sphere of influence", () => {
    const at = (km: number) =>
      magnitude("reach-orbit", "periapsis", value("km", km), KERBIN);
    expect(at(-5)).toBe(0);
    expect(at(80)).toBe(80);
    expect(at(83_000)).toBe(83_000);
    expect(at(1e9)).toBeCloseTo(83_559.286, 3);
  });

  it("puts no top on an orbit's periapsis where the body's size is not known or it has no sphere of influence", () => {
    const high = value("km", 1e9);
    expect(magnitude("reach-orbit", "periapsis", high)).toBe(1e9);
    expect(
      magnitude("reach-orbit", "periapsis", high, {
        radius: 261_600_000,
        soi: null,
      }),
    ).toBe(1e9);
  });

  it("lets an arrival be planned below the surface, down to the body's centre", () => {
    const at = (km: number) =>
      magnitude("transfer", "arrivalPeriapsis", value("km", km), KERBIN);
    expect(at(-50)).toBe(-50);
    expect(at(-1e6)).toBe(-600);
  });

  it("keeps a wait between now and the latest the game's clock can run to", () => {
    expect(magnitude("wait", "duration", value("s", -1))).toBe(0);
    expect(magnitude("wait", "duration", value("s", 1e10))).toBe(1e10);
    expect(magnitude("wait", "duration", value("s", 2.5e16))).toBe(2 ** 46);
    expect(magnitude("wait", "ut", value("ut", 2.5e16))).toBe(2 ** 46);
  });

  it("leaves a height that ends a launch or a wait below sea level, and an Uplink's own step, as they are", () => {
    expect(magnitude("launch", "clearAltitude", value("km", -1))).toBe(-1);
    expect(magnitude("wait", "altitude", value("km", -1))).toBe(-1);
    expect(magnitude("demo.step", "heading", value("°", 5000))).toBe(5000);
  });

  it("gives back the very value it was given where that is allowed", () => {
    const held = value("°", 90);
    expect(withinLimits("launch", "heading", held)).toBe(held);
  });
});
