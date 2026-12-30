import {
  burnMomentOf,
  flightState,
  type PlanStep,
  type PredictionInput,
  type StatedChute,
} from "@ksp-gonogo/prediction";
import {
  hydrate,
  isValue,
  ManeuverFrame,
  type ManeuverNode,
  type PlanStepValue,
  Situation,
  type SystemBodies,
  unlessLocked,
  type Value,
  type VesselAttitude,
  type VesselFlightModel,
  type VesselManeuver,
  type VesselOrbit,
  type VesselParts,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { atmosphereOf, craftParts, num, systemOf } from "./editorAdapter";

/** What the flight model is given of a craft already flying, as the game last reported it. */
export interface FlightReadings {
  orbit: VesselOrbit;
  parts: VesselParts;
  model: VesselFlightModel;
  /** The stage the craft is on, from `vessel.structure`. */
  stage: number;
  bodies: SystemBodies;
  maneuver?: VesselManeuver;
  /** The game time the craft launched at, which a plan burn's time counts from. Absent counts it from `ut`. */
  launchUt?: number;
  /** The throttle setting the craft holds now, 0 to 1, from `vessel.control`. Absent where it is not known. */
  throttle?: number;
  /** The craft's heading, pitch and roll now, from `vessel.attitude`. A run starts the craft pointing and turning so, and a coast nothing steers carries the turn on. Absent where it is not known, which starts the craft along its path. */
  attitude?: VesselAttitude;
  /** True for a craft the game reports at rest on the ground or afloat, as {@link atRest} reads `vessel.identity`. Its run starts held where it stands, and flies a launch its plan opens with. */
  resting?: boolean;
}

const AT_REST = new Set<number>([
  Situation.Landed,
  Situation.Splashed,
  Situation.PreLaunch,
]);

/** Whether `situation`, from `vessel.identity`, is one the game gives a craft at rest on the ground or afloat: landed, splashed down, or on the pad before launch. */
export const atRest = (situation: unknown): boolean =>
  AT_REST.has(Number(situation));

/** Why a flying craft cannot be predicted, when it cannot. */
export type NoFlightPrediction =
  /** `vessel.parts` and `vessel.flightModel` list different parts, around a staging or a docking, so the next reading is awaited. */
  | "part-missing"
  /** A parachute on the craft gave no figures to fly it by. */
  | "part-unread"
  /** The body the craft is about is not among the bodies the game listed, or lacks a figure. */
  | "no-body"
  | "no-parts";

/** The id of the plan's burn for the node at `index` of `vessel.maneuver`, by the node's own id when it carries one. */
export const burnId = (nodeId: string, index: number): string =>
  `node:${nodeId || index}`;

/**
 * The craft's manoeuvre nodes still ahead of `ut` as burns of the plan, in
 * the order the game flies them. A node whose Δv is in a basis this model
 * does not know, or carries a figure the game could not give, is left out,
 * and so are the nodes the game holds no plan for and those in `owned`, by
 * id, which a plan step flies.
 */
export function nodeBurns(
  maneuver: VesselManeuver | undefined,
  ut: number,
  owned: ReadonlySet<string> = new Set(),
): PlanStep[] {
  const nodes = maneuver ? unlessLocked(maneuver.nodes) : undefined;
  return (nodes ?? []).flatMap((node: ManeuverNode, i) => {
    if (owned.has(node.id)) return [];
    const at = num(node.ut);
    const prograde = num(node.dvPrograde);
    const normal = num(node.dvNormal);
    const radial = num(node.dvRadial);
    if (
      at === undefined ||
      at < ut ||
      node.frame !== ManeuverFrame.RadialNormalPrograde ||
      prograde === undefined ||
      normal === undefined ||
      radial === undefined
    )
      return [];
    return [
      {
        id: burnId(node.id, i),
        kind: "burn",
        inputs: {
          at: value("s", at - ut),
          prograde: value("m/s", prograde),
          normal: value("m/s", normal),
          radial: value("m/s", radial),
          ...lit(node, ut),
        },
      },
    ];
  });
}

/**
 * How a node its planner integrates is flown, on top of its time and Δv: lit
 * at the ignition the planner states, aimed where the craft is then, at full
 * thrust. A planner that integrates states no patch chain, as the node's
 * `patches` says; a stock node keeps being centred on its time.
 */
function lit(node: ManeuverNode, ut: number): Record<string, PlanStepValue> {
  const ignition = num(node.ignitionUt);
  return node.patches.length === 0 && ignition !== undefined
    ? { ignition: value("s", ignition - ut), constant: 1 }
    : {};
}

/**
 * The flight model's input for a craft already flying, from `ut`, the game
 * time its orbit was read at: its parts as they are, the stage it is on, the
 * body it is about with that body's air, and a plan of its manoeuvre nodes
 * followed by `steps`, the Flight Plan's. Or the reason there is none.
 */
export function flightPredictionInput(
  readings: FlightReadings,
  ut: number,
  steps: readonly PlanStep[],
): { input: PredictionInput; burns: PlanStep[] } | NoFlightPrediction {
  const { orbit, parts, model, bodies } = readings;
  if (parts.parts.length === 0) return "no-parts";
  const craft = craftParts(parts.parts, model.parts);
  if (typeof craft === "string") return craft;

  const system = systemOf(bodies, ut);
  const about = bodies.bodies.find((b) => b.index === orbit.referenceBodyIndex);
  const body = system.bodies.find((b) => b.name === about?.name);
  const elements = {
    sma: num(orbit.sma),
    ecc: num(orbit.ecc),
    inc: num(orbit.inc),
    lan: num(orbit.lan),
    argPe: num(orbit.argPe),
    meanAnomalyAtEpoch: num(orbit.meanAnomalyAtEpoch),
    epoch: num(orbit.epoch),
    mu: num(orbit.mu),
  };
  if (
    !body ||
    !body.rotationPeriod ||
    !Object.values(elements).every((v) => v !== undefined)
  )
    return "no-body";
  const start = flightState(
    elements as { [K in keyof typeof elements]: number },
    body,
    ut,
  );
  const owned = new Set(
    steps.flatMap((s) => {
      const id = nodeOf(s);
      return id ? [id] : [];
    }),
  );
  const listed = new Map(
    (readings.maneuver
      ? (unlessLocked(readings.maneuver.nodes) ?? [])
      : []
    ).map((n: ManeuverNode) => [n.id, n] as const),
  );
  const burns = nodeBurns(readings.maneuver, ut, owned);
  const attitude = startAttitude(readings.attitude);
  const turn = startTurn(readings.attitude);
  /* A plan burn is timed from launch, as the mission clock is; the run counts from `ut`. */
  const fromLaunch = (readings.launchUt ?? ut) - ut;
  const ordered = flownPlan(steps, listed, burns, ut, fromLaunch);
  /* The game's own name for each resource the craft carries, where the game gives one. */
  const resourceNames: Record<string, string> = {};
  /* The craft's air curves say nothing of what the air is made of. The game's list of bodies does. */
  const breathable = about?.atmosphere?.hasOxygen;
  for (const p of model.parts)
    for (const r of p.resources)
      if (typeof r.displayName === "string" && r.displayName !== "")
        resourceNames[r.name] = r.displayName;
  return {
    burns,
    input: {
      ...(Object.keys(resourceNames).length > 0 ? { resourceNames } : {}),
      craft: {
        name: "",
        rootPartId: model.rootPartId,
        parts: craft,
        aerodynamics: model.aerodynamics,
      },
      body: {
        name: body.name,
        radius: body.radius,
        mu: body.mu,
        rotationPeriod: body.rotationPeriod,
        atmosphere:
          model.atmosphere && model.bodyName === body.name
            ? {
                ...atmosphereOf(model.atmosphere),
                ...(typeof breathable === "boolean"
                  ? { hasOxygen: breathable }
                  : {}),
              }
            : undefined,
      },
      launch: { latitude: 0, longitude: 0, altitude: 0 },
      plan: { steps: ordered },
      system,
      start: {
        ...start,
        stage: readings.stage,
        chutes: parachuteStates(parts.parts),
        ...(attitude ? { attitude } : {}),
        ...(turn ? { turn } : {}),
        ...(readings.throttle === undefined
          ? {}
          : { throttle: readings.throttle }),
        ...(readings.resting ? { resting: true } : {}),
      },
    },
  };
}

/* `vessel.parts` words for a parachute. An `unknown` one is left out of the states */
const CHUTE_WORDS: Readonly<Record<string, StatedChute>> = {
  stowed: "stowed",
  armed: "armed",
  extended: "open",
  broken: "cut",
};

/**
 * Each part's parachute state as `vessel.parts` reports it, by part id. A part
 * with none, or with several canopies of its own, is left out.
 */
export function parachuteStates(
  parts: VesselParts["parts"],
): Record<string, StatedChute> {
  const states: Record<string, StatedChute> = {};
  for (const part of parts) {
    const rows = part.moduleStates?.filter((m) => m.type === "parachute") ?? [];
    const state = rows.length === 1 ? CHUTE_WORDS[rows[0].state] : undefined;
    if (state) states[part.id] = state;
  }
  return states;
}

/**
 * True when a parachute both readings hold has changed in a way a run flown
 * from `before` did not fly: any change but an armed one opening.
 */
export function parachutesRerigged(
  before: Readonly<Record<string, string>>,
  after: Readonly<Record<string, string>>,
): boolean {
  return Object.entries(after).some(
    ([id, now]) =>
      id in before &&
      before[id] !== now &&
      !(before[id] === "armed" && now === "open"),
  );
}

/**
 * Where a run starts a craft pointing, from the game's reading of it. The
 * wire's roll is positive to the left and the run's to the right. `undefined`
 * where the reading lacks any of the three, since an angle not read is not
 * zero.
 */
export function startAttitude(
  attitude: VesselAttitude | undefined,
): { heading: number; pitch: number; roll: number } | undefined {
  const heading = num(attitude?.heading);
  const pitch = num(attitude?.pitch);
  const roll = num(attitude?.roll);
  if (heading === undefined || pitch === undefined || roll === undefined)
    return undefined;
  return { heading, pitch, roll: 0 - roll };
}

/**
 * How a run starts a craft turning, from the game's reading of it. The wire's
 * roll is positive to the left and the run's to the right. `undefined` where
 * the game did not say how the craft turns, which holds it still.
 */
export function startTurn(
  attitude: VesselAttitude | undefined,
): { pitch: number; yaw: number; roll: number } | undefined {
  const rate = (v: unknown) =>
    isValue(v) ? num(hydrate(v as Value<"rad/s">).in("rad/s")) : undefined;
  const pitch = rate(attitude?.pitchRate);
  const yaw = rate(attitude?.yawRate);
  const roll = rate(attitude?.rollRate);
  if (pitch === undefined || yaw === undefined || roll === undefined)
    return undefined;
  return { pitch, yaw, roll: 0 - roll };
}

/** A plan burn's time from the start of the run, or `undefined` where it cannot be read. */
const atOf = (step: PlanStep): Value<"s"> | undefined => {
  const at = step.inputs.at;
  return isValue(at) ? hydrate(at).in("s") : undefined;
};

/**
 * A flying craft's plan in the order the run flies it: the steps that got it to
 * orbit, then its burns, then the rest. `burns` are the game's nodes no step of
 * the plan owns, `listed` every node by id.
 */
export function flownPlan(
  steps: readonly PlanStep[],
  listed: ReadonlyMap<string, ManeuverNode>,
  burns: readonly PlanStep[],
  ut: number,
  fromLaunch: number,
): PlanStep[] {
  /* A plan burn whose time has passed was flown already, whether or not its node is still listed, so it is not flown again. */
  const planSteps = steps.flatMap((step) => {
    if (step.kind !== "burn") return [step];
    const node = listed.get(nodeOf(step) ?? "");
    const moment = burnMomentOf(step);
    /* A burn anchored to a point of its orbit has no time until a node of it gives one, whatever time the step still holds. */
    if (moment && !node) {
      const { at: _, ...inputs } = step.inputs;
      return [{ ...step, inputs }];
    }
    const at = moment ? value("s", 0) : atOf(step);
    if (!at) return [step];
    const { moment: _, ...inputs } = step.inputs;
    const flown = flownBurn({ ...step, inputs }, at, node, ut, fromLaunch);
    return atOf(flown)?.isNegative() ? [] : [flown];
  });
  /*
   * The craft flies its burns after the steps that got it to orbit, in time
   * order, then the rest of the plan. A burn whose time cannot be read goes
   * after the timed ones, so it holds none of them back. A plan with a burn
   * anchored to a point of its orbit keeps its own order, since that burn's
   * time is not known until the run reaches it.
   */
  const lead = planSteps.findIndex(
    (s) => s.kind !== "launch" && s.kind !== "reach-orbit",
  );
  const head = lead < 0 ? planSteps : planSteps.slice(0, lead);
  const tail = lead < 0 ? [] : planSteps.slice(lead);
  const own = tail.filter((s) => s.kind === "burn");
  const anchored = own.some((s) => burnMomentOf(s) !== undefined);
  const sortable = anchored ? [...burns] : [...burns, ...own];
  const timed = sortable.flatMap((s) => {
    const at = atOf(s);
    return at ? [{ s, at }] : [];
  });
  timed.sort((a, b) => a.at.compare(b.at));
  return [
    ...head,
    ...timed.map((t) => t.s),
    ...sortable.filter((s) => !atOf(s)),
    ...(anchored ? own : []),
    ...tail.filter((s) => s.kind !== "burn"),
  ];
}

/** The id of the game's node a plan burn is, or `undefined` before one is placed. */
const nodeOf = (step: PlanStep): string | undefined =>
  typeof step.inputs.node === "string" && step.inputs.node
    ? step.inputs.node
    : undefined;

/**
 * A plan burn as the run flies it, timed from `ut`. While its node is listed,
 * the node's own time stands, and its Δv too when it is in the basis this
 * model knows, so an edit made to the node elsewhere is flown; a node its
 * planner integrates is lit as {@link lit} says. Otherwise the step's own time
 * from launch, `at`, stands.
 */
function flownBurn(
  step: PlanStep,
  at: Value<"s">,
  node: ManeuverNode | undefined,
  ut: number,
  fromLaunch: number,
): PlanStep {
  const own = {
    ...step,
    inputs: { ...step.inputs, at: at.plus(value("s", fromLaunch)) },
  };

  if (!node) return own;
  const t = num(node.ut);
  const prograde = num(node.dvPrograde);
  const normal = num(node.dvNormal);
  const radial = num(node.dvRadial);
  if (
    node.frame === ManeuverFrame.RadialNormalPrograde &&
    t !== undefined &&
    prograde !== undefined &&
    normal !== undefined &&
    radial !== undefined
  ) {
    return {
      ...step,
      inputs: {
        ...step.inputs,
        at: value("s", t - ut),
        prograde: value("m/s", prograde),
        normal: value("m/s", normal),
        radial: value("m/s", radial),
        ...lit(node, ut),
      },
    };
  }
  return t === undefined
    ? own
    : {
        ...step,
        inputs: { ...step.inputs, at: value("s", t - ut), ...lit(node, ut) },
      };
}
