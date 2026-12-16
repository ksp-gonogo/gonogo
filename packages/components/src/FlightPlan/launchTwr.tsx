import { usePlanningStartUt } from "@ksp-gonogo/core";
import { CELESTIAL_FACTS, useProcessor } from "@ksp-gonogo/sitrep-client";
import { normaliseStage, type PlanFigureSeries } from "@ksp-gonogo/sitrep-sdk";
import { useTelemetrySourceFor } from "@ksp-gonogo/sitrep-sdk/spine";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { nextStageWithThrust, surfaceGravityOf } from "../Twr/ignition";
import { figureSamples, useFigureFeed } from "./figures";
import type { PlanPhase } from "./phases";
import { RowFigure } from "./stepDetail";

const TWR_DECIMALS = 2;

/** A Topic's payload as it stood at `ut`, whatever moment is on screen. `undefined` while nothing that early is held. */
function usePayloadAt<Payload>(
  topic: "dv.stages" | "vessel.identity",
  ut: number | undefined,
): Payload | null | undefined {
  const { client, store } = useTelemetrySourceFor(topic);
  // Held open for as long as the figure is shown, since a store holds history only of what something is subscribed to.
  useEffect(() => client?.subscribe(topic, () => {}), [client, topic]);
  const subscribe = useCallback(
    (cb: () => void) => (store ? store.subscribeFrame(cb) : () => {}),
    [store],
  );
  return useSyncExternalStore(subscribe, () =>
    store && ut !== undefined
      ? store.sampleRange<Payload>(topic, -Infinity, ut)?.at(-1)?.payload
      : undefined,
  );
}

/**
 * The Launch step's thrust-to-weight as the first stage with thrust ignites, at
 * the surface gravity of the body the craft launches from, with a small trend
 * over the climb. It is the figure the TWR widget gives for the craft on the
 * pad, and stays that figure as the plan's timeline is scrubbed. With no
 * prediction, or no gravity for the body, the null token stands in its place.
 */
export function LaunchTwr({ phase }: { phase: PlanPhase | undefined }) {
  const startUt = usePlanningStartUt();
  const rows = usePayloadAt<unknown[]>("dv.stages", phase?.from);
  const identity = usePayloadAt<{ parentBodyIndex?: number | null }>(
    "vessel.identity",
    phase?.from,
  );
  const facts = useProcessor(CELESTIAL_FACTS);
  const catalogue =
    facts?.state === "observed" || facts?.state === "held"
      ? facts.value
      : undefined;
  const gravity = surfaceGravityOf(catalogue, identity?.parentBodyIndex);
  const ignition = useMemo(
    () =>
      nextStageWithThrust(
        rows?.flatMap((row) => normaliseStage(row) ?? []),
        undefined,
        gravity,
      ),
    [rows, gravity],
  );
  const series = useMemo(
    (): PlanFigureSeries => ({
      id: "twr",
      label: "Thrust to weight",
      source: { topic: "vessel.propulsion", field: "availableThrust" },
      derive: {
        op: "ratio",
        inputs: [
          { topic: "vessel.propulsion", field: "availableThrust" },
          { topic: "vessel.propulsion", field: "totalMass" },
        ],
        scale: gravity === undefined ? Number.NaN : 1 / gravity,
      },
    }),
    [gravity],
  );
  const figure = useMemo(() => ({ series: [series] }), [series]);
  const { data, feeds } = useFigureFeed(
    figure,
    phase?.from ?? 0,
    phase?.to ?? 0,
  );
  return (
    <RowFigure
      label="TWR"
      text={phase && ignition?.twr.toFixed(TWR_DECIMALS)}
      trend={phase ? figureSamples(series, data, startUt)?.y : undefined}
      feeds={feeds}
    />
  );
}
