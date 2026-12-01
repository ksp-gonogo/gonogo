import { CORE_UPLINK_CLIENT } from "@ksp-gonogo/core";
import {
  type CareerContract,
  type CareerContractParameter,
  getBody,
  KspParameterState,
  MissionObjectiveState,
  type MissionObjectiveTest,
  type MissionStatus,
  type ObjectiveMapper,
  type ObjectiveMapping,
  type PlanCondition,
  type Value,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import {
  getContributionsForSlot,
  onContributionsChange,
} from "@ksp-gonogo/sitrep-sdk/spine";

import type { ObjectiveGlyphState } from "@ksp-gonogo/ui-kit";
import { MANUAL_KIND } from "./manualStep";

export const OBJECTIVES_SLOT = "flight-plan.objectives";

/** How far above the air a periapsis is set for an orbit step that must clear it. */
const ABOVE_THE_AIR = value("m", 10_000);

/** Where an objective comes from, and what the stream carries of it there. */
export type ObjectiveSource =
  | {
      kind: "contract";
      contract: CareerContract;
      objective: CareerContractParameter;
    }
  | {
      kind: "mission";
      /** The mission's title. */
      mission: string;
      /** The objective's node id in the mission. */
      node: string;
      /** What the objective tests for, or `undefined` when the stream carries no test for it. */
      test: MissionObjectiveTest | undefined;
    };

/** An objective of an active contract or of the running mission, with what the plan can say about it. */
export interface PlanObjective {
  /** Stable across sessions: the contract's id and the objective's place in its tree, or `mh:` and the mission node's id. */
  key: string;
  /** What the objective asks for, as its source words it. */
  title: string;
  /** The contract's or the mission's title, which names what the objective belongs to. */
  group: string;
  source: ObjectiveSource;
  /** What the plan does about it, or `undefined` for an objective it cannot predict. */
  mapping: ObjectiveMapping | undefined;
  /** What the game says of it: still to be met, already complete, or failed. */
  state: "incomplete" | "complete" | "failed";
  /** The same, as the Objectives widget marks it, which also tells an objective under way from one not yet started. */
  mark: ObjectiveGlyphState;
  /** Whether the contract can be completed without it. A mission objective is never optional. */
  optional: boolean;
}

type Height = Value<"m"> | null | undefined;
type Speed = Value<"m/s"> | null | undefined;

/** One condition for a set, or the set as an all-of; `undefined` for none. */
function together(parts: readonly PlanCondition[]): PlanCondition | undefined {
  if (parts.length === 0) return undefined;
  return parts.length === 1 ? parts[0] : { kind: "all", of: parts };
}

/** The altitude limits an objective sets, as conditions over the body it names where it names one. */
function heights(min: Height, max: Height, body?: string): PlanCondition[] {
  const at = body === undefined ? {} : { body };
  const parts: PlanCondition[] = [];
  if (min)
    parts.push({
      kind: "value",
      quantity: "altitude",
      op: ">=",
      value: min,
      ...at,
    });
  if (max)
    parts.push({
      kind: "value",
      quantity: "altitude",
      op: "<=",
      value: max,
      ...at,
    });
  return parts;
}

/** The speed limits an objective sets, as conditions on the surface speed, or on the speed the game's own speed objectives read where `quantity` is `vessel speed`. */
function speeds(
  min: Speed,
  max: Speed,
  body?: string,
  quantity: "surface speed" | "vessel speed" = "surface speed",
): PlanCondition[] {
  const at = body === undefined ? {} : { body };
  const parts: PlanCondition[] = [];
  if (min)
    parts.push({
      kind: "value",
      quantity,
      op: ">=",
      value: min,
      ...at,
    });
  if (max)
    parts.push({
      kind: "value",
      quantity,
      op: "<=",
      value: max,
      ...at,
    });
  return parts;
}

/** The height the air of a registered body ends at, or `undefined` for a body the dashboard does not know. */
function airOf(body: string | null | undefined): Value<"m"> | undefined {
  const def = body ? getBody(body) : undefined;
  return def
    ? value("m", def.hasAtmosphere ? def.maxAtmosphere : 0)
    : undefined;
}

/** A craft in orbit about a body: its periapsis above the air, or above the datum where there is none. */
function orbiting(
  body: string | null | undefined,
): ObjectiveMapping | undefined {
  const above = airOf(body);
  if (!body || !above) return undefined;
  return {
    condition: { kind: "orbit", body, above },
    step: {
      kind: "reach-orbit",
      inputs: { body, periapsis: above.plus(ABOVE_THE_AIR).in("m") },
    },
  };
}

const landing = (body: string | null | undefined): ObjectiveMapping => ({
  condition: body ? { kind: "landed", body } : { kind: "landed" },
  ...(body ? { step: { kind: "land", inputs: { on: body } } } : {}),
});

const reaching = (
  body: string | null | undefined,
): ObjectiveMapping | undefined =>
  body
    ? {
        condition: { kind: "body", body },
        step: { kind: "wait", inputs: { until: "sphere change" } },
      }
    : undefined;

/** The altitude a step waits for, as the quantity its kind keeps. */
const waitAltitude = (above: Value<"m">): ObjectiveMapping["step"] => ({
  kind: "wait",
  inputs: { until: "altitude", altitude: above.in("m"), direction: "rising" },
});

/** The first stage a milestone is reached in the game's flight log, by its name. */
function milestone(o: CareerContractParameter): ObjectiveMapping | undefined {
  const body = o.milestoneBody ?? undefined;
  switch (o.milestone) {
    case "REACHSPACE": {
      const top = o.targetAltitude;
      if (!top) return undefined;
      return {
        condition: {
          kind: "value",
          quantity: "altitude",
          op: ">=",
          value: top,
          direction: "rising",
          ...(body ? { body } : {}),
        },
        step: waitAltitude(top),
      };
    }
    case "ORBIT":
      return orbiting(body);
    case "LANDING":
      return landing(body);
    default:
      return undefined;
  }
}

/** A destination objective of FinePrint, by what it asks the vessel to do there. */
function destination(o: CareerContractParameter): ObjectiveMapping | undefined {
  switch (o.reach?.toLowerCase()) {
    case "orbit":
      return orbiting(o.targetBody);
    case "land":
      return landing(o.targetBody);
    case "flyby":
      return reaching(o.targetBody);
    default:
      return undefined;
  }
}

/** A flight envelope: where the craft is, how high and how fast, over one body. */
function envelope(o: CareerContractParameter): ObjectiveMapping | undefined {
  const body = o.targetBody ?? undefined;
  switch (o.situation) {
    case "LANDED":
    case "SPLASHED":
      return landing(body);
    case "ORBITING": {
      const orbit = orbiting(body);
      if (!orbit) return undefined;
      const parts = [
        orbit.condition,
        ...heights(o.requiredMinAltitude, o.requiredMaxAltitude, body),
        ...speeds(o.requiredMinSpeed, o.requiredMaxSpeed, body),
      ];
      return { condition: together(parts) ?? orbit.condition };
    }
    default: {
      const condition = together([
        ...heights(o.requiredMinAltitude, o.requiredMaxAltitude, body),
        ...speeds(o.requiredMinSpeed, o.requiredMaxSpeed, body),
      ]);
      return condition ? { condition } : undefined;
    }
  }
}

/** Core's mapper: the stock and FinePrint objective types whose target the stream carries. */
const STOCK_OBJECTIVES: ObjectiveMapper = {
  types: [
    "ReachAltitudeEnvelope",
    "ReachSpeedEnvelope",
    "ReachSituation",
    "ReachDestination",
    "ReachFlightEnvelope",
    "EnterOrbit",
    "EnterSOI",
    "LandOnBody",
    "ProgressTrackingParameter",
    "VesselDestinationParameter",
    "KerbalDestinationParameter",
  ],
  map(o) {
    switch (o.parameterType) {
      case "ReachAltitudeEnvelope": {
        const condition = together(
          heights(o.requiredMinAltitude, o.requiredMaxAltitude),
        );
        if (!condition) return undefined;
        return {
          condition,
          ...(o.requiredMinAltitude
            ? { step: waitAltitude(o.requiredMinAltitude) }
            : {}),
        };
      }
      case "ReachSpeedEnvelope": {
        const condition = together(
          speeds(
            o.requiredMinSpeed,
            o.requiredMaxSpeed,
            undefined,
            "vessel speed",
          ),
        );
        return condition ? { condition } : undefined;
      }
      case "ReachSituation":
        return o.situation === "LANDED" || o.situation === "SPLASHED"
          ? landing(undefined)
          : undefined;
      case "ReachDestination":
      case "EnterSOI":
        return reaching(o.targetBody);
      case "ReachFlightEnvelope":
        return envelope(o);
      case "EnterOrbit":
        return orbiting(o.targetBody);
      case "LandOnBody":
        return landing(o.targetBody);
      case "ProgressTrackingParameter":
        return milestone(o);
      case "VesselDestinationParameter":
      case "KerbalDestinationParameter":
        return destination(o);
      default:
        return undefined;
    }
  },
};

CORE_UPLINK_CLIENT.registerContribution({
  id: "flight-plan-core-objectives",
  contributes: OBJECTIVES_SLOT,
  compute: () => [STOCK_OBJECTIVES],
});

let mappers: readonly ObjectiveMapper[] | undefined;
onContributionsChange(() => {
  mappers = undefined;
});

/* The registry erases each slot's entry type, so an entry is checked for the fields every mapper carries. */
function isMapper(
  entry: Record<string, unknown>,
): entry is Record<string, unknown> & ObjectiveMapper {
  return Array.isArray(entry.types) && typeof entry.map === "function";
}

function readMappers(): readonly ObjectiveMapper[] {
  if (mappers) return mappers;
  mappers = getContributionsForSlot(OBJECTIVES_SLOT).flatMap((c) =>
    (c.compute({}) ?? []).filter(isMapper),
  );
  return mappers;
}

/**
 * What the plan does about one objective: the mapping of the first mapper that
 * answers for its type, or `undefined` when none does or the one that does
 * cannot predict this objective.
 */
export function mapObjective(
  objective: CareerContractParameter,
): ObjectiveMapping | undefined {
  const type = objective.parameterType;
  if (!type) return undefined;
  for (const mapper of readMappers()) {
    if (mapper.types.includes(type)) return mapper.map(objective);
  }
  return undefined;
}

/**
 * What the plan does about one mission objective: the mapping of the first
 * mapper that answers for the kind of its test, or `undefined` when the
 * objective has no test, no mapper answers for its kind, or the one that does
 * cannot predict this objective.
 */
export function mapMissionTest(
  test: MissionObjectiveTest | null | undefined,
): ObjectiveMapping | undefined {
  const kind = test?.kind;
  if (!test || !kind) return undefined;
  for (const mapper of readMappers()) {
    if (mapper.mapTest && mapper.testKinds?.includes(kind)) {
      return mapper.mapTest(test);
    }
  }
  return undefined;
}

/* The game makes an objective the mission's active node when its test passes, so Active is a met objective. */
const MISSION_STATES: Record<MissionObjectiveState, PlanObjective["state"]> = {
  [MissionObjectiveState.Pending]: "incomplete",
  [MissionObjectiveState.Active]: "complete",
  [MissionObjectiveState.Reached]: "complete",
  [MissionObjectiveState.Failed]: "failed",
};

const MISSION_MARKS: Record<MissionObjectiveState, ObjectiveGlyphState> = {
  [MissionObjectiveState.Pending]: "pending",
  [MissionObjectiveState.Active]: "reached",
  [MissionObjectiveState.Reached]: "reached",
  [MissionObjectiveState.Failed]: "failed",
};

/** The rows of the running mission's objectives, in the order the mission flows. */
function missionObjectives(
  mission: MissionStatus | null | undefined,
): PlanObjective[] {
  const name = mission?.name || "Mission";
  return (mission?.objectives ?? []).map((o, index) => {
    const title = o.title || "Objective";
    const node = o.id || `${index}:${o.title ?? ""}`;
    const test = o.test ?? undefined;
    /* A mission that has finished with the objective not reached will not reach it: its step fails rather than waiting for ever. */
    const ended =
      mission?.finished === true && o.state !== MissionObjectiveState.Reached;
    return {
      key: `mh:${node}`,
      title,
      group: name,
      source: { kind: "mission", mission: name, node, test },
      mapping: mapMissionTest(test),
      /* A withheld state is not claimed as reached or failed. */
      state: ended
        ? "failed"
        : (o.state != null && MISSION_STATES[o.state]) || "incomplete",
      mark: ended
        ? "failed"
        : (o.state != null && MISSION_MARKS[o.state]) || "pending",
      optional: false,
    };
  });
}

/**
 * The objectives of the active contracts, in the order the contracts list them,
 * a nested objective after the one it sits under, then those of the running
 * mission in the order its flow chart leads through them, each with the state
 * the game gives it. `heard` gives a contract objective the state this command
 * centre has heard from a vessel ahead of home, which the Objectives widget
 * shows in place of home's state.
 */
export function planObjectives(
  contracts: readonly CareerContract[] | null | undefined,
  mission?: MissionStatus | null,
  heard?: (
    contractId: string,
    path: string,
  ) => { state: "pending" | "active" | "reached" | "failed" } | undefined,
): readonly PlanObjective[] {
  const out: PlanObjective[] = [];
  const walk = (
    contract: CareerContract,
    list: readonly CareerContractParameter[] | null | undefined,
    path: string,
    slashed: string,
  ) => {
    (list ?? []).forEach((objective, i) => {
      const at = `${path}${i}`;
      const across = slashed === "" ? `${i}` : `${slashed}/${i}`;
      const change = heard?.(contract.id ?? "", across)?.state;
      out.push({
        key: `${contract.id}:${at}`,
        title: objective.title ?? "",
        group: contract.title ?? "",
        source: { kind: "contract", contract, objective },
        mapping: mapObjective(objective),
        state:
          change === "reached"
            ? "complete"
            : change === "failed"
              ? "failed"
              : change === "pending"
                ? "incomplete"
                : objective.stateOrdinal === KspParameterState.Complete
                  ? "complete"
                  : objective.stateOrdinal === KspParameterState.Failed
                    ? "failed"
                    : "incomplete",
        mark:
          change ??
          (objective.stateOrdinal === KspParameterState.Complete
            ? "reached"
            : objective.stateOrdinal === KspParameterState.Failed
              ? "failed"
              : "pending"),
        optional: objective.optional === true,
      });
      walk(contract, objective.children, `${at}.`, across);
    });
  };
  for (const contract of contracts ?? []) {
    walk(contract, contract.parameters, "", "");
  }
  out.push(...missionObjectives(mission));
  return out;
}

/**
 * The manual step to add for an objective the plan cannot predict, labelled with
 * the objective's title, or `undefined` for one that is only a container of
 * other objectives. The shape is the core manual step kind's: its label input
 * and no time.
 */
export function manualStepFor(
  objective: CareerContractParameter,
): ObjectiveMapping["step"] | undefined {
  if ((objective.children ?? []).length > 0 || !objective.title)
    return undefined;
  return { kind: "manual", inputs: { label: objective.title } };
}

/**
 * The manual step to add for an objective of either source the plan cannot
 * predict, or `undefined` for one that is only a container of other objectives.
 */
export function manualStepForObjective(
  objective: PlanObjective,
): ObjectiveMapping["step"] | undefined {
  if (objective.source.kind === "contract") {
    return manualStepFor(objective.source.objective);
  }
  return objective.title
    ? { kind: MANUAL_KIND, inputs: { label: objective.title } }
    : undefined;
}
