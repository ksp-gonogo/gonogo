import { DashboardItemContext } from "@ksp-gonogo/core";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { act, render } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { beforeAll, describe, expect, it } from "vitest";
import { rigFixture, startRigReplay } from "../test/replayRig";
import { FlightPlanComponent } from "./index";
import type { FlightPlan } from "./plan";
import { savePlan } from "./planStore";
import { applyHere, SAVE } from "./saveScene";

/**
 * The Flight Plan played through the planning video's flight off the Deck: a
 * scripted rocket launched due south from the pad, burned dry short of its
 * cutoff and hit the sea without its chute. The recording keeps the Topics the
 * tile reads, exactly as they arrived.
 *
 * Beside it are the `.craft` and the boot script it flew.
 */

const recording = rigFixture("planning-splash-flight");
/* The recording keeps the Topics the tile reads of the flight, so the save it was flown in is said ahead of them. */
const fixture = { ...recording, frames: withSave(recording.frames) };
const CRAFT = "f0cd3186-7857-4b60-a7c2-7f7627bd9ad2";

const plan: FlightPlan = {
  id: "splash-south",
  name: "Splash south",
  reserve: 0.1,
  steps: [
    {
      id: "s1",
      kind: "launch",
      inputs: { heading: value("°", 180) },
    },
    { id: "s2", kind: "land", inputs: { on: "Kerbin" } },
  ],
};

/** The recorded frames, naming the loaded save at the start of each of the game's timelines, as the mod does after a reset. */
function withSave(frames: readonly string[]): string[] {
  let epoch = 0;
  return frames.flatMap((raw) => {
    const frame = JSON.parse(raw);
    if (!(frame.meta?.timelineEpoch > epoch)) return [raw];
    epoch = frame.meta.timelineEpoch;
    const saves = {
      type: "stream-data",
      topic: "ksp.saves",
      payload: { save: SAVE, quicksave: null, previousQuicksave: null },
      meta: { ...frame.meta, vantage: "meta", seq: 0, sampleId: undefined },
    };
    return [JSON.stringify(saves), raw];
  });
}

/** A frame's topic, valid-at time and altitude, where it carries them. */
function readFrame(raw: string): {
  topic: string | undefined;
  validAt: number | undefined;
  altitude: number | undefined;
} {
  const frame: unknown = JSON.parse(raw);
  if (typeof frame !== "object" || frame === null) {
    return { topic: undefined, validAt: undefined, altitude: undefined };
  }
  const topic = "topic" in frame ? frame.topic : undefined;
  const meta = "meta" in frame ? frame.meta : undefined;
  const payload = "payload" in frame ? frame.payload : undefined;
  const validAt =
    typeof meta === "object" && meta !== null && "validAt" in meta
      ? meta.validAt
      : undefined;
  const altitude =
    typeof payload === "object" && payload !== null && "altitudeAsl" in payload
      ? payload.altitudeAsl
      : undefined;
  return {
    topic: typeof topic === "string" ? topic : undefined,
    validAt: typeof validAt === "number" ? validAt : undefined,
    altitude: typeof altitude === "number" ? altitude : undefined,
  };
}

/** Seconds into the recording of the first `vessel.flight` frame at or above 10 km, the height a launch step clears. */
function clearedAt(): number {
  const frames = fixture.frames.map(readFrame);
  const start = frames[0]?.validAt ?? 0;
  const frame = frames.find(
    (f) =>
      f.topic === "vessel.flight" &&
      f.altitude !== undefined &&
      f.altitude >= 10_000,
  );
  if (frame?.validAt === undefined) throw new Error("never cleared");
  return frame.validAt - start;
}

const seconds: string[] = [];

beforeAll(async () => {
  savePlan(plan);
  applyHere(CRAFT, plan.id);
  const replay = startRigReplay(fixture);
  const { container, unmount } = render(
    <replay.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "rig" }}>
        <FlightPlanComponent id="rig" h={12} />
      </DashboardItemContext.Provider>
    </replay.Provider>,
  );
  for (let second = 0; second <= Math.ceil(replay.duration); second++) {
    await act(async () => {
      replay.advanceTo(second);
    });
    seconds.push(visibleText(container));
  }
  unmount();
});

describe("FlightPlan through the planning video's flight", () => {
  it("follows the plan applied to the craft from its first frame to impact", () => {
    const first = seconds.findIndex((t) => t.includes("Launch"));
    expect(first).toBeGreaterThan(-1);
    for (const text of seconds.slice(first, -1)) {
      expect(text).toContain("LandKerbin");
      expect(text).not.toContain("No plan applied");
    }
  });

  it("marks the launch done from the frame that clears 10 km, and not before", () => {
    const due = Math.ceil(clearedAt());
    expect(seconds[due - 1]).not.toContain("Done");
    expect(seconds[due]).toContain("Done");
  });

  it("never marks the landing done, since the craft hit the sea and never splashed down", () => {
    for (const text of seconds) {
      expect(text.split("Done").length - 1).toBeLessThanOrEqual(1);
    }
  });

  it("shows the Δv left falling to nothing once the tank burns dry", () => {
    const dry = seconds.findIndex((t) => t.includes("Left in vacuum0 m/s"));
    expect(dry).toBeGreaterThan(Math.ceil(clearedAt()));
    expect(seconds[dry - 10]).not.toContain("Left in vacuum0 m/s");
  });
});
