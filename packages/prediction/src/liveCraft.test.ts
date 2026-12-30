import { readFileSync } from "node:fs";
import { vi } from "vitest";
import { LiveCraft } from "./liveCraft";
import { recordedCraft, twoStageCraft } from "./test/fixtures";
import type {
  CraftPart,
  DragCube,
  PredictionInput,
  StatedChute,
} from "./types";

describe("the craft through a run", () => {
  it("weighs what the game weighed on the pad", () => {
    const mass = new LiveCraft(recordedCraft().craft).massProperties();
    expect(mass.mass).toBeCloseTo(6.3696, 3);
    expect(mass.dryMass).toBeCloseTo(2.3696, 3);
  });

  it("gives the mass working it out afresh gives, through every change to what it carries", () => {
    const live = new LiveCraft(recordedCraft().craft);
    const afresh = () => new LiveCraft(live).massProperties();
    const kept = live.massProperties();
    expect(kept).toEqual(afresh());

    live.adjust("ElectricCharge", -5);
    expect(live.massProperties()).toBe(kept);
    expect(live.massProperties()).toEqual(afresh());

    live.adjust("LiquidFuel", -10);
    expect(live.massProperties().mass).toBeLessThan(kept.mass);
    expect(live.massProperties()).toEqual(afresh());

    const tank = recordedCraft().craft.parts.find((p) =>
      p.resources.some((r) => r.name === "Oxidizer"),
    );
    live.drain(tank?.id ?? "", "Oxidizer", 3);
    expect(live.massProperties()).toEqual(afresh());

    live.fireStage();
    live.consume(live.burns(1, 0), 2);
    expect(live.massProperties()).toEqual(afresh());

    while (live.stage > 0) live.fireStage();
    expect(live.massProperties()).toEqual(afresh());
  });

  it("finds the stage Δv and burn time the game's own readout gave", () => {
    const live = new LiveCraft(recordedCraft().craft);
    const [stage] = live.remainingDv(1);
    /* The game: 3,103.0 m/s in vacuum, 2,424.2 m/s at sea level, 58.38 s. */
    expect(stage.dvVac).toBeCloseTo(3103, -1);
    expect(stage.dvActual).toBeCloseTo(2424.2, -1);
    expect(stage.burnTime).toBeCloseTo(58.38, 0);
    expect(stage.thrustVac).toBeCloseTo(215, 3);
    expect(stage.thrustActual).toBeCloseTo(167.97, 1);
    expect(stage.endMass).toBeCloseTo(2.3696, 3);
  });

  it("gives one row for a stage whose burn does not lighten the craft, when what it carries is not known", () => {
    const { craft } = recordedCraft();
    const live = new LiveCraft(craft);
    const battery = craft.parts.find((p) =>
      p.resources.some((r) => r.name === "ElectricCharge"),
    );
    live.drain(battery?.id ?? "", "ElectricCharge", Number.NaN);
    const rows = live.remainingDv(1);
    expect(rows.map((r) => r.stage)).toEqual([1]);
  });

  it("knows a stage still to fire releases a launch clamp, until that stage is fired", () => {
    const { craft } = recordedCraft();
    const held = {
      ...craft,
      parts: craft.parts.map((p) =>
        p.stage === 0 ? { ...p, launchClamp: true } : p,
      ),
    };
    const live = new LiveCraft(held);
    expect(live.clampsAhead).toBe(true);
    live.fireStage();
    live.fireStage();
    expect(live.clampsAhead).toBe(false);
    expect(new LiveCraft(craft).clampsAhead).toBe(false);
  });

  it("lights the engine on the first stage and arms the parachute on the last", () => {
    const live = new LiveCraft(recordedCraft().craft);
    expect(live.stage).toBe(2);
    expect(live.burns(1, 1)).toHaveLength(0);
    expect(live.enginesAhead).toBe(true);
    live.fireStage();
    expect(live.burns(1, 1)).toHaveLength(1);
    expect(live.enginesAhead).toBe(false);
    live.fireStage();
    live.updateParachutes(0.5, 5_000);
    expect(live.aeroParts().find((s) => s.part.parachute)?.parachute).toBe(
      "semi-deployed",
    );
    live.updateParachutes(0.9, 900);
    expect(live.aeroParts().find((s) => s.part.parachute)?.parachute).toBe(
      "deployed",
    );
  });

  it("flies each parachute in the state the game reports, whatever its stage", () => {
    const { craft } = recordedCraft();
    const id = craft.parts.find((p) => p.parachute)?.id ?? "";
    const canopy = (live: LiveCraft) =>
      live.aeroParts().find((s) => s.part.id === id)?.parachute;
    const resumed = (stage: number, state: StatedChute) => {
      const live = new LiveCraft(craft);
      live.resumeAt(stage, { [id]: state });
      return live;
    };
    /* Armed by hand with no stage fired */
    const armed = resumed(2, "armed");
    armed.updateParachutes(0.9, 900);
    expect(canopy(armed)).toBe("deployed");
    /* Disarmed after its stage fired */
    const stowed = resumed(0, "stowed");
    stowed.updateParachutes(0.9, 900);
    expect(canopy(stowed)).toBe("stowed");
    /* Already open, which is fully open below its own altitude */
    const open = resumed(2, "open");
    expect(canopy(open)).toBe("semi-deployed");
    open.updateParachutes(0.5, 5_000);
    expect(canopy(open)).toBe("semi-deployed");
    open.updateParachutes(0.9, 900);
    expect(canopy(open)).toBe("deployed");
    /* Cut, which no stage or arming brings back */
    const cut = resumed(0, "cut");
    cut.armParachutes();
    cut.updateParachutes(0.9, 900);
    expect(canopy(cut)).toBeUndefined();
    expect(cut.parachutesAhead).toBe(false);
  });

  it("takes a canopy on from as far open as the craft's own drag cube shows", () => {
    const { craft } = recordedCraft();
    const chuted = craft.parts.find((p) => p.parachute);
    const spec = chuted?.parachute;
    if (!chuted || !spec) throw new Error("no parachute on the craft");
    const opening = { semiSeconds: 2, fullSeconds: 8, curve: 2 };
    /* The cube a share of the way from part open to fully open */
    const cubeAt = (share: number): DragCube => {
      const at = (i: number) => {
        const from = spec.semiDeployed.area[i];
        return from + (spec.deployed.area[i] - from) * share;
      };
      return {
        ...spec.deployed,
        area: [at(0), at(1), at(2), at(3), at(4), at(5)],
      };
    };
    const flown = (share: number) => {
      const part = {
        ...chuted,
        dragCube: cubeAt(share),
        parachute: { ...spec, opening },
      };
      const live = new LiveCraft({
        ...craft,
        parts: craft.parts.map((p) => (p === chuted ? part : p)),
      });
      live.resumeAt(2, { [part.id]: "open" });
      return live;
    };
    const chute = (live: LiveCraft) =>
      live.aeroParts().find((s) => s.part.id === chuted.id);

    /* A quarter open, which the curve puts half way through its time */
    const partWay = flown(0.25);
    expect(chute(partWay)?.parachute).toBe("deployed");
    expect(chute(partWay)?.canopyOpen).toBeCloseTo(0.25, 6);
    partWay.updateParachutes(0.9, 600, undefined, 2);
    expect(chute(partWay)?.canopyOpen).toBeCloseTo(0.75 ** 2, 6);
    partWay.updateParachutes(0.9, 600, undefined, 4);
    expect(chute(partWay)?.canopyOpen ?? 1).toBe(1);

    /* Fully open already */
    expect(chute(flown(1))?.canopyOpen ?? 1).toBe(1);
    expect(chute(flown(1))?.parachute).toBe("deployed");

    /* Still part open below the height it opens fully at, so it starts to open now */
    const starting = flown(0);
    starting.updateParachutes(0.9, 600);
    expect(chute(starting)?.parachute).toBe("deployed");
    expect(chute(starting)?.canopyOpen).toBe(0);
  });

  it("keeps an armed parachute shut while the craft is faster than a canopy may open at", () => {
    const live = new LiveCraft(recordedCraft().craft);
    live.fireStage();
    live.fireStage();
    const fast = { speed: 400, mach: 1.2, density: 1 };
    expect(live.updateParachutes(0.9, 900, fast)).toEqual([]);
    expect(live.aeroParts().find((s) => s.part.parachute)?.parachute).toBe(
      "stowed",
    );
    expect(
      live.updateParachutes(0.9, 900, { ...fast, speed: 100 }),
    ).toHaveLength(2);
  });

  it("runs an engine dry and no further", () => {
    const live = new LiveCraft(recordedCraft().craft);
    live.fireStage();
    for (let i = 0; i < 70 * 50; i++) live.consume(live.burns(1, 0), 0.02);
    expect(live.burns(1, 0)).toHaveLength(0);
    expect(live.massProperties().mass).toBeCloseTo(2.3696, 3);
  });

  describe("a stage that separates only spent engines", () => {
    const withBooster = () => {
      const { craft } = recordedCraft();
      const tank = craft.parts.find((p) => p.id === "3889057004");
      const core = craft.parts.find((p) => p.id === "768324343");
      if (!tank || !core)
        throw new Error("the fixture lost its tank or engine");
      const parts: CraftPart[] = [
        ...craft.parts.map((p) => (p.id === core.id ? { ...p, stage: 2 } : p)),
        {
          ...craft.parts[0],
          id: "decoupler",
          parentId: tank.id,
          decoupler: true,
          crossfeed: false,
          stage: 1,
          resources: [],
          stackAttachments: [],
          parachute: undefined,
          engine: undefined,
        },
        {
          ...tank,
          id: "booster-tank",
          parentId: "decoupler",
          stage: -1,
          stackAttachments: [
            { partId: "booster-engine", direction: [0, -1, 0] },
          ],
        },
        {
          ...core,
          id: "booster-engine",
          parentId: "booster-tank",
          stage: 2,
          stackAttachments: [{ partId: "booster-tank", direction: [0, 1, 0] }],
        },
      ];
      return { ...craft, parts };
    };

    it("is spent once the booster's tank is dry and the core still burns", () => {
      const live = new LiveCraft(withBooster());
      live.fireStage();
      expect(live.spentAhead).toBe(false);
      live.drain("booster-tank", "LiquidFuel", 360);
      expect(live.spentAhead).toBe(true);
    });

    it("names a lit engine flamed out once its own tanks are dry, and the same states by the same object", () => {
      const live = new LiveCraft(withBooster());
      const onThePad = live.modules();
      expect(onThePad.engines).toEqual({
        "768324343": "inactive",
        "booster-engine": "inactive",
      });
      expect(Object.values(onThePad.parachutes)).toEqual(["stowed"]);
      live.fireStage();
      const lit = live.modules();
      expect(lit.engines["booster-engine"]).toBe("active");
      live.consume(live.burns(1, 0), 0.02);
      expect(live.modules()).toBe(lit);
      live.drain("booster-tank", "LiquidFuel", 360);
      expect(live.modules().engines).toEqual({
        "768324343": "active",
        "booster-engine": "flamed-out",
      });
    });

    it("is spent though the same stage lights an engine of the core's or arms a parachute", () => {
      const craft = withBooster();
      const engine = craft.parts.find((p) => p.id === "booster-engine");
      if (!engine) throw new Error("the fixture lost its booster");
      const second: CraftPart = {
        ...engine,
        id: "second-engine",
        parentId: "3889057004",
        stage: 1,
        stackAttachments: [{ partId: "3889057004", direction: [0, 1, 0] }],
      };
      const crafts = {
        engine: [...craft.parts, second],
        parachute: craft.parts.map((p) =>
          p.parachute ? { ...p, stage: 1 } : p,
        ),
      };
      for (const [lights, parts] of Object.entries(crafts)) {
        const live = new LiveCraft({ ...craft, parts });
        live.fireStage();
        expect(live.spentAhead, lights).toBe(false);
        live.drain("booster-tank", "LiquidFuel", 360);
        expect(live.spentAhead, lights).toBe(true);
      }
    });

    it("is not spent while the booster still has propellant, or once the core is dry too", () => {
      const live = new LiveCraft(withBooster());
      live.fireStage();
      live.drain("booster-tank", "Oxidizer", 440);
      expect(live.spentAhead).toBe(true);
      live.drain("3889057004", "LiquidFuel", 360);
      live.drain("3889057004", "Oxidizer", 440);
      expect(live.spentAhead).toBe(false);
    });

    it("never reads an engine whose propellant is not a known amount as flamed out", () => {
      const craft = withBooster();
      const live = new LiveCraft({
        ...craft,
        parts: craft.parts.map((p) =>
          p.id === "booster-tank"
            ? {
                ...p,
                resources: p.resources.map((r) => ({
                  ...r,
                  amount: Number.NaN,
                })),
              }
            : p,
        ),
      });
      live.fireStage();
      expect(live.spentAhead).toBe(false);
    });

    it("is not spent for an engine that was kept from lighting", () => {
      const live = new LiveCraft(withBooster());
      live.fireStage();
      live.held = new Set(["booster-engine"]);
      live.drain("booster-tank", "LiquidFuel", 360);
      expect(live.spentAhead).toBe(false);
    });
  });
});

describe("a stage that separates empty drop tanks", () => {
  const twoStage: PredictionInput = JSON.parse(
    readFileSync(
      new URL("./__fixtures__/two-stage.input.json", import.meta.url),
      "utf8",
    ),
  );
  /** The recorded two-stage craft with two more of its long tanks beside the lower one, each on its own decoupler, dropped by a stage of their own. */
  const withDropTanks = (): PredictionInput["craft"] => {
    const parts: CraftPart[] = twoStage.craft.parts.map((p) => ({
      ...p,
      stage: p.stage >= 2 ? p.stage + 1 : p.stage,
    }));
    const tank = parts.find((p) => p.name === "fuelTank.long");
    if (!tank) throw new Error("the fixture lost its tank");
    for (const side of ["left", "right"])
      parts.push(
        {
          ...tank,
          id: `decoupler-${side}`,
          parentId: tank.id,
          dryMass: 0.05,
          resources: [],
          stackAttachments: [],
          decoupler: true,
          crossfeed: true,
          stage: 2,
        },
        {
          ...tank,
          id: `tank-${side}`,
          parentId: `decoupler-${side}`,
          stackAttachments: [],
          stage: 2,
        },
      );
    return { ...twoStage.craft, parts };
  };
  const empty = (live: LiveCraft, id: string) => {
    live.drain(id, "LiquidFuel", 1_000);
    live.drain(id, "Oxidizer", 1_000);
  };

  it("drops them once they are dry, as the rocket equation has it with the game's rule", () => {
    const craft = withDropTanks();
    const rows = new LiveCraft(craft).remainingDv(0);
    /* 1,485.5 m/s until the drop tanks are dry and 1,416.1 without them, by the rocket equation. */
    const lower = rows.filter((r) => r.stage >= 2);
    expect(lower).toHaveLength(2);
    const total = lower.reduce((sum, r) => sum + r.dvVac, 0);
    expect(Math.abs(total - 2901.6)).toBeLessThan(2901.6 * 0.002);
  });

  it("is spent only once every tank it drops is dry, and the engine still has propellant of its own", () => {
    const live = new LiveCraft(withDropTanks());
    live.fireStage();
    expect(live.spentAhead).toBe(false);
    empty(live, "tank-left");
    expect(live.spentAhead).toBe(false);
    empty(live, "tank-right");
    expect(live.spentAhead).toBe(true);
    const core = withDropTanks().parts.find((p) => p.name === "fuelTank.long");
    empty(live, core?.id ?? "");
    expect(live.spentAhead).toBe(false);
  });

  it("is not spent for an empty tank no burning engine draws on", () => {
    const craft = withDropTanks();
    const live = new LiveCraft({
      ...craft,
      parts: craft.parts.map((p) =>
        p.id.startsWith("decoupler-") ? { ...p, crossfeed: false } : p,
      ),
    });
    live.fireStage();
    empty(live, "tank-left");
    empty(live, "tank-right");
    expect(live.spentAhead).toBe(false);
  });
});

describe("the Δv of a craft put together by hand, against the rocket equation", () => {
  const G0 = 9.80665;
  const tonnesOf = (name: string, density: number, tonnes: number) => ({
    name,
    density,
    amount: tonnes / density,
    maxAmount: tonnes / density,
  });
  const liquid = (tonnes: number) => [
    tonnesOf("LiquidFuel", 0.005, tonnes * 0.45),
    tonnesOf("Oxidizer", 0.005, tonnes * 0.55),
  ];
  const part = (
    id: string,
    parentId: string | null,
    stage: number,
    dryMass: number,
    more: Partial<CraftPart> = {},
  ): CraftPart => ({
    id,
    parentId,
    name: id,
    title: id,
    position: [0, 0, 0],
    rotation: [0, 0, 0, 1],
    size: [1, 1, 1],
    dryMass,
    stage,
    resources: [],
    angularDrag: 2,
    bodyLiftMultiplier: 0,
    stackAttachments: [],
    ...more,
  });
  const engine = (
    maxThrust: number,
    vacuumIsp: number,
    solid = false,
  ): Partial<CraftPart> => ({
    engine: {
      maxThrust,
      thrustLimiter: 1,
      throttleLocked: solid,
      isp: [{ x: 0, y: vacuumIsp, in: 0, out: 0 }],
      propellants: solid
        ? [{ name: "SolidFuel", ratio: 1 }]
        : [
            { name: "LiquidFuel", ratio: 0.9 },
            { name: "Oxidizer", ratio: 1.1 },
          ],
      gimbalRange: 0,
      thrustPosition: [0, 0, 0],
      thrustDirection: [0, 1, 0],
    },
  });
  const craftOf = (...parts: CraftPart[]): PredictionInput["craft"] => ({
    name: "by hand",
    rootPartId: "pod",
    aerodynamics: "stock",
    parts,
  });
  const totalOf = (craft: PredictionInput["craft"]) =>
    new LiveCraft(craft)
      .remainingDv(0)
      .reduce((sum, row) => sum + row.dvVac, 0);

  it("throws the fairing panels' mass off with the stage that opens the fairing, and keeps it where none does", () => {
    const craft = (jettisonedByStage: boolean) =>
      craftOf(
        part("pod", null, -1, 0.6),
        part("fairing", "pod", 1, 0.885, {
          fairingPanels: { mass: 0.51, jettisonedByStage },
        }),
        part("tank", "fairing", -1, 0.5, { resources: liquid(4) }),
        part("main", "tank", 1, 0.5, engine(60, 345)),
      );
    const burn = (dry: number) => 345 * G0 * Math.log((dry + 4) / dry);
    expect(Math.abs(totalOf(craft(true)) - burn(1.975))).toBeLessThan(5);
    expect(Math.abs(totalOf(craft(false)) - burn(2.485))).toBeLessThan(5);

    const live = new LiveCraft(craft(true));
    expect(live.massProperties().dryMass).toBeCloseTo(2.485, 6);
    live.fireStage();
    expect(live.massProperties().mass).toBeCloseTo(5.975, 6);
    expect(live.massProperties().dryMass).toBeCloseTo(1.975, 6);
    expect(live.wetMass()).toBeCloseTo(5.975, 6);
    expect(
      live.pilotParts(undefined, 0).find((p) => p.id === "fairing"),
    ).toMatchObject({ mass: 0.375, dryMass: 0.375, wetMass: 0.375 });
  });

  it("drops spent solid boosters when their stage also lights an engine on the core", () => {
    const booster = (id: string) => [
      part(`decoupler-${id}`, "tank", 1, 0.05, {
        decoupler: true,
        crossfeed: false,
      }),
      part(`booster-${id}`, `decoupler-${id}`, 2, 0.75, {
        ...engine(227, 165, true),
        resources: [tonnesOf("SolidFuel", 0.0075, 3)],
      }),
    ];
    const total = totalOf(
      craftOf(
        part("pod", null, -1, 1),
        part("tank", "pod", -1, 1, { resources: liquid(16) }),
        part("main", "tank", 2, 1.5, engine(215, 320)),
        part("second", "tank", 1, 0.5, engine(60, 345)),
        ...booster("a"),
        ...booster("b"),
      ),
    );
    const mainFlow = 215 / (320 * G0);
    const solidFlow = (2 * 227) / (165 * G0);
    const upperFlow = 60 / (345 * G0);
    const ofCore = (6 / solidFlow) * mainFlow;
    const withBoosters =
      ((215 + 2 * 227) / (mainFlow + solidFlow)) *
      Math.log(27.6 / (27.6 - 6 - ofCore));
    const after =
      ((215 + 60) / (mainFlow + upperFlow)) *
      Math.log((20 - ofCore) / (20 - 16));
    expect(withBoosters + after).toBeCloseTo(5493.5, 0);
    expect(Math.abs(total - withBoosters - after)).toBeLessThan(10);
  });
});

describe("the Δv of engines that take time to answer the throttle", () => {
  /* Four RT-10s under a Swivel. The game gives an RT-10 an acceleration speed of 10. */
  const withResponse = (named: string, accelerationSpeed: number) => {
    const { craft }: PredictionInput = JSON.parse(
      readFileSync(
        new URL(
          "./__fixtures__/turning-upper-stage.input.json",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    return {
      ...craft,
      parts: craft.parts.map((p) =>
        p.engine && p.name === named
          ? { ...p, engine: { ...p.engine, accelerationSpeed } }
          : p,
      ),
    };
  };

  it("counts solid boosters that have not been lit", () => {
    const live = new LiveCraft(withResponse("solidBooster.v2", 10));
    const rows = live.remainingDv(0);
    expect(rows.map((r) => r.stage)).toEqual([3, 2]);
    expect(rows[0].dvVac).toBeCloseTo(1686, 0);
    expect(rows[1].dvVac).toBeCloseTo(1641, 0);
    expect(rows[0].thrustVac).toBeCloseTo(4 * 227, 3);
  });

  it("counts a lit engine part way through its spool at full thrust, and no more", () => {
    const live = new LiveCraft(withResponse("liquidEngine2.v2", 0.2));
    live.fireStage();
    live.fireStage();
    const full = live.remainingDv(0);
    live.spool(1, 1);
    const [burning] = live.burns(1, 0);
    expect(burning.thrust).toBeCloseTo(
      full[0].thrustVac * (1 - 0.996 ** 50),
      3,
    );
    expect(live.remainingDv(0)).toEqual(full);
    expect(full[0].thrustVac).toBeCloseTo(215 * 0.6, 3);
  });

  it("leaves the fuel to the rocket while a jet beside it is idle in space", () => {
    const craft = withResponse("liquidEngine2.v2", 0.2);
    const swivel = craft.parts.find((p) => p.name === "liquidEngine2.v2");
    if (!swivel?.engine) throw new Error("no Swivel");
    const alone = new LiveCraft(craft);
    const jet = {
      ...swivel,
      id: "jet",
      dryMass: 0,
      resources: [],
      engine: {
        ...swivel.engine,
        propellants: [
          { name: "LiquidFuel", ratio: 1 },
          { name: "IntakeAir", ratio: 15 },
        ],
      },
    };
    const beside = new LiveCraft({ ...craft, parts: [...craft.parts, jet] });
    for (const live of [alone, beside]) live.resumeAt(swivel.stage);
    const [rocket] = alone.remainingDv(0);
    const [both] = beside.remainingDv(0);
    expect(both.thrustVac).toBeCloseTo(rocket.thrustVac, 6);
    expect(both.dvVac).toBeCloseTo(rocket.dvVac, 6);
  });
});

describe("a stage's Δv where its tanks do not all empty together, worked by hand", () => {
  const G0 = 9.80665;
  /** Tonnes a second an engine burns at `thrust` kN and `isp` seconds. */
  const flowOf = (thrust: number, isp: number) => thrust / (isp * G0);
  const rocket = (thrust: number, flow: number, from: number, to: number) =>
    (thrust / flow) * Math.log(from / to);
  const recorded = (name: string): PredictionInput =>
    JSON.parse(
      readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8"),
    );

  it("burns only what the shorter propellant pairs with, and leaves the rest aboard", () => {
    const live = new LiveCraft(recordedCraft().craft);
    const tank = recordedCraft().craft.parts.find((p) =>
      p.resources.some((r) => r.name === "Oxidizer"),
    );
    /* 360 and 440 units, less 200 of oxidizer: 240 pair with 196.36 of liquid fuel, 5 kg a unit. */
    const start = live.massProperties().mass - 1;
    live.drain(tank?.id ?? "", "Oxidizer", 200);
    const oxidizer = live.amountOf("Oxidizer");
    const burnt = ((oxidizer * (0.9 + 1.1)) / 1.1) * 0.005;
    const [stage] = live.remainingDv(0);
    expect(stage.startMass).toBeCloseTo(start, 6);
    expect(stage.endMass).toBeCloseTo(start - burnt, 5);
    expect(stage.dvVac).toBeCloseTo(
      320 * G0 * Math.log(start / (start - burnt)),
      1,
    );
  });

  it("drops boosters as their tanks empty, before the core draws on its own", () => {
    const [first, second] = new LiveCraft(
      recorded("kerbal-x-mun.input.json").craft,
    ).remainingDv(0);
    /* A Mainsail and six Swivels on the outer pair's 12 t, then a Mainsail and four on the next pair's. */
    const thrust = (swivels: number) => 1500 + 215 * swivels;
    const flow = (swivels: number) =>
      flowOf(1500, 310) + swivels * flowOf(215, 320);
    for (const [row, swivels] of [
      [first, 6],
      [second, 4],
    ] as const) {
      const end = row.startMass - 12;
      expect(row.endMass).toBeCloseTo(end, 3);
      expect(row.dvVac).toBeCloseTo(
        rocket(thrust(swivels), flow(swivels), row.startMass, end),
        1,
      );
    }
  });

  it("drops solid boosters as they burn out, with the core's fuel kept for the core", () => {
    const [boosted, core] = new LiveCraft(
      recorded("kerbal1-far.input.json").craft,
    ).remainingDv(0);
    /* Two Hammers at half thrust hold 2.8125 t each, beside a Swivel at 65% on 4 t. */
    const solids = flowOf(227, 195);
    const swivel = flowOf(215 * 0.65, 320);
    const time = 5.625 / solids;
    const end = boosted.startMass - 5.625 - swivel * time;
    expect(boosted.endMass).toBeCloseTo(end, 3);
    expect(boosted.dvVac).toBeCloseTo(
      rocket(227 + 215 * 0.65, solids + swivel, boosted.startMass, end),
      1,
    );
    expect(core.dvVac).toBeCloseTo(
      rocket(
        215 * 0.65,
        swivel,
        core.startMass,
        core.startMass - (4 - swivel * time),
      ),
      1,
    );
  });
});

describe("the Δv and fuel of each stage of an asparagus-staged craft", () => {
  const kerbalX: PredictionInput = JSON.parse(
    readFileSync(
      new URL("./__fixtures__/kerbal-x-mun.input.json", import.meta.url),
      "utf8",
    ),
  );
  const rows = new LiveCraft(kerbalX.craft).remainingDv(0);

  it("drops each pair of boosters once they are spent, as the game's own readout does", () => {
    expect(rows.map((r) => r.stage)).toEqual([7, 6, 5, 4, 2]);
    /* The game gave 6,763 m/s for this craft, which was a quarter of a tonne heavier than the fixture's. */
    const total = rows.reduce((sum, r) => sum + r.dvVac, 0);
    expect(Math.abs(total - 6763)).toBeLessThan(6763 * 0.02);
  });

  it("counts every tank aboard as the stage's fuel, drawn on or not", () => {
    expect(rows[0].resources.LiquidFuel).toEqual({ current: 8280, max: 8280 });
    expect(rows[0].resources.Oxidizer).toEqual({ current: 10120, max: 10120 });
    expect(rows.at(-1)?.resources.LiquidFuel).toEqual({
      current: 720,
      max: 720,
    });
  });
});

describe("the Δv still to burn, read again and again", () => {
  /* Counted by the propellant burned to work it out. */
  const burned = (read: () => void) => {
    const consume = vi.spyOn(LiveCraft.prototype, "consume");
    try {
      read();
      return consume.mock.calls.length;
    } finally {
      consume.mockRestore();
    }
  };
  const craftOf = () => {
    const live = new LiveCraft(twoStageCraft().craft);
    live.fireStage();
    return live;
  };

  it("burns the craft down once while only the air around it changes", () => {
    const live = craftOf();
    expect(burned(() => live.remainingDv(1))).toBeGreaterThan(0);
    expect(
      burned(() => {
        for (const pressure of [0.8, 0.3, 0.01, 0]) live.remainingDv(pressure);
      }),
    ).toBe(0);
  });

  it("gives at each pressure what a craft never read before gives", () => {
    const live = craftOf();
    live.remainingDv(1);
    for (const pressure of [1, 0.8, 0.3, 0])
      expect(live.remainingDv(pressure)).toEqual(
        new LiveCraft(live).remainingDv(pressure),
      );
  });

  it("follows the propellant burned, a stage fired and an engine that will not light", () => {
    const live = craftOf();
    const read = () => live.remainingDv(0);
    const whole = read();
    live.consume(live.burns(1, 0), 5);
    expect(read()[0].dvVac).toBeLessThan(whole[0].dvVac);
    expect(read()).toEqual(new LiveCraft(live).remainingDv(0));
    live.outOfIgnitions = new Set(live.burns(1, 0).map((burn) => burn.part.id));
    expect(read()).not.toEqual(live.remainingDv(0, true));
    live.outOfIgnitions = new Set();
    live.fireStage();
    expect(read()).toEqual(new LiveCraft(live).remainingDv(0));
  });
});
