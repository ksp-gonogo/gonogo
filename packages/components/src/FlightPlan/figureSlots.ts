import type {
  PlanFigureEntry,
  StepFigureEntry,
  StepMeterEntry,
} from "@ksp-gonogo/sitrep-sdk";
import {
  getContributionsForSlot,
  onContributionsChange,
} from "@ksp-gonogo/sitrep-sdk/spine";
import {
  type DomainAvailabilityStore,
  useDomainAvailabilityStore,
} from "@ksp-gonogo/ui-kit";
import { useCallback, useSyncExternalStore } from "react";

interface Slots {
  "flight-plan.step-figures": StepFigureEntry;
  "flight-plan.step-meters": StepMeterEntry;
  "flight-plan.plan-figures": PlanFigureEntry;
}

/** What one contribution gave a slot, with the Domain it needs, if any. */
interface Given {
  requires?: string;
  entries: readonly unknown[];
}

const given = new Map<string, readonly Given[]>();
const shown = new Map<string, { key: string; entries: readonly unknown[] }>();
onContributionsChange(() => {
  given.clear();
  shown.clear();
});

/*
 * An entry names its Topics itself and core reads them, so a contribution to
 * these slots names no `deps` and is computed once per registration rather
 * than per frame, as step kinds are.
 */
function readGiven(slot: keyof Slots): readonly Given[] {
  const held = given.get(slot);
  if (held) return held;
  const read = getContributionsForSlot(slot).map((c) => ({
    requires: c.requires,
    entries: c.compute({}) ?? [],
  }));
  given.set(slot, read);
  return read;
}

/*
 * A contribution that declares `requires` is read only while its Domain is
 * present, the rule every other slot follows, so a client whose mod is not
 * running adds nothing. With no host store a gated contribution is left out,
 * as elsewhere.
 */
function visible(
  slot: keyof Slots,
  store: DomainAvailabilityStore | null,
): readonly unknown[] {
  const all = readGiven(slot);
  const key = all
    .map((g) => (!g.requires || store?.isAvailable(g.requires) ? "1" : "0"))
    .join("");
  const held = shown.get(slot);
  if (held && held.key === key) return held.entries;
  const entries = all.flatMap((g, i) => (key[i] === "1" ? g.entries : []));
  shown.set(slot, { key, entries });
  return entries;
}

/** The entries every contribution to a Flight Plan figure slot gives while its Domain is present, in the order they registered. */
export function useFigureSlot<S extends keyof Slots>(
  slot: S,
): readonly Slots[S][] {
  const store = useDomainAvailabilityStore();
  const subscribe = useCallback(
    (onChange: () => void) => {
      const offContributions = onContributionsChange(onChange);
      const offStore = store?.subscribe(onChange);
      return () => {
        offContributions();
        offStore?.();
      };
    },
    [store],
  );
  return useSyncExternalStore(
    subscribe,
    () => visible(slot, store),
    () => visible(slot, store),
  ) as readonly Slots[S][];
}
