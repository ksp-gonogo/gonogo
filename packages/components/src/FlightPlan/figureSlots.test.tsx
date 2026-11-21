import { CORE_UPLINK_CLIENT } from "@ksp-gonogo/core";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import {
  createDomainAvailabilityStore,
  DomainAvailabilityContext,
} from "@ksp-gonogo/ui-kit";
import { describe, expect, it } from "vitest";
import { useFigureSlot } from "./figureSlots";

CORE_UPLINK_CLIENT.registerContribution({
  id: "test-gated-figures",
  contributes: "flight-plan.plan-figures",
  requires: "demomod",
  compute: () => [
    { category: "Resources", subject: "demo supplies", series: [] },
  ],
});

CORE_UPLINK_CLIENT.registerContribution({
  id: "test-ungated-figures",
  contributes: "flight-plan.plan-figures",
  compute: () => [{ category: "Resources", subject: "core's own", series: [] }],
});

function Subjects() {
  const entries = useFigureSlot("flight-plan.plan-figures");
  return (
    <output data-testid="subjects">
      {entries.map((e) => e.subject).join("|")}
    </output>
  );
}

describe("a figure slot's contributions that need a Domain", () => {
  it("draw only while the Domain is present, and core's own always", () => {
    const store = createDomainAvailabilityStore();
    render(
      <DomainAvailabilityContext.Provider value={store}>
        <Subjects />
      </DomainAvailabilityContext.Provider>,
    );
    expect(screen.getByTestId("subjects").textContent).toBe("core's own");
    act(() => store.setAvailable("demomod", true));
    expect(screen.getByTestId("subjects").textContent).toBe(
      "demo supplies|core's own",
    );
    act(() => store.setAvailable("demomod", false));
    expect(screen.getByTestId("subjects").textContent).toBe("core's own");
  });

  it("leave a gated contribution out when no host store is mounted", () => {
    render(<Subjects />);
    expect(screen.getByTestId("subjects").textContent).toBe("core's own");
  });
});
