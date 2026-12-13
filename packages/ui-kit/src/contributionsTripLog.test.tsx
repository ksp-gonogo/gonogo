import { PerfBudget } from "@ksp-gonogo/sitrep-sdk";
import {
  clearContributions,
  registerContribution,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render } from "@ksp-gonogo/sitrep-sdk/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContributionsProvider } from "./contributionsRuntime";
import {
  createDomainAvailabilityStore,
  DomainAvailabilityContext,
} from "./domainAvailability";

declare module "@ksp-gonogo/sitrep-sdk" {
  interface ContributionRegistry {
    "trip-probe.rows": { entry: { label: string; steady: string } };
  }
}

const SLOT = "trip-probe.rows";
const ownBudget = () => PerfBudget.getAll().find((b) => b.name.includes(SLOT));

beforeEach(() => {
  clearContributions();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a slot that moves more than its budget", () => {
  it("logs which row and field moved, and from which mount", () => {
    const said: unknown[][] = [];
    vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      said.push(args);
    });
    let n = 0;
    registerContribution({
      id: "trip-probe-counter",
      contributes: SLOT,
      compute: () => [{ label: String(n++), steady: "same" }],
    });
    // Its Domain coming and going is what re-runs the slot here.
    registerContribution({
      id: "trip-probe-trigger",
      contributes: SLOT,
      requires: "demomod",
      compute: () => null,
    });
    const store = createDomainAvailabilityStore();
    render(
      <DomainAvailabilityContext.Provider value={store}>
        <ContributionsProvider slots={[SLOT]} />
      </DomainAvailabilityContext.Provider>,
    );

    for (let i = 0; i < 40; i++) {
      act(() => store.setAvailable("demomod", i % 2 === 0));
    }

    const logged = said.filter(([message]) =>
      String(message).includes(`"${SLOT}" moves`),
    );
    expect(logged).toHaveLength(1);
    const { moves } = logged[0][1] as { moves: Record<string, number> };
    const fields = Object.keys(moves).join("\n");
    expect(fields).toMatch(/mount \d+: trip-probe-counter row 0 label/);
    expect(fields).not.toContain("steady");
    ownBudget()?.reset();
  });
});
