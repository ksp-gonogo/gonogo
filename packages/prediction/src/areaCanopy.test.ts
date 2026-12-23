import { stockAero } from "./aero/stock";
import { LiveCraft } from "./liveCraft";
import { simulate } from "./simulate";
import { parachuteHopCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { CraftPart, PartCanopy, PredictionInput } from "./types";

/** Still air a craft falls through, in which a canopy that drags by its own area may open. */
const FALLING = { speed: 0, mach: 0, density: 0, descending: true };

const circle = (diameter: number) => (Math.PI * diameter * diameter) / 4;

const canopy = (
  partOpen: number,
  open: number,
  rest: Partial<PartCanopy> = {},
): PartCanopy => ({
  dragCoefficient: 1,
  partOpenArea: circle(partOpen),
  openArea: circle(open),
  partOpenSeconds: 2,
  openSeconds: 6,
  minPressure: 0.04,
  opensFullyBelow: 1_000,
  ...rest,
});

const MK16 = canopy(0.8, 20.7);
const MAIN = canopy(2.5, 51.2);
const DROGUE = canopy(0.9, 6.3, {
  dragCoefficient: 1.25,
  minPressure: 0.02,
  opensFullyBelow: 2_500,
  partOpenSeconds: 1,
  openSeconds: 4,
});
const REEFED = canopy(1.25, 30, { minPressure: 0.01, opensFullyBelow: 700 });
const SIZED = canopy(2.2, 43, { opensFullyBelow: 700 });

interface Drop {
  pod: number;
  canopies: readonly PartCanopy[];
  height?: number;
  down?: number;
  across?: number;
  chute?: Partial<CraftPart>;
  /** True for a pilot who goes on pressing for parachutes all the way down. */
  pressing?: boolean;
  /** Parts fitted to the pod besides its parachutes. */
  fitted?: readonly Omit<CraftPart, "parentId" | "rotation">[];
}

/** A pod with a packed parachute part on top for each canopy, let go falling with its parachutes armed. */
async function drop({
  pod,
  canopies,
  height = 15_000,
  down = 200,
  across = 0,
  chute = {},
  pressing = false,
  fitted = [],
}: Drop) {
  let armed = false;
  const base = parachuteHopCraft();
  const capsule = base.craft.parts.find((p) => p.name === "mk1pod.v2");
  const packed = base.craft.parts.find((p) => p.name === "parachuteSingle");
  if (!capsule || !packed) throw new Error("the craft has no pod or parachute");
  const { parachute: _stock, ...bare } = packed;
  const { ground: _ground, ...rest } = base;
  const turning = (2 * Math.PI) / rest.body.rotationPeriod;
  const r = rest.body.radius + height;
  const input: PredictionInput = {
    ...rest,
    craft: {
      ...base.craft,
      parts: [
        { ...capsule, dryMass: pod, stackAttachments: [] },
        ...canopies.map((c, i) => ({
          ...bare,
          id: `chute${i}`,
          parentId: capsule.id,
          dryMass: 0.1,
          position: [0.3 * i, 0.8, 0] as const,
          stage: 0,
          stackAttachments: [],
          canopies: [c],
          ...chute,
        })),
        ...fitted.map((part) => ({
          ...part,
          parentId: capsule.id,
          rotation: capsule.rotation,
        })),
      ],
    },
    system: stockSystem(77_560),
    start: {
      position: [r, 0, 0],
      velocity: [-down, turning * r + across, 0],
      stage: 1,
      throttle: 0,
    },
    plan: { steps: [] },
  };
  const run = await simulate(input, {
    paths: keplerPaths,
    aero: stockAero,
    pilot: {
      id: "test:arm",
      begin: () => ({
        reached: new Map(),
        covers: new Set(),
        events: [],
        error: undefined,
        finished: false,
        step: () => {
          const parachutes = !armed || pressing;
          armed = true;
          return {
            throttle: 0,
            attitude: { kind: "retrograde", frame: "surface" },
            ...(parachutes ? { parachutes } : {}),
          };
        },
      }),
    },
    maxTime: 2_000,
    sampleInterval: 0.5,
  });
  if (run.outcome.kind !== "impact") throw new Error("it never came down");
  return { ...run, outcome: run.outcome, parachutes: run.parachutes ?? [] };
}

describe("a craft falling under canopies that drag by their area", () => {
  it.each([
    ["one main", { pod: 1.2, canopies: [MK16] }, 8.19, 116.8],
    [
      "a drogue and a main",
      { pod: 5.4, canopies: [DROGUE, MAIN] },
      6.73,
      201.3,
    ],
    ["a reefed main", { pod: 2, canopies: [REEFED] }, 7.15, 89.8],
    ["a main sized to the craft", { pod: 3, canopies: [SIZED] }, 6.04, 127.8],
    [
      "one main back from orbit",
      { pod: 1.2, canopies: [MK16], height: 70_000, down: 300, across: 1_950 },
      8.19,
      287.8,
    ],
  ])("lands under %s at the speed and time RealChute gives", async (_name, craft, speed, t) => {
    const { outcome } = await drop(craft);
    expect(Math.abs(outcome.speed - speed)).toBeLessThan(0.1);
    expect(Math.abs(outcome.t - t) / t).toBeLessThan(0.03);
  });

  it("opens each canopy part way by the air and fully by its own height", async () => {
    const { parachutes } = await drop({ pod: 5.4, canopies: [DROGUE, MAIN] });
    expect(parachutes.map((p) => [p.partId, p.state])).toEqual([
      ["chute0", "semi-deployed"],
      ["chute1", "semi-deployed"],
      ["chute0", "deployed"],
      ["chute1", "deployed"],
    ]);
    expect(parachutes[2].altitude).toBeGreaterThan(2_480);
    expect(parachutes[2].altitude).toBeLessThanOrEqual(2_500);
    expect(parachutes[3].altitude).toBeGreaterThan(980);
    expect(parachutes[3].altitude).toBeLessThanOrEqual(1_000);
  });

  it("opens straight to full where the air first lets it below that height", async () => {
    const { parachutes, outcome } = await drop({
      pod: 1.2,
      canopies: [MK16],
      height: 900,
      down: 50,
    });
    expect(parachutes.map((p) => p.state)).toEqual(["deployed"]);
    expect(Math.abs(outcome.speed - 8.19)).toBeLessThan(0.1);
  });

  it("falls on the main alone once a drogue is cut away", async () => {
    const alone = await drop({ pod: 1.3, canopies: [MK16] });
    const cut = await drop({
      pod: 1.2,
      canopies: [{ ...DROGUE, cutsBelow: 1_200 }, MK16],
      pressing: true,
    });
    expect(Math.abs(cut.outcome.speed - alone.outcome.speed)).toBeLessThan(0.1);
    expect(cut.parachutes.map((p) => [p.partId, p.state])).toContainEqual([
      "chute0",
      "deployed",
    ]);
    expect(cut.samples.at(-1)?.modules?.parachutes.chute0).toBe("stowed");
  });

  it("still opens the main packed in the same part once the drogue is cut away", async () => {
    const { outcome } = await drop({
      pod: 1.2,
      canopies: [MK16],
      chute: {
        canopies: [
          { ...DROGUE, cutsBelow: 3_000 },
          { ...MK16, minPressure: 0.75 },
        ],
      },
    });
    expect(Math.abs(outcome.speed - 8.19)).toBeLessThan(0.1);
  });

  it("opens a canopy that goes by height at that height, whatever the air", async () => {
    const { minPressure: _none, ...byHeight } = MK16;
    const { parachutes } = await drop({
      pod: 1.2,
      canopies: [{ ...byHeight, opensBelow: 3_000 }],
    });
    expect(parachutes[0]?.state).toBe("semi-deployed");
    expect(parachutes[0]?.altitude).toBeGreaterThan(2_950);
    expect(parachutes[0]?.altitude).toBeLessThanOrEqual(3_000);
  });

  it("holds a canopy packed for as long as its timer runs", async () => {
    const { parachutes } = await drop({
      pod: 1.2,
      canopies: [{ ...MK16, delaySeconds: 20 }],
    });
    expect(parachutes[0]?.t).toBeGreaterThanOrEqual(20);
    expect(parachutes[0]?.t).toBeLessThan(21);
  });
});

describe("a craft falling under a canopy with an airbrake fitted", () => {
  const brake = (deployed: boolean): Drop["fitted"] => [
    {
      id: "brake",
      name: "airbrake1",
      title: "A.I.R.B.R.A.K.E.S",
      position: [0, 0, 0.7],
      dryMass: 0.05,
      size: [0.6, 1.2, 0.1],
      centreOfMassOffset: [0, 0, 0],
      stage: -1,
      resources: [],
      angularDrag: 0,
      stackAttachments: [],
      liftingSurface: {
        liftCoefficient: 0.38,
        normal: [0, 0, 1],
        internalDrag: true,
        curve: "SpeedBrake",
        controlRange: 70,
        controlArea: 1,
        ignorePitch: true,
        airbrake: {
          retractedNormal: [0, 0, 1],
          deployedNormal: [0, Math.SQRT1_2, Math.SQRT1_2],
          deployed,
        },
      },
    },
  ];

  it("is slowed by the open airbrake before the canopy opens and lands on the canopy all the same", async () => {
    const fall = { pod: 1.2, canopies: [MK16], height: 30_000 };
    const closed = await drop({ ...fall, fitted: brake(false) });
    const open = await drop({ ...fall, fitted: brake(true) });
    expect(open.parachutes[0].speed).toBeLessThan(
      closed.parachutes[0].speed - 50,
    );
    expect(open.outcome.t).toBeGreaterThan(closed.outcome.t + 10);
    expect(Math.abs(open.outcome.speed - closed.outcome.speed)).toBeLessThan(
      0.1,
    );
    expect(open.parachutes.map((p) => p.state)).toEqual(
      closed.parachutes.map((p) => p.state),
    );
  });
});

describe("a craft falling under a stock parachute", () => {
  it("lands where it did before canopies were flown by their area", async () => {
    const stock = parachuteHopCraft().craft.parts.find(
      (p) => p.name === "parachuteSingle",
    )?.parachute;
    const { outcome } = await drop({
      pod: 1.2,
      canopies: [MK16],
      chute: { canopies: undefined, parachute: stock },
    });
    /* The last digits differ between macOS and Linux, whose maths libraries round powers and trigonometry differently. The model is the same on both. */
    expect(outcome.speed).toBeCloseTo(6.3638435178535, 12);
    expect(outcome.t).toBeCloseTo(210.1527203225826, 12);
  });
});

describe("a canopy's drag area on a craft", () => {
  const craftWith = (part: Partial<CraftPart>) => {
    const { craft } = parachuteHopCraft();
    return new LiveCraft({
      ...craft,
      parts: craft.parts.map((p) =>
        p.parachute
          ? { ...p, parachute: undefined, canopies: [MK16], ...part }
          : p,
      ),
    });
  };

  it("is whole at once where a craft taken up in flight has it open already", () => {
    const live = craftWith({});
    live.resumeAt(0);
    live.updateParachutes(0.9, 3_000, FALLING, 0);
    expect(live.canopyDrag(0)[0].area).toBeCloseTo(MK16.partOpenArea, 9);

    const low = craftWith({});
    low.resumeAt(0);
    low.updateParachutes(0.9, 400, FALLING, 0);
    expect(low.canopyDrag(0)[0].area).toBeCloseTo(MK16.openArea, 9);
  });

  it("still opens over its own time where the craft taken up was too high for it", () => {
    const live = craftWith({});
    live.resumeAt(0);
    live.updateParachutes(0.001, 40_000, FALLING, 0);
    live.updateParachutes(0.9, 3_000, FALLING, 5);
    expect(live.canopyDrag(6)[0].area).toBeLessThan(MK16.partOpenArea / 2);
  });

  it("is nothing while a closed fairing or cargo bay keeps the air off the part", () => {
    const { craft } = parachuteHopCraft();
    const pod = craft.parts.find((p) => !p.parachute)?.id ?? "";
    const live = craftWith({ shieldedBy: [pod] });
    live.armParachutes();
    live.updateParachutes(0.9, 400, FALLING, 0);
    expect(live.canopyDrag(20)).toEqual([]);
  });
});
