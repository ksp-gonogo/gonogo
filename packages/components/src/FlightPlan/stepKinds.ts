import type { PlanStepKind } from "@ksp-gonogo/sitrep-sdk";
import {
  getContributionsForSlot,
  onContributionsChange,
} from "@ksp-gonogo/sitrep-sdk/spine";
import {
  type DomainAvailabilityStore,
  useDomainAvailabilityStore,
} from "@ksp-gonogo/ui-kit";
import { useCallback, useSyncExternalStore } from "react";

const SLOT = "flight-plan.steps";

/** The step kinds one contribution gave, with the Domain it needs, if any. */
interface Given {
  requires?: string;
  kinds: readonly PlanStepKind[];
}

let given: readonly Given[] | undefined;
let shown: { key: string; kinds: readonly PlanStepKind[] } | undefined;
onContributionsChange(() => {
  given = undefined;
  shown = undefined;
});

/*
 * A step kind does not change with the flight, so its contribution names no
 * Topics and is computed here once per registration rather than per frame.
 */
function readGiven(): readonly Given[] {
  if (given) return given;
  given = getContributionsForSlot(SLOT).map((c) => ({
    requires: c.requires,
    kinds: (c.compute({}) ?? []).filter(isStepKind),
  }));
  return given;
}

/** Core's kinds first and then each group, in the order contributed. */
function ordered(all: readonly PlanStepKind[]): readonly PlanStepKind[] {
  return [...all.filter((k) => !k.group), ...all.filter((k) => k.group)];
}

/*
 * The kinds offered in Add step: those of a contribution that declares
 * `requires` only while its Domain is present, the rule every other slot
 * follows, so a client whose mod is not running adds none. With no host store
 * a gated contribution is left out, as elsewhere.
 */
function offered(
  store: DomainAvailabilityStore | null,
): readonly PlanStepKind[] {
  const all = readGiven();
  const key = all
    .map((g) => (!g.requires || store?.isAvailable(g.requires) ? "1" : "0"))
    .join("");
  if (shown && shown.key === key) return shown.kinds;
  shown = {
    key,
    kinds: ordered(all.flatMap((g, i) => (key[i] === "1" ? g.kinds : []))),
  };
  return shown.kinds;
}

/* The registry erases each slot's entry type, so an entry is checked for the fields every kind carries. */
function isStepKind(
  entry: Record<string, unknown>,
): entry is Record<string, unknown> & PlanStepKind {
  return (
    typeof entry.id === "string" &&
    typeof entry.name === "string" &&
    typeof entry.inputs === "object" &&
    entry.inputs !== null
  );
}

/**
 * The step kind with this id, or `undefined`, whether or not its Domain is
 * present: a saved plan can name a kind whose mod is not running, and naming a
 * kind is not offering it.
 */
export function stepKind(id: string): PlanStepKind | undefined {
  return readGiven()
    .flatMap((g) => g.kinds)
    .find((k) => k.id === id);
}

/** The step kinds offered in Add step: core's first and then each group in the order contributed, those of a contribution that needs a Domain only while it is present. */
export function useStepKinds(): readonly PlanStepKind[] {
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
    () => offered(store),
    () => offered(store),
  );
}
