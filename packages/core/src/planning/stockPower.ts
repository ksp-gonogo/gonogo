import type {
  EditorPanelSunRay,
  EditorParts,
  EditorPhysics,
  PredictionCondition,
  PredictionGap,
  PredictionModel,
  PredictionPanel,
  PredictionResourceRate,
  PredictionSwitch,
} from "@ksp-gonogo/sitrep-sdk";
import { num } from "./editorAdapter";

type Triple = readonly [x: number, y: number, z: number];

const triple = (v: { x: unknown; y: unknown; z: unknown }): Triple => [
  num(v.x) ?? 0,
  num(v.y) ?? 0,
  num(v.z) ?? 0,
];

function sunRay(ray: EditorPanelSunRay): NonNullable<PredictionPanel["ray"]> {
  return {
    origin: triple(ray.origin),
    offset: num(ray.offset) ?? 0,
    ...(ray.pivotOrigin && ray.pivotAxis
      ? {
          pivot: {
            origin: triple(ray.pivotOrigin),
            axis: triple(ray.pivotAxis),
          },
        }
      : {}),
  };
}

/** The id of the electric charge model the prediction carries for every craft. */
export const STOCK_ELECTRIC = "stock.electric";

const ELECTRIC_CHARGE = "ElectricCharge";

/* The share of what it asks for below which a servo's motor cannot run and the servo locks (BaseServo). */
const SERVO_SHARE = 0.999;

/* The share of what it asks for below which a command module gives no control (ModuleCommand). */
const COMMAND_SHARE = 0.9;

/*
 * The part actions of each device a plan or an action group can switch, by the
 * label the part's menu gives them, read from the game's own modules. A light's,
 * a panel's and a generator's toggle does what the group says when a group fires
 * it; a converter's toggle flips the converter whatever the group says.
 */
const DEVICE_ACTIONS: Readonly<
  Record<string, NonNullable<PredictionSwitch["actions"]>>
> = {
  light: [
    { label: "Toggle Light", sets: "toggle", followsGroup: true },
    { label: "Turn Light On", sets: "on" },
    { label: "Turn Light Off", sets: "off" },
  ],
  solarPanel: [
    { label: "Toggle Panels", sets: "toggle", followsGroup: true },
    { label: "Extend Panel", sets: "on" },
    { label: "Retract Panel", sets: "off" },
  ],
  generator: [
    { label: "Toggle Generator", sets: "toggle", followsGroup: true },
    { label: "Activate Generator", sets: "on" },
    { label: "Shutdown Generator", sets: "off" },
  ],
  converter: [
    { label: "Toggle Converter", sets: "toggle" },
    { label: "Start Converter", sets: "on" },
    { label: "Stop Converter", sets: "off" },
  ],
};

/**
 * The electric charge of the craft in the vehicle editor as a prediction
 * model, from each part's power rows in `editor.physics`: what each module
 * makes and draws at its rating, and what running short of charge takes from
 * the craft.
 *
 * - A solar panel makes its rating in sunlight, by how its face meets the star
 *   in the craft's attitude and how far the star is, by the game's own light
 *   or, for a panel that has one, its output curve
 * - A reaction wheel draws its rating times how hard the craft is steered
 * - An alternator makes its rating while its engine burns, or, on a robotic
 *   rotor, while the rotor turns, which it does from the start when its motor
 *   is on and engaged
 * - A robotic rotor draws charge at its rpm limit while it turns. A hinge,
 *   piston or rotation servo draws only while it moves, and no movement is
 *   planned, so it draws nothing and the model says so
 * - Command modules, lights and generators run at their rating while the
 *   editor has them on
 * - Transmitters draw nothing, as the flight sends no data
 *
 * With the charge gone and less made than drawn, the craft is out of power:
 * its reaction wheels and SAS stop, its antennas send nothing and a servo
 * that draws charge loses its motor. A command
 * module that gets under 90 % of what it asks for gives no control, so the
 * craft takes no command unless a command part that needs no charge, such as
 * a crewed pod without a charge draw, is on it. A panel's temperature and
 * age efficiency are taken as 1.
 *
 * The thrust a rotor's blades make from the air is not modelled, and the model
 * lists the gap for every craft with a rotor. `undefined` when no part of the
 * craft draws or makes charge and no part is a rotor. `starKnown`
 * false lists the gap that panels are taken to face the light.
 */
export function stockPowerModel(
  parts: {
    parts: readonly Pick<
      EditorParts["parts"][number],
      "id" | "modules" | "title"
    >[];
  },
  physics: {
    parts: readonly Pick<
      EditorPhysics["parts"][number],
      "id" | "engines" | "power"
    >[];
  },
  starKnown: boolean,
): PredictionModel | undefined {
  const inCraft = new Set(parts.parts.map((p) => p.id));
  const resources: PredictionResourceRate[] = [];
  const switches: PredictionSwitch[] = [];
  const titles = new Map(parts.parts.map((p) => [p.id, p.title]));
  /* The switch the flow being read is gated by, if it is a device a plan or an action group can switch. */
  let gating: string | undefined;
  const drawsForCommand = new Set<string>();
  let panels = false;
  let switchedOff = false;
  let transmitting = false;
  let burningAlternator = false;
  let servoUnplanned = false;
  let servoDraw = false;
  let any = false;
  const rotors = parts.parts.some((p) =>
    p.modules.includes("ModuleRoboticServoRotor"),
  );
  const rotorEngine = parts.parts.some(
    (p) =>
      p.modules.includes("ModuleRoboticServoRotor") &&
      p.modules.includes("ModuleResourceIntake"),
  );
  let rotorAtLimit = false;
  const add = (
    partId: string,
    perSecond: number,
    rest: Partial<PredictionResourceRate> = {},
  ) =>
    resources.push({
      partId,
      resource: ELECTRIC_CHARGE,
      perSecond,
      ...(gating ? { switch: gating } : {}),
      ...rest,
    });
  for (const part of physics.parts) {
    if (!inCraft.has(part.id)) continue;
    /* The n-th module of each class on the part, in module order, as the shared id counts it. */
    const ordinals = new Map<string, number>();
    for (const flow of part.power ?? []) {
      any = true;
      const actions = DEVICE_ACTIONS[flow.kind];
      gating = undefined;
      if (actions && flow.demand !== "transmission") {
        const ordinal = ordinals.get(flow.module) ?? 0;
        ordinals.set(flow.module, ordinal + 1);
        gating = `device:${part.id}:${flow.module}:${ordinal}`;
        switches.push({
          id: gating,
          partId: part.id,
          label: titles.get(part.id) ?? flow.module,
          initially: flow.onByDefault,
          actions,
        });
      }
      const rate = num(flow.rate) ?? 0;
      if (flow.kind === "transmitter") {
        transmitting = true;
        continue;
      }
      if (flow.kind === "servo" && flow.demand === "servoMotion") {
        servoUnplanned = true;
        continue;
      }
      if (!flow.onByDefault && gating === undefined) {
        switchedOff = true;
        continue;
      }
      if (flow.demand === "rotor") rotorAtLimit = true;
      if (flow.kind === "servo") servoDraw = true;
      if (flow.kind === "command" && rate < 0) drawsForCommand.add(part.id);
      if (flow.kind === "solarPanel" && flow.panel) {
        panels = true;
        const curve = flow.panel.sunCurve.map((k) => ({
          x: num(k.time) ?? 0,
          y: num(k.value) ?? 0,
        }));
        const ratedDistance = num(flow.panel.ratedDistance);
        add(part.id, rate, {
          when: { kind: "sunlit" },
          panel: {
            shape:
              flow.panel.shape === "cylindrical" ||
              flow.panel.shape === "spherical"
                ? flow.panel.shape
                : "flat",
            tracking: flow.panel.tracking,
            normal: [
              num(flow.panel.normal.x) ?? 0,
              num(flow.panel.normal.y) ?? 0,
              num(flow.panel.normal.z) ?? 0,
            ],
            ...(ratedDistance !== undefined
              ? { ratedDistance }
              : curve.length > 0
                ? { distanceCurve: curve }
                : {}),
            ...(flow.panel.sunRay ? { ray: sunRay(flow.panel.sunRay) } : {}),
          },
        });
        continue;
      }
      if (flow.demand === "steering") {
        add(part.id, rate, { when: { kind: "steering" } });
        continue;
      }
      if (flow.demand !== "engine") {
        add(part.id, rate);
        continue;
      }
      if (part.engines.length === 0) {
        burningAlternator = true;
        continue;
      }
      add(part.id, rate, { when: { kind: "engine-lit", partId: part.id } });
    }
  }
  const fuelGap: PredictionGap = {
    id: "rotor-engine-fuel",
    label:
      "A rotor engine burns fuel while its rotor turns, which is not modelled",
  };
  const rotorGap: PredictionGap = {
    id: "rotor-lift",
    label:
      "The thrust a rotor's blades make from the air is not modelled, so a rotor adds none",
  };
  if (!any) {
    return rotors
      ? {
          id: STOCK_ELECTRIC,
          resources: [],
          conditions: [],
          gaps: [rotorGap, ...(rotorEngine ? [fuelGap] : [])],
        }
      : undefined;
  }

  /* A command part on the craft that asks no charge keeps control however short the craft runs. */
  const keptBy = parts.parts
    .filter(
      (p) => p.modules.includes("ModuleCommand") && !drawsForCommand.has(p.id),
    )
    .map((p) => p.id);
  const conditions: PredictionCondition[] = [
    {
      id: "out-of-power",
      resource: ELECTRIC_CHARGE,
      atOrBelow: 0,
      supplyBelow: 1,
      effects: ["no-sas", "no-transmit"],
      mark: "Out of power",
      restoredMark: "Power restored",
    },
  ];
  if (drawsForCommand.size > 0)
    conditions.push({
      id: "no-control",
      resource: ELECTRIC_CHARGE,
      atOrBelow: 0,
      supplyBelow: COMMAND_SHARE,
      effects: ["no-control"],
      ...(keptBy.length > 0 ? { controlKeptBy: keptBy } : {}),
    });

  /*
   * The mark is where the servo's motor loses its supply. A hinge, piston or
   * rotation servo stops and locks there. A rotor locks only once it has
   * slowed to 0.5 rpm or less, braked at its brake torque, and only if the
   * charge running out is what emptied it, so its lock follows the mark by
   * its spin-down time.
   */
  if (servoDraw)
    conditions.push({
      id: "servos-unpowered",
      resource: ELECTRIC_CHARGE,
      atOrBelow: 0,
      supplyBelow: SERVO_SHARE,
      effects: [],
      mark: "Servos unpowered",
      restoredMark: "Servos powered",
    });

  const gaps: PredictionGap[] = [];
  if (rotors) gaps.push(rotorGap);
  if (rotorEngine) gaps.push(fuelGap);
  if (rotorAtLimit)
    gaps.push({
      id: "rotor-at-limit",
      label:
        "A turning rotor is taken to run at its rpm limit, so its draw and alternator output are at their most",
    });
  if (servoUnplanned)
    gaps.push({
      id: "servo-motion-unplanned",
      label:
        "Hinges, pistons and rotation servos draw charge only while they move, and no movement is planned",
    });
  if (panels && !starKnown)
    gaps.push({
      id: "star-unknown",
      label: "The star's place is not known, so solar panels face the light",
    });
  if (switchedOff)
    gaps.push({
      id: "power-switched-off",
      label:
        "Panels, lights and converters switched off in the editor stay off",
    });
  if (transmitting)
    gaps.push({
      id: "transmission-draw",
      label: "Antennas draw no charge, as nothing is sent",
    });
  if (burningAlternator)
    gaps.push({
      id: "alternator-without-engine",
      label: "An alternator that is not on an engine makes no charge",
    });
  return {
    id: STOCK_ELECTRIC,
    resources,
    ...(switches.length > 0 ? { switches } : {}),
    conditions,
    gaps,
  };
}
