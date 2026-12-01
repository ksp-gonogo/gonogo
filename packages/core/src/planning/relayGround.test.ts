// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { ContactRelay } from "./commsContacts";
import type { TerrainSource } from "./planningRun";
import { relayGround } from "./relayGround";

const rover = (id: string, about = "Kerbin"): ContactRelay => ({
  id: `vessel:${id}`,
  name: id,
  about,
  surface: { latitude: -0.1, longitude: id === "a" ? -74 : -75 },
});

/* A terrain source that counts its asks and answers each place from `at`, by longitude. */
function counted(at: Record<number, number | undefined>) {
  const asks: { body: string; points: number }[] = [];
  const source: TerrainSource = {
    label: "terrain",
    heights: async (body, points) => {
      asks.push({ body, points: points.length });
      return points.map((p) => at[p.longitude]);
    },
  };
  return { asks, source };
}

describe("the ground under a craft resting on a body", () => {
  it("asks the terrain once for every resting craft on a body, and places each at the height it answers", async () => {
    const { asks, source } = counted({ [-74]: 68, [-75]: 120 });
    const ground = relayGround(source);
    const relays = [
      rover("a"),
      rover("b"),
      {
        id: "vessel:s",
        name: "s",
        about: "Kerbin",
        surface: { latitude: 1, longitude: 1, altitude: 0 },
      },
    ];
    await ground.ask(relays);
    expect(asks).toEqual([{ body: "Kerbin", points: 2 }]);
    expect(ground.placed(relays).map((r) => r.surface?.altitude)).toEqual([
      68, 120, 0,
    ]);
    await ground.ask(relays);
    expect(asks).toHaveLength(1);
  });

  it("leaves a craft the terrain gives no height for without one, so a link through it stays not known", async () => {
    const { source } = counted({ [-74]: 68 });
    const ground = relayGround(source);
    const relays = [rover("a"), rover("b")];
    await ground.ask(relays);
    expect(ground.placed(relays)[1].surface).toEqual({
      latitude: -0.1,
      longitude: -75,
    });
    const none = relayGround(undefined);
    await none.ask(relays);
    expect(none.placed(relays)).toEqual(relays);
  });
});
