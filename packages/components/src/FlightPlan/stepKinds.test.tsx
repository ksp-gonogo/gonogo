import { CORE_UPLINK_CLIENT } from "@ksp-gonogo/core";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import {
  createDomainAvailabilityStore,
  DomainAvailabilityContext,
} from "@ksp-gonogo/ui-kit";
import { describe, expect, it } from "vitest";
import { stepKind, useStepKinds } from "./stepKinds";

CORE_UPLINK_CLIENT.registerContribution({
  id: "test-gated-step-kinds",
  contributes: "flight-plan.steps",
  requires: "demomod",
  compute: () => [
    { id: "demo.climb", name: "Demo climb", group: "Demo", inputs: {} },
  ],
});

CORE_UPLINK_CLIENT.registerContribution({
  id: "test-ungated-step-kinds",
  contributes: "flight-plan.steps",
  compute: () => [{ id: "core.wait", name: "Core wait", inputs: {} }],
});

function Kinds() {
  const kinds = useStepKinds();
  return (
    <output data-testid="kinds">{kinds.map((k) => k.id).join("|")}</output>
  );
}

describe("the step kinds offered in Add step that need a Domain", () => {
  it("are offered only while the Domain is present, after core's own", () => {
    const store = createDomainAvailabilityStore();
    render(
      <DomainAvailabilityContext.Provider value={store}>
        <Kinds />
      </DomainAvailabilityContext.Provider>,
    );
    expect(screen.getByTestId("kinds").textContent).toBe("core.wait");
    act(() => store.setAvailable("demomod", true));
    expect(screen.getByTestId("kinds").textContent).toBe(
      "core.wait|demo.climb",
    );
    act(() => store.setAvailable("demomod", false));
    expect(screen.getByTestId("kinds").textContent).toBe("core.wait");
  });

  it("are left out when no host store is mounted", () => {
    render(<Kinds />);
    expect(screen.getByTestId("kinds").textContent).toBe("core.wait");
  });

  it("are still named for a saved plan whose mod is not running", () => {
    expect(stepKind("demo.climb")?.name).toBe("Demo climb");
  });
});
