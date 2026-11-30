import { Select } from "@ksp-gonogo/ui-kit";
import { PRESETS, type PresetId } from "./presets";

interface PresetPickerProps {
  value: PresetId;
  onChange: (next: PresetId) => void;
  /** Presets left out of the list. */
  without?: readonly PresetId[];
}

export function PresetPicker({ value, onChange, without }: PresetPickerProps) {
  return (
    <Select
      aria-label="Maneuver preset"
      value={value}
      onChange={(e) => onChange(e.target.value as PresetId)}
    >
      {PRESETS.filter((p) => !without?.includes(p.id)).map((p) => (
        <option key={p.id} value={p.id}>
          {p.label}
        </option>
      ))}
    </Select>
  );
}
