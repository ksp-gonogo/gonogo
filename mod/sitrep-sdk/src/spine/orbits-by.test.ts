import { afterEach, describe, expect, it } from "vitest";
import { orbitsBy, orbitsBySentence, setOrbitsBy } from "./path-source";
import { bodiesNotYetPlaced, waitingForPath } from "./provider-declines";

afterEach(() => setOrbitsBy(undefined));

describe("what a sentence calls whatever works out orbits", () => {
  it("is the game until an Uplink's name is given", () => {
    expect(orbitsBy()).toBe("the game");
    expect(orbitsBySentence()).toBe("The game");
  });

  it("is the Uplink's name once given, in the middle of a sentence and opening one", () => {
    setOrbitsBy("Orbit Lab");

    expect(orbitsBy()).toBe("Orbit Lab");
    expect(orbitsBySentence()).toBe("Orbit Lab");
  });

  it("is spoken by the waiting lines when they are built", () => {
    expect(waitingForPath().note).toBe("Waiting for the game's path.");
    setOrbitsBy("Orbit Lab");

    expect(waitingForPath().note).toBe("Waiting for Orbit Lab's path.");
    expect(bodiesNotYetPlaced().note).toBe(
      "Waiting for Orbit Lab to place the bodies.",
    );
  });
});
