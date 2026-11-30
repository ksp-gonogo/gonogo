import {
  type BurnMoment,
  type CurrentOrbit,
  captureAtPeri,
  circularizeAtApo,
  circularizeAtPeri,
  customAtApsis,
  customAtUT,
  type ManeuverPlan,
  matchInclination,
  nextOrbitMoment,
  usePlanningStepOrbit,
} from "@ksp-gonogo/core";
import {
  CELESTIAL_FACTS,
  useOrbitSolveAt,
  usePathSource,
  useProcessor,
  useStream,
} from "@ksp-gonogo/sitrep-client";
import {
  bodyAtIndex,
  buildElements,
  type Value,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import {
  buildCurrentOrbit,
  buildOpenOrbit,
  captureFault,
} from "../ManeuverPlanner/planning";
import { useBurnPath } from "../ManeuverPlanner/useBurnPath";
import { bodyFromStream, type StreamBodies } from "../shared/streamBody";
import type { StepPreset } from "./stepPreset";

/** A burn's Δv along its three axes. */
export interface StepDv {
  prograde: Value<"m/s">;
  normal: Value<"m/s">;
  radial: Value<"m/s">;
}

/**
 * A Maneuver step's burn worked out on the orbit the prediction has as the step
 * begins. Everything here is absent until that orbit exists: `plan` too for a
 * circularising burn, and the plan's projection too for a burn at a node whose
 * path the provider has not answered.
 */
export function useStepOrbitPlan(
  stepId: string,
  preset: StepPreset | undefined,
  dv: StepDv,
  targetInclination: Value<"°">,
) {
  const predicted = usePlanningStepOrbit(stepId);
  const bodies = useStream<StreamBodies>("trackingStation.bodies");
  const entry =
    bodies.state === "observed" || bodies.state === "held"
      ? bodies.value?.bodies.find((b) => b.name === predicted?.body)
      : undefined;
  const body = bodyFromStream(entry);
  const held = useProcessor(CELESTIAL_FACTS);
  const facts =
    held?.state === "observed" || held?.state === "held"
      ? held.value
      : undefined;
  const elements =
    predicted && entry?.index !== undefined
      ? {
          ...predicted.orbit,
          epoch: predicted.ut,
          referenceBodyIndex: entry.index as number,
        }
      : undefined;
  const at: Value<"ut"> | undefined = predicted && value("ut", predicted.ut);
  const answer = useOrbitSolveAt(elements, at, body?.radius);
  const solve = answer && "solve" in answer ? answer.solve : undefined;
  const inbound =
    preset?.id === "capture-peri"
      ? buildOpenOrbit({
          sma: predicted?.orbit.sma,
          ecc: predicted?.orbit.ecc,
          PeR: solve?.periapsisRadius ?? undefined,
          timeToPe: solve?.timeToPe ?? undefined,
        })
      : null;
  const fault =
    inbound && body
      ? captureFault(
          inbound.PeR,
          body.radius,
          bodyAtIndex(facts, entry?.index)
            ?.figures.atmosphereDepth?.in("m")
            .valueOf(),
          bodyAtIndex(facts, entry?.index)?.soi ?? undefined,
        )
      : null;
  const current: CurrentOrbit | null = buildCurrentOrbit({
    sma: predicted?.orbit.sma,
    ecc: predicted?.orbit.ecc,
    ApR: solve?.apoapsisRadius ?? undefined,
    PeR: solve?.periapsisRadius ?? undefined,
    timeToAp: solve?.timeToAp ?? undefined,
    timeToPe: solve?.timeToPe ?? undefined,
  });
  const matching = preset?.id === "match-inclination";
  const atNode =
    preset?.moment === "ascending node" || preset?.moment === "descending node";
  const next = (moment: BurnMoment) =>
    elements && solve && at
      ? nextOrbitMoment(
          moment,
          { elements: buildElements(elements), solve },
          at,
          at,
        )
      : null;
  const nodeUt = atNode && preset ? next(preset.moment) : null;
  /* An orbit with no inclination of its own has no node to turn its plane at. */
  const noNode = matching && solve !== undefined && nodeUt === null;
  const source = usePathSource();
  const path = useBurnPath(
    atNode && elements && at && solve?.trueAnomaly != null
      ? {
          ut: at.valueOf(),
          mu: elements.mu,
          orbitedIndex: elements.referenceBodyIndex,
          sma: elements.sma,
          ecc: elements.ecc,
          inclination: elements.inc,
          lan: elements.lan,
          argPe: elements.argPe,
          trueAnomaly: solve.trueAnomaly,
        }
      : null,
    nodeUt?.valueOf() ?? null,
    source,
  );

  const plan = ((): ManeuverPlan | undefined => {
    if (!preset || !at || !elements) return undefined;
    if (preset.id === "capture-peri")
      return inbound && !fault
        ? captureAtPeri(inbound, elements.mu, at)
        : undefined;
    if (!current) return undefined;
    const { mu } = elements;
    /* The planner's burns are worked in plain metres a second. */
    const plain = (v: Value<"m/s">) => v.in("m/s").valueOf();
    const prograde = plain(dv.prograde);
    const normal = plain(dv.normal);
    const radial = plain(dv.radial);
    if (preset.moment === "apoapsis" || preset.moment === "periapsis") {
      const apo = preset.moment === "apoapsis";
      if (preset.circularises)
        return (apo ? circularizeAtApo : circularizeAtPeri)(current, mu, at);
      return customAtApsis(
        current,
        mu,
        at,
        apo ? "apo" : "peri",
        prograde,
        normal,
        radial,
      );
    }
    if (!nodeUt || path.kind !== "ready") return undefined;
    if (matching)
      return solve?.trueAnomaly == null
        ? undefined
        : (matchInclination(
            current,
            solve.trueAnomaly,
            elements.argPe,
            elements.inc,
            mu,
            at,
            targetInclination.in("°").valueOf(),
            path.at,
          ) ?? undefined);
    return customAtUT(mu, at, nodeUt, prograde, normal, radial, path.at);
  })();

  /* Which node the inclination burn came out at: the one whose time it holds. */
  const ascending = matching ? next("ascending node") : null;
  const moment: BurnMoment | undefined = !matching
    ? preset?.moment
    : plan && ascending
      ? plan.ut.minus(ascending).abs().lessThan(value("s", 1))
        ? "ascending node"
        : "descending node"
      : undefined;

  return {
    plan,
    moment,
    noNode,
    current: current ?? undefined,
    body,
    orbit: predicted?.orbit,
    captureFault: fault,
    solve,
    argPe: predicted?.orbit.argPe,
    /* The craft's place on the diagram where the burn is: an apsis, or the node the path puts it at. */
    burnTrueAnomaly:
      preset?.moment === "apoapsis"
        ? 180
        : preset?.moment === "periapsis"
          ? 0
          : nodeUt && path.kind === "ready"
            ? (path.at(nodeUt)?.trueAnomalyDeg ?? null)
            : null,
  };
}
