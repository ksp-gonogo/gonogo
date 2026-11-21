import {
  TelemetryClient,
  TelemetryProvider,
  TimelineStore,
  ViewClock,
} from "@ksp-gonogo/sitrep-client";
import {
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
import { ProfileMode } from "./ProfileMode";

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

function setup(entersMode: string | undefined) {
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
  const layout = svc.save("Flight", [], []);
  svc.update(layout.id, { entersMode });
  svc.setCurrent(layout.id);
  render(
    <TelemetryProvider client={client} store={store}>
      <MissionProfilesProvider service={svc}>
        <ProfileMode />
      </MissionProfilesProvider>
    </TelemetryProvider>,
  );
  const emitScene = (scene: string) =>
    act(() => {
      transport.emit("spaceCenter.scene", { scene });
      store.beginFrame();
    });
  return { emitScene };
}

describe("a layout that enters Planning", () => {
  afterEach(() => {
    act(() => resetScreenModeForTests());
  });

  it("puts this screen into Planning once the game is in flight", () => {
    const { emitScene } = setup("planning");
    emitScene("SpaceCenter");
    expect(getScreenMode()).toBeUndefined();
    emitScene("Flight");
    expect(getScreenMode()?.mode).toBe("planning");
  });

  it("puts this screen into Planning in the vehicle editor too", () => {
    const { emitScene } = setup("planning");
    emitScene("Editor");
    expect(getScreenMode()?.mode).toBe("planning");
  });

  it("leaves the screen live when the layout does not ask for it", () => {
    const { emitScene } = setup(undefined);
    emitScene("Flight");
    expect(getScreenMode()).toBeUndefined();
    emitScene("Editor");
    expect(getScreenMode()).toBeUndefined();
  });
});
