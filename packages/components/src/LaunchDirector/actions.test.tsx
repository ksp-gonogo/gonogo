import {
  DashboardItemContext,
  dispatchAction,
  getComponent,
} from "@ksp-gonogo/core";
import { CommandErrorCode, GateOutcome, value } from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findButtonDescribedBy } from "../test/describedButton";
import {
  type MockDataSourceFixture,
  setupMockDataSource,
  teardownMockDataSource,
} from "../test/setupMockDataSource";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { LaunchDirectorComponent } from "./index";

/**
 * Each action presses the on-screen control it names, so every case here
 * asserts what a click on that control is already asserted to do in
 * `index.test.tsx`: arm on the first press, dispatch on the second, and do
 * nothing where the control is dark or not drawn.
 */

const ID = "ld";

describe("LaunchDirector actions", () => {
  let cmdFixture: MockDataSourceFixture;
  let stream: ReturnType<typeof setupStreamFixture>;

  beforeEach(async () => {
    cmdFixture = await setupMockDataSource({ keys: [] });
    stream = setupStreamFixture({
      pinnedUt: 10,
      suspendFrames: true,
    });
  });

  afterEach(() => {
    teardownMockDataSource(cmdFixture);
  });

  function renderWidget() {
    return render(
      <stream.Provider>
        <DashboardItemContext.Provider value={{ instanceId: ID }}>
          <LaunchDirectorComponent id={ID} h={18} />
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
  }

  function press(action: string, value = true): void {
    act(() => {
      dispatchAction(ID, action, { kind: "button", value });
    });
  }

  function sent(command: string) {
    return stream.transport.sentCommands.filter((c) => c.command === command);
  }

  function emitPad() {
    act(() => {
      stream.emit("career.status", {
        balances: { funds: 100_000, reputation: 0, science: 0 },
        facilities: null,
        contracts: null,
        strategies: null,
        tech: null,
      });
      stream.emit("spaceCenter.scene", {
        scene: "SpaceCenter",
        launchSite: "LaunchPad",
      });
      stream.emit("spaceCenter.launchSites", [
        {
          name: "LaunchPad",
          displayName: "KSC Pad",
          editorFacility: "VAB",
          bodyIndex: 1,
          isStock: true,
          padOccupied: null,
          padVesselTitle: null,
        },
      ]);
      stream.emit("spaceCenter.savedShips", [
        {
          name: "Mun Hopper",
          partCount: 12,
          totalMass: 5.5,
          facility: "VAB",
          facilityOrdinal: 1,
          requiresFunds: 8000,
          missingParts: [],
        },
      ]);
      stream.emit("spaceCenter.crewRoster", [
        {
          name: "Jebediah Kerman",
          trait: "Pilot",
          experienceLevel: 5,
          available: true,
          unavailableReason: "",
        },
      ]);
    });
  }

  /** The mod's standing refusal of one command, as `system.uplink.gates` carries it. */
  function emitGate(command: string, detail: string) {
    act(() => {
      stream.emit("system.uplink.gates", {
        gates: [
          {
            command,
            verdict: {
              outcome: GateOutcome.Fail,
              errorCode: CommandErrorCode.NotClearToProceed,
              detail,
            },
          },
        ],
      });
    });
  }

  function emitFlight(opts: {
    name: string;
    canRevertToLaunch?: boolean;
    crashed?: boolean;
  }) {
    act(() => {
      stream.emit("spaceCenter.savedShips", []);
      stream.emit("spaceCenter.scene", { scene: "Flight" });
      stream.emit("vessel.identity", {
        vesselId: opts.name,
        name: opts.name,
        vesselType: 0,
        situation: 0,
        parentBodyIndex: 1,
        launchUt: null,
      });
      stream.emit("ksp.revertAvailability", {
        canRevertToLaunch: opts.canRevertToLaunch ?? true,
        canRevertToEditor: true,
      });
      stream.emit("crash.hasRecent", { recent: opts.crashed === true });
      if (opts.crashed) {
        stream.emit("crash.lastCrash", { vesselName: opts.name });
      }
    });
  }

  it("lists every action on the definition the Inputs tab reads", () => {
    expect(getComponent("launch-director")?.actions?.map((a) => a.id)).toEqual([
      "launch",
      "recover",
      "revert-to-launch",
      "revert-to-editor",
      "tracking-station",
      "space-center",
      "quicksave",
      "quickload",
      "quickload-previous",
    ]);
  });

  describe("the quicksave and quickload actions", () => {
    async function emitFlight(saves: unknown) {
      act(() => {
        stream.emit("spaceCenter.scene", { scene: "Flight", launchSite: "" });
      });
      await screen.findByRole("button", { name: "Quicksave" });
      act(() => {
        stream.emit("ksp.saves", saves);
      });
    }
    const slot = (saveId: string, ut: number) => ({
      saveId,
      ut: value("ut", ut),
    });

    it("sends one quicksave on one press", async () => {
      renderWidget();
      await emitFlight({ quicksave: null, previousQuicksave: null });
      press("quicksave");
      await waitFor(() => expect(sent("ksp.quicksave")).toHaveLength(1));
    });

    it("loads the quicksave only on the second press", async () => {
      renderWidget();
      await emitFlight({
        quicksave: slot("save-a", 8),
        previousQuicksave: null,
      });
      await screen.findByRole("button", { name: "Quickload" });
      press("quickload");
      expect(sent("ksp.quickload")).toHaveLength(0);
      await screen.findByRole("button", { name: "Confirm quickload" });
      press("quickload");
      await waitFor(() =>
        expect(sent("ksp.quickload")[0]?.args).toMatchObject({
          saveId: "save-a",
        }),
      );
    });

    it("loads the previous quicksave by its own id", async () => {
      renderWidget();
      await emitFlight({
        quicksave: slot("save-a", 8),
        previousQuicksave: slot("save-b", 5),
      });
      await screen.findByRole("button", { name: "Load previous" });
      press("quickload-previous");
      await screen.findByRole("button", { name: "Confirm load previous" });
      press("quickload-previous");
      await waitFor(() =>
        expect(sent("ksp.quickload")[0]?.args).toMatchObject({
          saveId: "save-b",
        }),
      );
    });

    it("offers no previous quicksave when there is none", async () => {
      renderWidget();
      await emitFlight({
        quicksave: slot("save-a", 8),
        previousQuicksave: null,
      });
      await screen.findByRole("button", { name: "Quickload" });
      expect(
        screen.queryByRole("button", { name: "Load previous" }),
      ).toBeNull();
    });
  });

  it("launch arms on the first press and launches the selected craft and crew on the second", async () => {
    const user = userEvent.setup();
    renderWidget();
    emitPad();

    await user.click(await screen.findByText(/Mun Hopper/));
    await user.click(screen.getByText(/Jebediah Kerman/));

    press("launch");
    expect(sent("ksp.launch")).toEqual([]);
    expect(screen.getByText(/Confirm launch/i)).toBeInTheDocument();

    press("launch");
    await waitFor(() =>
      expect(sent("ksp.launch")[0]).toMatchObject({
        args: {
          shipName: "Mun Hopper",
          facility: "VAB",
          site: "LaunchPad",
          crew: ["Jebediah Kerman"],
        },
      }),
    );
  });

  it("launch does nothing while no craft is selected, where there is no Launch control to click", async () => {
    renderWidget();
    emitPad();
    await screen.findByText(/Mun Hopper/);

    press("launch");
    press("launch");
    await act(async () => {});

    expect(sent("ksp.launch")).toEqual([]);
    expect(screen.queryByText(/Confirm launch/i)).not.toBeInTheDocument();
  });

  it("ignores the release of a held button", async () => {
    const user = userEvent.setup();
    renderWidget();
    emitPad();
    await user.click(await screen.findByText(/Mun Hopper/));

    press("launch", false);

    expect(screen.queryByText(/Confirm launch/i)).not.toBeInTheDocument();
    await act(async () => {});
  });

  it("launch goes dark with the mod's reason for this pad before anything is pressed", async () => {
    const reason =
      "KSC is in the Kerbin system, and a launch from the Duna pad needs a centre there";
    stream.transport.setCommandHandler((command) =>
      command === "system.gate.check"
        ? {
            success: true,
            payload: {
              outcome: GateOutcome.Fail,
              errorCode: CommandErrorCode.OutOfReach,
              detail: reason,
            },
          }
        : { success: true },
    );
    const user = userEvent.setup();
    renderWidget();
    emitPad();
    await user.click(await screen.findByText(/Mun Hopper/));

    await findButtonDescribedBy(/Launch Mun Hopper.*unavailable/);

    const asked = sent("system.gate.check");
    expect(asked).toHaveLength(1);
    expect(asked[0]?.args).toMatchObject({
      command: "ksp.launch",
      args: { site: "LaunchPad" },
    });
    expect(sent("ksp.launch")).toEqual([]);
  });

  it("launch keeps a mod's advice about the seated crew while the craft's own verdict keeps being published", async () => {
    const advice = "Gergard Kerman has not completed Mission: GeneralAviation";
    stream.transport.setCommandHandler((command) =>
      command === "system.gate.check"
        ? {
            success: true,
            payload: {
              outcome: GateOutcome.Advise,
              errorCode: CommandErrorCode.NotClearToProceed,
              detail: advice,
            },
          }
        : { success: true },
    );
    /** The launch gate as a mod that builds its craft publishes it: one verdict per built craft, asked with no crew. */
    const publishCraft = () =>
      act(() => {
        stream.emit("system.uplink.gates", {
          gates: [
            {
              command: "ksp.launch",
              verdict: { outcome: GateOutcome.Abstain, detail: "" },
              itemSets: [
                {
                  argument: "shipName",
                  items: [
                    {
                      value: "Hawk",
                      verdict: { outcome: GateOutcome.Pass, detail: "" },
                    },
                  ],
                },
              ],
            },
          ],
          channels: [],
        });
      });
    const user = userEvent.setup();
    renderWidget();
    act(() => {
      stream.emit("spaceCenter.scene", {
        scene: "SpaceCenter",
        launchSite: "Runway",
      });
      stream.emit("spaceCenter.launchSites", [
        {
          name: "Runway",
          displayName: "Runway",
          editorFacility: "SPH",
          bodyIndex: 1,
          isStock: true,
          padOccupied: null,
          padVesselTitle: null,
        },
      ]);
      stream.emit("spaceCenter.savedShips", [
        {
          name: "Hawk",
          partCount: 1,
          totalMass: 1.2,
          facility: "SPH",
          facilityOrdinal: 2,
          requiresFunds: 0,
          missingParts: [],
        },
      ]);
      stream.emit("spaceCenter.crewRoster", [
        {
          name: "Gergard Kerman",
          trait: "Pilot",
          experienceLevel: 0,
          available: true,
          unavailableReason: "",
        },
      ]);
    });
    publishCraft();
    await user.click(await screen.findByText(/Hawk/));
    await user.click(await screen.findByText(/Gergard Kerman/));

    await findButtonDescribedBy(new RegExp(advice));
    expect(sent("system.gate.check").at(-1)?.args).toMatchObject({
      command: "ksp.launch",
      args: { shipName: "Hawk", site: "Runway", crew: ["Gergard Kerman"] },
    });

    publishCraft();

    const launch = screen.getByRole("button", { name: "Launch Hawk (1 crew)" });
    expect(launch).toHaveAccessibleDescription(new RegExp(advice));
    expect(launch).not.toHaveAttribute("aria-disabled");
  });

  it("recover sends nothing while its gate refuses, and says why on the control", async () => {
    renderWidget();
    emitFlight({ name: "Doomed Probe" });
    emitGate("ksp.recover", "about to crash");
    await findButtonDescribedBy(/Recover unavailable: about to crash/);

    press("recover");
    press("recover");
    await act(async () => {});

    expect(sent("ksp.recover")).toEqual([]);
    expect(screen.queryByText(/Confirm recover/i)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Recover unavailable: about to crash/),
    ).toBeNull();
  });

  it("recover arms, then recovers the vessel in flight", async () => {
    renderWidget();
    emitFlight({ name: "Lander" });
    await screen.findByText(/In flight: Lander/i);

    press("recover");
    expect(sent("ksp.recover")).toEqual([]);
    expect(screen.getByText(/Confirm recover/i)).toBeInTheDocument();

    press("recover");
    await waitFor(() =>
      expect(sent("ksp.recover")[0]).toMatchObject({ vantage: "meta" }),
    );
  });

  it("revertToLaunch sends nothing while its gate says the flight cannot revert", async () => {
    renderWidget();
    emitFlight({ name: "Probe" });
    emitGate("ksp.revertToLaunch", "this flight cannot be reverted to launch");
    await findButtonDescribedBy(/Revert to launch unavailable/);

    press("revert-to-launch");
    press("revert-to-launch");
    await act(async () => {});

    expect(sent("ksp.revertToLaunch")).toEqual([]);
  });

  it("revertToLaunch shows the game's refusal on the control, as a click does", async () => {
    stream.transport.setCommandHandler((command) =>
      command === "ksp.revertToLaunch"
        ? {
            success: false,
            errorCode: "alreadyAtMaximum",
            detail: "no revert point",
          }
        : { success: true },
    );
    renderWidget();
    emitFlight({ name: "Probe" });
    await screen.findByText("Revert to launch");

    press("revert-to-launch");
    expect(screen.getByText(/Confirm revert to launch/i)).toBeInTheDocument();
    press("revert-to-launch");

    await waitFor(() =>
      expect(
        document.querySelector(
          '[data-launch-action="arm-revert"][data-command-phase="refused"]',
        ),
      ).not.toBeNull(),
    );
    expect(sent("ksp.revertToLaunch")).toHaveLength(1);
  });

  it("revertToEditor arms, then reverts to the VAB", async () => {
    renderWidget();
    emitFlight({ name: "Probe" });
    await screen.findByText("Revert to VAB");

    press("revert-to-editor");
    expect(sent("ksp.revertToEditor")).toEqual([]);
    press("revert-to-editor");

    await waitFor(() =>
      expect(sent("ksp.revertToEditor")[0]).toMatchObject({
        args: { editor: "vab" },
        vantage: "meta",
      }),
    );
  });

  it("trackingStation arms the confirm, then saves and leaves", async () => {
    renderWidget();
    emitFlight({ name: "Probe" });
    await screen.findByText("Tracking Station");

    press("tracking-station");
    expect(sent("ksp.toTrackingStation")).toEqual([]);
    expect(screen.getByText(/Confirm: save and leave/i)).toBeInTheDocument();

    press("tracking-station");
    await waitFor(() =>
      expect(sent("ksp.toTrackingStation")[0]).toMatchObject({
        vantage: "meta",
      }),
    );
  });

  it("spaceCenter arms the confirm, then saves and leaves for the Space Center", async () => {
    renderWidget();
    emitFlight({ name: "Probe" });
    await screen.findByText("Space Center");

    press("space-center");
    expect(sent("ksp.toSpaceCenter")).toEqual([]);

    press("space-center");
    await waitFor(() =>
      expect(sent("ksp.toSpaceCenter")[0]).toMatchObject({ vantage: "meta" }),
    );
  });

  it("stays accessible with a control armed from an action", async () => {
    const { container } = renderWidget();
    emitFlight({ name: "Probe" });
    await screen.findByText("Revert to VAB");
    press("revert-to-editor");
    await expectNoA11yViolations(container);
  });
});
