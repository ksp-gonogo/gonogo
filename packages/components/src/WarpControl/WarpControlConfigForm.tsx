import type { ConfigComponentProps } from "@ksp-gonogo/core";
import { useTelemetry } from "@ksp-gonogo/core";
import { currentMode, value } from "@ksp-gonogo/sitrep-sdk";
import {
  ConfigForm,
  Field,
  FieldHint,
  Switch,
  Unit,
  useModalSaveBar,
} from "@ksp-gonogo/ui-kit";
import { useMemo, useState } from "react";
import { useDelayFromHere } from "../shared/useDelayFromHere";
import { ALARM_REQUIRED_ABOVE_SECONDS, type WarpControlConfig } from "./config";

export function WarpControlConfigForm({
  config,
  onSave,
}: Readonly<ConfigComponentProps<WarpControlConfig>>) {
  const delayReading = useTelemetry("comms.delay");
  const delayFromHere = useDelayFromHere();
  /*
   * The setting governs warping under a delay, so the row is left out while
   * the craft's delay is a second or less, the delay switched off included.
   * The saved value is kept. Any other state keeps the row: an unreported
   * delay is not a delay of zero, and neither is a craft with no path.
   */
  const quiet =
    delayFromHere === undefined
      ? delayReading.state === "observed" &&
        currentMode({
          oneWaySeconds: delayReading.value.oneWaySeconds ?? null,
        }) === "live"
      : currentMode({ oneWaySeconds: value("s", delayFromHere) }) === "live";
  const [requireAlarm, setRequireAlarm] = useState(
    config?.requireAlarmUnderDelay !== false,
  );
  const candidate = useMemo<WarpControlConfig>(
    () => ({ requireAlarmUnderDelay: requireAlarm }),
    [requireAlarm],
  );
  useModalSaveBar({
    onSave: () => onSave(candidate),
    value: candidate,
    saved: config ?? {},
  });
  if (quiet) return <ConfigForm />;
  return (
    <ConfigForm>
      <Field>
        <Switch
          checked={requireAlarm}
          onChange={setRequireAlarm}
          label="Require an alarm to warp under delay"
        />
        <FieldHint>
          Above <Unit value={value("s", ALARM_REQUIRED_ABOVE_SECONDS)} /> to
          command
        </FieldHint>
      </Field>
    </ConfigForm>
  );
}
