import {
  applyPlan,
  type FlightPlan,
  resetPlanStoreCache,
  savePlan,
} from "@ksp-gonogo/components";
import { clearRegistry, ErrorBoundary } from "@ksp-gonogo/core";
import { act, render, StubTransport } from "@ksp-gonogo/sitrep-sdk/testing";
import { ModalProvider } from "@ksp-gonogo/ui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ANALYTICS_CONSENT_KEY } from "../analytics/AnalyticsConsentService";
import { PeerClientProvider } from "../peer/PeerClientContext";
import { MainScreen } from "../screens/MainScreen";
import { resetSitrepRuntimeForTests } from "../telemetry/sitrepRuntime";
import { asClientService, idlePeerClient } from "../test/peerFakes";

const PLAN: FlightPlan = { id: "p1", name: "Mun", reserve: 0.1, steps: [] };
const TARGET = { save: "Apollo", craft: "craft-1" };

/** A link to a host that has told the plans, with every flight plan send recorded. */
function hostLink() {
  const sends = {
    sendFlightPlanSave: vi.fn(),
    sendFlightPlanRemove: vi.fn(),
    sendFlightPlanApply: vi.fn(),
    sendFlightPlanCarry: vi.fn(),
  };
  const idle = () => () => {};
  const client = asClientService({
    ...idlePeerClient(),
    ...sends,
    onFlightPlansChange: (cb: (set: unknown) => void) => {
      cb({ plans: [], applied: {}, applies: {}, fired: {} });
      return () => {};
    },
    getHostSeat: () => "pilot",
    onAlarmSnapshot: idle,
    onAlarmFired: idle,
    sendStationInfo: () => {},
    sendPlanningInput: () => {},
    getPlanningShare: () => undefined,
    onPlanningShare: idle,
    setPlanning: () => {},
    getOtherPlanners: () => [],
    onPlannersChange: idle,
  });
  return { client, sends };
}

describe("a screen at `/` joined to a pilot that hosts", () => {
  beforeEach(() => {
    clearRegistry();
    resetSitrepRuntimeForTests();
    resetPlanStoreCache();
    localStorage.clear();
    localStorage.setItem(ANALYTICS_CONSENT_KEY, "disabled");
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("no network in test");
      }),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  async function mount(screen: "main" | "pilot") {
    const link = hostLink();
    const view = render(
      <ErrorBoundary>
        <ModalProvider>
          <PeerClientProvider client={link.client}>
            <MainScreen
              screen={screen}
              transport={new StubTransport()}
              hosting={false}
              joinedVia={link.client}
            />
          </PeerClientProvider>
        </ModalProvider>
      </ErrorBoundary>,
    );
    await act(async () => {});
    return { view, ...link };
  }

  it("at mission control, sends a plan it saves and applies to the host", async () => {
    const { view, sends } = await mount("main");
    act(() => {
      savePlan(PLAN);
      applyPlan(TARGET, PLAN.id);
    });
    expect(sends.sendFlightPlanSave).toHaveBeenCalledWith(PLAN);
    expect(sends.sendFlightPlanApply).toHaveBeenCalledWith(
      TARGET,
      PLAN.id,
      undefined,
    );
    expect(localStorage.getItem("gonogo.flightPlans")).toBeNull();
    view.unmount();
  });

  it("in the pilot's seat, only shows plans", async () => {
    const { view, sends } = await mount("pilot");
    act(() => {
      savePlan(PLAN);
      applyPlan(TARGET, PLAN.id);
    });
    expect(sends.sendFlightPlanSave).not.toHaveBeenCalled();
    expect(sends.sendFlightPlanApply).not.toHaveBeenCalled();
    /* Nothing was kept here either, so the screen is following the host's set. */
    expect(localStorage.getItem("gonogo.flightPlans")).toBeNull();
    view.unmount();
  });
});
