import {
  ManeuverFrame,
  maneuverBasisLabels,
  value,
  vectorMagnitude,
} from "@ksp-gonogo/sitrep-sdk";
import {
  ContainerBreak,
  Grid,
  NULL_DISPLAY,
  Select,
  Text,
  Unit,
  UnitInput,
} from "@ksp-gonogo/ui-kit";
import type { CSSProperties } from "react";
import { AvailableRow } from "../ManeuverPlanner/AvailableRow";
import { ManeuverDiagram } from "../ManeuverPlanner/ManeuverDiagram";
import { NotPlannableNotice } from "../ManeuverPlanner/NotPlannableNotice";
import { ProjectedRows } from "../ManeuverPlanner/ProjectedRows";
import { Label, PreviewGrid, PreviewValue } from "../ManeuverPlanner/styles";
import type { StepDv, useStepOrbitPlan } from "./stepOrbitPlan";
import { presetsOn, type StepPresetId } from "./stepPreset";

/** The preset picker of a Maneuver step, with the entry for a time a saved step already holds. */
export function StepPresetPicker({
  preset,
  timed,
  escaping,
  onChange,
}: Readonly<{
  preset: StepPresetId;
  /** Whether the step begins on an escape path, which a capture is offered on. */
  escaping: boolean;
  /** The entry for the step's saved time, offered only to a step that holds one. */
  timed: string | undefined;
  onChange: (next: StepPresetId) => void;
}>) {
  const offered = presetsOn(escaping, preset);
  const chosen = offered.find((p) => p.id === preset);
  return (
    <>
      <Select
        aria-label="Maneuver preset"
        value={preset}
        onChange={(e) => onChange(e.target.value as StepPresetId)}
      >
        {timed === undefined ? null : <option value="timed">{timed}</option>}
        {offered.map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}
          </option>
        ))}
      </Select>
      {chosen?.description ? (
        <Text size="xs" level="muted">
          {chosen.description}
        </Text>
      ) : null}
    </>
  );
}

/** The three Δv inputs of a custom burn. */
export function StepDvInputs({
  dv,
  onChange,
}: Readonly<{ dv: StepDv; onChange: (next: StepDv) => void }>) {
  const [radial, normal, prograde] = maneuverBasisLabels(
    ManeuverFrame.RadialNormalPrograde,
  );
  const fields = [
    ["prograde", prograde],
    ["normal", normal],
    ["radial", radial],
  ] as const;
  return (
    <Grid minColWidth="6rem" fit gap="related">
      {fields.map(([key, label]) => (
        <UnitInput
          key={key}
          label={label}
          unit="m/s"
          value={dv[key]}
          onChange={(next) => onChange({ ...dv, [key]: next })}
        />
      ))}
    </Grid>
  );
}

const Unknown = () => <PreviewValue>{NULL_DISPLAY}</PreviewValue>;

/**
 * The burn's figures and the orbit it leads to, as the Maneuver Planner shows
 * them. A figure the predicted orbit has not given reads as unknown, never as
 * zero, and no orbit is drawn without one.
 */
export function StepPreview({
  preset,
  worked,
  dv,
  setDv,
  solved,
}: Readonly<{
  preset: StepPresetId;
  worked: ReturnType<typeof useStepOrbitPlan>;
  dv: StepDv;
  setDv: (next: StepDv) => void;
  /** Whether the Δv is the orbit's to give rather than entered. */
  solved: boolean;
}>) {
  const { plan, current, body, solve, orbit, captureFault } = worked;
  /* A custom burn's Δv is the one entered; a worked-out burn's is only the orbit's to give. */
  const total = solved
    ? plan && value("m/s", plan.requiredDeltaV)
    : vectorMagnitude({ x: dv.prograde, y: dv.normal, z: dv.radial });
  const diagram = {
    plan: plan ?? null,
    currentOrbit: current ?? null,
    currentTrajectory: null,
    body,
    preset:
      preset === "custom-an" || preset === "custom-dn" ? "custom-ut" : preset,
    burnTrueAnomaly: worked.burnTrueAnomaly,
    diagram: {
      sma: orbit?.sma,
      ecc: orbit?.ecc,
      ApR: current?.ApR,
      PeR: solve?.periapsisRadius ?? undefined,
      trueAnomaly: solve?.trueAnomaly ?? undefined,
      argPe: worked.argPe,
    },
    prograde: dv.prograde.in("m/s").valueOf(),
    radial: dv.radial.in("m/s").valueOf(),
    setPrograde: (n: number) => setDv({ ...dv, prograde: value("m/s", n) }),
    setRadial: (n: number) => setDv({ ...dv, radial: value("m/s", n) }),
    orbitMarking: null,
  };
  /* The planner's own words for a capture the body will not allow stand where its figures would. */
  if (captureFault)
    return (
      <NotPlannableNotice
        hyperbolic
        landed={false}
        meetsSurface={false}
        captureFault={captureFault}
        currentTrajectory={null}
      />
    );
  return (
    <div style={CONTAINER_STYLE}>
      <ContainerBreak at={460} narrow={NARROW} wide={WIDE}>
        <PreviewGrid>
          <Label>ΔV</Label>
          <PreviewValue>
            {total === undefined ? (
              NULL_DISPLAY
            ) : (
              <Unit value={total} decimals={1} />
            )}
          </PreviewValue>
          <AvailableRow availableDeltaV={null} feasible={null} />
          {plan ? (
            <ProjectedRows projected={plan.projected} body={body} />
          ) : (
            <>
              <Label>New Ap</Label>
              <Unknown />
              <Label>New Pe</Label>
              <Unknown />
              <Label>New Ecc</Label>
              <Unknown />
              <Label>New T</Label>
              <Unknown />
            </>
          )}
        </PreviewGrid>
        <ManeuverDiagram {...diagram} />
      </ContainerBreak>
    </div>
  );
}

const CONTAINER_STYLE: CSSProperties = { containerType: "inline-size" };

const NARROW: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--gap-related)",
};

const WIDE: CSSProperties = {
  flexDirection: "row",
  alignItems: "flex-start",
  gap: "var(--gap-section)",
};
