import {
  TelemetryClient,
  TelemetryProvider,
  TimelineStore,
  ViewClock,
} from "@ksp-gonogo/sitrep-client";
import {
  exitScreenMode,
  getScreenMode,
  resetScreenModeForTests,
} from "@ksp-gonogo/sitrep-sdk/spine";
import {
  createFakeWallClock,
  StubTransport,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import "@ksp-gonogo/core";
import { MissionProfilesProvider } from "./MissionProfilesContext";
import { MissionProfilesService } from "./MissionProfilesService";
import { ProfileDashboard } from "./ProfileDashboard";
import { ProfileMode } from "./ProfileMode";
import { SceneSwitchPrompt } from "./SceneSwitchPrompt";

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    length: 0,
    clear: () => map.clear(),
    key: () => null,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, String(v));
    },
    removeItem: (k) => {
      map.delete(k);
    },
  } as Storage;
}

function setup() {
  const wall = createFakeWallClock();
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  const clock = new ViewClock({
    nowWall: wall.now,
    warpRate: () => 1,
    delaySeconds: () => 0,
  });
  const store = new TimelineStore(clock);
  clock.scrubTo(10);
  const svc = new MissionProfilesService("main", memoryStorage());
  const flight = svc.save("Flight", [], []);
  svc.update(flight.id, { sceneBindings: ["Flight"], autoSwitch: true });
  const planning = svc.save("Planning", [], []);
  svc.update(planning.id, {
    sceneBindings: ["Editor"],
    autoSwitch: true,
    entersMode: "planning",
  });
  svc.setCurrent(planning.id);
  const dashboard = new ProfileDashboard(svc, () => {}, {
    items: [],
    layout: [],
  });
  render(
    <TelemetryProvider client={client} store={store}>
      <MissionProfilesProvider service={svc}>
        <SceneSwitchPrompt dashboard={dashboard} />
        <ProfileMode />
      </MissionProfilesProvider>
    </TelemetryProvider>,
  );
  const emitScene = (scene: string) =>
    act(() => {
      transport.emit("spaceCenter.scene", { scene });
      store.beginFrame();
    });
  return { emitScene, svc, flight };
}

describe("launching from the vehicle editor after leaving Planning", () => {
  afterEach(() => {
    act(() => resetScreenModeForTests());
  });

  it("ends in the flight layout with the screen live", () => {
    const { emitScene, svc, flight } = setup();
    emitScene("Editor");
    expect(getScreenMode()?.mode).toBe("planning");
    act(() => exitScreenMode());
    expect(getScreenMode()).toBeUndefined();
    emitScene("Flight");
    expect(svc.getCurrentId()).toBe(flight.id);
    expect(getScreenMode()).toBeUndefined();
  });
});
