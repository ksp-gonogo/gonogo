import type { AeroModel } from "../providers";
import { stockAero } from "./stock";

/**
 * The one aero model that flies a craft the game flies with `aerodynamics`:
 * stock for `"stock"`, the chosen model when its id matches, and nothing for
 * any other id, because no model may stand in for the air of another.
 */
export function resolveAero(
  aerodynamics: string,
  chosen?: AeroModel,
): AeroModel | undefined {
  if (aerodynamics === "stock") return stockAero;
  return chosen?.id === aerodynamics ? chosen : undefined;
}

/** The parachutes a model opens, by the id of the part that carries each. */
export function chutesOf(
  aero: AeroModel,
  data: unknown,
): ReadonlyMap<string, { minPressure: number; deployAltitude: number }> {
  return new Map(
    (aero.parachutes?.(data) ?? []).map((c) => [
      c.partId,
      { minPressure: c.minPressure, deployAltitude: c.deployAltitude },
    ]),
  );
}
