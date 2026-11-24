import fixture from "./__fixtures__/far-part-sets.json";
import { LiveCraft } from "./liveCraft";
import { recordedCraft } from "./test/fixtures";

/*
 * The FAR Uplink publishes one aero table per arrangement of attached parts
 * and the prediction picks a table by the parts still attached. Both sides
 * must name the same arrangements, so each walks the same craft here and in
 * the Uplink's tests.
 */
const partSetKey = (ids: readonly string[]) => [...ids].sort().join(",");

describe("the arrangements of parts a craft flies in", () => {
  it("are the ones the FAR Uplink samples a table for", () => {
    const base = recordedCraft().craft;
    const template = base.parts[0];
    const craft = {
      ...base,
      rootPartId: fixture.parts[0].id,
      parts: fixture.parts.map((p) => ({
        ...template,
        id: p.id,
        parentId: p.parentId,
        stage: p.stage,
        decoupler: "decoupler" in p ? p.decoupler : undefined,
        launchClamp: undefined,
      })),
    };
    const live = new LiveCraft(craft);
    const seen: string[] = [];
    const note = () => {
      const key = partSetKey(live.aeroParts().map((s) => s.part.id));
      if (seen[seen.length - 1] !== key) seen.push(key);
    };
    note();
    while (live.fireStage()) note();
    expect(seen).toEqual(fixture.configurations.map(partSetKey));
  });
});
