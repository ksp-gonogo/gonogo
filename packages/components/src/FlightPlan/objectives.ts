import { CORE_UPLINK_CLIENT } from "@ksp-gonogo/core";
import {
  type CareerContract,
  type CareerContractParameter,
  getBody,
  KspParameterState,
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

export const OBJECTIVES_SLOT = "flight-plan.objectives";

/** How far above the air a periapsis is set for an orbit step that must clear it. */
const ABOVE_THE_AIR = value("m", 10_000);

/** An objective of an active contract, with what the plan can say about it. */
export interface PlanObjective {
  /** Stable across sessions: the contract's id and the objective's place in its tree. */
  key: string;
  contract: string;
  /** The objective as the stream carries it. */
  objective: CareerContractParameter;
  /** What the plan does about it, or `undefined` for an objective it cannot predict. */
  mapping: ObjectiveMapping | undefined;
  /** What the game says of it: still to be met, already complete, or failed. */
  state: "incomplete" | "complete" | "failed";
  /** Whether the contract can be completed without it. */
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

/** The surface speed limits an objective sets. */
function speeds(min: Speed, max: Speed, body?: string): PlanCondition[] {
  const at = body === undefined ? {} : { body };
  const parts: PlanCondition[] = [];
  if (min)
    parts.push({
      kind: "value",
      quantity: "surface speed",
      op: ">=",
      value: min,
      ...at,
    });
  if (max)
    parts.push({
      kind: "value",
      quantity: "surface speed",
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
      inputs: { body, periapsis: Number(above.plus(ABOVE_THE_AIR).in("m")) },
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
        step: { kind: "wait-orbit", inputs: { at: "sphere change" } },
      }
    : undefined;

/** The altitude a step waits for, as the number its kind keeps. */
const waitAltitude = (above: Value<"m">): ObjectiveMapping["step"] => ({
  kind: "wait-altitude",
  inputs: { altitude: Number(above.in("m")), direction: "rising" },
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
          speeds(o.requiredMinSpeed, o.requiredMaxSpeed),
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
 * The objectives of the active contracts, in the order the contracts list them,
 * a nested objective after the one it sits under, each with the state the game
 * gives it.
 */
export function planObjectives(
  contracts: readonly CareerContract[] | null | undefined,
): readonly PlanObjective[] {
  const out: PlanObjective[] = [];
  const walk = (
    contract: CareerContract,
    list: readonly CareerContractParameter[] | null | undefined,
    path: string,
  ) => {
    (list ?? []).forEach((objective, i) => {
      const at = `${path}${i}`;
      out.push({
        key: `${contract.id}:${at}`,
        contract: contract.title ?? "",
        objective,
        mapping: mapObjective(objective),
        state:
          objective.stateOrdinal === KspParameterState.Complete
            ? "complete"
            : objective.stateOrdinal === KspParameterState.Failed
              ? "failed"
              : "incomplete",
        optional: objective.optional === true,
      });
      walk(contract, objective.children, `${at}.`);
    });
  };
  for (const contract of contracts ?? []) {
    walk(contract, contract.parameters, "");
  }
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
