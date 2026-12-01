import { type LogEntry, type LogTransport, logger } from "@ksp-gonogo/logger";
import {
  TelemetryClient,
  TelemetryProvider,
  TimelineStore,
  ViewClock,
} from "@ksp-gonogo/sitrep-client";
import {
  createFakeWallClock,
  StubTransport,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { act, fireEvent, render, screen } from "@ksp-gonogo/test-utils";
import type { ReactNode } from "react";
import type { Layout } from "react-grid-layout";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DashboardItem } from "../components/Dashboard";
import { MissionProfilesProvider } from "./MissionProfilesContext";
import { MissionProfilesService } from "./MissionProfilesService";
import { ProfileDashboard } from "./ProfileDashboard";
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

const ITEMS: DashboardItem[] = [{ i: "a", componentId: "fuel-status" }];
const LAYOUT: Layout = [
  { i: "a", x: 0, y: 0, w: 8, h: 14, moved: false, static: false },
];

/** The default layouts as 1.0 stored them: the Space Center one claims the Editor too. */
function oneOhDefaults(spaceCentre: Record<string, unknown> = {}): Storage {
  const storage = memoryStorage();
  const stored = [
    {
      id: "fl",
      name: "Flight",
      screen: "main",
      items: ITEMS,
      layout: LAYOUT,
      sceneBindings: ["Flight"],
      autoSwitch: true,
      updatedAt: 1,
    },
    {
      id: "sc",
      name: "Space Center",
      screen: "main",
      items: ITEMS,
      layout: LAYOUT,
      sceneBindings: ["SpaceCenter", "TrackingStation", "Editor"],
      autoSwitch: true,
      updatedAt: 2,
      ...spaceCentre,
    },
  ];
  storage.setItem("gonogo.missionProfiles.main", JSON.stringify(stored));
  storage.setItem("gonogo.missionProfiles.current.main", JSON.stringify("sc"));
  storage.setItem("gonogo.missionProfiles.schema.main", "2");
  return storage;
}

function setup(storage?: Storage) {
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
  const svc = new MissionProfilesService("main", storage ?? memoryStorage());
  const ascent = svc.get("fl") ?? svc.save("Ascent", ITEMS, LAYOUT, ["Flight"]);
  const dashboard = new ProfileDashboard(svc, () => {}, {
    items: [],
    layout: [],
  });

  function Wrap({ children }: { children: ReactNode }) {
    return (
      <TelemetryProvider client={client} store={store}>
        <MissionProfilesProvider service={svc}>
          {children}
        </MissionProfilesProvider>
      </TelemetryProvider>
    );
  }
  render(
    <Wrap>
      <SceneSwitchPrompt dashboard={dashboard} />
    </Wrap>,
  );
  return {
    svc,
    ascent,
    emitScene: (scene: string) => {
      act(() => {
        transport.emit("spaceCenter.scene", { scene });
        store.beginFrame();
      });
    },
  };
}

describe("SceneSwitchPrompt", () => {
  it("does not prompt when a reload reads Unknown and then the bound scene", () => {
    const fixture = setup();

    fixture.emitScene("Flight");

    expect(screen.queryByRole("status")?.textContent ?? "").toBe("");
  });

  it("prompts, naming the scene, on a real change into a bound scene", () => {
    const fixture = setup();

    fixture.emitScene("SpaceCenter");
    fixture.emitScene("Flight");

    expect(screen.getByText("Now in flight: switch to Ascent?")).toBeTruthy();
  });

  it("makes the bound layout current when the prompt is accepted", () => {
    const fixture = setup();
    fixture.emitScene("SpaceCenter");
    fixture.emitScene("Flight");

    fireEvent.click(
      screen.getByRole("button", { name: "Switch to layout Ascent" }),
    );

    expect(fixture.svc.getCurrentId()).toBe(fixture.ascent.id);
  });

  it("does not prompt for a layout that is already current", () => {
    const fixture = setup();
    fixture.svc.setCurrent(fixture.ascent.id);

    fixture.emitScene("SpaceCenter");
    fixture.emitScene("Flight");

    expect(
      screen.queryByRole("button", { name: /Switch to layout/ }),
    ).toBeNull();
  });

  it("opens the auto-switch layout for the scene a screen with no current layout starts in", () => {
    const fixture = setup();
    fixture.svc.update(fixture.ascent.id, { autoSwitch: true });

    fixture.emitScene("Flight");

    expect(fixture.svc.getCurrentId()).toBe(fixture.ascent.id);
  });

  it("keeps the current layout when the screen starts in a bound scene", () => {
    const fixture = setup();
    fixture.svc.update(fixture.ascent.id, { autoSwitch: true });
    const mine = fixture.svc.save("Mine", ITEMS, LAYOUT);
    fixture.svc.setCurrent(mine.id);

    fixture.emitScene("Flight");

    expect(fixture.svc.getCurrentId()).toBe(mine.id);
  });
  describe("a reload at the Space Center on a layout made for flight", () => {
    it("offers the Space Center layout once, without switching to it", () => {
      const fixture = setup();
      const base = fixture.svc.save("Base", ITEMS, LAYOUT, ["SpaceCenter"]);
      fixture.svc.setCurrent(fixture.ascent.id);

      fixture.emitScene("SpaceCenter");

      expect(
        screen.getByText("Now at the Space Center: switch to Base?"),
      ).toBeTruthy();
      expect(fixture.svc.getCurrentId()).toBe(fixture.ascent.id);
      fixture.emitScene("SpaceCenter");
      expect(
        screen.getAllByRole("button", { name: /Switch to layout/ }),
      ).toHaveLength(1);
      expect(base.id).not.toBe(fixture.ascent.id);
    });

    it("does not switch automatically when the Space Center layout is not set to", () => {
      const fixture = setup();
      fixture.svc.save("Base", ITEMS, LAYOUT, ["SpaceCenter"]);
      fixture.svc.setCurrent(fixture.ascent.id);

      fixture.emitScene("SpaceCenter");

      expect(fixture.svc.getCurrentId()).toBe(fixture.ascent.id);
    });

    it("stays quiet for a manual layout bound to no scene", () => {
      const fixture = setup();
      fixture.svc.save("Base", ITEMS, LAYOUT, ["SpaceCenter"]);
      const mine = fixture.svc.save("Mine", ITEMS, LAYOUT);
      fixture.svc.setCurrent(mine.id);

      fixture.emitScene("SpaceCenter");

      expect(
        screen.queryByRole("button", { name: /Switch to layout/ }),
      ).toBeNull();
    });
  });
});

describe("SceneSwitchPrompt with the default layouts 1.0 saved", () => {
  const current = (svc: MissionProfilesService) => svc.getCurrent()?.name;

  it("follows the game into the Editor and back", () => {
    const fixture = setup(oneOhDefaults());

    fixture.emitScene("SpaceCenter");
    fixture.emitScene("Editor");
    expect(current(fixture.svc)).toBe("Planning");
    expect(fixture.svc.getCurrent()?.entersMode).toBe("planning");

    fixture.emitScene("SpaceCenter");
    expect(current(fixture.svc)).toBe("Space Center");
  });

  it("asks first where the Space Center layout was set to ask", () => {
    const fixture = setup(oneOhDefaults({ autoSwitch: undefined }));

    fixture.emitScene("SpaceCenter");
    fixture.emitScene("Editor");

    expect(
      screen.getByText("Now in the Editor: switch to Planning?"),
    ).toBeTruthy();
    expect(current(fixture.svc)).toBe("Space Center");
  });

  it("leaves the Editor to a layout already made for it, adding none", () => {
    const storage = oneOhDefaults();
    const seeded = new MissionProfilesService("main", memoryStorage());
    const mine = seeded.save("VAB", ITEMS, LAYOUT, ["Editor"], true);
    const stored = JSON.parse(
      storage.getItem("gonogo.missionProfiles.main") as string,
    );
    storage.setItem(
      "gonogo.missionProfiles.main",
      JSON.stringify([...stored, { ...mine, updatedAt: 0 }]),
    );
    const fixture = setup(storage);

    fixture.emitScene("SpaceCenter");
    fixture.emitScene("Editor");

    expect(current(fixture.svc)).toBe("VAB");
    expect(fixture.svc.list()).toHaveLength(3);
  });

  it("changes a saved set once, so an Editor binding made afterwards stays", () => {
    const storage = oneOhDefaults();
    const first = new MissionProfilesService("main", storage);
    first.remove(first.findForScene("Editor")?.id as string);
    first.update("sc", {
      sceneBindings: ["SpaceCenter", "TrackingStation", "Editor"],
    });

    const again = new MissionProfilesService("main", storage);

    expect(again.findForScene("Editor")?.id).toBe("sc");
    expect(again.list()).toHaveLength(2);
  });

  it.each([
    ["renamed", { name: "Base" }],
    ["bound to other scenes", { sceneBindings: ["SpaceCenter", "Editor"] }],
  ])("keeps a Space Center layout the operator %s as it is", (_, change) => {
    const svc = new MissionProfilesService("main", oneOhDefaults(change));

    expect(svc.findForScene("Editor")?.id).toBe("sc");
    expect(svc.list()).toHaveLength(2);
  });
});

describe("SceneSwitchPrompt log", () => {
  const entries: LogEntry[] = [];
  const transport: LogTransport = {
    send: (batch) => {
      entries.push(...batch);
    },
  };
  beforeEach(() => {
    entries.length = 0;
    logger.setEnabled(true);
    logger.addTransport(transport);
  });
  afterEach(() => {
    logger.setEnabled(false);
    logger.removeTransport(transport);
  });
  const lines = () =>
    entries
      .filter((e) => e.tag === "scene-follow" && e.level === "info")
      .map((e) => e.message);

  it("writes one line for each scene arrived at, saying what was decided", () => {
    const fixture = setup();
    fixture.svc.save("Base", ITEMS, LAYOUT, ["SpaceCenter"]);

    fixture.emitScene("Editor");
    fixture.emitScene("SpaceCenter");
    fixture.emitScene("Flight");
    fixture.svc.update(fixture.ascent.id, { autoSwitch: true });
    fixture.emitScene("TrackingStation");
    fixture.emitScene("Flight");

    expect(lines()).toEqual([
      expect.stringContaining(
        "arrived at Editor: no layout bound, first scene, no current layout",
      ),
      expect.stringContaining(
        'arrived at SpaceCenter: matched layout "Base" (auto-switch off), prompt shown',
      ),
      expect.stringContaining(
        'arrived at Flight: matched layout "Ascent" (auto-switch off), prompt shown',
      ),
      expect.stringContaining(
        "arrived at TrackingStation: no layout bound, nothing to do",
      ),
      expect.stringContaining(
        'arrived at Flight: matched layout "Ascent" (auto-switch on), switched',
      ),
    ]);
  });
});
