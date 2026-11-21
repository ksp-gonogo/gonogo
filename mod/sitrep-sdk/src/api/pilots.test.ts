import { afterEach, describe, expect, it } from "vitest";
import {
  clearPilots,
  getPilots,
  onPilotsChange,
  type PilotDefinition,
  registerPilot,
} from "./pilots";

const pilot = (id: string): PilotDefinition<readonly []> => ({
  id,
  steps: ["x.ascent"],
  module: { url: "blob:pilot", export: "pilot" },
  deps: [],
  settings: () => ({ id }),
});

describe("the pilot registry", () => {
  afterEach(() => clearPilots());

  it("keeps each pilot in the order registered, and tells a listener of each change", () => {
    const heard: number[] = [];
    const stop = onPilotsChange(() => heard.push(getPilots().length));
    registerPilot(pilot("a"));
    registerPilot(pilot("b"));
    expect(getPilots().map((p) => p.id)).toEqual(["a", "b"]);
    clearPilots();
    stop();
    registerPilot(pilot("c"));
    expect(heard).toEqual([1, 2, 0]);
  });

  it("ignores the same definition registered again, and refuses another under a taken id", () => {
    const a = pilot("a");
    registerPilot(a);
    registerPilot(a);
    expect(getPilots()).toHaveLength(1);
    expect(() => registerPilot(pilot("a"))).toThrow(
      'Pilot "a" is already registered',
    );
  });

  it("builds a pilot's settings from the Topics it reads", () => {
    registerPilot(pilot("a"));
    expect(getPilots()[0].settings({} as never)).toEqual({ id: "a" });
  });

  it("takes a pilot's module from the source the bundle built for its id", () => {
    const slot = globalThis as {
      __GONOGO_PILOT_SOURCES__?: Record<string, string>;
    };
    slot.__GONOGO_PILOT_SOURCES__ = { built: "export const pilot = 1;" };
    try {
      registerPilot({ ...pilot("built"), module: { export: "pilot" } });
      const { url, export: name } = getPilots()[0].module;
      expect(name).toBe("pilot");
      expect(url).toMatch(/^(blob:|data:text\/javascript)/);
    } finally {
      delete slot.__GONOGO_PILOT_SOURCES__;
    }
  });

  it("gives a pilot with no built module a url that fails with the reason", async () => {
    registerPilot({ ...pilot("unbuilt"), module: { export: "pilot" } });
    const { url } = getPilots()[0].module;
    expect(await (await fetch(url)).text()).toContain("gonogo.pilots");
  });
});
