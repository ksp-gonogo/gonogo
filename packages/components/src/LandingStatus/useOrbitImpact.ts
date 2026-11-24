import { PerfBudget } from "@ksp-gonogo/core";
import {
  type buildElements,
  orbitalPeriod,
  useLastKnownPath,
} from "@ksp-gonogo/sitrep-client";
import { PropagationCertification, value } from "@ksp-gonogo/sitrep-sdk";
import { useEffect, useMemo, useRef, useState } from "react";
import { type PathPoint, surfaceCrossingUt } from "./orbitImpact";

const IMPACT_ASK_BUDGET = new PerfBudget({
  name: "LandingStatus orbit-impact asks/sec",
  threshold: 3,
  windowMs: 1000,
  unit: "asks",
});

/** How often the path is asked for again, in game seconds. */
const ASK_EVERY_UT_SECONDS = 30;

/** The least real time between asks, since under time warp game seconds pass far faster than a provider can answer. */
const LEAST_MS_BETWEEN_ASKS = 5000;

/** How soon to ask again when the provider says it is still working. */
const RETRY_MS = 1000;

/** How far ahead to ask when the elements state no period, in game seconds. */
const OPEN_ORBIT_SPAN_SECONDS = 3600;

/** Fine enough that a straight line between two points follows the path closely where it meets the surface. */
const PATH_POINTS = 256;

type Elements = ReturnType<typeof buildElements>;

/**
 * Seconds from `viewUt` until the craft's coast, as the game's elected
 * propagation provider integrates it from the state this command centre last
 * heard, reaches the surface of the body it orbits. `null` while the provider
 * has not answered, when it refuses, when its path stays above the surface
 * over the span asked, or while `enabled` is false.
 *
 * `enabled` should hold whenever the widget needs an impact time: the provider
 * is asked for every such coast, since its path can reach the surface where the
 * craft's conic clears it.
 */
export function useOrbitImpactSeconds({
  elements,
  referenceBodyIndex,
  bodyRadius,
  viewUt,
  enabled,
}: {
  elements: Elements | undefined;
  referenceBodyIndex: number | undefined;
  bodyRadius: number | undefined;
  viewUt: number;
  enabled: boolean;
}): number | null {
  const { solve, reply, pending } = useLastKnownPath();
  const wanted =
    enabled &&
    elements !== undefined &&
    bodyRadius !== undefined &&
    Number.isFinite(viewUt);
  const bucket = wanted ? Math.floor(viewUt / ASK_EVERY_UT_SECONDS) : null;
  const period = elements === undefined ? null : orbitalPeriod(elements);
  const span = period ?? OPEN_ORBIT_SPAN_SECONDS;
  // What the coast is worth asking about is its shape: a burn changes these and a path asked before it no longer describes the craft.
  const shape =
    elements === undefined
      ? null
      : [
          elements.sma,
          elements.ecc,
          elements.inc,
          elements.lan,
          elements.argPe,
          elements.meanAnomalyAtEpoch,
          elements.epoch,
          referenceBodyIndex,
        ].join(":");

  /* True for LEAST_MS_BETWEEN_ASKS after an ask, kept by a timer so no clock is read. */
  const coolingDown = useRef(false);
  const coolTimer = useRef<ReturnType<typeof setTimeout>>();
  const askedShape = useRef<string | null>(null);
  const [retry, setRetry] = useState(0);
  const stillWorking = reply?.solved === false && reply.stillWorking === true;

  useEffect(() => () => clearTimeout(coolTimer.current), []);

  useEffect(() => {
    if (!stillWorking) {
      return;
    }
    const timer = setTimeout(() => {
      coolingDown.current = false;
      setRetry((n) => n + 1);
    }, RETRY_MS);
    return () => clearTimeout(timer);
  }, [stillWorking]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `retry` re-runs this after the provider asked for another try, and `shape` after a burn.
  useEffect(() => {
    if (bucket === null || pending) {
      return;
    }
    const shapeChanged = askedShape.current !== shape;
    if (!shapeChanged && coolingDown.current) {
      return;
    }
    coolingDown.current = true;
    clearTimeout(coolTimer.current);
    coolTimer.current = setTimeout(() => {
      coolingDown.current = false;
    }, LEAST_MS_BETWEEN_ASKS);
    askedShape.current = shape;
    IMPACT_ASK_BUDGET.record();
    void solve({
      toUt: value("ut", bucket * ASK_EVERY_UT_SECONDS + span),
      maxPoints: value("count", PATH_POINTS),
      certification: PropagationCertification.CertifiedOnly,
    });
  }, [bucket, span, shape, solve, pending, retry]);

  const impactUt = useMemo(() => {
    const path = reply?.solved ? reply.path : null;
    if (
      !path ||
      bodyRadius === undefined ||
      path.states.length < 2 ||
      (referenceBodyIndex !== undefined &&
        path.centreBodyIndex.valueOf() !== referenceBodyIndex)
    ) {
      return null;
    }
    const points: PathPoint[] = path.states.map((s) => ({
      x: s.x.in("m").valueOf(),
      y: s.y.in("m").valueOf(),
      z: s.z.in("m").valueOf(),
      ut: s.ut.valueOf(),
    }));
    return surfaceCrossingUt(points, bodyRadius);
  }, [reply, bodyRadius, referenceBodyIndex]);

  // A reply to a coast the craft has since left says nothing about the one it is on.
  if (!wanted || impactUt === null || askedShape.current !== shape) {
    return null;
  }
  const seconds = impactUt - viewUt;
  return seconds >= 0 ? seconds : null;
}
