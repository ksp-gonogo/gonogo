import { value } from "@ksp-gonogo/sitrep-sdk";
import { declareTestReckonable } from "@ksp-gonogo/sitrep-sdk/testing";
import { describe, expect, it } from "vitest";
import { registerLegacyCoreReckoners } from "./legacy-reckoners";
import {
  clearReckoners,
  registerCoreReckoners,
  registerReckoner,
} from "./reckoners";
import { makeMeta } from "./stub-transport";
import type { TimelinePoint } from "./timeline";
import { TimelineStore } from "./timeline-store";
import { ViewClock } from "./view-clock";

function point<Payload = number>(
  validAt: number,
  payload: Payload | null,
): TimelinePoint<Payload> {
  return {
    validAt,
    payload,
    meta: makeMeta({ validAt, deliveredAt: validAt }),
    epoch: 0,
  };
}

function store(): TimelineStore {
  return new TimelineStore(
    new ViewClock({ delaySeconds: () => 0, warpRate: () => 1 }),
  );
}

/**
 * The fixture topic is `trackingStation.bodies`, which the contract declares nothing
 * reckonable on, and that is deliberate: these tests are about the store's
 * identity, staleness and tombstone mechanics, and a topic carrying a
 * `[SitrepReckonable]` mark answers its value-bearing `"none"` arms with a
 * `declined` that would appear in every shape assertion below without being
 * what any of them is asking about. The decline has its own describe block.
 *
 * It was `vessel.orbit` until 2026-09-16, when that topic was marked so its
 * conic could refuse reachably. `trackingStation.bodies` is a better fixture than
 * "whatever is unmarked today": it is a catalogue rather than a reading of
 * anything, so there is nothing for a model to move and nothing should ever
 * mark it.
 *
 * **If #312 lands**, registering a model on an unmarked topic may be refused
 * outright, and this file is one of the places that will notice: it wants a
 * topic that is unmarked and unmodelled, which is what this one is.
 */
describe("TimelineStore.sampleReading", () => {
  it("returns the SAME object for repeat reads within one frame", () => {
    // `useSyncExternalStore` compares snapshots by reference, so a reading
    // rebuilt on every getSnapshot call is an infinite render loop, not merely
    // a wasted allocation. This is the property that makes the union usable
    // from a hook at all.
    const s = store();
    s.ingest("trackingStation.bodies", point(10, 5));
    s.beginFrame();

    const first = s.sampleReading("trackingStation.bodies");
    const second = s.sampleReading("trackingStation.bodies");
    expect(second).toBe(first);
  });

  it("builds a fresh reading once the frame advances", () => {
    const s = store();
    s.ingest("trackingStation.bodies", point(10, 5));
    s.beginFrame();
    const first = s.sampleReading("trackingStation.bodies");

    s.ingest("trackingStation.bodies", point(11, 6));
    s.beginFrame();
    const second = s.sampleReading("trackingStation.bodies");

    expect(second).not.toBe(first);
    expect(second).toEqual({
      state: "observed",
      reckoning: { status: "none" },
      value: 6,
      atUt: value("ut", 11),
    });
  });

  it("agrees with the value and status reads for the same frame", () => {
    const s = store();
    s.ingest("trackingStation.bodies", point(10, 5));
    s.beginFrame();

    const frame = s.currentFrame();
    expect(s.sampleReading("trackingStation.bodies", frame)).toEqual({
      state: "observed",
      reckoning: { status: "none" },
      value: s.sample<number>("trackingStation.bodies", frame)?.payload,
      atUt: value("ut", 10),
    });
    expect(s.sampleStatus("trackingStation.bodies", frame)).toBe("live");
  });

  it("is pending for a topic that has never produced a point", () => {
    const s = store();
    s.beginFrame();
    expect(s.sampleReading("trackingStation.bodies")).toEqual({
      state: "pending",
      reckoning: { status: "none" },
    });
  });

  it("reports the link going down as stale, keeping the last value", () => {
    const s = store();
    s.ingest("trackingStation.bodies", point(10, 5));
    s.beginFrame();
    expect(s.sampleReading("trackingStation.bodies")).toEqual({
      state: "observed",
      reckoning: { status: "none" },
      value: 5,
      atUt: value("ut", 10),
    });

    s.setTransportConnected(false);
    s.beginFrame();
    expect(s.sampleReading("trackingStation.bodies")).toEqual({
      state: "held",
      reckoning: { status: "none" },
      grade: "disconnected",
      value: 5,
      asOfUt: value("ut", 10),
    });
  });

  it("reports a tombstone as a confirmed absence, with its own age", () => {
    const s = store();
    s.ingest("trackingStation.bodies", point(10, null));
    s.beginFrame();
    expect(s.sampleReading("trackingStation.bodies")).toEqual({
      state: "absent",
      reckoning: { status: "none" },
      atUt: value("ut", 10),
    });
  });
});

/**
 * A topic the contract declares reckonable is the one place `reckoning: { status: "none" }`
 * on a value-bearing arm is not the honest default. The mark promises the wire
 * carries the model's inputs, so nothing answering is a specific refusal, and
 * the refusal names the input in the contract's own spelling.
 */
describe("TimelineStore.sampleReading, on a declared-reckonable topic", () => {
  it("names the declared input that never arrived", () => {
    registerLegacyCoreReckoners();
    // vessel.target.relativePosition is declared linear-dead-reckoning from `relativeVelocity`, which this payload does not carry.
    const s = store();
    s.ingest(
      "vessel.target",
      point<Record<string, unknown>>(10, { name: "Mun Station" }),
    );
    s.beginFrame();

    expect(s.sampleReading("vessel.target").reckoning).toMatchObject({
      status: "declined",
      declined: { reason: "input-absent", input: "relativeVelocity" },
    });
  });

  it("spells a cross-topic input the way the contract does", () => {
    /*
     * vessel.flight.altitudeAsl declares @vessel.orbit and @trackingStation.bodies, and
     * the @ is what a widget renders: the string the operator sees and the
     * string the contract carries are the same string.
     */
    registerLegacyCoreReckoners();
    const s = store();
    s.ingest("vessel.flight", point<Record<string, unknown>>(10, {}));
    s.beginFrame();

    expect(s.sampleReading("vessel.flight").reckoning).toMatchObject({
      status: "declined",
      declined: { reason: "input-absent", input: "@vessel.orbit" },
    });
  });

  it("says the model is missing when nothing is registered to run", () => {
    // The distinction the reason vocabulary exists for: an input that never
    // arrived is a data problem an operator can wait out, and a model nobody
    // registered is not. Reporting the second as the first would send them
    // looking for a channel that is already flowing.
    //
    // Core registers a vanilla for every marked Topic, so the registry is
    // cleared here to reach the branch at all: what it now describes is a build
    // that dropped core's reckoner module, not the normal case.
    clearReckoners();
    const s = store();
    s.ingest(
      "vessel.dock",
      point<Record<string, unknown>>(10, {
        relativePosition: { x: 1 },
        relativeVelocity: { x: 1 },
        ownPortRight: { x: 1 },
        ownPortUp: { x: 1 },
        ownPortForward: { x: 1 },
        targetPortForward: { x: 1 },
        targetLoaded: true,
        targetSasOn: true,
        targetSasMode: 0,
        targetTranslating: false,
      }),
    );
    s.beginFrame();

    expect(s.sampleReading("vessel.dock").reckoning).toMatchObject({
      status: "declined",
      declined: { reason: "model-inapplicable" },
    });
    registerCoreReckoners();
  });

  it("leaves a topic the contract declares nothing about untouched", () => {
    const s = store();
    s.ingest("trackingStation.bodies", point(10, 5));
    s.beginFrame();

    expect(s.sampleReading("trackingStation.bodies")).not.toHaveProperty(
      "declined",
    );
  });

  it("leaves it untouched even when a registered model declines on it", () => {
    /*
     * A reckoner is registered by topic STRING and an Uplink may put one on any
     * topic, so the declaration check has to cover the registered decline too.
     * `vessel.orbit` is typed `Reading`, which carries no `declined` member on
     * any arm, and attaching one there is a reason no caller can reach: the
     * silent drop the decline exists to end, wearing the decline's own clothes.
     */
    clearReckoners();
    declareTestReckonable("trackingStation.bodies", "some-uplink");
    registerReckoner("trackingStation.bodies", "some-uplink", {
      deps: [],
      reckon: () => ({ declined: { reason: "model-inapplicable" as const } }),
    });
    const s = store();
    s.ingest("trackingStation.bodies", point(10, 5));
    s.beginFrame();

    expect(s.sampleReading("trackingStation.bodies")).not.toHaveProperty(
      "declined",
    );
    clearReckoners();
    registerCoreReckoners();
  });

  it("rebuilds the reading when a missing input arrives", () => {
    // The decline is a function of ANOTHER topic's data, so freezing a reading
    // on its own point identity alone would hold "no orbit yet" through the
    // frame the orbit lands on.
    registerLegacyCoreReckoners();
    const s = store();
    s.ingest("vessel.flight", point<Record<string, unknown>>(10, {}));
    s.beginFrame();
    const before = s.sampleReading("vessel.flight");

    s.ingest("vessel.orbit", point<Record<string, unknown>>(10, { mu: 1 }));
    s.beginFrame();
    const after = s.sampleReading("vessel.flight");

    expect(after).not.toBe(before);
    expect(after.reckoning).toMatchObject({
      status: "declined",
      declined: { reason: "input-absent", input: "@trackingStation.bodies" },
    });
  });
});
