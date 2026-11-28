import { usePlanningTargetNames } from "@ksp-gonogo/core";
import type { ComboboxOption } from "@ksp-gonogo/ui-kit";
import { useMemo } from "react";

/** The bodies and the craft the tracking station knows, as the names a "Pick target" step can be given. */
export function useTargetChoices(): ComboboxOption[] {
  const { bodies, craft } = usePlanningTargetNames();
  return useMemo(() => targetChoices(bodies, craft), [bodies, craft]);
}

/** The bodies the tracking station knows, by name, as a step that names a body offers them. */
export function useBodyNames(): readonly string[] {
  return usePlanningTargetNames().bodies;
}

/** Every named body, then every named craft, each name once. */
export function targetChoices(
  bodies: readonly string[],
  craft: readonly string[],
): ComboboxOption[] {
  const seen = new Set<string>();
  const take = (name: string, group: string) => {
    if (!name || seen.has(name)) return [];
    seen.add(name);
    return [{ key: name, group }];
  };
  return [
    ...bodies.flatMap((b) => take(b, "Bodies")),
    ...craft.flatMap((c) => take(c, "Craft")),
  ];
}
