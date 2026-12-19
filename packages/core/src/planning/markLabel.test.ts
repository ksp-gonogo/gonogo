import { describe, expect, it } from "vitest";
import {
  drawnMarks,
  markLabel,
  marksOf,
  stepMisses,
  stepReasons,
} from "./planningRun";

describe("a pilot's event as a Timeline mark", () => {
  it("writes a reading after the text in the reader's units", () => {
    expect(
      markLabel({
        t: 10,
        kind: "action",
        text: "Scan reaches",
        quantity: { magnitude: 25, unit: "%" },
      }),
    ).toBe("Scan reaches 25%");
  });

  it("leaves an event with no reading as its text", () => {
    expect(markLabel({ t: 10, kind: "action", text: "Fire group 1" })).toBe(
      "Fire group 1",
    );
  });

  it("marks a note that is for a plan step with its words, and leaves any other note unmarked", () => {
    expect(
      markLabel({ t: 10, kind: "note", text: "No scanner", step: "s" }),
    ).toBe("No scanner");
    expect(markLabel({ t: 10, kind: "note", text: "Out of propellant" })).toBe(
      undefined,
    );
  });
});

describe("a script that ends waiting for something no step gives it", () => {
  const ended = {
    t: 0.06,
    kind: "note" as const,
    text: "boot/agwait.ks, line 3: waiting for action group 1",
    waits: "action group 1",
    source: "boot/agwait.ks",
    holds: [],
    ends: true,
  };

  it("is marked with its words, as a failure, since no step gives what it waits for", () => {
    expect(markLabel(ended)).toBe(
      "boot/agwait.ks, line 3: waiting for action group 1",
    );
    const [mark] = marksOf(
      { stages: [], steps: [], events: [ended] },
      1000,
      [],
    );
    expect(mark).toMatchObject({
      label: "boot/agwait.ks, line 3: waiting for action group 1",
      tone: "no-go",
    });
  });
});

describe("the reason a step was left", () => {
  it("is the first note made for the step, by step id", () => {
    const reasons = stepReasons({
      events: [
        { t: 1, kind: "note", text: "Out of propellant" },
        { t: 2, kind: "note", text: "First", step: "a" },
        { t: 3, kind: "note", text: "Second", step: "a" },
      ],
    });
    expect([...reasons]).toEqual([["a", "First"]]);
  });
});

describe("a script that stops on a fault", () => {
  const error = {
    t: 4,
    kind: "error" as const,
    text: "agxtest.ks, line 4: The EVENT called START SCAN: RADAR on PARTMODULE(Scanner) is not accessible right now",
    step: "k1",
  };

  it("gives its step the error's words as the reason, as a note for the step does", () => {
    expect([...stepReasons({ events: [error] })]).toEqual([["k1", error.text]]);
    expect([
      ...stepReasons({ events: [{ ...error, step: undefined }] }),
    ]).toEqual([]);
  });

  it("is marked on the Timeline in the same words, as a failure that is never left unlabelled", () => {
    const marks = marksOf({ stages: [], steps: [], events: [error] }, 0, [
      { id: "k1", kind: "kos.script", inputs: {} },
    ]);
    expect(marks).toEqual([
      expect.objectContaining({
        label: error.text,
        priority: 2,
        tone: "no-go",
      }),
    ]);
  });
});

describe("a note for a step that carries a tone of its own", () => {
  it("is marked in that tone, and still never left unlabelled for a crowd", () => {
    const marks = marksOf(
      {
        stages: [],
        steps: [],
        events: [
          {
            t: 4,
            kind: "note" as const,
            text: "Action group 1 is not heard by Radar scanner: halted",
            step: "g1",
            tone: "caution" as const,
          },
        ],
      },
      0,
      [{ id: "g1", kind: "action-group", inputs: {} }],
    );
    expect(marks).toEqual([
      expect.objectContaining({ priority: 2, tone: "caution" }),
    ]);
  });
});

describe("what the Timeline marks of a run", () => {
  const drawn = (events: Parameters<typeof marksOf>[0]["events"]) =>
    drawnMarks(marksOf({ stages: [], steps: [], events }, 0, []));

  it("marks the states the flight is in, and leaves out what is only under way", () => {
    expect(
      drawn([
        { t: 1, kind: "throttle", text: "Correction burn to Mun" },
        { t: 2, kind: "throttle", text: "Burn done", passing: true },
        { t: 3, kind: "action", text: "Antenna switched off", passing: true },
        { t: 4, kind: "throttle", text: "a holds the throttle", holds: [] },
        { t: 5, kind: "steer", text: "a lets go", holds: [] },
        { t: 6, kind: "condition", text: "Out of power", condition: "power" },
        { t: 7, kind: "note", text: "Out of propellant", critical: true },
      ]).map((m) => [m.label, m.tone]),
    ).toEqual([
      ["Correction burn to Mun", undefined],
      ["Out of power", "caution"],
      ["Out of propellant", "no-go"],
    ]);
  });

  it("marks a script waiting on the operator as a failure, since the plan stalls", () => {
    expect(
      drawn([
        {
          t: 1,
          kind: "action",
          text: "a waits for a maneuver node",
          waits: "a maneuver node",
          source: "a",
        },
      ]).map((m) => [m.label, m.tone]),
    ).toEqual([["a waits for a maneuver node", "no-go"]]);
  });

  it("counts the same consequence for several at one moment into one mark", () => {
    const lost = (t: number, who: string) => ({
      t,
      kind: "condition" as const,
      text: `${who}: crew lost, no Oxygen`,
      condition: `out.Oxygen.${who}`,
      consequence: true,
    });
    expect(
      drawn([
        lost(100, "Jeb"),
        lost(100.2, "Bill"),
        lost(100.4, "Bob"),
        lost(900, "Val"),
      ]).map((m) => [m.ut, m.label]),
    ).toEqual([
      [100, "Crew lost, no Oxygen (3)"],
      [900, "Val: crew lost, no Oxygen"],
    ]);
  });

  it("counts two parts of one kind that overheat at one moment into one mark", () => {
    const overheats = (t: number, title: string) => ({
      t,
      kind: "condition" as const,
      text: `${title} overheats`,
      critical: true as const,
      tone: "no-go" as const,
    });
    expect(
      drawn([
        overheats(85.34, "Z-100 Rechargeable Battery Pack"),
        overheats(85.4, "Z-100 Rechargeable Battery Pack"),
        overheats(85.5, "Probodobodyne OKTO"),
        overheats(400, "Z-100 Rechargeable Battery Pack"),
      ]).map((m) => [m.ut, m.label, m.tone]),
    ).toEqual([
      [85.34, "Z-100 Rechargeable Battery Pack overheats (2)", "no-go"],
      [85.5, "Probodobodyne OKTO overheats", "no-go"],
      [400, "Z-100 Rechargeable Battery Pack overheats", "no-go"],
    ]);
  });
});

describe("where a script read what the prediction does not carry", () => {
  const stop = "launch.ks, line 14: SHIP:SENSORS is not in the prediction";
  const read = {
    t: 30,
    kind: "error" as const,
    text: stop,
    source: "launch.ks",
    line: 14,
    unknown: true as const,
  };

  it("is marked on the Timeline in the script's words, labelled, as an ordinary mark", () => {
    const [mark] = marksOf({ stages: [], steps: [], events: [read] }, 1000, []);
    expect(mark).toMatchObject({ ut: 1030, label: stop, priority: 2 });
    expect(mark?.tone).toBeUndefined();
  });

  it("is the reason given for each step the run had not reached", () => {
    const misses = stepMisses({
      events: [read],
      steps: [
        { stepId: "k1", covered: true, reachedAt: 5 },
        { stepId: "w1", covered: true, unknown: true },
      ],
      outcome: { kind: "flying", t: 30 },
      error: undefined,
      notPredicted: { t: 30, text: stop },
    });
    expect(misses.get("w1")).toEqual({ reason: stop });
    expect(misses.has("k1")).toBe(false);
  });
});
