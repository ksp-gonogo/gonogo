import { DashboardItemContext, WidgetMetaContext } from "@ksp-gonogo/core";
import { act, render, screen, waitFor, within } from "@ksp-gonogo/test-utils";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { ResourceOpsComponent } from "./index";

const DRILL = {
  partId: "101",
  partTitle: "Drill-O-Matic",
  converterName: "Ore Drill",
  resource: "Ore",
  deployed: true,
  running: false,
  abundance: 0.075,
  rate: 0,
};

const CONVERTER = {
  partId: "201",
  partTitle: "Convert-O-Tron 250",
  converterName: "Ore to Fuel",
  running: true,
  inputs: [{ resource: "Ore", rate: 0.5 }],
  outputs: [{ resource: "LiquidFuel", rate: 0.45 }],
};

function renderWidget() {
  const fixture = setupStreamFixture({ suspendFrames: true });
  const view = render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "res-switch" }}>
        <WidgetMetaContext.Provider
          value={{ componentId: "resource-ops", contributionSlots: [] }}
        >
          <ResourceOpsComponent id="res-switch" w={6} h={8} />
        </WidgetMetaContext.Provider>
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  return { fixture, view };
}

const sentOf = (
  fixture: ReturnType<typeof setupStreamFixture>,
  command: string,
) => fixture.transport.sentCommands.filter((c) => c.command === command);

/** A unit's switch: the sides by word, and the one that is lit. */
async function runSwitch(title: string) {
  const group = await screen.findByRole("group", { name: `Run ${title}` });
  const side = (name: string) => within(group).getByRole("button", { name });
  return { running: side("Running"), stopped: side("Stopped") };
}

describe("Resource Ops start and stop", () => {
  it("lights Running on a running converter and Stopped on a stopped drill", async () => {
    const { fixture } = renderWidget();
    act(() => {
      fixture.emit("isru.drills", [DRILL]);
      fixture.emit("isru.converters", [CONVERTER]);
    });

    const converter = await runSwitch("Convert-O-Tron 250");
    expect(converter.running).toHaveAttribute("aria-pressed", "true");
    expect(converter.stopped).toHaveAttribute("aria-pressed", "false");
    const drill = await runSwitch("Drill-O-Matic");
    expect(drill.stopped).toHaveAttribute("aria-pressed", "true");
  });

  it("sends the converter start with the part id and converter name", async () => {
    const { fixture } = renderWidget();
    act(() => {
      fixture.emit("isru.drills", [DRILL]);
      fixture.emit("isru.converters", [CONVERTER]);
    });

    await userEvent.click((await runSwitch("Drill-O-Matic")).running);

    await waitFor(() => {
      expect(sentOf(fixture, "vessel.converter.start")).toHaveLength(1);
    });
    expect(sentOf(fixture, "vessel.converter.start")[0].args).toEqual({
      partId: "101",
      converterName: "Ore Drill",
    });
    expect(sentOf(fixture, "vessel.converter.stop")).toHaveLength(0);
  });

  it("sends the converter stop from the running converter", async () => {
    const { fixture } = renderWidget();
    act(() => {
      fixture.emit("isru.drills", []);
      fixture.emit("isru.converters", [CONVERTER]);
    });

    await userEvent.click((await runSwitch("Convert-O-Tron 250")).stopped);

    await waitFor(() => {
      expect(sentOf(fixture, "vessel.converter.stop")).toHaveLength(1);
    });
    expect(sentOf(fixture, "vessel.converter.stop")[0].args).toEqual({
      partId: "201",
      converterName: "Ore to Fuel",
    });
  });

  it("lights neither side of a unit whose run state is unread, and sends nothing", async () => {
    const { fixture } = renderWidget();
    act(() => {
      fixture.emit("isru.drills", []);
      fixture.emit("isru.converters", [{ ...CONVERTER, running: null }]);
    });

    const { running, stopped } = await runSwitch("Convert-O-Tron 250");
    for (const side of [running, stopped]) {
      expect(side).not.toHaveAttribute("aria-pressed");
      await userEvent.click(side);
    }
    expect(sentOf(fixture, "vessel.converter.start")).toHaveLength(0);
    expect(sentOf(fixture, "vessel.converter.stop")).toHaveLength(0);
  });

  it("advises the control on a unit from a modelling mod backend and still sends the press", async () => {
    const { fixture } = renderWidget();
    act(() => {
      fixture.emit("isru.drills", []);
      fixture.emit("isru.converters", [
        { ...CONVERTER, extensions: { "mod-backend": { throttle: 1 } } },
      ]);
    });

    const { stopped } = await runSwitch("Convert-O-Tron 250");
    expect(
      screen.getByRole("group", { name: "Run Convert-O-Tron 250" }),
    ).toHaveAttribute("data-predicted", "at-risk");

    await userEvent.click(stopped);

    await waitFor(() => {
      expect(sentOf(fixture, "vessel.converter.stop")).toHaveLength(1);
    });
  });

  it("has no accessibility violations with the controls drawn", async () => {
    const { fixture, view } = renderWidget();
    act(() => {
      fixture.emit("isru.drills", [DRILL]);
      fixture.emit("isru.converters", [CONVERTER]);
    });
    await runSwitch("Convert-O-Tron 250");

    await expectNoA11yViolations(view.container);
  });
});
