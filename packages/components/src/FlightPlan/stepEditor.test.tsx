import {
  PerfBudget,
  registerStockBodies,
  resetPlanningRun,
  setPathSource,
  setPlanningSettleForTests,
  setPlanningSteps,
  setPredictionClient,
  usePlanningStepOrbit,
} from "@ksp-gonogo/core";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { getModeSource, value } from "@ksp-gonogo/sitrep-sdk";
import { resetScreenModeForTests } from "@ksp-gonogo/sitrep-sdk/spine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@ksp-gonogo/test-utils";
import { ModalProvider, NULL_DISPLAY } from "@ksp-gonogo/ui-kit";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import editor from "../../../core/src/planning/__fixtures__/editor-scripted-launch.json";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { stepTarget } from "./format";
import { EditManeuver } from "./maneuver";
import { type FlightPlan, MANEUVER, type PlanStep } from "./plan";
import { readFlightPlanSet, resetPlanStoreCache, savePlan } from "./planStore";

/** A Maneuver step's editor with the orbit the prediction has as the step begins. */

const MU = editor.body.mu;
const SMA = 700_000;
const ECC = 0.05;

const ORBIT = {
  sma: SMA,
  ecc: ECC,
  inc: 0,
  lan: 0,
  argPe: 0,
  meanAnomalyAtEpoch: 0,
  apoapsis: SMA * (1 + ECC) - editor.body.radius,
  periapsis: SMA * (1 - ECC) - editor.body.radius,
  timeToAp: Math.PI * Math.sqrt(SMA ** 3 / MU),
  timeToPe: 2 * Math.PI * Math.sqrt(SMA ** 3 / MU),
  mu: MU,
};

const STEP: PlanStep = {
  id: "round",
  kind: MANEUVER,
  inputs: {
    moment: "apoapsis",
    prograde: value("m/s", 0),
    normal: value("m/s", 0),
    radial: value("m/s", 0),
  },
};

const PLAN: FlightPlan = {
  id: "to-orbit",
  name: "To orbit",
  reserve: 0.1,
  steps: [STEP],
};

/* Inbound on an escape path whose periapsis is 100 km up. */
const ESCAPE = {
  ...ORBIT,
  sma: -1_000_000,
  ecc: 1.7,
  meanAnomalyAtEpoch: -0.5,
  apoapsis: 0,
  periapsis: 700_000 - editor.body.radius,
  timeToAp: undefined,
  timeToPe: undefined,
};

let began: typeof ORBIT | typeof ESCAPE = ORBIT;

/** A prediction client whose one run began the step on the orbit set. */
const answering: NonNullable<Parameters<typeof setPredictionClient>[0]> = {
  predict: async ({ onPartial }) => {
    const prediction = {
      runs: [
        {
          run: 0,
          weight: 0,
          draws: {},
          track: [],
          samples: [],
          stages: [],
          apex: { t: 0, altitude: 0 },
          outcome: { kind: "flying", t: 900 },
          steps: [
            {
              stepId: STEP.id,
              covered: true,
              orbitBefore: { t: 600, body: "Kerbin", orbit: began },
            },
          ],
          events: [],
          maxAngleOfAttack: 0,
        },
      ],
      centre: 0,
      planned: 1,
      aeroModel: "stock",
      pilot: "plan",
      feasibility: [],
      gaps: [],
    };
    onPartial?.(prediction as never);
    return prediction as never;
  },
  balance: () => Promise.resolve(undefined),
  full: () => Promise.resolve(undefined),
  cancel: () => {},
  dispose: () => {},
};

/* Kerbin's sphere of influence, as the body table states it. */
let reach = 84_000_000;

/* A fresh payload each time, since a stream hydrates the one it is given in place. */
const bodies = () => ({
  bodies: [
    {
      name: "Kerbin",
      index: 1,
      radius: editor.body.radius,
      gravParameter: MU,
      rotationPeriod: editor.body.rotationPeriod,
      atmosphere: { depth: 70_000 },
      sphereOfInfluence: reach,
    },
  ],
});

/** The planning source started as the hosting screen starts it, hearing the editor's craft and bodies. */
function startPlanning() {
  const watchers = new Map<
    string,
    (payload: unknown, validAt: number, current: boolean) => void
  >();
  const source = getModeSource("planning");
  if (!source) throw new Error("no planning source is registered");
  const stop = source.start({
    inputs: {},
    watch: (topic, onValue) => {
      watchers.set(topic, onValue);
      return () => watchers.delete(topic);
    },
    publish: () => undefined,
  });
  const say = (topic: string, payload: unknown) =>
    watchers.get(topic)?.(payload, 50_000, true);
  say("spaceCenter.scene", { scene: "Editor" });
  say("trackingStation.bodies", bodies());
  say("editor.craft", editor.craft);
  say("editor.parts", editor.parts);
  say("editor.launch", editor.launch);
  say("editor.physics", editor.physics);
  return stop;
}

function Probe() {
  return usePlanningStepOrbit(STEP.id) ? <span>orbit known</span> : null;
}

describe("a Maneuver step's editor with a predicted orbit", () => {
  let stop: (() => void) | undefined;

  /* A change made while a round is on show otherwise starts the next one on a timer, which fires after the wait for the orbit has resolved. */
  beforeAll(() => setPlanningSettleForTests(0));
  afterAll(() => setPlanningSettleForTests(undefined));

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    localStorage.clear();
    resetPlanStoreCache();
    registerStockBodies();
    resetPlanningRun();
    savePlan(PLAN);
    began = ORBIT;
    reach = 84_000_000;
  });

  afterEach(() => {
    act(() => resetScreenModeForTests());
    stop?.();
    stop = undefined;
  });

  async function open(step: PlanStep = STEP) {
    const stream = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
    render(
      <ModalProvider>
        <stream.Provider>
          <Probe />
          <section aria-label="editor">
            <EditManeuver
              plan={PLAN}
              step={step}
              onDone={() => {}}
              onRemove={() => {}}
            />
          </section>
        </stream.Provider>
      </ModalProvider>,
    );
    act(() => stream.emit("trackingStation.bodies", bodies()));
    await act(async () => {
      setPredictionClient(answering);
      setPathSource(keplerSource);
      setPlanningSteps([
        {
          id: "up",
          kind: "launch",
          inputs: { heading: 90, clearAltitude: 10_000 },
        },
      ]);
      stop = startPlanning();
      await new Promise((r) => setTimeout(r, 0));
    });
    await screen.findByText("orbit known", {}, { timeout: 20_000 });
    return screen.getByRole("region", { name: "editor" });
  }

  const figure = (editorBox: HTMLElement, label: string) =>
    within(editorBox).getByText(label).nextElementSibling?.textContent ?? "";

  it("works the circularising burn out on that orbit and saves it as a point and a Δv", async () => {
    const box = await open();
    const apoapsis = SMA * (1 + ECC);
    const needed =
      Math.sqrt(MU / apoapsis) - Math.sqrt(MU * (2 / apoapsis - 1 / SMA));

    await waitFor(() => expect(figure(box, "ΔV")).toContain(needed.toFixed(1)));
    expect(figure(box, "New Ecc")).toBe("0.0000");
    fireEvent.click(within(box).getByRole("button", { name: "Save" }));
    await act(async () => {});

    const inputs = readFlightPlanSet().plans[0]?.steps[0]?.inputs;
    expect(inputs?.moment).toBe("apoapsis");
    expect(inputs?.at).toBeUndefined();
    expect(
      (inputs?.prograde as { magnitude: number } | undefined)?.magnitude,
    ).toBeCloseTo(needed, 3);
    await act(async () => {
      stop?.();
      stop = undefined;
    });
  }, 30_000);

  it("shows the orbit a custom burn at periapsis leads to", async () => {
    const box = await open();
    fireEvent.change(within(box).getByLabelText("Maneuver preset"), {
      target: { value: "custom-peri" },
    });
    fireEvent.change(within(box).getByLabelText(/Prograde/), {
      target: { value: "40" },
    });

    await waitFor(() => expect(figure(box, "ΔV")).toContain("40.0"));
    expect(Number(figure(box, "New Ecc"))).toBeGreaterThan(ECC);
    await act(async () => {
      stop?.();
      stop = undefined;
    });
  }, 30_000);

  const offered = (box: HTMLElement) =>
    within(within(box).getByLabelText("Maneuver preset"))
      .getAllByRole("option")
      .map((o) => o.textContent);

  it("offers no capture on an orbit that closes", async () => {
    const box = await open();

    expect(offered(box)).not.toContain("Capture at Periapsis");
    await act(async () => {
      stop?.();
      stop = undefined;
    });
  }, 30_000);

  it("captures at periapsis on an escape path, saved as that point and a retrograde Δv", async () => {
    began = ESCAPE;
    const box = await open();
    const r = 700_000;
    const needed = Math.sqrt(MU * (2 / r - 1 / ESCAPE.sma)) - Math.sqrt(MU / r);

    await waitFor(() => expect(figure(box, "ΔV")).toContain(needed.toFixed(1)));
    expect(offered(box)).toEqual([
      "Capture at Periapsis",
      "Custom burn at Periapsis",
    ]);
    expect(
      (within(box).getByLabelText("Maneuver preset") as HTMLSelectElement)
        .value,
    ).toBe("capture-peri");
    expect(figure(box, "New Ecc")).toBe("0.0000");
    fireEvent.click(within(box).getByRole("button", { name: "Save" }));
    await act(async () => {});

    const inputs = readFlightPlanSet().plans[0]?.steps[0]?.inputs;
    expect(inputs?.moment).toBe("periapsis");
    expect(
      (inputs?.prograde as { magnitude: number } | undefined)?.magnitude,
    ).toBeCloseTo(-needed, 3);
    await act(async () => {
      stop?.();
      stop = undefined;
    });
  }, 30_000);

  it("plans no capture where the periapsis is inside the atmosphere, and says so", async () => {
    began = { ...ESCAPE, ecc: 1.64 };
    const box = await open();

    await waitFor(() =>
      expect(within(box).getByText("Inside the atmosphere")).toBeTruthy(),
    );
    expect(
      within(box)
        .getByRole("button", { name: "Save" })
        .getAttribute("aria-description"),
    ).toBe("There is no plan yet");
    await act(async () => {
      stop?.();
      stop = undefined;
    });
  }, 30_000);

  /* The step as the saved plans hold it, read back from storage. */
  const reread = () => {
    resetPlanStoreCache();
    return readFlightPlanSet().plans[0]?.steps[0] as PlanStep;
  };

  const picked = (box: HTMLElement) =>
    (within(box).getByLabelText("Maneuver preset") as HTMLSelectElement).value;

  it("reopens a saved circularising burn as that preset, keeping its Δv until the next save", async () => {
    const first = await open();
    await waitFor(() => expect(figure(first, "ΔV")).toContain("m/s"));
    fireEvent.click(within(first).getByRole("button", { name: "Save" }));
    await act(async () => {});
    const saved = reread();
    /* The first source stops before the editor opens again, or it runs on beside the second. */
    await act(async () => stop?.());
    cleanup();

    expect(saved.inputs.preset).toBe("circularize-apo");
    expect(stepTarget(saved)).toMatch(/m\/s at apoapsis$/);
    /* The orbit the prediction has now is rounder than the one it was saved on. */
    began = { ...ORBIT, ecc: ECC / 2 };
    const second = await open(saved);

    expect(picked(second)).toBe("circularize-apo");
    await waitFor(() => expect(figure(second, "New Ecc")).toBe("0.0000"));
    expect(reread().inputs.prograde).toEqual(saved.inputs.prograde);
    await act(async () => {
      stop?.();
      stop = undefined;
    });
  }, 30_000);

  it("reads a saved step that states no preset by its Δv, as before", async () => {
    const box = await open({
      ...STEP,
      inputs: { ...STEP.inputs, prograde: value("m/s", 25) },
    });

    expect(picked(box)).toBe("custom-apo");
    await act(async () => {
      stop?.();
      stop = undefined;
    });
  }, 30_000);

  const choose = (box: HTMLElement, preset: string) =>
    fireEvent.change(within(box).getByLabelText("Maneuver preset"), {
      target: { value: preset },
    });

  it("matches an inclination at the next node of the predicted orbit, saved as that node, a Δv and the target", async () => {
    began = { ...ORBIT, inc: 6, argPe: 40 };
    const box = await open();
    choose(box, "match-inclination");
    fireEvent.change(within(box).getByLabelText(/Target inc/), {
      target: { value: "1" },
    });

    await waitFor(() => expect(figure(box, "New Inc")).toMatch(/^1\.0/));
    fireEvent.click(within(box).getByRole("button", { name: "Save" }));
    await act(async () => {});
    const saved = reread();

    /* From periapsis, 40 degrees past the ascending node, the descending node comes first. */
    expect(saved.inputs.moment).toBe("descending node");
    expect(saved.inputs.preset).toBe("match-inclination");
    expect(saved.inputs.at).toBeUndefined();
    const normal = (saved.inputs.normal as { magnitude: number }).magnitude;
    expect(Math.abs(normal)).toBeGreaterThan(150);
    /* The first source stops before the editor opens again, or it runs on beside the second. */
    await act(async () => stop?.());
    cleanup();

    const second = await open(saved);
    expect(picked(second)).toBe("match-inclination");
    expect(
      (within(second).getByLabelText(/Target inc/) as HTMLInputElement).value,
    ).toBe("1");
    await act(async () => {
      stop?.();
      stop = undefined;
    });
  }, 30_000);

  it("matches no inclination on an orbit with no node, and says why", async () => {
    const box = await open();
    choose(box, "match-inclination");
    await act(async () => {});

    expect(figure(box, "ΔV")).toBe(NULL_DISPLAY);
    expect(
      within(box)
        .getByRole("button", { name: "Save" })
        .getAttribute("aria-description"),
    ).toBe("This orbit has no ascending node");
    await act(async () => {
      stop?.();
      stop = undefined;
    });
  }, 30_000);

  it("plans no capture where the periapsis is beyond the sphere of influence, and says so", async () => {
    began = ESCAPE;
    reach = 650_000;
    const box = await open();

    await waitFor(() =>
      expect(
        within(box).getByText("Outside the sphere of influence"),
      ).toBeTruthy(),
    );
    expect(
      within(box)
        .getByRole("button", { name: "Save" })
        .getAttribute("aria-description"),
    ).toBe("There is no plan yet");
    await act(async () => {
      stop?.();
      stop = undefined;
    });
  }, 30_000);
});
