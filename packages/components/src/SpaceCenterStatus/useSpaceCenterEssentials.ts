import { useTelemetry } from "@ksp-gonogo/core";
import { readingOf, type TinyEssential } from "@ksp-gonogo/sitrep-sdk";
import { usePad } from "./usePad";

/** The balance, and whether a vehicle is on the pad. */
export function useSpaceCenterEssentials(): readonly TinyEssential[] {
  const career = useTelemetry("career.status");
  const { taken } = usePad();
  return [
    {
      label: "Funds",
      value: readingOf(career, (c) => c.balances?.funds ?? undefined),
    },
    padEssential(taken),
  ];
}

function padEssential(taken: boolean | null | undefined): TinyEssential {
  if (taken === true) return { label: "Pad", word: "ACTIVE", tone: "go" };
  if (taken === false) return { label: "Pad", word: "CLEAR" };
  return { label: "Pad", value: null };
}
