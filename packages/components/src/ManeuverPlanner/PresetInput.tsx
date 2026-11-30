import { type Value, value } from "@ksp-gonogo/sitrep-sdk";
import {
  Grid,
  NULL_DISPLAY,
  type ReckoningMarking,
  Select,
  Stack,
  Text,
  ToggleButton,
  Unit,
  UnitInput,
} from "@ksp-gonogo/ui-kit";
import { mergeMarkings } from "../shared/mergeMarkings";
import { PresetPicker } from "./PresetPicker";
import { computeRelInc } from "./planning";
import { PRESETS, type PresetId } from "./presets";
import type { PlannerInputsApi } from "./usePlannerInputs";

interface PresetInputProps {
  api: PlannerInputsApi;
  /** Presets left out of the picker. */
  without?: readonly PresetId[];
  /** Live values for the target-matching presets' description rows, passed in so this stays presentational. */
  telemetry: {
    currentUT: Value<"ut"> | undefined;
    inclination: number | undefined;
    lan: number | undefined;
    targetName: string | undefined;
    targetInclinationLive: number | undefined;
    targetLanLive: number | undefined;
    targetPeA: number | undefined;
    /** The current orbit's mark, which the craft's own inclination and LAN carry. */
    orbitMarking: ReckoningMarking | null;
    /** The target's mark, which every figure read off its orbit carries. */
    targetMarking: ReckoningMarking | null;
    /** Names of the bodies a transfer can be planned to from the craft's current body. */
    transferTargets: readonly string[];
    /** Set while the craft is inbound on a hyperbolic orbit, where a capture replaces the preset picker. */
    capture: { periapsisKm: number | undefined } | null;
  };
}

export function PresetInput({ api, telemetry, without }: PresetInputProps) {
  const { inputs, setPreset } = api;
  const selectedPreset = PRESETS.find((p) => p.id === inputs.preset);
  if (telemetry.capture) {
    return (
      <>
        <Text weight="semibold">Capture at Periapsis</Text>
        <PresetCustomInputs api={api} telemetry={telemetry} />
      </>
    );
  }
  return (
    <>
      <PresetPicker
        value={inputs.preset}
        onChange={setPreset}
        without={without}
      />
      {selectedPreset?.description && (
        <div style={PRESET_DESC_STYLE}>{selectedPreset.description}</div>
      )}
      <PresetCustomInputs api={api} telemetry={telemetry} />
      <PresetTargetDescription api={api} telemetry={telemetry} />
    </>
  );
}

function PresetCustomInputs({ api, telemetry }: PresetInputProps) {
  const {
    inputs,
    setPrograde,
    setNormal,
    setRadial,
    setTargetInclination,
    setTargetAltitudeKm,
    setCaptureAltitudeKm,
    setCaptureCircularise,
    setTransferBody,
    setStandoffMeters,
  } = api;
  const { capture } = telemetry;
  const selectedPreset = PRESETS.find((p) => p.id === inputs.preset);
  if (!capture && !selectedPreset?.needsCustomInput) return null;
  if (inputs.preset === "match-inclination") {
    return (
      <Stack style={CUSTOM_INPUTS_STYLE}>
        <UnitInput
          label="Target inc"
          unit="°"
          value={value("°", inputs.targetInclination)}
          onChange={(next) => setTargetInclination(next.magnitude)}
        />
      </Stack>
    );
  }
  // One altitude field for all three: a capture's orbit altitude, a transfer's periapsis altitude and a Hohmann target altitude are the same planner input.
  if (
    capture ||
    inputs.preset === "hohmann-to-altitude" ||
    inputs.preset === "transfer-to-body"
  ) {
    const transfer = !capture && inputs.preset === "transfer-to-body";
    const altitudeKm = capture
      ? (inputs.captureAltitudeKm ?? capture.periapsisKm)
      : inputs.targetAltitudeKm;
    const setAltitudeKm = capture ? setCaptureAltitudeKm : setTargetAltitudeKm;
    let label = "Target alt";
    if (capture) label = "Orbit alt";
    if (transfer) label = "Periapsis";
    return (
      <Stack style={CUSTOM_INPUTS_STYLE}>
        {transfer && (
          <Select
            aria-label="Transfer body"
            value={inputs.transferBody}
            onChange={(e) => setTransferBody(e.target.value)}
          >
            <option value="">Pick a body</option>
            {telemetry.transferTargets.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </Select>
        )}
        {altitudeKm !== undefined && (
          <UnitInput
            label={label}
            unit="km"
            value={value("km", altitudeKm)}
            onChange={(next) => setAltitudeKm(next.magnitude)}
          />
        )}
        {capture && (
          <ToggleButton
            size="md"
            pressed={inputs.captureCircularise}
            type="button"
            onClick={() => setCaptureCircularise(!inputs.captureCircularise)}
          >
            Circularise
          </ToggleButton>
        )}
      </Stack>
    );
  }
  if (inputs.preset === "hohmann-rendezvous-target") {
    return (
      <Stack style={CUSTOM_INPUTS_STYLE}>
        <UnitInput
          label="Standoff"
          unit="m"
          value={value("m", inputs.standoffMeters)}
          onChange={(next) => setStandoffMeters(next.magnitude)}
        />
      </Stack>
    );
  }
  return (
    <Stack style={CUSTOM_INPUTS_STYLE}>
      {inputs.preset === "custom-ut" && (
        <UtModeInputs api={api} currentUT={telemetry.currentUT} />
      )}
      <Grid minColWidth="6rem" fit gap="related">
        <UnitInput
          label="Prograde"
          unit="m/s"
          value={value("m/s", inputs.prograde)}
          onChange={(next) => setPrograde(next.magnitude)}
        />
        <UnitInput
          label="Normal"
          unit="m/s"
          value={value("m/s", inputs.normal)}
          onChange={(next) => setNormal(next.magnitude)}
        />
        <UnitInput
          label="Radial"
          unit="m/s"
          value={value("m/s", inputs.radial)}
          onChange={(next) => setRadial(next.magnitude)}
        />
      </Grid>
    </Stack>
  );
}

interface UtModeInputsProps {
  api: PlannerInputsApi;
  currentUT: Value<"ut"> | undefined;
}

function UtModeInputs({ api, currentUT }: UtModeInputsProps) {
  const { inputs, setUtMode, setBurnAtUT, setBurnInSeconds } = api;
  // The form holds the instant as plain seconds, so it can be frozen into a trigger and sent to another screen.
  const enterBurnAt = (instant: Value<"ut">) => setBurnAtUT(instant.magnitude);
  return (
    <>
      <div style={UT_MODE_ROW_STYLE}>
        <ToggleButton
          size="md"
          pressed={inputs.utMode === "relative"}
          type="button"
          onClick={() => setUtMode("relative")}
        >
          burn in
        </ToggleButton>
        <ToggleButton
          size="md"
          pressed={inputs.utMode === "absolute"}
          type="button"
          onClick={() => {
            // Seed the absolute field with "now + 60s" the first time the user flips modes, so they don't see a 0.
            if (inputs.burnAtUT === 0 && currentUT !== undefined) {
              enterBurnAt(currentUT.plus(value("s", 60)));
            }
            setUtMode("absolute");
          }}
        >
          at UT
        </ToggleButton>
      </div>
      {inputs.utMode === "relative" ? (
        <UnitInput
          label="Burn in"
          unit="s"
          rungs={["d", "h", "min", "s"]}
          value={value("s", inputs.burnInSeconds)}
          onChange={(next) => setBurnInSeconds(next.magnitude)}
        />
      ) : (
        <UnitInput
          label="At UT"
          unit="ut"
          value={value("ut", inputs.burnAtUT)}
          onChange={enterBurnAt}
        />
      )}
    </>
  );
}

/** The target's inclination, or the null token while the target's orbit has not arrived. */
function TargetInclination({
  inclination,
  marked,
}: {
  inclination: number | undefined;
  marked: ReckoningMarking | null;
}) {
  if (inclination === undefined) return <>{NULL_DISPLAY}</>;
  return <Unit value={value("°", inclination)} marked={marked} decimals={1} />;
}

function PresetTargetDescription({ api, telemetry }: PresetInputProps) {
  const { inputs } = api;
  const {
    inclination,
    lan,
    targetName,
    targetInclinationLive,
    targetLanLive,
    targetPeA,
    orbitMarking,
    targetMarking,
  } = telemetry;
  if (inputs.preset === "match-target-inclination") {
    return (
      <div style={PRESET_DESC_STYLE}>
        {targetName ? (
          <>
            Target: {targetName} (
            <TargetInclination
              inclination={targetInclinationLive}
              marked={targetMarking}
            />
            )
          </>
        ) : (
          "No target selected in-game."
        )}
      </div>
    );
  }
  if (inputs.preset === "match-target-plane") {
    return (
      <div style={PRESET_DESC_STYLE}>
        {targetName && targetLanLive !== undefined ? (
          <>
            Target: {targetName}, i=
            <TargetInclination
              inclination={targetInclinationLive}
              marked={targetMarking}
            />{" "}
            Ω=
            <Unit
              value={value("°", targetLanLive)}
              marked={targetMarking}
              decimals={1}
            />
          </>
        ) : (
          "No target selected in-game (or target LAN unavailable)."
        )}
      </div>
    );
  }
  if (inputs.preset === "hohmann-rendezvous-target") {
    if (!targetName) {
      return <div style={PRESET_DESC_STYLE}>No target selected in-game.</div>;
    }
    const planeMismatch = computeRelInc(
      inclination,
      lan,
      targetInclinationLive,
      targetLanLive,
    );
    return (
      <div style={PRESET_DESC_STYLE}>
        Target: {targetName}, PeA{" "}
        {targetPeA === undefined ? (
          NULL_DISPLAY
        ) : (
          <Unit
            value={value("m", targetPeA)}
            marked={targetMarking}
            decimals={1}
          />
        )}
        , i=
        <TargetInclination
          inclination={targetInclinationLive}
          marked={targetMarking}
        />
        , Δplane=
        {planeMismatch === null ? (
          NULL_DISPLAY
        ) : (
          <Unit
            value={value("°", planeMismatch)}
            marked={mergeMarkings(orbitMarking, targetMarking)}
            decimals={1}
          />
        )}
        {planeMismatch !== null && planeMismatch > 0.5
          ? " (plane match prepended)"
          : ""}
      </div>
    );
  }
  return null;
}

const PRESET_DESC_STYLE = {
  fontSize: "var(--font-size-compact)",
  color: "var(--color-text-dim)",
  paddingTop: "var(--gap-caption)",
} as const;

/** The gap is named, not sized, so the surrounding surface can retune it. */
const CUSTOM_INPUTS_STYLE = {
  gap: "var(--gap-related)",
  paddingTop: "var(--gap-planner-section)",
} as const;

const UT_MODE_ROW_STYLE = {
  display: "flex",
  gap: "var(--gap-related)",
} as const;
