import type { ConfigComponentProps } from "@ksp-gonogo/core";
import {
  getAllBodies,
  getAugmentSettings,
  getCoverageSourceSettings,
} from "@ksp-gonogo/core";
import {
  ConfigForm,
  Field,
  FieldHint,
  FieldLabel,
  FieldRow,
  Input,
  Select,
  Switch,
  useModalSaveBar,
} from "@ksp-gonogo/ui";
import type { NamespacedAugmentSettings } from "@ksp-gonogo/ui-kit";
import { AugmentSettingsPanel } from "@ksp-gonogo/ui-kit";
import { useCallback, useMemo, useState } from "react";
import type { GroundTrackConfig } from "./types";

export function GroundTrackConfigComponent({
  config,
  onSave,
}: Readonly<ConfigComponentProps<GroundTrackConfig>>) {
  const [trajectoryLength, setTrajectoryLength] = useState(
    String(config?.trajectoryLength ?? 2000),
  );
  const [showPrediction, setShowPrediction] = useState(
    config?.showPrediction ?? true,
  );
  const [bodyOverride, setBodyOverride] = useState(config?.bodyOverride ?? "");
  const [augmentValues, setAugmentValues] = useState<
    Record<string, Record<string, unknown>>
  >(() => config?.augmentSettings ?? {});

  const handleAugmentChange = useCallback(
    (namespace: string, key: string, value: unknown) => {
      setAugmentValues((prev) => ({
        ...prev,
        [namespace]: { ...prev[namespace], [key]: value },
      }));
    },
    [],
  );

  // Every augment's own settings for GroundTrack's slots, merged into one panel: the read-back half of `registerAugment({ settings: [...] })`.
  const augmentSettingsBlocks = useMemo<NamespacedAugmentSettings[]>(
    () => [
      ...getAugmentSettings("ground-track.overlay"),
      ...getAugmentSettings("ground-track.predicted"),
      ...getAugmentSettings("ground-track.legend"),
      ...getAugmentSettings("ground-track.sections"),
      ...getAugmentSettings("ground-track.base"),
      ...getCoverageSourceSettings(),
    ],
    [],
  );

  // Stock bodies for the picker, sorted by name.
  const bodies = useMemo(
    () => [...getAllBodies()].sort((a, b) => a.name.localeCompare(b.name)),
    [],
  );

  const candidate = useMemo<GroundTrackConfig>(
    () => ({
      trajectoryLength: Math.max(
        1,
        Number.parseInt(trajectoryLength, 10) || 2000,
      ),
      showPrediction,
      bodyOverride: bodyOverride || undefined,
      augmentSettings:
        Object.keys(augmentValues).length > 0 ? augmentValues : undefined,
    }),
    [trajectoryLength, showPrediction, bodyOverride, augmentValues],
  );

  useModalSaveBar({
    onSave: () => onSave(candidate),
    value: candidate,
    saved: config ?? {},
  });

  return (
    <ConfigForm>
      <Field>
        <FieldLabel htmlFor="map-traj">Trajectory history (points)</FieldLabel>
        <Input
          id="map-traj"
          type="number"
          min={1}
          max={10000}
          value={trajectoryLength}
          onChange={(e) => setTrajectoryLength(e.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="map-body-override">Body</FieldLabel>
        <Select
          id="map-body-override"
          value={bodyOverride}
          onChange={(e) => setBodyOverride(e.target.value)}
        >
          <option value="">Follow vessel</option>
          {bodies.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </Select>
        <FieldHint>
          Pin the map to a specific body to inspect it while the vessel is
          elsewhere. Default follows the active vessel.
        </FieldHint>
      </Field>
      <Field>
        <FieldLabel>Overlays</FieldLabel>
        <FieldRow>
          <Switch
            checked={showPrediction}
            onChange={setShowPrediction}
            label="Trajectory prediction"
          />
        </FieldRow>
      </Field>
      {augmentSettingsBlocks.length > 0 && (
        <Field>
          <FieldLabel>Augment settings</FieldLabel>
          <AugmentSettingsPanel
            settings={augmentSettingsBlocks}
            values={augmentValues}
            onChange={handleAugmentChange}
          />
        </Field>
      )}
    </ConfigForm>
  );
}
