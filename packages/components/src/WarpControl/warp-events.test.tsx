import {
  clearActionHandlers,
  DashboardItemContext,
  dispatchAction,
} from "@ksp-gonogo/core";
import { CatalogContact, TransitionType } from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import userEvent from "@testing-library/user-event";
import { type ReactNode, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AlarmsLauncherProvider,
  type PendingAlarmSummary,
} from "../shared/AlarmsLauncher";
import { isDisabled } from "../test/isDisabled";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { WarpControlComponent } from "./index";

const VIEW_UT = 5_000_000;
const VESSEL = "11111111-1111-1111-1111-111111111111";
const INSTANCE = "warp-events";

interface Scenario {
  silent?: { predictedUt: number | null };
  soi?: { transition: TransitionType; endUt: number };
  loss?: {
    ut: number | null;
    basis: string;
    lowConfidence?: boolean;
    nextAcquisitionUt?: number | null;
  };
  oneWaySeconds?: number;
  light?: {
    sunlit: boolean;
    sunriseUt: number | null;
    sunsetUt: number | null;
    basis?: string;
  };
}

async function mount(scenario: Scenario) {
  const fixture = setupStreamFixture({
    pinnedUt: VIEW_UT,
    suspendFrames: true,
  });
  const creator = vi.fn();
  let setPending: (next: readonly PendingAlarmSummary[]) => void = () => {};
  function Alarms({ children }: { children: ReactNode }) {
    const [pending, set] = useState<readonly PendingAlarmSummary[]>([]);
    setPending = set;
    return (
      <AlarmsLauncherProvider
        launcher={() => {}}
        creator={creator}
        pending={pending}
      >
        {children}
      </AlarmsLauncherProvider>
    );
  }
  const { container } = render(
    <fixture.Provider>
      <Alarms>
        <DashboardItemContext.Provider value={{ instanceId: INSTANCE }}>
          <WarpControlComponent id={INSTANCE} w={6} h={7} config={{}} />
        </DashboardItemContext.Provider>
      </Alarms>
    </fixture.Provider>,
  );
  act(() => {
    fixture.emit("time.warp", {
      warpRate: 1,
      warpRateIndex: 0,
      warpMode: 0,
      paused: false,
    });
    fixture.emit("spaceCenter.scene", { scene: "Flight" });
    fixture.emit("vessel.identity", { vesselId: VESSEL });
    fixture.emit("trackingStation.catalog", {
      entries: [
        {
          vesselId: VESSEL,
          name: "Craft",
          vesselType: 0,
          situation: 3,
          contact: scenario.silent
            ? CatalogContact.Silent
            : CatalogContact.InContact,
          expectedReturnUt: scenario.silent?.predictedUt ?? null,
          overdueAfterUt: scenario.silent?.predictedUt ?? null,
        },
      ],
    });
    if (scenario.loss) {
      fixture.emit("comms.nextLoss", {
        ut: scenario.loss.ut,
        basis: scenario.loss.basis,
        coveredToUt: VIEW_UT + 21_600,
        lowConfidence: scenario.loss.lowConfidence ?? false,
        nextAcquisitionUt: scenario.loss.nextAcquisitionUt ?? null,
      });
    }
    if (scenario.oneWaySeconds !== undefined) {
      fixture.emit("comms.delay", { oneWaySeconds: scenario.oneWaySeconds });
    }
    if (scenario.light) {
      fixture.emit("vessel.light", {
        sunlit: scenario.light.sunlit,
        nextSunriseUt: scenario.light.sunriseUt,
        nextSunsetUt: scenario.light.sunsetUt,
        sweptToUt: VIEW_UT + 7_200,
        basis: scenario.light.basis ?? "orbit",
      });
    }
    fixture.emit("vessel.orbit", {
      patches: scenario.soi
        ? [
            {
              referenceBody: "Kerbin",
              startUt: VIEW_UT - 100,
              endUt: scenario.soi.endUt,
              patchEndTransition: scenario.soi.transition,
            },
            { referenceBody: "Mun", startUt: scenario.soi.endUt },
          ]
        : [],
    });
  });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "1×" })).toBeTruthy(),
  );
  await act(async () => {});
  return {
    creator,
    container,
    fixture,
    setPending: (next: readonly PendingAlarmSummary[]) =>
      act(() => setPending(next)),
  };
}

const choice = (name: string) => screen.getByRole("button", { name });
const expectUnavailable = (name: string) => {
  expect(isDisabled(choice(name))).toBe(true);
  expect(choice(name).getAttribute("aria-pressed")).toBe("false");
};

const open = async (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole("button", { name: "Warp to" }));
const armButton = () =>
  screen.getByRole("button", { name: "Set alarm" }) as HTMLButtonElement;

describe("WarpControl: event targets", () => {
  afterEach(() => {
    clearActionHandlers();
  });

  it("arms a time alarm at the predicted signal return", async () => {
    const user = userEvent.setup();
    const { creator, container } = await mount({
      silent: { predictedUt: VIEW_UT + 900 },
    });

    await open(user);
    await user.click(screen.getByRole("button", { name: "Signal back" }));
    expect(isDisabled(armButton())).toBe(false);
    await user.click(armButton());

    expect(creator).toHaveBeenCalledTimes(1);
    expect(creator.mock.calls[0][0]).toMatchObject({
      name: "Signal returns",
      trigger: { kind: "time", ut: VIEW_UT + 900 },
    });
    await expectNoA11yViolations(container);
  });

  it("draws the signal return unavailable while the craft is in contact", async () => {
    const user = userEvent.setup();
    const { creator } = await mount({});

    await open(user);
    await user.click(choice("Signal back"));

    expectUnavailable("Signal back");
    expect(creator).not.toHaveBeenCalled();
  });

  it("arms the signal return at the plan's next acquisition plus the one-way delay when the catalog has none", async () => {
    const user = userEvent.setup();
    const { creator } = await mount({
      silent: { predictedUt: null },
      loss: {
        ut: null,
        basis: "out-of-contact",
        nextAcquisitionUt: VIEW_UT + 659,
      },
      oneWaySeconds: 27.43,
    });

    await open(user);
    await user.click(screen.getByRole("button", { name: "Signal back" }));
    await user.click(armButton());

    expect(creator.mock.calls[0][0]).toMatchObject({
      trigger: { kind: "time", ut: VIEW_UT + 659 + 27.43 },
    });
  });

  it("arms the signal return at the plan's next acquisition when no one-way delay is known", async () => {
    const user = userEvent.setup();
    const { creator } = await mount({
      loss: {
        ut: null,
        basis: "out-of-contact",
        nextAcquisitionUt: VIEW_UT + 659.36,
      },
    });

    await open(user);
    await user.click(screen.getByRole("button", { name: "Signal back" }));
    expect(isDisabled(choice("Signal back"))).toBe(false);
    await user.click(armButton());

    expect(creator.mock.calls[0][0]).toMatchObject({
      trigger: { kind: "time", ut: VIEW_UT + 659.36 },
    });
  });

  it("draws the signal return unavailable when the craft is silent and none was predicted", async () => {
    const user = userEvent.setup();
    await mount({ silent: { predictedUt: null } });

    await open(user);

    expectUnavailable("Signal back");
  });

  it("arms the next sphere-of-influence entry at the patch's end", async () => {
    const user = userEvent.setup();
    const { creator, container } = await mount({
      soi: { transition: TransitionType.Encounter, endUt: VIEW_UT + 4_000 },
    });

    await open(user);
    await user.click(screen.getByRole("button", { name: "SOI change" }));
    expect(screen.getByText("Enter Mun")).toBeTruthy();
    await user.click(armButton());

    expect(creator.mock.calls[0][0]).toMatchObject({
      name: "Enter Mun SOI",
      trigger: { kind: "time", ut: VIEW_UT + 4_000 },
    });
    await expectNoA11yViolations(container);
  });

  it("names the body being left on an escape", async () => {
    const user = userEvent.setup();
    await mount({
      soi: { transition: TransitionType.Escape, endUt: VIEW_UT + 4_000 },
    });

    await open(user);
    await user.click(screen.getByRole("button", { name: "SOI change" }));

    expect(screen.getByText("Leave Kerbin")).toBeTruthy();
  });

  it("offers no SOI change on a trajectory with no transition", async () => {
    const user = userEvent.setup();
    const { creator } = await mount({
      soi: { transition: TransitionType.Final, endUt: VIEW_UT + 4_000 },
    });

    await open(user);
    await user.click(choice("SOI change"));

    expectUnavailable("SOI change");
    expect(creator).not.toHaveBeenCalled();
  });

  it("registers an action per event that arms the same alarm", async () => {
    const { creator } = await mount({
      silent: { predictedUt: VIEW_UT + 900 },
    });

    let result: unknown;
    act(() => {
      result = dispatchAction(INSTANCE, "warp-to-contact", {
        kind: "button",
        value: true,
      });
    });

    expect(result).toEqual({ Armed: "Signal returns" });
    expect(creator.mock.calls[0][0]).toMatchObject({
      trigger: { kind: "time", ut: VIEW_UT + 900 },
    });
  });

  it("does nothing on an action whose event has no instant", async () => {
    const { creator } = await mount({});

    let result: unknown = "unset";
    act(() => {
      result = dispatchAction(INSTANCE, "warp-to-soi", {
        kind: "button",
        value: true,
      });
    });

    expect(result).toBeUndefined();
    expect(creator).not.toHaveBeenCalled();
  });

  it("arms a time alarm at the predicted loss of signal", async () => {
    const user = userEvent.setup();
    const { creator, container } = await mount({
      loss: { ut: VIEW_UT + 2_400, basis: "predicted-loss" },
    });

    await open(user);
    await user.click(screen.getByRole("button", { name: "Signal lost" }));
    expect(isDisabled(armButton())).toBe(false);
    await user.click(armButton());

    expect(creator.mock.calls[0][0]).toMatchObject({
      name: "Signal lost",
      trigger: { kind: "time", ut: VIEW_UT + 2_400 },
    });
    await expectNoA11yViolations(container);
  });

  it("says why there is no loss of signal to warp to", async () => {
    const user = userEvent.setup();
    await mount({ loss: { ut: null, basis: "out-of-contact" } });

    await open(user);

    expectUnavailable("Signal lost");
    await user.hover(choice("Signal lost"));
    expect(
      (await screen.findAllByText("Out of contact now")).length,
    ).toBeGreaterThan(0);
  });

  it("arms sunrise and sunset at the instants the mod predicts", async () => {
    const user = userEvent.setup();
    const { creator } = await mount({
      light: {
        sunlit: false,
        sunriseUt: VIEW_UT + 1_200,
        sunsetUt: VIEW_UT + 3_300,
      },
    });

    await open(user);
    await user.click(screen.getByRole("button", { name: "Sunrise" }));
    await user.click(armButton());
    await user.click(screen.getByRole("button", { name: "Sunset" }));
    await user.click(armButton());

    expect(creator.mock.calls[0][0]).toMatchObject({
      name: "Sunrise",
      trigger: { kind: "time", ut: VIEW_UT + 1_200 },
    });
    expect(creator.mock.calls[1][0]).toMatchObject({
      name: "Sunset",
      trigger: { kind: "time", ut: VIEW_UT + 3_300 },
    });
  });

  it("offers no sunrise when the mod withheld its prediction", async () => {
    const user = userEvent.setup();
    const { creator } = await mount({
      light: {
        sunlit: true,
        sunriseUt: null,
        sunsetUt: null,
        basis: "withheld",
      },
    });

    await open(user);
    await user.click(choice("Sunrise"));

    expectUnavailable("Sunrise");
    expect(creator).not.toHaveBeenCalled();
  });

  it("lets go of a picked choice when its instant goes away", async () => {
    const user = userEvent.setup();
    const { fixture } = await mount({
      light: { sunlit: false, sunriseUt: VIEW_UT + 1_200, sunsetUt: null },
    });

    await open(user);
    await user.click(choice("Sunrise"));
    expect(choice("Sunrise").getAttribute("aria-pressed")).toBe("true");

    act(() => {
      fixture.emit("vessel.light", {
        sunlit: true,
        nextSunriseUt: null,
        nextSunsetUt: null,
        sweptToUt: VIEW_UT + 7_200,
        basis: "withheld",
      });
    });

    await waitFor(() => expectUnavailable("Sunrise"));
    expect(choice("For").getAttribute("aria-pressed")).toBe("true");
  });

  it("lets go of a picked choice once its alarm is done", async () => {
    const user = userEvent.setup();
    const { setPending } = await mount({
      light: { sunlit: false, sunriseUt: VIEW_UT + 1_200, sunsetUt: null },
    });

    await open(user);
    await user.click(choice("Sunrise"));
    await user.click(armButton());
    setPending([{ id: "a", name: "Sunrise", ut: VIEW_UT + 1_200 }]);
    expect(choice("Sunrise").getAttribute("aria-pressed")).toBe("true");

    setPending([]);

    expect(choice("Sunrise").getAttribute("aria-pressed")).toBe("false");
  });

  it("registers an action per new event that arms the same alarm", async () => {
    const { creator } = await mount({
      loss: { ut: VIEW_UT + 2_400, basis: "predicted-loss" },
      light: { sunlit: true, sunriseUt: null, sunsetUt: VIEW_UT + 600 },
    });

    let loss: unknown;
    let sunset: unknown;
    act(() => {
      loss = dispatchAction(INSTANCE, "warp-to-loss", {
        kind: "button",
        value: true,
      });
      sunset = dispatchAction(INSTANCE, "warp-to-sunset", {
        kind: "button",
        value: true,
      });
    });

    expect(loss).toEqual({ Armed: "Signal lost" });
    expect(sunset).toEqual({ Armed: "Sunset" });
    expect(creator).toHaveBeenCalledTimes(2);
  });
});
