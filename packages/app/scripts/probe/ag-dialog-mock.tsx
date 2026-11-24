import { dynamicValue } from "@ksp-gonogo/sitrep-sdk";
import {
  Button,
  Card,
  Field,
  FieldHint,
  FieldLabel,
  Inline,
  Select,
  Slider,
  Stack,
  Text,
  TextField,
  ToggleButton,
  UnitInput,
  writeQuantity,
} from "@ksp-gonogo/ui-kit";
import { useState } from "react";

/** The dialog of the proposed Action group step, drawn from the kit's own parts with example data. */
export function ActionGroupDialogMock({
  trigger,
}: {
  trigger: "none" | "time" | "threshold";
}) {
  const [after, setAfter] = useState(dynamicValue("s", 330));
  const [limit, setLimit] = useState(dynamicValue("km", 55));
  const [sustain, setSustain] = useState(dynamicValue("s", 0));
  return (
    <div style={{ width: 460 }}>
      <Card>
        <Stack gap="related">
          <Field>
            <FieldLabel htmlFor="ag-group">Group</FieldLabel>
            <Select id="ag-group" defaultValue="2">
              {[
                "1 Stage",
                "2 Jettison fairing",
                "3 Landing legs",
                "4 Thermometer report",
                "11 Science bay",
                "12 Landing lights",
              ].map((g) => (
                <option key={g} value={g.split(" ")[0]}>
                  {g}
                </option>
              ))}
            </Select>
          </Field>
          <TextField
            label="Label"
            value="Jettison fairing"
            onChange={() => {}}
          />
          <Field>
            <FieldLabel htmlFor="ag-trigger">When</FieldLabel>
            <Select id="ag-trigger" defaultValue={trigger}>
              <option value="none">When the plan reaches it</option>
              <option value="time">At a time after lift-off</option>
              <option value="threshold">When a value crosses a limit</option>
              <option value="instant">At a time a reading gives</option>
            </Select>
          </Field>
          {trigger === "time" ? (
            <UnitInput
              label="Time after lift-off"
              unit="s"
              rungs={["h", "min", "s"]}
              value={after}
              onChange={setAfter}
            />
          ) : null}
          {trigger === "threshold" ? (
            <>
              <Field>
                <FieldLabel as="span" id="ag-vantage-label">
                  Fires on
                </FieldLabel>
                <Inline
                  gap="related-compact"
                  role="radiogroup"
                  aria-labelledby="ag-vantage-label"
                >
                  <ToggleButton size="sm" pressed={false}>
                    Received
                  </ToggleButton>
                  <ToggleButton size="sm" pressed>
                    SCET
                  </ToggleButton>
                </Inline>
                <FieldHint>
                  Received locally, or as the active vessel receives telemetry.
                </FieldHint>
              </Field>
              <Field>
                <FieldLabel htmlFor="ag-field">Reading</FieldLabel>
                <Select id="ag-field" defaultValue="alt">
                  <option value="alt">Altitude (sea level)</option>
                  <option value="apo">Apoapsis altitude</option>
                  <option value="spd">Surface speed</option>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="ag-op">Is</FieldLabel>
                <Select id="ag-op" defaultValue=">=">
                  <option value=">=">at or above</option>
                  <option value="<=">at or below</option>
                </Select>
              </Field>
              <UnitInput
                label="Limit"
                unit="km"
                value={limit}
                onChange={setLimit}
              />
              <UnitInput
                label="Held for"
                unit="s"
                value={sustain}
                onChange={setSustain}
              />
            </>
          ) : null}
          <Inline gap="related-compact">
            <Button variant="ghost">Remove step</Button>
            <Button variant="ghost">Cancel</Button>
            <Button variant="primary">Save</Button>
          </Inline>
        </Stack>
      </Card>
    </div>
  );
}

/** A part window's Thrust Limiter slider as the game's text 73.5 % sets its figure, dragged to 40, the figure written the old way or through the kit. */
export function SliderFigureMock({ how }: { how: "old" | "kit" }) {
  const text = "73.5 %";
  const figure = (v: number) => {
    const unit = text.replace(/^[-+]?[0-9.,]+\s*/, "").trim();
    const digits = /\.([0-9]+)/.exec(text)?.[1]?.length ?? 0;
    return how === "old"
      ? `${v.toFixed(digits)}${unit ? ` ${unit}` : ""}`.trim()
      : writeQuantity({ magnitude: v, unit }, { decimals: digits });
  };
  const [v, setV] = useState(40);
  return (
    <div style={{ width: 360 }}>
      <Card>
        <Stack gap="related">
          <Text size="sm">Thrust Limiter</Text>
          <Slider
            aria-label="Thrust Limiter"
            value={v}
            min={0}
            max={100}
            step={0.5}
            figure={figure}
            onChange={(e) => setV(Number(e.target.value))}
          />
        </Stack>
      </Card>
    </div>
  );
}
