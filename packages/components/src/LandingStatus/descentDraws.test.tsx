import {
  DashboardItemContext,
  PerfBudget,
  registerStockBodies,
} from "@ksp-gonogo/core";
import { DelayAuthority } from "@ksp-gonogo/sitrep-client";
import { CommsDelaySource, value } from "@ksp-gonogo/sitrep-sdk";
import {
  clearReckoners,
  type LiveRun,
  registerCoreReckoners,
  setLiveRun,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render } from "@ksp-gonogo/test-utils";
import { useContributions } from "@ksp-gonogo/ui-kit";
import { describe, expect, it, vi } from "vitest";
import { registerLegacyReckoners } from "../test/legacyReckoners";
import { type RigFixture, rigFixture, startRigReplay } from "../test/replayRig";
import {
  installSizedResizeObserver,
  WidgetContributions,
} from "../test/widgetDomSnapshot";
import { LandingStatusComponent } from "./index";

const counted = vi.hoisted(() => ({ draws: 0, solves: 0, plotsMoved: 0 }));

vi.mock("@ksp-gonogo/core", async (original) => {
  const real = await original<typeof import("@ksp-gonogo/core")>();
  return {
    ...real,
    solveSuicideBurn: (inputs: Parameters<typeof real.solveSuicideBurn>[0]) => {
      counted.solves++;
      return real.solveSuicideBurn(inputs);
    },
  };
});

vi.mock("./useLandingModel", async (original) => {
  const real = await original<typeof import("./useLandingModel")>();
  return {
    ...real,
    useLandingModel: () => {
      counted.draws++;
      return real.useLandingModel();
    },
  };
});

const DELAY = 2.4;
/** The delay stamped on each sample, a little under the one the view is timed by, as a live link stamps it. */
const STAMPED_DELAY = 1.92;

/** The recording as it arrives over a delayed link: every frame as flown, delivered `STAMPED_DELAY` later, with the link reporting its delay in place of the recorded zero. */
function delayed(fixture: RigFixture): RigFixture {
  return {
    ...fixture,
    frames: fixture.frames.map((raw) => {
      const f = JSON.parse(raw);
      if (f.type !== "stream-data") return raw;
      return JSON.stringify({
        ...f,
        payload:
          f.topic === "comms.delay"
            ? {
                ...f.payload,
                oneWaySeconds: DELAY,
                source: CommsDelaySource.SignalDelay,
              }
            : f.payload,
        meta: { ...f.meta, deliveredAt: f.meta.deliveredAt + STAMPED_DELAY },
      });
    }),
  };
}

interface Reading {
  ut: number;
  payload: Record<string, unknown>;
}

function readingsOf(fixture: RigFixture, topic: string): Reading[] {
  return fixture.frames.flatMap((raw) => {
    const f = JSON.parse(raw);
    return f.type === "stream-data" && f.topic === topic && f.payload
      ? [{ ut: f.meta.validAt, payload: f.payload }]
      : [];
  });
}

/** A live run that has the craft fly exactly what the recording says it flew, a straight line between readings. */
function runOfRecording(fixture: RigFixture): LiveRun {
  const flights = readingsOf(fixture, "vessel.flight");
  const orbits = readingsOf(fixture, "vessel.orbit");
  const indexAt = (list: Reading[], ut: number) => {
    let i = 0;
    while (i + 1 < list.length && list[i + 1].ut <= ut) i++;
    return i;
  };
  const figure = (name: string, ut: number) => {
    const i = indexAt(flights, ut);
    const a = flights[i];
    const b = flights[Math.min(i + 1, flights.length - 1)];
    const share =
      b.ut > a.ut ? Math.min(1, Math.max(0, (ut - a.ut) / (b.ut - a.ut))) : 0;
    const from = Number(a.payload[name]);
    return from + share * (Number(b.payload[name]) - from);
  };
  return {
    startUt: flights[0].ut,
    endUt: 1e9,
    endReason: "a test run",
    gaps: [],
    stateAt: (ut) => {
      const o = orbits[indexAt(orbits, ut)].payload as Record<string, number>;
      return {
        altitudeAsl: figure("altitudeAsl", ut),
        orbitalSpeed: figure("orbitalSpeed", ut),
        referenceBodyIndex: o.referenceBodyIndex,
        sma: o.sma,
        ecc: o.ecc,
        inc: o.inc,
        lan: o.lan,
        argPe: o.argPe,
        meanAnomalyAtEpoch:
          o.meanAnomalyAtEpoch +
          Math.sqrt(o.mu / Math.abs(o.sma) ** 3) * (ut - o.epoch),
        mu: o.mu,
      };
    },
    figuresAt: (ut) => ({
      latitude: figure("latitude", ut),
      longitude: figure("longitude", ut),
      verticalSpeed: figure("verticalSpeed", ut),
      surfaceSpeed: figure("surfaceSpeed", ut),
      altitudeTerrain: figure("altitudeTerrain", ut),
    }),
    spreadAt: () => undefined,
  };
}

/** Drawn only when a contributed plot's entries change, which the contributions runtime stores after the draw they came from. */
function PlotsMoved() {
  useContributions("plots");
  counted.plotsMoved++;
  return null;
}

interface Frame {
  at: number;
  draws: number;
  solves: number;
  plotsMoved: number;
  /** Whether a plot came or went, which the widget is laid out once more for. */
  laidOut: boolean;
}

/** The widget through the recording from `from` to `to` seconds, a frame every tenth, with what each frame cost. */
function framesOf(
  fixture: RigFixture,
  { from, to, run }: { from: number; to: number; run: boolean },
): Frame[] {
  const restore = installSizedResizeObserver({ w: 720, h: 640 });
  registerStockBodies();
  if (run) {
    clearReckoners();
    registerCoreReckoners();
    setLiveRun(runOfRecording(fixture));
  }
  const authority = new DelayAuthority();
  authority.observe({
    oneWaySeconds: value("s", DELAY),
    source: CommsDelaySource.SignalDelay,
    meta: { source: "vessel:6f4ed70b-af32-494f-8120-7b32a8d94992" },
  });
  const replay = startRigReplay(delayed(fixture), {
    delayAuthority: authority,
  });
  const { container, unmount } = render(
    <replay.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "rig" }}>
        <WidgetContributions Widget={LandingStatusComponent}>
          <LandingStatusComponent id="rig" w={14} h={24} />
          <PlotsMoved />
        </WidgetContributions>
      </DashboardItemContext.Provider>
    </replay.Provider>,
  );
  const frames: Frame[] = [];
  const plotsUp = () => container.querySelectorAll("[data-plot-cell]").length;
  // The path is asked for again on real seconds, and asking draws: held still, no frame after the first asks.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    act(() => replay.advanceTo(from));
    for (let at = from + 0.1; at <= to; at += 0.1) {
      // The replay runs far faster than the seconds the budgets are counted over.
      for (const budget of PerfBudget.getAll()) budget.reset();
      Object.assign(counted, { draws: 0, solves: 0, plotsMoved: 0 });
      const before = plotsUp();
      act(() => replay.advanceTo(at));
      frames.push({ at, ...counted, laidOut: plotsUp() !== before });
    }
  } finally {
    unmount();
    vi.useRealTimers();
    restore();
    setLiveRun(undefined);
    clearReckoners();
    registerLegacyReckoners();
  }
  return frames;
}

describe("what a frame of a descent costs", () => {
  it.each([
    ["landing-crashfall", { from: 120, to: 150, run: true }],
    ["landing-crashfall", { from: 120, to: 150, run: false }],
    ["landing-lowpass", { from: 110, to: 140, run: true }],
  ] as const)("%s %o is one draw and at most one solve", (name, span) => {
    const frames = framesOf(rigFixture(name), span);
    const drawn = frames.filter((f) => f.draws > 0);

    expect(drawn.length).toBeGreaterThan(100);
    expect(
      frames.filter((f) => f.draws > 1 + f.plotsMoved + Number(f.laidOut)),
    ).toEqual([]);
    expect(frames.filter((f) => f.laidOut).length).toBeLessThanOrEqual(2);
    expect(frames.filter((f) => f.solves > 1)).toEqual([]);
  });

  it("solves only when a sample brings new figures while nothing models the flight", () => {
    const frames = framesOf(rigFixture("landing-crashfall"), {
      from: 120,
      to: 150,
      run: false,
    });
    const solved = frames.filter((f) => f.solves > 0);

    expect(solved.length).toBeGreaterThan(0);
    expect(solved.length).toBeLessThan(
      frames.filter((f) => f.draws > 0).length / 2,
    );
  });
});
