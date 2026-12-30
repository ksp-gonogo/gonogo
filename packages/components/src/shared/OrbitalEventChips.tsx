import {
  useOrbitSolve,
  useOrbitSolveReading,
  useTelemetry,
} from "@ksp-gonogo/core";
import { isLocked, unlessLocked } from "@ksp-gonogo/sitrep-sdk";
import {
  Badge,
  Cluster,
  Countdown,
  LockMark,
  Tooltip,
} from "@ksp-gonogo/ui-kit";
import { memo, type ReactNode } from "react";
import { apsidesHavePlaces } from "./apsidesHavePlaces";
import { countdownOf } from "./countdownOf";
import { encounterKindOf } from "./encounterKind";
import { useBodyName } from "./useBodyName";
import { useEncounterIn } from "./useEncounterIn";
import { useTrajectoryKind } from "./useTrajectoryKind";

/**
 * SOI encounter or escape, the next apsis, and a landed or suborbital chip
 * when the craft is not in orbit; nothing when none has data. The encounter comes from
 * the game's patched-conic solver, the apsis is solved from the elements, so an
 * encounter chip can stand alone. A periapsis below the surface is never
 * offered as the next apsis.
 */
export const OrbitalEventChips = memo(function OrbitalEventChips() {
  // Every chip is a claim about what happens next, so all withhold unless the orbit is current.
  const reading = useTelemetry("vessel.orbit");
  const orbit = reading.state === "observed" ? reading.value : undefined;
  const solve = useOrbitSolve();
  const solveReading = useOrbitSolveReading();
  const lockedEncounter = isLocked(orbit?.encounter) ? orbit.encounter : null;
  const encounter = unlessLocked(orbit?.encounter ?? null);

  const encounterKind = encounterKindOf(encounter);
  const encBody = useBodyName(encounter?.bodyIndex);
  const encIn = useEncounterIn();
  const hasEncounter =
    encounterKind !== null &&
    typeof encBody === "string" &&
    encBody.length > 0 &&
    encIn.value?.greaterThan(0) === true;

  const kind = useTrajectoryKind();
  const apsisType =
    orbit === undefined || !apsidesHavePlaces(orbit.ecc)
      ? null
      : (solve?.nextApsisType ?? null);
  // The model's countdown is offered only while it counts to the same apsis.
  const timeToApsis =
    orbit === undefined
      ? undefined
      : countdownOf(solveReading, (s) =>
          s.nextApsisType === apsisType ? s.timeToNextApsis : null,
        );
  /* Past the transition the solve keeps the old patch's orbit on screen, but
     its apsis belongs to the body the craft has left. */
  const leftPatch =
    encounterKind !== null &&
    encIn.value !== undefined &&
    encIn.value !== null &&
    !encIn.value.greaterThan(0);
  const atRest = kind === "landed" || kind === "splashed";
  const hasApsis =
    !leftPatch &&
    !atRest &&
    (apsisType === 1 || (apsisType === -1 && kind !== "suborbital")) &&
    timeToApsis?.value?.isFinite() === true &&
    !timeToApsis.value.lessThan(0);
  const offOrbit = atRest || kind === "suborbital";

  if (!hasEncounter && !hasApsis && !offOrbit && lockedEncounter === null) {
    return null;
  }

  return (
    <Cluster justify="start" wrap>
      {offOrbit && (
        <Chip
          variant="neutral"
          tip={
            atRest
              ? "On the surface: the orbital elements describe a path through the body"
              : "Periapsis is below the surface: the craft will not complete an orbit"
          }
        >
          <ChipLabel>{kind.toUpperCase()}</ChipLabel>
        </Chip>
      )}
      {lockedEncounter !== null && (
        <Chip variant="neutral" tip="Sphere of influence encounter">
          <ChipLabel>ENC</ChipLabel>
          <ChipValue>
            <LockMark lock={lockedEncounter} />
          </ChipValue>
        </Chip>
      )}
      {hasEncounter && (
        <Chip
          variant={encounterKind === "escape" ? "warn" : "go"}
          tip={
            encounterKind === "escape"
              ? "Sphere of influence escape"
              : "Sphere of influence encounter"
          }
        >
          {/* The body named is the one entered, so an escape says where it leads. */}
          <ChipLabel>
            {encounterKind === "escape" ? "ESCAPE TO" : "ENC"}
          </ChipLabel>
          <ChipValue>
            {encBody as string} · <Countdown value={encIn} />
          </ChipValue>
        </Chip>
      )}
      {hasApsis && (
        <Chip
          variant="neutral"
          tip={apsisType === -1 ? "Next periapsis" : "Next apoapsis"}
        >
          <ChipLabel>NEXT</ChipLabel>
          <ChipValue>
            {apsisType === -1 ? "Pe" : "Ap"} · <Countdown value={timeToApsis} />
          </ChipValue>
        </Chip>
      )}
    </Cluster>
  );
});

type ChipVariant = "go" | "warn" | "neutral";

/** A compact badge: label + value on one centred line, in the tone of its variant. */
function Chip({
  variant,
  tip,
  children,
}: {
  variant: ChipVariant;
  /** What the abbreviated label stands for. */
  tip: string;
  children: ReactNode;
}) {
  return (
    <Tooltip text={tip} focusable>
      <Badge size="sm" tone={variant}>
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "var(--gap-related)",
            lineHeight: "var(--line-height-flush)",
          }}
        >
          {children}
        </span>
      </Badge>
    </Tooltip>
  );
}

function ChipLabel({ children }: { children: ReactNode }) {
  return (
    <span
      style={{
        fontSize: "9px",
        fontWeight: "var(--font-weight-bold)",
        letterSpacing: "calc(0.12em * var(--tracking-scale))",
        flexShrink: 0,
      }}
    >
      {children}
    </span>
  );
}

function ChipValue({ children }: { children: ReactNode }) {
  return (
    <span style={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
      {children}
    </span>
  );
}
