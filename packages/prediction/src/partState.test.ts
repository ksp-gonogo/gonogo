import { describe, expect, it } from "vitest";
import { PartState } from "./partState";

const lamp = {
  id: "lamp",
  partId: "7",
  label: "Floodlight",
  initially: false,
  actions: [
    { label: "Toggle Light", sets: "toggle" as const },
    { label: "Turn Light On", sets: "on" as const },
    { label: "Turn Light Off", sets: "off" as const },
  ],
};
const unknown = { id: "scanner", partId: "9", label: "Radar" };

describe("the state of the craft's devices", () => {
  it("starts as the craft has each device and never takes an unknown one as on or off", () => {
    const state = new PartState([
      lamp,
      { ...lamp, id: "on", initially: true },
      unknown,
    ]);
    expect(state.state("lamp")).toBe(false);
    expect(state.state("on")).toBe(true);
    expect(state.state("scanner")).toBeUndefined();
    expect(state.gate("lamp")).toBe(0);
    expect(state.gate("on")).toBe(1);
    expect(state.gate("scanner")).toBe(0);
    expect(state.gate(undefined)).toBe(1);
  });

  it("is set by id and says so for an id nothing declared", () => {
    const state = new PartState([lamp, unknown]);
    expect(state.set("scanner", true)).toBe(true);
    expect(state.gate("scanner")).toBe(1);
    expect(state.set("nothing", true)).toBe(false);
  });

  it("leaves an unknown device unknown through a toggle", () => {
    const state = new PartState([lamp, unknown]);
    state.toggle("lamp");
    state.toggle("scanner");
    expect(state.state("lamp")).toBe(true);
    expect(state.state("scanner")).toBeUndefined();
  });

  it("applies a part action by label to the switches of that part only", () => {
    const state = new PartState([lamp, { ...lamp, id: "other", partId: "8" }]);
    expect(state.act("7", "Turn Light On")).toEqual(["lamp"]);
    expect(state.state("lamp")).toBe(true);
    expect(state.state("other")).toBe(false);
    expect(state.act("7", "Toggle Light")).toEqual(["lamp"]);
    expect(state.state("lamp")).toBe(false);
    expect(state.act("7", "Something Else")).toEqual([]);
  });

  it("says which devices stopped themselves for want of a resource, so a pilot reads them as starved rather than switched off", () => {
    const state = new PartState([
      {
        ...unknown,
        initially: true,
        stopsWhenShort: {
          resource: "ElectricCharge",
          stopsAtOrBelow: 0,
          restartsAtShare: 0.1,
        },
      },
      lamp,
    ]);
    state.applyShortage("scanner", 0, 100);
    const read = Object.fromEntries(state.snapshot().map((d) => [d.id, d]));
    expect(read.scanner).toMatchObject({ on: false, stoppedItself: true });
    expect(read.lamp).not.toHaveProperty("stoppedItself");
  });

  it("forgets a device that stopped itself, so it is no longer read as stopped for want of a resource", () => {
    const state = new PartState([
      {
        ...unknown,
        initially: true,
        stopsWhenShort: {
          resource: "ElectricCharge",
          stopsAtOrBelow: 0,
          restartsAtShare: 0.1,
        },
      },
    ]);
    state.applyShortage("scanner", 0, 100);
    expect(state.stoppedItself("scanner")).toBe(true);
    state.forgetDevice("scanner");
    expect(state.stoppedItself("scanner")).toBe(false);
    expect(state.snapshot()[0]).not.toHaveProperty("stoppedItself");
  });

  it("forgets one device by id and leaves the others on its part", () => {
    const state = new PartState([
      lamp,
      { ...lamp, id: "lamp2", initially: true },
    ]);
    expect(state.forgetDevice("lamp")).toBe(true);
    expect(state.state("lamp")).toBeUndefined();
    expect(state.state("lamp2")).toBe(true);
    expect(state.forgetDevice("nothing")).toBe(false);
  });

  it("is one device when two models declare it by the same id, adding what the second names, and not known where they disagree on the start", () => {
    const state = new PartState([
      {
        id: "d",
        partId: "1",
        label: "Scanner",
        initially: true,
        actions: [{ label: "Start", sets: "on" }],
      },
      {
        id: "d",
        partId: "1",
        label: "Scanner",
        initially: true,
        actions: [{ label: "Stop", sets: "off" }],
      },
      { id: "e", partId: "1", label: "Other", initially: true },
      { id: "e", partId: "1", label: "Other", initially: false },
      { id: "f", partId: "1", label: "Third" },
      { id: "f", partId: "1", label: "Third", initially: true },
    ]);
    expect(state.act("1", "Stop")).toEqual(["d"]);
    expect(state.state("d")).toBe(false);
    expect(state.act("1", "Start")).toEqual(["d"]);
    expect(state.state("d")).toBe(true);
    expect(state.state("e")).toBeUndefined();
    expect(state.state("f")).toBe(true);
  });

  it("keeps what a later declaration adds, stopsWhenShort included, whichever model is read first", () => {
    const scanModel = {
      id: "d",
      partId: "1",
      label: "Scanner",
      initially: true,
      actions: [{ label: "Start Scan", sets: "on" as const }],
    };
    const drainModel = {
      id: "d",
      partId: "1",
      label: "Scanner",
      stopsWhenShort: {
        resource: "ElectricCharge",
        stopsAtOrBelow: 0,
        restartsAtShare: 0.25,
      },
    };
    for (const order of [
      [scanModel, drainModel],
      [drainModel, scanModel],
    ]) {
      const state = new PartState(order);
      expect(state.state("d")).toBe(true);
      expect(state.snapshot()[0]?.actions).toEqual([
        { label: "Start Scan", sets: "on" },
      ]);
      /* The rule is in force: short of charge the device stops itself. */
      state.applyShortage("d", 0, 100);
      expect(state.state("d")).toBe(false);
    }
  });

  it("leaves a device not known where two declarations disagree on a rule, an action or the part, whichever is read first", () => {
    const base = { id: "d", partId: "1", label: "Scanner", initially: true };
    const rule = (at: number) => ({
      resource: "ElectricCharge",
      stopsAtOrBelow: at,
      restartsAtShare: 0.25,
    });
    const pairs = [
      [
        { ...base, stopsWhenShort: rule(0) },
        { ...base, stopsWhenShort: rule(5) },
      ],
      [
        {
          ...base,
          actions: [{ label: "Toggle Scan", sets: "toggle" as const }],
        },
        {
          ...base,
          actions: [
            {
              label: "Toggle Scan",
              sets: "toggle" as const,
              followsGroup: true as const,
            },
          ],
        },
      ],
      [base, { ...base, partId: "2" }],
    ];
    for (const [one, other] of pairs) {
      expect(new PartState([one, other]).state("d")).toBeUndefined();
      expect(new PartState([other, one]).state("d")).toBeUndefined();
    }
  });

  it("keeps a whileChanging rule a later declaration adds, whichever model is read first", () => {
    const one = { id: "g", partId: "1", label: "Gear", initially: true };
    const other = {
      id: "g",
      partId: "1",
      label: "Gear",
      whileChanging: { resource: "ElectricCharge", perSecond: 2, seconds: 5 },
    };
    for (const order of [
      [one, other],
      [other, one],
    ]) {
      const state = new PartState(order as never);
      expect(state.snapshot()).toHaveLength(1);
      expect(state.state("g")).toBe(true);
      const held: Map<string, { whileChanging?: unknown }> = Reflect.get(
        state,
        "switches",
      );
      expect(held.get("g")?.whileChanging).toEqual(other.whileChanging);
    }
  });

  describe("a device that has stopped itself", () => {
    const scanner = {
      id: "scanner",
      partId: "9",
      label: "Radar scanner",
      initially: true,
      stopsWhenFull: { resource: "drive" },
      stopsWhenShort: {
        resource: "ElectricCharge",
        stopsAtOrBelow: 1,
        restartsAtShare: 0.5,
      },
    };

    it("says which rule stopped it, so a note can give the right reason", () => {
      const room = new PartState([scanner]);
      room.applyFullness("scanner", 10, 10);
      expect(room.stopReason("scanner")).toBe("full");
      const charge = new PartState([scanner]);
      charge.applyShortage("scanner", 0, 100);
      expect(charge.stopReason("scanner")).toBe("short");
      expect(new PartState([scanner]).stopReason("scanner")).toBeUndefined();
    });

    it("hears nothing from set, but its own control ends the stop and leaves it off", () => {
      const state = new PartState([scanner]);
      state.applyFullness("scanner", 10, 10);
      state.set("scanner", false);
      expect(state.haltedItself("scanner")).toBe(true);
      state.setOwn("scanner", false);
      expect(state.haltedItself("scanner")).toBe(false);
      expect(state.state("scanner")).toBe(false);
      state.applyFullness("scanner", 0, 10);
      expect(state.state("scanner")).toBe(false);
    });

    it("says so for an id nothing declared", () => {
      expect(new PartState([scanner]).setOwn("nothing", false)).toBe(false);
    });
  });
});
