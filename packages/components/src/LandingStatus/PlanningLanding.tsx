import {
  AERO_WORDS,
  type PlanningLanding,
  type PlanningRun,
  shareOfRuns,
  usePlanningLanding,
  usePlanningRun,
} from "@ksp-gonogo/core";
import { value } from "@ksp-gonogo/sitrep-sdk";
import {
  DataLine,
  DataLineGroup,
  NullValue,
  Panel,
  ScrollArea,
  Section,
  Unit,
} from "@ksp-gonogo/ui-kit";

/**
 * Why the body has no landing to show, in the words the panel gives its empty
 * body. A prediction still on its way to its first result gives none: its
 * readouts stand empty in their places meanwhile.
 */
export function planningLandingReason(
  run: PlanningRun,
  landing: PlanningLanding | undefined,
): string | undefined {
  if (run.status === "unsupported" && AERO_WORDS[run.why])
    return AERO_WORDS[run.why];
  if (run.status === "running" && !landing) return undefined;
  if (run.status !== "ready" || !landing) return "No simulated run";
  if (landing.resting === "pad") return "On the pad: no flight planned";
  if (landing.resting === "ground") return "Landed: no flight ahead";
  if (landing.touchdown) return undefined;
  return landing.cut
    ? "Run cut at the time limit before landing"
    : "No predicted run lands";
}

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

/** The readouts a landing with no parachutes fills, each standing empty, so the panel keeps its shape until the first landing is back. */
function Awaited() {
  return (
    <DataLineGroup>
      {AWAITED.map((label) => (
        <DataLine key={label} label={label} aligned>
          <NullValue />
        </DataLine>
      ))}
    </DataLineGroup>
  );
}

const AWAITED = [
  "Latitude",
  "Longitude",
  "Time",
  "Speed",
  "Runs landing",
  "Time spread",
  "Speed spread",
] as const;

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
          {touchdown.limit !== undefined && (
            <DataLine label="Craft limit" aligned>
              <Unit value={value("m/s", touchdown.limit)} decimals={1} />
            </DataLine>
          )}
        </>
      )}
      <DataLine label="Runs landing" aligned>
        {shareOfRuns(landing.landed, landing.of)}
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
          <DataLine label="Semi-deployed" aligned>
            {chutes.semiDeployed ? at(chutes.semiDeployed) : "None"}
          </DataLine>
          <DataLine label="Deployed" aligned>
            {chutes.deployed ? at(chutes.deployed) : "None"}
          </DataLine>
        </>
      )}
    </DataLineGroup>
  );
}

/**
 * Landing Status in Planning mode: where, when and how fast the predicted
 * flight comes down, the spread across its runs and when its parachutes open. Terrain, the touchdown view, the burn and the link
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
          {landing ? (
            <ScrollArea>
              <Readouts landing={landing} />
            </ScrollArea>
          ) : run.status === "running" ? (
            <ScrollArea>
              <Awaited />
            </ScrollArea>
          ) : null}
        </Section>
      }
    />
  );
}
