import {
  actionGroupsFrom,
  pickableActionGroups,
  useTelemetry,
} from "@ksp-gonogo/core";
import { stillTrue } from "@ksp-gonogo/sitrep-sdk";

/** A custom action group a step can fire: its number and the name it is listed under. */
export interface IntentGroup {
  index: number;
  name: string;
}

/**
 * The custom action groups a step can fire, in number order: the ones the
 * craft in the vehicle editor lists, else the ones the vessel in flight lists,
 * with the stock ten always present. A group above ten is there only when the
 * game's action-groups backend lists it, so a plan can fire exactly the groups
 * the craft has. Used by the step editor's action group picker.
 */
export function useIntentGroups(): IntentGroup[] {
  const editor = stillTrue(useTelemetry("editor.craft"), undefined);
  const control = useTelemetry("vessel.control");
  const live =
    control.state === "observed" || control.state === "held"
      ? control.value.actionGroups
      : undefined;
  return pickableActionGroups(actionGroupsFrom(editor?.customGroups ?? live))
    .flatMap((g) =>
      g.index === undefined ? [] : [{ index: g.index, name: g.name }],
    )
    .sort((a, b) => a.index - b.index);
}
