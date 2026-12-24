import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flightWire, flySpansOn } from "@ksp-gonogo/core";
import {
  ReplayTransport,
  TelemetryClient,
  TelemetryProvider,
  TimelineStore,
  ViewClock,
} from "@ksp-gonogo/sitrep-client";
import { CommsDelaySource } from "@ksp-gonogo/sitrep-sdk";
import {
  createFakeWallClock,
  pathSourceStandIn,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render } from "@ksp-gonogo/test-utils";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { useDataSeries } from "./useDataSeries";

/**
 * A recorded flight on an eccentric orbit (about 100 km by 3,000 km), warped
 * at each rate in turn, played into the real client, store and chart read.
 * Every frame is as the game sent it, the active craft restated at each
 * keyframe included, and only the propagation provider is a stand-in.
 *
 * Every timer, animation frame and `performance.now()` runs on a clock the
 * replay moves itself, so how often the provider is asked and how many frames
 * the chart draws are the same on a slow machine as on a fast one.
 */

const ALTITUDE = "vessel.flight.altitudeAsl";

type Series = ReturnType<typeof useDataSeries>;

/** One row of a recording: the frame as the game sent it and the millisecond it arrived. */
interface RecordedRow {
  t: number;
  // biome-ignore lint/suspicious/noExplicitAny: a recorded frame is read as the JSON it is
  f: any;
}

function rowsOnFile(name: string): RecordedRow[] {
  const file = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../../tests/fixtures/wire",
    `${name}.jsonl`,
  );
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line));
}

/**
 * The recording's rows, with the craft's parts, flight model and structure
 * arriving once, beside the first orbit, since the recording carries none and
 * the prediction engine flies each span from them. The craft coasts, so they
 * never change, and they are large enough that repeating them would be most of
 * what a replay does. The craft is the upper stage of the core's two-stage
 * editor fixture, which coasts as any craft would.
 *
 * The signal delay arrives there too, as the zero the game sends with delay
 * switched off. The recording did not ask for `comms.delay`, which the game
 * sends to every page that does, and a page shows nothing of an active craft
 * until it has heard it.
 */
function recordedRows(name: string): RecordedRow[] {
  const rows = rowsOnFile(name);
  const stated = (topic: string) =>
    rows.find((row) => row.f.type === "stream-data" && row.f.topic === topic)
      ?.f;
  const bodies = stated("trackingStation.bodies");
  const orbit = stated("vessel.orbit");
  if (!bodies || !orbit) throw new Error("the recording has no orbit to fly");
  const editor = JSON.parse(
    readFileSync(
      path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        "../../../core/src/planning/__fixtures__/editor-two-stage.json",
      ),
      "utf8",
    ),
  );
  const wire = flightWire(editor, bodies.payload, orbit.meta.validAt);
  const source = orbit.payload.meta?.source ?? orbit.meta.source;
  /* The fixture's payloads name a craft of their own, which the store would take for another craft's. */
  const asRecorded = (payload: unknown) => {
    if (typeof payload !== "object" || payload === null)
      throw new Error("the fixture has no craft to fly");
    const meta =
      "meta" in payload && typeof payload.meta === "object" ? payload.meta : {};
    return { ...payload, meta: { ...meta, source } };
  };
  const craftBeside = ({ t, f }: RecordedRow): RecordedRow[] => {
    const beside = (topic: string, payload: unknown): RecordedRow => ({
      t,
      f: {
        type: "stream-data",
        topic,
        meta: { ...f.meta, seq: undefined, sampleId: undefined },
        payload,
      },
    });
    return [
      beside("comms.delay", {
        oneWaySeconds: 0,
        source: CommsDelaySource.None,
        meta: { source },
      }),
      ...(
        ["vessel.parts", "vessel.flightModel", "vessel.structure"] as const
      ).map((topic) => beside(topic, asRecorded(wire[topic]))),
    ];
  };
  return rows.flatMap((row) =>
    row.f === orbit ? [row, ...craftBeside(row)] : [row],
  );
}

function recorded(name: string): string[] {
  return recordedRows(name).map((row) => JSON.stringify(row.f));
}

/** The warp rate a `time.warp` frame states, as the bare number the game sent. */
function warpRateOf(frame: RecordedRow["f"]): number | undefined {
  if (frame.topic !== "time.warp") return undefined;
  const rate = frame.payload?.warpRate;
  return typeof rate === "number" ? rate : undefined;
}

/** The places sent for since the last replay began. */
let placesAsked = 0;

/** Takes away the span flyer the last replay set. */
let unfly: () => void = () => {};

/** The replay step under way, which can outlive the test that began it. */
let stepUnderWay: Promise<unknown> = Promise.resolve();

/**
 * One step of a replay inside `act`: `feed` delivers what is due, then the
 * clock moves `ms` on. A test that times out leaves its loop running, and its
 * `act` calls would overlap the next test's, so no step starts once `signal` is
 * aborted and `afterEach` waits for the one under way.
 */
async function advance(signal: AbortSignal, ms: number, feed: () => void) {
  signal.throwIfAborted();
  /* `act` returns a thenable that does its work on each `then`, so it is taken once here and the promise is what gets awaited twice. */
  stepUnderWay = Promise.resolve(
    act(async () => {
      feed();
      await vi.advanceTimersByTimeAsync(ms);
    }),
  );
  await stepUnderWay;
}

/** Plays the recording to its end, then waits for the provider's answers, and gives back the series a chart of `windowSec` holds. */
async function replayed(
  signal: AbortSignal,
  name: string,
  windowSec: number,
): Promise<Series> {
  const pending: { atUt: number; fn: () => void }[] = [];
  const transport = new ReplayTransport(
    { frames: recorded(name) },
    {
      clock: {
        now: () => 0,
        schedule: (atUt, fn) => {
          pending.push({ atUt, fn });
          return () => {};
        },
      },
    },
  );
  const wall = createFakeWallClock();
  const clock = new ViewClock({
    nowWall: wall.now,
    warpRate: () => 1,
    delaySeconds: () => 0,
  });
  const store = new TimelineStore(clock);
  const client = new TelemetryClient(transport);
  placesAsked = 0;
  unfly = flySpansOn({
    ...pathSourceStandIn,
    paths: (asks) => {
      placesAsked += asks.length;
      return pathSourceStandIn.paths(asks);
    },
  });
  let series: Series | undefined;
  function Probe() {
    series = useDataSeries(ALTITUDE, windowSec);
    return null;
  }
  render(
    <TelemetryProvider client={client} store={store}>
      <Probe />
    </TelemetryProvider>,
  );
  const duration = pending.reduce((most, e) => Math.max(most, e.atUt), 0);
  let at = 0;
  const playTo = (to: number, settleMs: number) =>
    advance(signal, settleMs, () => {
      while (pending.length > 0 && pending[0].atUt <= to) pending.shift()?.fn();
      wall.advanceBy(to - at);
      at = to;
      clock.emitFrame();
      store.beginFrame();
    });
  const stride = duration / 100;
  for (let to = stride; to < duration + stride; to += stride) {
    await playTo(to, 5);
  }
  // The provider is asked at most four times a second, and a chart is read again each frame.
  for (let frame = 0; frame < 12; frame++) await playTo(at + 1, 300);
  if (!series) throw new Error("the chart read nothing");
  return series;
}

/** Clock milliseconds given to each tenth of a recorded second while the chart is being judged, which is half the recorded pace. */
const JUDGED_STEP_MS = 50;

/** Recorded seconds given to each step outside the judged stretch, which is where the provider is outrun and no chart read is judged. */
const HURRIED_STEP_SECONDS = 0.5;

/** Clock milliseconds given to each hurried step, ten per recorded second against the judged stretch's five hundred. */
const HURRIED_STEP_MS = HURRIED_STEP_SECONDS * 10;

/** Recorded seconds at 100000x the chart is judged over, after the two in which it fills with spans that wide. */
const JUDGED_SECONDS = 10;

/**
 * Plays the recording in the order and spacing it arrived, into a store and
 * view clock the provider builds as the app does, so the view follows the
 * game's own warp rate. The chart is read after every tenth of a second:
 * `mostOpen` is the most spans it held unjoined at any one read of the judged
 * stretch at 100000x, `openAtEnd` the count once the recording is over and the
 * provider has answered, and `spans` the most it held at once.
 *
 * The provider is asked at most four times a second of the clock, so the judged
 * stretch is played at half the recorded pace and the rest is hurried, in few
 * steps and little clock, since each frame the chart draws is work that a
 * loaded machine takes longer over.
 */
async function replayedAtItsOwnPace(
  signal: AbortSignal,
  name: string,
  windowSec: number,
) {
  const pending: { atUt: number; fn: () => void }[] = [];
  const transport = new ReplayTransport(
    { frames: recorded(name) },
    {
      clock: {
        now: () => 0,
        schedule: (atUt, fn) => {
          pending.push({ atUt, fn });
          return () => {};
        },
      },
    },
  );
  /* The transport orders frames by the game's time. The same order over the rows gives each frame the second it arrived. */
  const arrivals = recordedRows(name)
    .filter((row) => row.f.meta?.deliveredAt !== undefined)
    .sort((a, b) => a.f.meta.deliveredAt - b.f.meta.deliveredAt)
    .map((row) => ({ at: row.t / 1000, warpRate: warpRateOf(row.f) }));
  const frames = [...pending].sort((a, b) => a.atUt - b.atUt);
  if (frames.length !== arrivals.length) {
    throw new Error("the recording's rows and frames do not pair up");
  }
  const wall = createFakeWallClock();
  const client = new TelemetryClient(transport);
  unfly = flySpansOn({
    ...pathSourceStandIn,
    paths: async (asks) => {
      /* The game took about 130 ms to answer, which is this much at half pace. */
      await new Promise((done) => setTimeout(done, 65));
      return pathSourceStandIn.paths(asks);
    },
  });
  let series: Series | undefined;
  function Probe() {
    series = useDataSeries(ALTITUDE, windowSec);
    return null;
  }
  render(
    <TelemetryProvider client={client} viewClockOptions={{ nowWall: wall.now }}>
      <Probe />
    </TelemetryProvider>,
  );
  const open = () => {
    if (!series) return { open: 0, spans: 0 };
    const bridged = new Set(series.bridges?.map((bridge) => bridge.to));
    const thinned = gapsWiderThan(series, 150);
    return {
      open: thinned.filter((i) => !bridged.has(i)).length,
      spans: thinned.length,
    };
  };
  let at = arrivals[0].at;
  let next = 0;
  let warpRate = 1;
  let atFullRateSince: number | undefined;
  let mostOpen = 0;
  let spans = 0;
  const end = (arrivals.at(-1)?.at ?? at) + 2;
  const judged = () =>
    atFullRateSince !== undefined &&
    at - atFullRateSince > 2 &&
    at - atFullRateSince <= 2 + JUDGED_SECONDS;
  const step = (to: number, stepMs: number) =>
    advance(signal, stepMs, () => {
      while (next < frames.length && arrivals[next].at <= to) {
        warpRate = arrivals[next].warpRate ?? warpRate;
        frames[next++].fn();
      }
      wall.advanceBy(to - at);
      at = to;
    });
  while (at < end) {
    /* The two seconds before the judged stretch go at its pace too, so the chart is judged on what it asked for at that pace. */
    const unhurried =
      atFullRateSince !== undefined &&
      at - atFullRateSince <= 2 + JUDGED_SECONDS;
    await step(
      at + (unhurried ? 0.1 : HURRIED_STEP_SECONDS),
      unhurried ? JUDGED_STEP_MS : HURRIED_STEP_MS,
    );
    if (warpRate < 100_000) atFullRateSince = undefined;
    else atFullRateSince ??= at;
    const now = open();
    spans = Math.max(spans, now.spans);
    if (judged()) mostOpen = Math.max(mostOpen, now.open);
  }
  // The hurried stretch outruns the provider, which is then given the time to answer.
  for (let frame = 0; frame < 12; frame++) await step(at + 1, 300);
  return { mostOpen, openAtEnd: open().open, spans };
}

/** The index of each sample that closes a gap wider than `seconds`. */
function gapsWiderThan(series: Series, seconds: number): number[] {
  return series.t.flatMap((t, i) =>
    i > 0 && t - series.t[i - 1] > seconds ? [i] : [],
  );
}

describe("useDataSeries: a recorded warp on an eccentric orbit", () => {
  /* Installed once, so `performance.now()` never runs backwards between tests under the modules that remember when they last asked. */
  beforeAll(() => {
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "performance",
        "Date",
      ],
    });
  });
  afterEach(async () => {
    await stepUnderWay;
    unfly();
    unfly = () => {};
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  it("joins every span of the 50x and 1000x stretches with the orbit's path", async ({
    signal,
  }) => {
    const series = await replayed(signal, "warp-eccentric-50x-1000x", 3600);
    const bridged = new Set(series.bridges?.map((bridge) => bridge.to));
    const thinned = gapsWiderThan(series, 1.5);

    // 5 to 70 seconds apart at 50x and 100 to 600 at 1000x.
    expect(thinned.length).toBeGreaterThan(80);
    expect(series.breaks ?? []).toEqual([]);
    expect(thinned.filter((i) => !bridged.has(i))).toEqual([]);
  });

  it("carries the whole of a gap wider than the stated quantum", async ({
    signal,
  }) => {
    const series = await replayed(signal, "warp-eccentric-50x-1000x", 3600);
    const widest = gapsWiderThan(series, 500).at(-1);
    const bridge = series.bridges?.find((entry) => entry.to === widest);
    if (widest === undefined || !bridge) throw new Error("no bridged gap");
    const opened = series.t[widest - 1];
    const gap = series.t[widest] - opened;

    // 600 seconds beside a quantum of 100: the path starts within one of the orbit's 220 second steps of the gap's start and not 100 seconds before its end.
    expect(gap).toBeGreaterThan(500);
    expect(bridge.t[0] - opened).toBeLessThan(220);
  });

  it("sends for the orbit's places once, however many spans cross them", async ({
    signal,
  }) => {
    const series = await replayed(signal, "warp-eccentric-50x-1000x", 3600);
    const spans = gapsWiderThan(series, 1.5).length;

    // Asked at instants of its own, each span sends for twenty-six places.
    expect(placesAsked).toBeGreaterThan(0);
    expect(placesAsked).toBeLessThan(spans);
  });

  it("holds every span of a day-wide chart joined through 100000x", async ({
    signal,
  }) => {
    const { mostOpen, openAtEnd, spans } = await replayedAtItsOwnPace(
      signal,
      "warp-eccentric-100000x-then-1x",
      86_400,
    );

    // Eight spans of 10,000 seconds fill the chart, and all of them turn over each second.
    expect(spans).toBeGreaterThanOrEqual(8);
    expect(mostOpen).toBeLessThanOrEqual(1);
    expect(openAtEnd).toBe(0);
  });

  it("joins the 10000x and 100000x stretches with the orbit's path", async ({
    signal,
  }) => {
    const series = await replayed(
      signal,
      "warp-eccentric-10000x-100000x",
      86400,
    );
    const bridged = new Set(series.bridges?.map((bridge) => bridge.to));
    const thinned = gapsWiderThan(series, 150);

    // Six gaps of 2,000 to 9,000 seconds at 100000x, three at 10000x and the one where warp ended.
    expect(thinned.length).toBeGreaterThanOrEqual(9);
    expect(series.breaks ?? []).toEqual([]);
    expect(thinned.filter((i) => !bridged.has(i))).toEqual([]);
  });
});
