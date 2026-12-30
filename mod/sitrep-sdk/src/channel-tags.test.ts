import { describe, expect, it } from "vitest";
import { GENERATED_CONTRACT_TAGS } from "./__generated__/units";
import {
  channelKindOf,
  readDeclaredSampleKinds,
  sampleKindOf,
} from "./channel-tags";
import {
  clearRegisteredContractTags,
  registerContractTags,
} from "./contract-tags";
import { TimelineStore } from "./spine/timeline-store";
import { ViewClock } from "./spine/view-clock";
import { makeMeta } from "./testing/stub-transport";
import { registerTopicUnits } from "./units";

function store() {
  return new TimelineStore(
    new ViewClock({
      nowWall: () => 0,
      warpRate: () => 1,
      delaySeconds: () => 0,
    }),
  );
}

describe("a value's sample kind", () => {
  it("is the channel's own where nothing nearer declares one", () => {
    expect(sampleKindOf("vessel.flight", ["altitudeAsl"])).toBe("continuous");
    expect(sampleKindOf("career.status")).toBe("discrete");
    expect(sampleKindOf("crash.lastCrash")).toBe("event");
  });

  it("takes a value's own declaration over its channel's", () => {
    expect(sampleKindOf("vessel.propulsion", ["dryMass"])).toBe("discrete");
    expect(sampleKindOf("vessel.propulsion", ["totalMass"])).toBe("continuous");
  });

  it("finds a declaration made under a list, at any index", () => {
    expect(sampleKindOf("comms.path", ["hops", "0", "strength"])).toBe(
      "continuous",
    );
    expect(sampleKindOf("comms.path", ["hops", "3", "distanceMeters"])).toBe(
      "continuous",
    );
    expect(sampleKindOf("comms.path", ["hops"])).toBe("discrete");
  });

  it("holds a flag, an id, a name or an instant whatever its channel says", () => {
    expect(sampleKindOf("vessel.thermal", ["anyEnginesOverheating"])).toBe(
      "discrete",
    );
    expect(sampleKindOf("vessel.thermal", ["heatShieldTemp"])).toBe(
      "continuous",
    );
  });

  it("is an event everywhere inside an event channel", () => {
    expect(sampleKindOf("crash.lastCrash", ["ut"])).toBe("event");
  });

  it("is continuous for a channel nobody declares", () => {
    expect(sampleKindOf("nobody.declares.this")).toBe("continuous");
  });

  it("is continuous for every value a declared model moves continuously, and discrete for every stepped one", () => {
    // A model carries a continuous value across the gap between samples, which only a continuous value has.
    // A stepped value changes only at a boundary the sample states, so it must be held, never blended.
    for (const row of GENERATED_CONTRACT_TAGS.reckonable) {
      const path = row.field
        .split(".")
        .map((part) => (part === "*" ? "0" : part));
      expect({
        row: `${row.topic} ${row.field}`,
        kind: sampleKindOf(row.topic, path),
      }).toEqual({
        row: `${row.topic} ${row.field}`,
        kind:
          "carried" in row && row.carried === "stepped"
            ? "discrete"
            : "continuous",
      });
    }
  });

  it("declares the body an orbit is about, a count of stages and a mass without propellant as stepped", () => {
    expect(
      GENERATED_CONTRACT_TAGS.reckonable
        .filter((row) => "carried" in row && row.carried === "stepped")
        .map((row) => `${row.topic} ${row.field}`),
    ).toEqual([
      "dv.summary stageCount",
      "vessel.orbit referenceBodyIndex",
      "vessel.propulsion dryMass",
    ]);
  });
});

describe("the mod's roster of kinds", () => {
  const roster = {
    sampleKinds: {
      topics: { "acme.level": "discrete", "vessel.flight": "discrete" },
      prefixes: { "acme.notices.": "event" },
    },
  };

  it("is read off system.uplinks, prefixes covering their namespace", () => {
    const declared = readDeclaredSampleKinds(roster);
    expect(channelKindOf("acme.level", declared)).toBe("discrete");
    expect(channelKindOf("acme.notices.alpha", declared)).toBe("event");
    expect(readDeclaredSampleKinds({})).toBeUndefined();
  });

  it("outranks the generated table once it has arrived", () => {
    const declared = readDeclaredSampleKinds(roster);
    expect(channelKindOf("vessel.flight")).toBe("continuous");
    expect(channelKindOf("vessel.flight", declared)).toBe("discrete");
  });

  it("reaches a store's answer for a field through the roster it ingested", () => {
    const s = store();
    expect(s.tagsOf("vessel.propulsion.dryMass").kind).toBe("discrete");
    s.ingest("system.uplinks", {
      validAt: 1,
      payload: { uplinks: [], ...roster },
      meta: makeMeta({ validAt: 1, deliveredAt: 1 }),
      epoch: 0,
    });
    expect(s.tagsOf("acme.notices.alpha").kind).toBe("event");
  });
});

describe("a store's tags for a key", () => {
  it("names the models declared on a field, and every model for a whole Topic", () => {
    const s = store();
    expect(
      s.tagsOf("vessel.flight.altitudeAsl").reckonable.map((row) => row.basis),
    ).toEqual(["kepler-propagation", "live-run", "rate-integration"]);
    expect(s.tagsOf("vessel.flight.externalTemperature").reckonable).toEqual(
      [],
    );
    expect(s.tagsOf("vessel.flight").reckonable.length).toBeGreaterThan(3);
  });

  it("answers a key asked again with the answer it already worked out", () => {
    const s = store();
    expect(s.tagsOf("vessel.flight.altitudeAsl")).toBe(
      s.tagsOf("vessel.flight.altitudeAsl"),
    );
  });

  it("works the answer out again once a contract registers its tags", () => {
    const s = store();
    expect(s.tagsOf("acme.gauge.level").kind).toBe("continuous");
    registerContractTags("acme", {
      topics: { "acme.gauge": { level: { kind: "discrete" } } },
    });
    try {
      expect(s.tagsOf("acme.gauge.level").kind).toBe("discrete");
    } finally {
      clearRegisteredContractTags();
    }
    expect(s.tagsOf("acme.gauge.level").kind).toBe("continuous");
  });

  it("works the answer out again once a Topic's units are registered", () => {
    const s = store();
    expect(s.tagsOf("acme.tank.name").kind).toBe("continuous");
    registerTopicUnits("acme.tank", { name: "text" });
    expect(s.tagsOf("acme.tank.name").kind).toBe("discrete");
  });

  it("works the answer out again once the mod's roster of kinds arrives", () => {
    const s = store();
    expect(s.tagsOf("acme.notices.alpha").kind).toBe("continuous");
    s.ingest("system.uplinks", {
      validAt: 1,
      payload: {
        uplinks: [],
        sampleKinds: { topics: {}, prefixes: { "acme.notices.": "event" } },
      },
      meta: makeMeta({ validAt: 1, deliveredAt: 1 }),
      epoch: 0,
    });
    expect(s.tagsOf("acme.notices.alpha").kind).toBe("event");
  });
});
