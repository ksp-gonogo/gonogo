import type {
  PlanStep,
  PredictedSample,
  PredictionRun,
} from "@ksp-gonogo/prediction";
import type { ReplayFixture } from "@ksp-gonogo/sitrep-client";
import {
  type EditorCraft,
  type EditorParts,
  isValue,
  Situation,
  VesselType,
} from "@ksp-gonogo/sitrep-sdk";
import { num } from "./editorAdapter";

/** The vessel Topics a design answers in place of the live stream. */
export const DESIGN_TOPICS = [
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
] as const;

/** Metres between the pad and the height the game worked its Δv out for, within which its rows stand for the pad. */
const PAD_ALTITUDE_SLACK = 1_000;

/** Seconds between two sendings of the craft's parts through a predicted flight, when no stage fires sooner. */
const PARTS_EVERY = 5;

/** The id the editor's craft goes by as a vessel. */
export const DESIGN_VESSEL_ID = "editor";

/** A decoded reading as the plain figures the wire carries. */
function toWire(v: unknown): unknown {
  if (isValue(v)) return Number(v);
  if (Array.isArray(v)) return v.map(toWire);
  if (v === null || typeof v !== "object") return v;
  return wireObject(v);
}

/** An object off a decoded reading, field by field, as the wire carries it. */
function wireObject(v: object): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(v).map(([key, inner]) => [key, toWire(inner)]),
  );
}

/** Resource totals in the shape of `vessel.resources`, where every resource on the craft counts as in use. */
const withActive = (
  totals: Readonly<Record<string, { current: number; max: number }>>,
) =>
  Object.fromEntries(
    Object.entries(totals).map(([name, r]) => [name, { ...r, active: true }]),
  );

export interface DesignFramesInput {
  /** The game time the craft stands on the pad at. */
  baseUt: number;
  craft: EditorCraft;
  parts: EditorParts;
  /** The launch body, when the editor has said which it is. */
  body?: {
    name: string;
    index: number;
    atmosphereDepth: number;
    /** The pad's height above the datum, in metres. */
    padAltitude?: number;
  };
  /** The predicted flight, when there is one. */
  run?: PredictionRun;
  /** The plan the run flew, for the action group each of its events fired. */
  steps?: readonly PlanStep[];
}

/**
 * The editor's craft, and its predicted flight when there is one, as the
 * frames a recorded flight is made of. Each Topic carries the fields the
 * editor or the model gives it and no others.
 *
 * The craft's parts and the game's own stage Δv stand at the pad. Through a
 * predicted flight the Δv rows are the model's.
 */
export function designFrames(input: DesignFramesInput): ReplayFixture {
  const { baseUt, craft, parts, body, run } = input;
  const frames: string[] = [];
  let seq = 0;
  const emit = (topic: string, t: number, payload: unknown) => {
    seq += 1;
    const at = baseUt + t;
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
        },
      }),
    );
  };

  /* The first stage lights the engines; the craft is on the pad up to and at that moment. */
  const liftOff = run?.stages[0]?.t;
  const identity = (t: number, situation: Situation) =>
    emit("vessel.identity", t, {
      vesselId: DESIGN_VESSEL_ID,
      name: craft.name,
      vesselType: VesselType.Ship,
      situation,
      parentBodyIndex: body?.index ?? null,
      launchUt: liftOff !== undefined && t > liftOff ? baseUt + liftOff : null,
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
  const padDv = () => {
    if (!gameRows) return false;
    emit("dv.stages", 0, toWire(craft.stages));
    const total = craft.deltaV;
    if (total) {
      emit("dv.summary", 0, {
        stageCount: num(total.stageCount),
        totalDvVac: num(total.totalDvVac),
        totalDvAsl: num(total.totalDvAsl),
        totalDvActual: num(total.totalDvActual),
        totalBurnTime: num(total.totalBurnTime),
      });
    }
    return true;
  };

  const rows = parts.parts.map((part) => ({ part, wire: wireObject(part) }));
  emit("vessel.parts", 0, { parts: rows.map((row) => row.wire) });

  if (!run) {
    identity(0, Situation.PreLaunch);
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
    emit("vessel.resources", 0, { resources: withActive(stocked) });
    padDv();
    return { subscribedTopics: [...DESIGN_TOPICS], frames };
  }

  /* When each action group the plan fires first fired in this run, by group number. */
  const firedAt = new Map<number, number>();
  const intents = (input.steps ?? []).flatMap((s) => s.intents ?? []);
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
   * large, so they are sent again when a stage fires and every few seconds.
   */
  const gone = new Set<string>();
  let dropped = 0;
  let partsAt = 0;
  const partsNow = (s: PredictedSample) => {
    const fired = run.stages.filter((m) => m.t <= s.t);
    for (const mark of fired.slice(dropped))
      for (const id of mark.dropped) gone.add(id);
    const staged = fired.length > dropped;
    dropped = fired.length;
    if (!staged && s.t - partsAt < PARTS_EVERY) return;
    partsAt = s.t;
    emit("vessel.parts", s.t, {
      parts: rows
        .filter((row) => !gone.has(row.part.id))
        .map(({ part, wire }) => {
          const held = s.tanks[part.id];
          if (!held) return wire;
          return {
            ...wire,
            resources: Object.fromEntries(
              Object.entries(part.resources ?? {}).map(([name, r]) => [
                name,
                { ...wireObject(r), amount: held[name] ?? num(r.amount) },
              ]),
            ),
          };
        }),
    });
  };

  let last: Situation | undefined;
  for (const s of run.samples) {
    if (s.t > 0) partsNow(s);
    const inAir = s.flight.atmDensity > 0;
    const situation =
      liftOff === undefined || s.t <= liftOff
        ? Situation.PreLaunch
        : inAir || s.orbit.periapsis <= (body?.atmosphereDepth ?? 0)
          ? inAir
            ? Situation.Flying
            : Situation.SubOrbital
          : Situation.Orbiting;
    if (situation !== last) identity(s.t, situation);
    last = situation;
    emit("vessel.flight", s.t, s.flight);
    emit("vessel.orbit", s.t, {
      referenceBodyIndex: body?.index ?? null,
      sma: s.orbit.sma,
      ecc: s.orbit.ecc,
      inc: s.orbit.inc,
      lan: s.orbit.lan,
      argPe: s.orbit.argPe,
      mu: s.orbit.mu,
    });
    emit("vessel.propulsion", s.t, s.propulsion);
    emit("vessel.control", s.t, {
      ...s.control,
      actionGroups: Array.from({ length: 10 }, (_, i) => ({
        index: i + 1,
        name: `AG${i + 1}`,
        state: (firedAt.get(i + 1) ?? Number.POSITIVE_INFINITY) <= s.t,
      })),
    });
    emit("vessel.structure", s.t, s.structure);
    emit("vessel.attitude", s.t, {
      heading: s.attitude.heading,
      pitch: s.attitude.pitch,
    });
    emit("vessel.resources", s.t, { resources: withActive(s.resources) });
    if (s.t === 0 && padDv()) continue;
    emit("dv.stages", s.t, s.dv.stages);
    emit("dv.summary", s.t, s.dv.summary);
  }
  /* A flight that came down ends with a sample on the surface, where it came down. */
  const end = run.samples[run.samples.length - 1];
  if (run.outcome.kind === "impact" && end && run.outcome.t > end.t) {
    emit("vessel.flight", run.outcome.t, {
      ...end.flight,
      latitude: run.outcome.latitude,
      longitude: run.outcome.longitude,
      altitudeAsl: 0,
      surfaceSpeed: run.outcome.speed,
    });
  }
  return { subscribedTopics: [...DESIGN_TOPICS], frames };
}
