import {
  type PlanningLanding,
  type PlanningRun,
  usePlanningLanding,
  usePlanningRun,
} from "@ksp-gonogo/core";
import { value } from "@ksp-gonogo/sitrep-sdk";
import {
  DataLine,
  DataLineGroup,
  Panel,
  ScrollArea,
  Section,
  Unit,
  useElementSize,
} from "@ksp-gonogo/ui-kit";
import { DrawnPlots } from "../Plots/PlotBoard";
import { planningDescentPlot } from "./planningDescentPlot";

/** Why the body has no landing to show, in the words the panel gives its empty body. */
export function planningLandingReason(
  run: PlanningRun,
  landing: PlanningLanding | undefined,
): string | undefined {
  if (run.status === "running" && !landing) return "Flying runs";
  if (run.status !== "ready" || !landing) return "No predicted run";
  return landing.touchdown ? undefined : "No run comes down";
}

/** The smallest a plot is drawn, as in the live widget. */
const MIN_LEGIBLE_PLOT_PX = 200;

/** Allowance for the gap between the readouts and the plot, in px. */
const ROOM_GAP_PX = 8;

function Range({
  unit,
  spread,
  decimals,
}: Readonly<{
  unit: "m/s" | "s";
  spread: { min: number; max: number };
  decimals?: number;
}>) {
  return (
    <>
      <Unit value={value(unit, spread.min)} decimals={decimals} /> to{" "}
      <Unit value={value(unit, spread.max)} decimals={decimals} />
    </>
  );
}

/** Every figure of the landing in one label and value grid, so the values share a column. */
function Readouts({ landing }: Readonly<{ landing: PlanningLanding }>) {
  const { touchdown, chutes, timeSpread, speedSpread } = landing;
  const at = (m: { t: number; altitude: number }) => (
    <>
      T+ <Unit value={value("s", m.t)} /> at{" "}
      <Unit value={value("m", m.altitude)} decimals={0} />
    </>
  );
  return (
    <DataLineGroup>
      {touchdown && (
        <>
          <DataLine label="Latitude" aligned>
            <Unit value={value("°", touchdown.latitude)} decimals={2} />
          </DataLine>
          <DataLine label="Longitude" aligned>
            <Unit value={value("°", touchdown.longitude)} decimals={2} />
          </DataLine>
          <DataLine label="Time" aligned>
            T+ <Unit value={value("s", touchdown.t)} />
          </DataLine>
          <DataLine label="Speed" aligned>
            <Unit value={value("m/s", touchdown.speed)} decimals={1} />
          </DataLine>
        </>
      )}
      <DataLine label="Runs down" aligned>
        {landing.landed} of {landing.of}
      </DataLine>
      {timeSpread && (
        <DataLine label="Time spread" aligned>
          <Range unit="s" spread={timeSpread} />
        </DataLine>
      )}
      {speedSpread && (
        <DataLine label="Speed spread" aligned>
          <Range unit="m/s" spread={speedSpread} decimals={1} />
        </DataLine>
      )}
      {chutes && (
        <>
          <DataLine label="Parachutes" aligned>
            {chutes.count}
          </DataLine>
          <DataLine label="Part open" aligned>
            {chutes.semiDeployed ? at(chutes.semiDeployed) : "None"}
          </DataLine>
          <DataLine label="Full open" aligned>
            {chutes.deployed ? at(chutes.deployed) : "None"}
          </DataLine>
        </>
      )}
    </DataLineGroup>
  );
}

/** The readouts, then the descent profile in the height that is left, as the live widget stacks them. */
function Landing({ landing }: Readonly<{ landing: PlanningLanding }>) {
  const window = useElementSize({ w: 0, h: 0 });
  const readouts = useElementSize({ w: 0, h: 0 });
  const plot = planningDescentPlot(landing);
  const room = window.size.h - readouts.size.h - 2 * ROOM_GAP_PX;
  return (
    <ScrollArea>
      <div
        ref={window.ref}
        style={{
          containerType: "size",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          gap: "var(--gap-section)",
        }}
      >
        <div ref={readouts.ref}>
          <Readouts landing={landing} />
        </div>
        {plot && (
          // gonogo:reads none
          <DrawnPlots
            plots={[plot]}
            minPlotPx={MIN_LEGIBLE_PLOT_PX}
            fitHeight={room > 0 ? room : undefined}
          />
        )}
      </div>
    </ScrollArea>
  );
}

/**
 * Landing Status in Planning mode: where, when and how fast the predicted
 * flight comes down, the spread across its runs, the speed on the way down and
 * when its parachutes open. Terrain, the touchdown view, the burn and the link
 * state belong to a live descent and are not drawn.
 */
export function PlanningLandingStatus() {
  const run = usePlanningRun();
  const landing = usePlanningLanding();
  const reason = planningLandingReason(run, landing);
  return (
    <Panel
      panelTitle="LANDING"
      inactive={reason}
      sections={
        <Section key="landing" fill>
          {landing && <Landing landing={landing} />}
        </Section>
      }
    />
  );
}
