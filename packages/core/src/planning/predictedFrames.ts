import {
  actionGroupOf,
  type PlanStep,
  type PredictedModules,
  type PredictedSample,
  type PredictionRun,
} from "@ksp-gonogo/prediction";
import type { ReplayFixture } from "@ksp-gonogo/sitrep-client";
import {
  type EditorCraft,
  type EditorParts,
  isValue,
  type ManeuverNode,
  type PartModuleState,
  PropagationHorizonKind,
  Situation,
  type TopicId,
  type TopicPayload,
  TrajectoryKind,
  VesselType,
  type WireOf,
} from "@ksp-gonogo/sitrep-sdk";
import {
  instantResources,
  isDashboardTopic,
  type PredictedTopic,
  type RunInstant,
  wireFields,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { instantOfSample } from "../liveRun/instant";
import { STOCK_CUSTOM_GROUP_COUNT } from "../stockActionGroups";
import { num } from "./editorAdapter";

/** The vessel Topics planning mode answers in place of the live stream. */
export const PLANNING_TOPICS = [
  "vessel.identity",
  "vessel.parts",
  "vessel.flight",
  "vessel.orbit",
  "vessel.propulsion",
  "vessel.control",
  "vessel.structure",
  "vessel.attitude",
  "vessel.resources",
  "dv.stages",
  "dv.summary",
  "vessel.thermal",
] as const;

/** Metres between the pad and the height the game worked its Δv out for, within which its rows stand for the pad. */
const PAD_ALTITUDE_SLACK = 1_000;

/** The surface speed, in m/s, under which a craft that began on the pad has not left it. */
const PAD_AT_REST_SPEED = 0.1;

/** Seconds between two sendings of the craft's parts through a predicted flight, when no stage fires sooner. */
const PARTS_EVERY = 5;
/** Seconds between two sendings of the craft's parts while it coasts past the end of the flight. */
const COAST_PARTS_EVERY = 60;
/** Most samples a flight is sent whole with; a longer one has its coasts in vacuum sent this many times at most. */
const COAST_FRAMES = 4_000;
/** The furthest a coast turns about its body between two sendings, in radians, through its first turn. Later turns follow the same ring, so they are sent as thinly as the run's length makes them. */
const FIRST_TURN_STEP = Math.PI / 9;
/** Most characters of `vessel.parts` frames a flight is sent with, whatever its length and however many parts the craft has. A stage firing, and an engine or a parachute changing state, are sent on top of it. */
const PARTS_CHARS = 6_000_000;

/** The angle at the body's centre between two places about it, in radians. */
function angleBetween(a: readonly number[], b: readonly number[]): number {
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cos = dot / (Math.hypot(...a) * Math.hypot(...b));
  return Math.acos(Math.min(1, Math.max(-1, cos)));
}

/*
 * The model flies the craft around one body with no other pulling on it, so
 * each moment's elements are a fixed conic for as long as the engines are cold
 * and the craft is clear of the air.
 */
const TWO_BODY = {
  kind: PropagationHorizonKind.Unbounded,
  trajectoryKind: TrajectoryKind.Analytic,
};

/** The id the editor's craft goes by as a vessel. */
export const PLANNING_VESSEL_ID = "editor";

/**
 * `Payload`, kept only if every field it names exists on `Shape` with a value
 * `Shape` allows. It may leave fields out, as a predicted frame carries only
 * what the model knows, but a field the contract does not have is `never`.
 */
type ContractFields<Payload, Shape> = Payload extends readonly (infer Item)[]
  ? [Extract<NonNullable<Shape>, readonly unknown[]>] extends [never]
    ? never
    : Extract<
          NonNullable<Shape>,
          readonly unknown[]
        > extends readonly (infer ShapeItem)[]
      ? readonly ContractFields<Item, ShapeItem>[]
      : never
  : Payload extends object
    ? NonNullable<Shape> extends object
      ? {
          [Key in keyof Payload]: Key extends keyof NonNullable<Shape>
            ? ContractFields<Payload[Key], NonNullable<Shape>[Key]>
            : never;
        }
      : never
    : [Payload] extends [Shape | undefined]
      ? Payload
      : never;

/** A payload for `Topic` as the wire carries it, holding any of the contract's fields and no others. */
export type FramePayload<Topic extends TopicId, Payload> = Payload &
  ContractFields<Payload, WireOf<NonNullable<TopicPayload<Topic>>>>;

/** A decoded reading as the plain figures the wire carries. */
function toWire<Reading>(reading: Reading): WireOf<Reading>;
function toWire(v: unknown): unknown {
  if (isValue(v)) return Number(v);
  if (Array.isArray(v)) return v.map((item) => toWire(item));
  if (v === null || typeof v !== "object") return v;
  return Object.fromEntries(
    Object.entries(v).map(([key, inner]) => [key, toWire(inner)]),
  );
}

/** The fields of `topic` the field table reads from `instant`, as the wire carries them. */
const predicted = <Topic extends PredictedTopic>(
  topic: Topic,
  instant: RunInstant,
) =>
  wireFields(topic, instant) as Partial<
    WireOf<NonNullable<TopicPayload<Topic>>>
  >;

/** The states of a part's engine and parachute as `vessel.parts` carries them, or nothing for a part with neither. */
function moduleStatesOf(
  id: string,
  modules: PredictedModules | undefined,
): { moduleStates?: WireOf<PartModuleState>[] } {
  const engine = modules?.engines[id];
  const parachute = modules?.parachutes[id];
  const states = [
    ...(engine
      ? [
          {
            type: "engine",
            state: engine === "inactive" ? "inactive" : "active",
            tracking: null,
            flameout: engine === "flamed-out" ? true : null,
          },
        ]
      : []),
    ...(parachute
      ? [
          {
            type: "parachute",
            /* The wire has one state for a canopy that is out, reefed or full. */
            state:
              parachute === "semi-deployed" || parachute === "deployed"
                ? "extended"
                : parachute,
            tracking: null,
            flameout: null,
          },
        ]
      : []),
  ];
  return states.length > 0 ? { moduleStates: states } : {};
}

/** A part's row without the readings a predicted flight has no figure for: its temperatures and the states of its modules are the editor's, true only before the flight begins. */
function predictedOf<
  Row extends {
    currentTemp?: unknown;
    skinTemp?: unknown;
    moduleStates?: unknown;
  },
>(row: Row): Omit<Row, "currentTemp" | "skinTemp" | "moduleStates"> {
  const { currentTemp: _a, skinTemp: _b, moduleStates: _c, ...rest } = row;
  return rest;
}

/** A manoeuvre node as `vessel.maneuver` carries it on the wire. */
export type ManeuverNodeWire = WireOf<ManeuverNode>;

/** A craft already flying, as its predicted frames name it. */
export interface FlyingCraft {
  vesselId: string;
  /** The game time it launched, or null when that is not known. */
  launchUt: number | null;
  /** Its situation as the game reported it at the start. */
  situation: Situation;
  /** Its manoeuvre nodes as `vessel.maneuver` carried them, each with the id of the burn of the plan it is, so a node is dropped once its burn is done. */
  nodes: readonly { burn: string; wire: ManeuverNodeWire }[];
  /** The id of the plan the game holds the nodes in, as `vessel.maneuver` names it. */
  planner: string | null;
}

export interface PlanningFramesInput {
  /**
   * The mode the frames are shown in. Given, each frame is built as a mode's
   * layer holds it: its meta stamped with the mode last, and no frame of one
   * of the dashboard's own Topics.
   */
  mode?: string;
  /** The game's own display name of each resource, by the resource's name, where the game gave one. */
  resourceNames?: Readonly<Record<string, string>>;
  /** The game time the run starts at: the craft stands on the pad then, or flies as `flying` says. */
  baseUt: number;
  craft: Pick<
    EditorCraft,
    | "name"
    | "mass"
    | "dryMass"
    | "dvReady"
    | "dvBody"
    | "dvAltitude"
    | "stages"
    | "deltaV"
  >;
  parts: Pick<EditorParts, "parts">;
  /** What the pad craft's stages have in space, where its engines make that differ from the game's figures. A run's own samples state it once one has flown. */
  padDvInSpace?: DvInSpace;
  /** The craft already flying, for a run from flight. Absent for the editor's craft on the pad. */
  flying?: FlyingCraft;
  /** The launch body, when the editor has said which it is. */
  body?: {
    name: string;
    index: number;
    atmosphereDepth: number;
    /** The pad's height above the datum, in metres. */
    padAltitude?: number;
  };
  /**
   * The other bodies a predicted flight can reach, by name, with each one's
   * index in `trackingStation.bodies` and the height of its atmosphere in
   * metres: 0 for a body with none, absent where it is not known.
   */
  bodies?: readonly { name: string; index: number; atmosphereDepth?: number }[];
  /**
   * Degrees the run's axes lie east of the game's reference direction, about
   * the pole: the launch body's turn at the start of the run. Each orbit's
   * ascending node is stated on the game's axes, where the bodies are placed.
   * Absent, the run's axes are the game's.
   */
  axesTurn?: number;
  /** The predicted flight, when there is one. */
  run?: PredictionRun;
  /** The plan the run flew, for the action group each of its events fired. */
  steps?: readonly PlanStep[];
}

/** {@link planningFrames}' frames, with what they hold: the Topics in the order they first appear and the earliest `validAt`. Every frame reads epoch 0. */
export interface PlanningFrames extends ReplayFixture {
  summary?: { topics: readonly string[]; firstValidAt: number };
}

/** What a run's frames are built from besides the run: everything {@link planningFrames} takes but the run itself. It survives a structured clone once its values are restored. */
export type PlanningFrameAsk = Omit<PlanningFramesInput, "run">;

function isPlanningFrameAsk(ask: unknown): ask is PlanningFrameAsk {
  return (
    typeof ask === "object" &&
    ask !== null &&
    "baseUt" in ask &&
    typeof ask.baseUt === "number" &&
    "craft" in ask &&
    typeof ask.craft === "object" &&
    "parts" in ask &&
    typeof ask.parts === "object"
  );
}

type DvInSpace = PredictionRun["samples"][number]["dv"]["inSpace"];

/*
 * The game counts an engine breathing air for nothing in vacuum. A screen in
 * flight counts such an engine in its other mode from the parts and flight
 * model, which these frames do not carry, so they state that figure themselves.
 */
const withDvInSpace = <Row extends { stage?: unknown }>(
  rows: readonly Row[],
  inSpace: NonNullable<DvInSpace>,
) =>
  rows.map((row) => ({
    ...row,
    dvVac: inSpace.find((s) => s.stage === Number(row.stage))?.dvVac ?? 0,
  }));

const totalInSpace = (inSpace: NonNullable<DvInSpace>) =>
  inSpace.reduce((sum, s) => sum + s.dvVac, 0);

/** `ask` as the frame ask a request carries, throwing where it lacks what {@link runFrames} cannot do without: the start of the run, the craft and its parts. */
export function planningFrameAsk(ask: unknown): PlanningFrameAsk {
  if (!isPlanningFrameAsk(ask))
    throw new Error("the request carries no start, craft and parts for frames");
  return ask;
}

/** The frames of `run` flown from `ask`'s craft, as {@link planningFrames} builds them. The prediction worker's frame builder. */
export function runFrames(
  ask: PlanningFrameAsk,
  run: PredictionRun,
): Pick<PlanningFrames, "frames" | "summary"> {
  const { frames, summary } = planningFrames({ ...ask, run });
  return { frames, ...(summary ? { summary } : {}) };
}

/**
 * The editor's craft, and its predicted flight when there is one, as the
 * frames a recorded flight is made of. Each Topic carries the fields the
 * editor or the model gives it and no others.
 *
 * The craft's parts and the game's own stage Δv stand at the pad. Through a
 * predicted flight the Δv rows are the model's. A flight that passes into
 * another body's sphere of influence says so from then on, in
 * `vessel.identity`'s parent body and `vessel.orbit`'s reference body.
 */
export function planningFrames(input: PlanningFramesInput): PlanningFrames {
  const { baseUt, craft, parts, body, run, flying, mode } = input;
  const axesTurn = input.axesTurn ?? 0;
  const resourceNames = input.resourceNames ?? {};
  const frames: string[] = [];
  let seq = 0;
  /* What the frames hold, for a screen that replays them without reading each one for it. */
  const framed = new Set<string>();
  let earliest = Number.NaN;
  const summed = () =>
    frames.length === 0
      ? {}
      : { summary: { topics: [...framed], firstValidAt: earliest } };
  /* From when each resource is not known, so the readings of it carry no figure. */
  const unknownFrom = new Map(
    (run?.unknown ?? []).map((u) => [u.resource, u.from] as const),
  );
  /* A resource the models fly at two ends that part has no one figure from the moment they do: the flight draws one end, and one end is not what the craft holds. */
  for (const sample of run?.resources ?? [])
    for (const [name, held] of Object.entries(sample.amounts))
      if (
        held.low !== undefined &&
        held.high !== undefined &&
        held.low !== held.high &&
        !unknownFrom.has(name)
      )
        unknownFrom.set(name, sample.t);
  const emit = <Topic extends TopicId, Payload>(
    topic: Topic,
    t: number,
    payload: FramePayload<Topic, Payload>,
  ) => {
    if (mode !== undefined && isDashboardTopic(topic)) return;
    seq += 1;
    const at = baseUt + t;
    framed.add(topic);
    if (!(earliest <= at)) earliest = at;
    frames.push(
      JSON.stringify({
        type: "stream-data",
        topic,
        payload,
        meta: {
          source: "system",
          validAt: at,
          deliveredAt: at,
          seq,
          sampleId: seq,
          vantage: "meta",
          active: true,
          staleness: 0,
          timelineEpoch: 0,
          ...(mode === undefined ? {} : { mode }),
        },
      }),
    );
  };

  /* The first stage lights the engines; the craft is on the pad up to and at that moment. */
  const liftOff = run?.stages[0]?.t;
  const identity = (
    t: number,
    situation: Situation,
    parentBodyIndex = body?.index ?? null,
  ) =>
    emit("vessel.identity", t, {
      vesselId: flying?.vesselId ?? PLANNING_VESSEL_ID,
      name: craft.name,
      vesselType: VesselType.Ship,
      parentBodyIndex: null,
      ...predicted("vessel.identity", {
        ut: baseUt + t,
        situation,
        ...(parentBodyIndex === null
          ? {}
          : { referenceBodyIndex: parentBodyIndex }),
      }),
      launchUt: flying
        ? flying.launchUt
        : liftOff !== undefined && t > liftOff
          ? baseUt + liftOff
          : null,
    });
  /* The nodes not yet burned, as the plan's burns are done one by one. */
  let nodesLeft = flying?.nodes ?? [];
  const maneuver = (t: number) =>
    emit("vessel.maneuver", t, {
      nodes: nodesLeft.map((n) => n.wire),
      planner: flying?.planner ?? null,
    });

  /* The game's own rows count for the pad only when it worked them out for the body the craft launches from, at about the pad's height. */
  const worked = num(craft.dvAltitude);
  const gameRows =
    craft.dvReady &&
    (craft.dvBody == null ||
      body === undefined ||
      craft.dvBody === body.name) &&
    (worked === undefined ||
      body?.padAltitude === undefined ||
      Math.abs(worked - body.padAltitude) < PAD_ALTITUDE_SLACK);
  const padDv = (inSpace: DvInSpace) => {
    if (!gameRows || flying) return false;
    const rows = toWire(craft.stages);
    emit("dv.stages", 0, inSpace ? withDvInSpace(rows, inSpace) : rows);
    const total = craft.deltaV;
    if (total) {
      emit("dv.summary", 0, {
        stageCount: num(total.stageCount),
        totalDvVac: inSpace ? totalInSpace(inSpace) : num(total.totalDvVac),
        totalDvAsl: num(total.totalDvAsl),
        totalDvActual: num(total.totalDvActual),
        totalBurnTime: num(total.totalBurnTime),
      });
    }
    return true;
  };

  /* A craft already flying is the one the game would call active, and screens name it from this. */
  if (flying?.vesselId && craft.name)
    emit("ksp.activeVessel", 0, {
      vesselId: flying.vesselId,
      name: craft.name,
    });

  const rows = parts.parts.map((part) => ({ part, wire: toWire(part) }));
  const onThePad = predicted("vessel.parts", {
    ut: baseUt,
    parts: rows.map((row) => row.wire),
  });
  emit("vessel.parts", 0, onThePad);

  const topics = flying
    ? [...PLANNING_TOPICS, "vessel.maneuver", "ksp.activeVessel"]
    : [...PLANNING_TOPICS];
  if (flying) maneuver(0);

  if (!run) {
    identity(0, flying?.situation ?? Situation.PreLaunch);
    emit("vessel.propulsion", 0, {
      totalMass: num(craft.mass),
      dryMass: num(craft.dryMass),
      currentThrust: 0,
    });
    emit("vessel.structure", 0, { partCount: parts.parts.length });
    /* What the craft is stocked with, summed over its parts. */
    const stocked: Record<string, { current: number; max: number }> = {};
    for (const part of parts.parts) {
      for (const [name, r] of Object.entries(part.resources ?? {})) {
        const total = stocked[name] ?? { current: 0, max: 0 };
        total.current += num(r.amount) ?? 0;
        total.max += num(r.maxAmount) ?? 0;
        stocked[name] = total;
      }
    }
    emit("vessel.resources", 0, {
      resources: instantResources(stocked, unknownFrom, 0, resourceNames),
    });
    padDv(input.padDvInSpace);
    return { subscribedTopics: topics, frames, ...summed() };
  }
  const burnDone = new Map(
    run.steps.flatMap((s) =>
      s.reachedAt === undefined ? [] : [[s.stepId, s.reachedAt] as const],
    ),
  );

  /* When each action group the plan fires first fired in this run, by group number. */
  const firedAt = new Map<number, number>();
  const intents = (input.steps ?? []).flatMap((s) => {
    const spec = actionGroupOf(s);
    return spec
      ? [
          {
            group: spec.group,
            label:
              spec.label === "" ? `Action group ${spec.group}` : spec.label,
          },
        ]
      : [];
  });
  /* The stock groups, plus any group above them that a step fires: it is a group the craft's backend listed. */
  const groupNumbers = [
    ...new Set([
      ...Array.from({ length: STOCK_CUSTOM_GROUP_COUNT }, (_, i) => i + 1),
      ...intents.map((i) => i.group),
    ]),
  ].sort((a, b) => a - b);
  for (const event of run.events) {
    if (event.kind !== "action") continue;
    const intent = intents.find(
      (i) => i.label === event.text && !firedAt.has(i.group),
    );
    if (intent) firedAt.set(intent.group, event.t);
  }

  /*
   * The craft's parts follow the flight: a part a stage dropped is gone from
   * then on, and each tank holds what the model has left in it. The rows are
   * large, so they are sent again when a stage fires, when an engine or a
   * parachute changes state, and every few seconds.
   */
  const gone = new Set<string>();
  let dropped = 0;
  let partsAt = 0;
  let modulesSent: PredictedModules | undefined;
  /* What each part makes or draws of the models' resources, as of the last entry of the series at or before a time. */
  const series = run.resources ?? [];
  let seriesAt = 0;
  const flowsAt = (t: number) => {
    while (seriesAt + 1 < series.length && series[seriesAt + 1].t <= t)
      seriesAt += 1;
    return series[seriesAt]?.t <= t ? series[seriesAt].parts : undefined;
  };
  const partsNow = (
    s: Pick<PredictedSample, "t" | "tanks" | "thermal" | "modules">,
    every = PARTS_EVERY,
  ) => {
    const fired = run.stages.filter((m) => m.t <= s.t);
    for (const mark of fired.slice(dropped))
      for (const id of mark.dropped) gone.add(id);
    const staged = fired.length > dropped;
    dropped = fired.length;
    const changed = s.modules !== modulesSent;
    if (!staged && !changed && s.t - partsAt < every) return;
    partsAt = s.t;
    modulesSent = s.modules;
    const flows = flowsAt(s.t);
    const survivors = rows
      .filter((row) => !gone.has(row.part.id))
      .map(({ part, wire }) => {
        const held = s.tanks[part.id];
        const flow = flows?.[part.id];
        const heat = s.thermal?.parts[part.id];
        /* A part the run heats carries the temperatures the run gives it, in place of the editor's. */
        const row = {
          ...predictedOf(wire),
          ...moduleStatesOf(part.id, s.modules),
          ...(heat
            ? {
                currentTemp: heat.temperature,
                skinTemp: heat.skinTemperature,
              }
            : {}),
        };
        const lost = (name: string) =>
          (unknownFrom.get(name) ?? Number.POSITIVE_INFINITY) <= s.t;
        if (!held && !flow && !Object.keys(part.resources ?? {}).some(lost))
          return row;
        const resources: Record<
          string,
          Record<string, unknown>
        > = Object.fromEntries(
          Object.entries(part.resources ?? {}).map(([name, r]) => [
            name,
            lost(name)
              ? { ...toWire(r), amount: null }
              : { ...toWire(r), amount: held?.[name] ?? num(r.amount) },
          ]),
        );
        for (const [name, rate] of Object.entries(flow ?? {}))
          if (!lost(name))
            resources[name] = {
              ...(resources[name] ?? { amount: null, maxAmount: null }),
              flow: rate,
            };
        return { ...row, resources };
      });
    emit(
      "vessel.parts",
      s.t,
      predicted("vessel.parts", { ut: baseUt + s.t, parts: survivors }),
    );
  };

  const indexOf = new Map(
    (input.bodies ?? []).map((b) => [b.name, b.index] as const),
  );
  const atmosphereOf = new Map(
    (input.bodies ?? []).map((b) => [b.name, b.atmosphereDepth] as const),
  );
  const end = run.samples[run.samples.length - 1];
  /*
   * A flight of more samples than this has its coasts in vacuum sent no
   * closer than its length over that count, so a run that waits for days is
   * not tens of thousands of frames, all of which the screen builds and
   * holds. Every other sample is still sent: a burn, the air, a stage, a
   * change of situation or body, an event and the flight's last moment. So is
   * enough of each coast's first turn to draw the orbit it is on. The
   * Timeline's marks and the planning resources come from the run, not from
   * these frames.
   */
  const coastEvery =
    run.samples.length > COAST_FRAMES ? (end?.t ?? 0) / COAST_FRAMES : 0;
  /*
   * A screen holds every frame of the prediction for as long as the prediction
   * stands, and the parts are by far the largest of them, so the flight is
   * given a set number of characters of them. Half go to the time the craft
   * burns or is in the air, where the tanks drain and the parts heat, and half
   * to the rest, each spread evenly over its own time.
   */
  let busy = 0;
  let before = 0;
  for (const s of run.samples) {
    if (s.flight.atmDensity > 0 || s.propulsion.currentThrust > 0)
      busy += s.t - before;
    before = s.t;
  }
  const whole = Math.max(end?.t ?? 0, series[series.length - 1]?.t ?? 0);
  const sendings = PARTS_CHARS / JSON.stringify(onThePad).length / 2;
  const busyPartsEvery = Math.max(PARTS_EVERY, busy / sendings);
  const quietPartsEvery = (whole - busy) / sendings;
  const eventTimes = run.events.map((e) => e.t).sort((a, b) => a - b);
  let eventsSeen = 0;
  let stagesSeen = 0;
  let framedAt = Number.NEGATIVE_INFINITY;
  let previous: (typeof run.samples)[number] | undefined;
  let coastTurned = 0;
  let turnedSinceFramed = 0;
  let last: string | undefined;
  /* A flying craft that starts on the pad is still before launch until the run moves it, which a plan with no launch never does. */
  let waiting = flying?.situation === Situation.PreLaunch;
  for (const s of run.samples) {
    waiting &&= s.flight.surfaceSpeed < PAD_AT_REST_SPEED;
    const home = body === undefined || s.body === body.name;
    const bodyIndex = home
      ? (body?.index ?? null)
      : (indexOf.get(s.body) ?? null);
    const inAir = s.flight.atmDensity > 0;
    /* A climb straight up has an eccentricity of 1 on a path that falls back, so it is the energy that says the path leaves. */
    const leaving = s.orbit.ecc >= 1 && !(s.orbit.sma > 0);
    const air = home ? (body?.atmosphereDepth ?? 0) : atmosphereOf.get(s.body);
    const situation =
      waiting || (!flying && (liftOff === undefined || s.t <= liftOff))
        ? Situation.PreLaunch
        : inAir
          ? Situation.Flying
          : leaving
            ? Situation.Escaping
            : air === undefined
              ? Situation.Unknown
              : s.orbit.periapsis <= air
                ? Situation.SubOrbital
                : Situation.Orbiting;
    const said = `${situation}:${bodyIndex}`;
    const stages = run.stages.filter((m) => m.t <= s.t).length;
    let marked = false;
    while (eventsSeen < eventTimes.length && eventTimes[eventsSeen] <= s.t) {
      marked = true;
      eventsSeen += 1;
    }
    const coasting =
      s.t > 0 &&
      s !== end &&
      !inAir &&
      s.propulsion.currentThrust === 0 &&
      said === last &&
      stages === stagesSeen &&
      !marked;
    stagesSeen = stages;
    const turned =
      coasting && previous
        ? angleBetween(previous.state.position, s.state.position)
        : 0;
    previous = s;
    coastTurned = coasting ? coastTurned + turned : 0;
    turnedSinceFramed += turned;
    /* Counted from the last sending, so the one that completes the turn is sent too. */
    const firstTurnDue =
      coastTurned - turnedSinceFramed < 2 * Math.PI &&
      turnedSinceFramed >= FIRST_TURN_STEP;
    const thinned = coasting && !firstTurnDue && s.t - framedAt < coastEvery;
    if (s.t > 0 && !thinned)
      partsNow(
        s,
        coasting
          ? Math.max(PARTS_EVERY, coastEvery, quietPartsEvery)
          : busyPartsEvery,
      );
    if (said !== last) identity(s.t, situation, bodyIndex);
    last = said;
    if (flying) {
      const left = nodesLeft.filter(
        (n) => (burnDone.get(n.burn) ?? Number.POSITIVE_INFINITY) > s.t,
      );
      if (left.length !== nodesLeft.length) {
        nodesLeft = left;
        maneuver(s.t);
      }
    }
    if (thinned) continue;
    framedAt = s.t;
    turnedSinceFramed = 0;
    const flown = instantOfSample(s, {
      ut: baseUt + s.t,
      ...(bodyIndex === null ? {} : { bodyIndex }),
      resources: instantResources(s.resources, unknownFrom, s.t, resourceNames),
      actionGroups: groupNumbers.map((n) => ({
        index: n,
        name: `AG${n}`,
        state: (firedAt.get(n) ?? Number.POSITIVE_INFINITY) <= s.t,
      })),
    });
    const instant = {
      ...flown,
      ...(s.dv.inSpace
        ? {
            dvStages: withDvInSpace(flown.dvStages ?? [], s.dv.inSpace),
            totalDvVac: totalInSpace(s.dv.inSpace),
          }
        : {}),
      /* The ascending node is stated on the game's axes, where the bodies are placed. */
      ...(flown.lan === undefined
        ? {}
        : { lan: (((flown.lan + axesTurn) % 360) + 360) % 360 }),
      /* The sample at the first firing has that stage fired already, and a craft before launch has yet to fire it. */
      ...(situation === Situation.PreLaunch && stages > 0
        ? { currentStage: run.stages[0].stage + 1 }
        : {}),
    };
    emit("vessel.flight", s.t, predicted("vessel.flight", instant));
    /* The patches and the horizon are the game's own propagation, which a predicted flight has none of: one path, good as far as it was flown. */
    const { encounter: _none, ...orbit } = predicted("vessel.orbit", instant);
    emit("vessel.orbit", s.t, {
      ...orbit,
      patches: [],
      horizon: TWO_BODY,
    });
    emit("vessel.propulsion", s.t, predicted("vessel.propulsion", instant));
    emit("vessel.control", s.t, predicted("vessel.control", instant));
    emit("vessel.structure", s.t, predicted("vessel.structure", instant));
    emit("vessel.attitude", s.t, predicted("vessel.attitude", instant));
    emit("vessel.resources", s.t, predicted("vessel.resources", instant));
    if (s.thermal)
      emit("vessel.thermal", s.t, predicted("vessel.thermal", instant));
    if (s.t === 0 && padDv(s.dv.inSpace)) continue;
    emit("dv.stages", s.t, predicted("dv.stages", instant));
    emit("dv.summary", s.t, predicted("dv.summary", instant));
  }
  /* A flight that came down ends with a sample on the surface, where it came down. */
  /*
   * The models' resources go on along the orbit the flight ended in, past its
   * last sample, where the other readings are the orbit's own. Each part holds
   * its share of what the craft holds, and the parts are sent as seldom as a
   * coast allows.
   */
  const after = series.filter((p) => end && p.t > end.t);
  for (const p of after) {
    if (!end) break;
    emit("vessel.resources", p.t, {
      resources: instantResources(
        { ...end.resources, ...p.amounts },
        unknownFrom,
        p.t,
        resourceNames,
      ),
    });
    const tanks = Object.fromEntries(
      Object.entries(end.tanks).map(([id, held]) => {
        const scaled = { ...held };
        for (const [name, { current, max }] of Object.entries(p.amounts)) {
          const room = num(
            rows.find((row) => row.part.id === id)?.part.resources?.[name]
              ?.maxAmount,
          );
          if (room !== undefined && max > 0)
            scaled[name] = (room * current) / max;
        }
        return [id, scaled];
      }),
    );
    partsNow(
      { t: p.t, tanks, thermal: end.thermal, modules: end.modules },
      p === after[after.length - 1]
        ? 0
        : Math.max(COAST_PARTS_EVERY, quietPartsEvery),
    );
  }
  if (run.outcome.kind === "impact" && end && run.outcome.t > end.t) {
    emit("vessel.flight", run.outcome.t, {
      ...end.flight,
      latitude: run.outcome.latitude,
      longitude: run.outcome.longitude,
      altitudeAsl: 0,
      surfaceSpeed: run.outcome.speed,
    });
  }
  /* A flight that met the plan's step to land is landed from the moment it came down. Any other flight that came down is left as it was: the model does not say what was left of it. */
  const landing = (input.steps ?? []).some(
    (step) =>
      step.kind === "land" &&
      run.steps.some((r) => r.stepId === step.id && r.reachedAt !== undefined),
  );
  if (run.outcome.kind === "impact" && landing) {
    const on = run.outcome.body;
    identity(
      run.outcome.t,
      Situation.Landed,
      on === undefined || on === body?.name
        ? (body?.index ?? null)
        : (indexOf.get(on) ?? null),
    );
  }
  return { subscribedTopics: topics, frames, ...summed() };
}
