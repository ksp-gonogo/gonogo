import {
  clearMapPoiProviders,
  DashboardItemContext,
  registerMapPoiProvider,
} from "@ksp-gonogo/core";
import { useStream } from "@ksp-gonogo/sitrep-client";
import { registerDynamicTopicPrefix, UnlockKind } from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import { installFixedSizeResizeObserver } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { GroundTrackComponent } from "./index";

const ANOMALIES = "survey.anomalies.Kerbin";
const UNMANNED_TECH = {
  kind: UnlockKind.Tech,
  id: "unmannedTech",
  name: "Unmanned Tech",
};

const renderedTrees: Array<() => void> = [];
let restoreResizeObserver: () => void;
beforeEach(() => {
  restoreResizeObserver = installFixedSizeResizeObserver({
    width: 800,
    height: 400,
  });
});
afterEach(() => {
  restoreResizeObserver();
  for (const unmount of renderedTrees) unmount();
  renderedTrees.length = 0;
  clearMapPoiProviders();
});

describe("GroundTrack with a marker provider whose Topic is locked", () => {
  it("keeps the map and the other providers' markers, and draws none of the locked provider's", () => {
    registerDynamicTopicPrefix("survey.anomalies.");
    registerMapPoiProvider({
      id: "survey:anomalies",
      usePois: () => {
        useStream(ANOMALIES);
        return [
          {
            id: "anomaly-1",
            bodyId: "Kerbin",
            lat: 10,
            lon: 20,
            kind: "anomaly",
            label: "Locked Anomaly",
          },
        ];
      },
    });
    registerMapPoiProvider({
      id: "test:flags",
      usePois: () => [
        {
          id: "flag-1",
          bodyId: "Kerbin",
          lat: -0.05,
          lon: -74.7,
          kind: "flag",
          label: "Open Flag",
        },
      ],
    });
    const fixture = setupStreamFixture({ suspendFrames: true });
    const view = render(
      <fixture.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "gt-locked-poi" }}>
          <GroundTrackComponent id="gt-locked-poi" w={12} h={18} />
        </DashboardItemContext.Provider>
      </fixture.Provider>,
    );
    renderedTrees.push(view.unmount);

    act(() => {
      fixture.emit("system.uplink.gates", {
        gates: [],
        channels: [
          {
            topic: ANOMALIES,
            verdict: {
              outcome: 1,
              errorCode: "notUnlocked",
              detail: "",
              missing: [UNMANNED_TECH],
            },
          },
        ],
      });
    });

    expect(screen.queryByText("Missing tech: Unmanned Tech")).toBeNull();
    expect(screen.getByLabelText("Map")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Locked Anomaly/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Open Flag/ })).toBeTruthy();
  });
});
