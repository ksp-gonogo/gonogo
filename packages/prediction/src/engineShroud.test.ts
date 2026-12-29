import { cubeOf } from "./aero/stock";
import { LiveCraft } from "./liveCraft";
import { twoStageCraft } from "./test/fixtures";
import type { CraftPart, DragCube, PredictionCraft } from "./types";

const SHROUDED: DragCube = {
  area: [2.111, 2.111, 1.225, 1.225, 2.111, 2.111],
  drag: [0.7825, 0.783, 0.9363, 0.8691, 0.7789, 0.7791],
  depth: [0.7082, 0.7082, 0.2294, 1.554, 0.7082, 0.7082],
};
const BARE: DragCube = {
  area: [0.9307, 0.9307, 1.213, 1.213, 1.142, 1.142],
  drag: [0.7168, 0.7145, 0.9359, 0.8416, 0.7373, 0.7378],
  depth: [1.029, 0.7278, 0.1939, 1.609, 0.7222, 0.7278],
};

/** The recorded two-stage craft, with its upper engine in a shroud that stands on the decoupler below it. */
function shrouded(shroud: Partial<NonNullable<CraftPart["shroud"]>> = {}) {
  const craft = twoStageCraft().craft;
  const separator = craft.parts.find((p) => p.name === "Decoupler.1");
  const upper = craft.parts.find((p) => p.id === separator?.parentId);
  if (!separator || !upper?.engine)
    throw new Error("the fixture has no engine over a decoupler");
  const engine: CraftPart = {
    ...upper,
    dragCube: SHROUDED,
    shroud: {
      bareDragCube: BARE,
      belowPartId: separator.id,
      jettisonedByStage: true,
      ...shroud,
    },
  };
  const changed: PredictionCraft = {
    ...craft,
    parts: craft.parts.map((p) => (p === upper ? engine : p)),
  };
  return { craft: changed, engine, separator };
}

function engineCube(live: LiveCraft, id: string): DragCube | undefined {
  const state = live.aeroParts().find((s) => s.part.id === id);
  if (!state) throw new Error("the engine has left the craft");
  return cubeOf(state);
}

function fireTo(live: LiveCraft, stage: number): void {
  while (live.stage > stage) live.fireStage();
}

describe("an engine's shroud", () => {
  it("keeps its drag until the part below separates, then leaves the bare engine's", () => {
    const { craft, engine, separator } = shrouded({ jettisonedByStage: false });
    const live = new LiveCraft(craft);
    fireTo(live, separator.stage + 1);
    expect(engineCube(live, engine.id)).toBe(SHROUDED);
    const before = live.shapeVersion;
    live.fireStage();
    expect(engineCube(live, engine.id)).toBe(BARE);
    expect(live.shapeVersion).toBeGreaterThan(before);
  });

  it("comes off as the engine's own stage fires, with the part below still there", () => {
    const { craft, engine } = shrouded({ belowPartId: undefined });
    const live = new LiveCraft(craft);
    fireTo(live, engine.stage + 1);
    expect(engineCube(live, engine.id)).toBe(SHROUDED);
    const before = live.shapeVersion;
    live.fireStage();
    expect(engineCube(live, engine.id)).toBe(BARE);
    expect(live.shapeVersion).toBeGreaterThan(before);
  });

  it("stays on a craft where neither happens", () => {
    const { craft, engine } = shrouded({
      belowPartId: undefined,
      jettisonedByStage: false,
    });
    const live = new LiveCraft(craft);
    fireTo(live, 0);
    expect(engineCube(live, engine.id)).toBe(SHROUDED);
  });

  it("leaves an engine with no bare drag given as it was", () => {
    const { craft, engine, separator } = shrouded();
    const { shroud: _, ...plain } = engine;
    const live = new LiveCraft({
      ...craft,
      parts: craft.parts.map((p) => (p === engine ? plain : p)),
    });
    fireTo(live, separator.stage);
    expect(engineCube(live, engine.id)).toBe(SHROUDED);
  });

  it("is off in a copy of a craft that has lost it", () => {
    const { craft, engine, separator } = shrouded();
    const live = new LiveCraft(craft);
    fireTo(live, separator.stage);
    expect(engineCube(new LiveCraft(live), engine.id)).toBe(BARE);
  });
});
