import "@ksp-gonogo/components";
import {
  ContributionsProvider,
  getComponent,
  registerDataSource,
  registerStockBodies,
  ScreenProvider,
  WidgetMetaContext,
} from "@ksp-gonogo/core";
import {
  FlightsFab,
  MissionHistorySource,
  MissionStore,
} from "@ksp-gonogo/data";
import { type ModeLayer, setModeLayer } from "@ksp-gonogo/sitrep-client";
import { dispatchAction, registerModeSource } from "@ksp-gonogo/sitrep-sdk";
import {
  DashboardItemContext,
  resetModeViewForTests,
} from "@ksp-gonogo/sitrep-sdk/spine";
import {
  harnessTheme,
  type StreamFixture,
  setupStreamFixture,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { ModalProvider } from "@ksp-gonogo/ui";
import { setQuantityLocale } from "@ksp-gonogo/ui-kit";
import { type ReactNode, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ThemeProvider } from "styled-components";
import splash from "../../../components/src/FlightPlan/__fixtures__/rig/planning-splash-flight.replay.json";
import crashfall from "../../../components/src/LandingStatus/__fixtures__/rig/landing-crashfall.replay.json";
import lowpass from "../../../components/src/LandingStatus/__fixtures__/rig/landing-lowpass.replay.json";
import { MissionBanner } from "../../src/components/MissionBanner";
import { ModeFrame } from "../../src/components/ModePane/ModeFrame";
import orbitFrame from "../../src/modes/__fixtures__/orbit-frame.json";
import { ModeHost } from "../../src/modes/ModeHost";
import { ModeLayerProvider } from "../../src/modes/ModeLayerProvider";

/*
 * Probe: Replay as a mode. A hosting screen that keeps one recorded flight (a
 * real low pass over the Mun's surface, recorded on the rig) and a station,
 * each in a frame of its own as each is a browser of its own, with a stand-in
 * for the mod's mode board between them. The live game on both is a different
 * craft in a circular orbit about Kerbin, so a tile showing the recording
 * cannot be mistaken for one showing the live game.
 */

setQuantityLocale("en-GB");

registerDataSource({
  id: "sitrep",
  name: "Sitrep Stream",
  status: "connected",
  connect: async () => {},
  disconnect: () => {},
  schema: () => [],
  subscribe: () => () => {},
  onStatusChange: () => () => {},
  configSchema: () => [],
  configure: () => {},
  getConfig: () => ({}),
} as never);

type Kind = "main" | "station";

interface Scene {
  /** `both` is the recording page: the main screen above a station, with a caption between. */
  screen: Kind | "both";
  size: { w: number; h: number };
  /** Set on a screen inside the recording page: it shares the mod and the mode layer with the other frame by message. */
  link?: boolean;
  /** Enter Replay with the kept flight at once, for a still. */
  replay?: boolean;
  /** Seconds into the recording the shared Timeline stands at. */
  at?: number;
  /** Put the Flight history button on the screen, which opens the flights list as the window it is in the app. */
  flights?: boolean;
  /** Which recording the hosting screen keeps. Absent is the low pass. */
  recording?: keyof typeof RECORDINGS;
  /**
   * Keep a prediction with the recording, as a launch from the editor does,
   * so Replay draws its runs as the spread. The runs are made here from the
   * recorded flight itself, each stretched and drifted a little, since this
   * probe has no prediction worker. `tagged` marks the flight a simulation.
   */
  spread?: { runs: number; tagged?: boolean };
  /** Show Ground Track large, for the range it draws. */
  track?: boolean;
  /** Where the body maps are served from. Absent draws the map with no surface. */
  bodies?: string;
  /** Show Ground Track alone, for comparing one tile across modes. */
  trackOnly?: boolean;
  /**
   * Feed the recording to the screen as the live game, up to this many seconds
   * into it, in place of the stand-in live craft. With `liveRate` the feed then
   * carries on at that multiple of real time.
   */
  liveFed?: number;
  liveRate?: number;
  /**
   * A predicted flight as recorded frames, answered through a mode named
   * Planning. The frames are made outside this repository's branch and handed in
   * by the render driver.
   */
  predicted?: {
    frames: string[];
    launchUt: number;
    marks?: { ut: number; label: string }[];
    /** The prediction's other runs, in the order they are worked out. */
    runs?: {
      weight: number;
      landed?: boolean;
      samples: { topic: string; validAt: number; payload: unknown }[];
    }[];
    /**
     * The run every tile reads, by how many other runs have arrived: once
     * `from` of them have, the frames of that entry replace the ones before.
     * Stands for a host that picks the run nearest the middle of the spread
     * after each batch and is given it in full.
     */
    mains?: { from: number; frames: string[] }[];
    /** Hand the runs over so many at a time, as a prediction that is still working does. Absent hands them all over at once. */
    batch?: { size: number; atMs: number[]; afterMs?: number };
  };
  /** Draw Replay in its old purple in place of the mode's green, for comparing the two: the pane's rule, the Timeline and the Replay control. A probe-only override; the app is not changed. */
  purple?: boolean;
  /** Draw the screen's own header: `in` the mode's layer, as the screens now have it, or `out` of it, as a station had it before. */
  header?: "in" | "out";
}

const NOW = orbitFrame.meta.validAt;
const FLIGHT_ID = "probe-flight";

/* Two real recordings from the rig: a low pass over the Mun with no landing in it, and a fall to a crash on the Mun, which has a landing prediction to plot. */
const RECORDINGS = {
  lowpass: { fixture: lowpass, craft: "Mun Lander 3" },
  crashfall: { fixture: crashfall, craft: "Mun Lander 2" },
  // A scripted craft flown due south from the pad at the KSC, up to 11.6 km and down into the sea.
  splash: { fixture: splash, craft: "Splashdown Splash" },
} as const;

function spanOf(frames: readonly string[]): { first: number; last: number } {
  const at = frames
    .map((raw) => (JSON.parse(raw) as { meta?: { validAt?: number } }).meta)
    .map((meta) => meta?.validAt)
    .filter((ut): ut is number => typeof ut === "number");
  return { first: Math.min(...at), last: Math.max(...at) };
}

const LIVE = {
  mode: "live",
  name: "Live",
  answers: "nothing",
  modelled: false,
  inputs: [] as { key: string; value: string }[],
  timeline: null,
  noTimeline: "",
  entry: 0,
};

/* A mode the probe declares for a predicted flight, as an Uplink with a prediction would. */
const PLANNING_MODE = "probe.planning";
let predicted: Scene["predicted"];
registerModeSource(PLANNING_MODE as never, {
  start: ({ publish }) => {
    if (!predicted) return () => {};
    const runs = predicted.runs ?? [];
    const mains = predicted.mains ?? [];
    // The same arrays each time, so that publishing again replaces the runs alone until the run every tile reads changes.
    const samples: never[] = [];
    const say = (count: number) => {
      let frames = predicted?.frames ?? [];
      for (const main of mains) if (count >= main.from) frames = main.frames;
      const { first, last } = spanOf(frames);
      publish({
        startUt: first,
        endUt: last,
        samples,
        frames,
        runs: runs.slice(0, count),
        rates: [1, 5, 10],
        launchUt: predicted?.launchUt,
        ...(predicted?.marks ? { marks: predicted.marks } : {}),
      });
      (window as unknown as { __runsShown: number }).__runsShown = count;
    };
    const batch = predicted.batch;
    if (!batch) {
      say(runs.length);
      return () => {};
    }
    // The main run alone first, then a batch at a time.
    say(0);
    // Each batch at its own moment after a pause, which a recording sets its camera in.
    const timers = batch.atMs.map((at, index) =>
      setTimeout(
        () => say(Math.min(runs.length, (index + 1) * batch.size)),
        (batch.afterMs ?? 0) + at,
      ),
    );
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  },
});

interface Recorded {
  type: string;
  topic: string;
  payload: unknown;
  meta: { validAt: number };
}

let feeding: ReturnType<typeof setInterval> | undefined;

/**
 * Feeds a recording to a screen as the live game: each frame in the order it
 * is true at, with the screen's clock moved to it. A frame is drawn between
 * each sample of the craft's place, since a live trail is built from the
 * samples a widget sees arrive.
 */
async function feedLive(
  f: StreamFixture,
  frames: readonly string[],
  upTo: number,
  rate?: number,
): Promise<void> {
  const all = frames
    .map((raw) => JSON.parse(raw) as Recorded)
    .filter((m) => m.type === "stream-data" && Number.isFinite(m.meta?.validAt))
    .sort((a, b) => a.meta.validAt - b.meta.validAt);
  let next = 0;
  const send = (until: number): boolean => {
    let moved = false;
    while (next < all.length && all[next].meta.validAt <= until) {
      const m = all[next];
      next += 1;
      f.store.clock.scrubTo(m.meta.validAt);
      f.emit(m.topic, m.payload, m.meta as never);
      if (m.topic === "vessel.flight") moved = true;
    }
    f.store.clock.scrubTo(until);
    return moved;
  };
  const first = all[0]?.meta.validAt ?? 0;
  for (let ut = first; ut < upTo; ut += 1) {
    if (send(ut)) await new Promise((r) => requestAnimationFrame(r));
  }
  send(upTo);
  if (rate === undefined) return;
  let at = upTo;
  const last = all[all.length - 1]?.meta.validAt ?? upTo;
  // The feed carries on when the driver says so, so a recording can line it up with the other modes' Play.
  (window as unknown as { __feedOn: () => void }).__feedOn = () => {
    clearInterval(feeding);
    feeding = setInterval(() => {
      at = Math.min(last, at + rate * 0.1);
      send(at);
    }, 100);
  };
}

/**
 * Stands in for the mod's mode board: answers the `mode.*` commands, keeps a
 * playing Timeline's place as real time passes, and says `mode.state` to
 * every screen, as the engine does.
 */
function fakeMod(
  screens: StreamFixture[],
  onSay?: (state: unknown, tick: number) => void,
  from = NOW,
) {
  let state: Record<string, unknown> = LIVE;
  let inputs: { key: string; value: string }[] = [];
  let entry = 0;
  let tick = from;
  const say = () => {
    tick += 0.01;
    for (const s of screens) s.emit("mode.state", state, { validAt: tick });
    onSay?.(state, tick);
  };
  let anchorMs = performance.now();
  const at = (timeline: Record<string, unknown>): number => {
    const from = Number(timeline.atUt);
    if (timeline.playing !== true) return from;
    const moved =
      from + (Number(timeline.rate) * (performance.now() - anchorMs)) / 1000;
    return Math.min(Number(timeline.endUt), moved);
  };
  const move = (timeline: Record<string, unknown>, next: object) => {
    const atUt = at(timeline);
    anchorMs = performance.now();
    const playing = atUt < Number(timeline.endUt) && timeline.playing;
    state = { ...state, timeline: { ...timeline, atUt, playing, ...next } };
  };
  setInterval(() => {
    const timeline = state.timeline as Record<string, unknown> | null;
    if (timeline?.playing !== true) return;
    move(timeline, {});
    say();
  }, 1000);
  const answer = (command: string, raw: unknown) => {
    const args = raw as Record<string, unknown>;
    const timeline = state.timeline as Record<string, unknown> | null;
    /* Applies the command to the mode's state, and says whether it was one that changes it. */
    const change = (): boolean => {
      if (command === "mode.setInput") {
        inputs = [
          ...inputs.filter((i) => i.key !== args.key),
          { key: String(args.key), value: String(args.value) },
        ];
        if (state.mode !== "live") state = { ...state, inputs };
        return true;
      }
      if (command === "mode.enter") {
        entry += 1;
        const planning = args.mode === PLANNING_MODE;
        state = {
          mode: planning ? PLANNING_MODE : "replay",
          name: planning ? "Planning" : "Replay",
          answers: "craft",
          modelled: planning,
          inputs,
          timeline: null,
          noTimeline: "",
          entry,
        };
        return true;
      }
      if (command === "mode.exit") {
        entry += 1;
        state = { ...LIVE, entry };
        return true;
      }
      if (command === "mode.timeline.setRange") {
        const empty = !(Number(args.endUt) > Number(args.startUt));
        const rates = args.rates as number[] | undefined;
        state = {
          ...state,
          noTimeline: empty ? args.noTimeline : "",
          timeline: empty
            ? null
            : {
                startUt: args.startUt,
                endUt: args.endUt,
                atUt: timeline ? at(timeline) : args.startUt,
                playing: timeline?.playing ?? false,
                rate: timeline?.rate ?? 1,
                rates: rates && rates.length > 0 ? rates : [1, 10, 100, 1000],
                marks: args.marks,
                launchUt: args.launchUt,
              },
        };
        anchorMs = performance.now();
        return true;
      }
      if (command === "mode.timeline.seek" && timeline) {
        move(timeline, {});
        state = {
          ...state,
          timeline: { ...(state.timeline as object), atUt: args.ut },
        };
        return true;
      }
      if (command === "mode.timeline.play" && timeline) {
        move(timeline, {
          playing: true,
          rate: Number(args.rate) > 0 ? Number(args.rate) : timeline.rate,
        });
        return true;
      }
      if (command === "mode.timeline.pause" && timeline) {
        move(timeline, {
          playing: false,
          rate: Number(args.rate) > 0 ? Number(args.rate) : timeline.rate,
        });
        return true;
      }
      return false;
    };
    if (!change()) return { success: true };
    say();
    return { success: true };
  };
  for (const s of screens) s.transport.setCommandHandler(answer);
  return { say, answer };
}

/** The live game both screens read: a craft in a circular orbit about Kerbin. */
function emitLive(f: StreamFixture): void {
  f.emit("spaceCenter.scene", { scene: "Flight" });
  f.emit("trackingStation.bodies", {
    bodies: [
      {
        name: "Kerbin",
        index: 1,
        parentIndex: 0,
        radius: 600_000,
        surfaceGravity: 1,
        gravParameter: 3.5316e12,
        sphereOfInfluence: 84_159_286,
        rotationPeriod: 21_549.425,
        orbit: null,
      },
      {
        name: "Mun",
        index: 2,
        parentIndex: 1,
        radius: 200_000,
        surfaceGravity: 0.166,
        gravParameter: 6.5138398e10,
        sphereOfInfluence: 2_429_559,
        rotationPeriod: 138_984.38,
        orbit: null,
      },
    ],
  });
  f.emit("vessel.identity", {
    vesselId: "live",
    name: "Kerbin Station",
    vesselType: 0,
    situation: 6,
    parentBodyIndex: 1,
    launchUt: NOW - 600,
  });
  f.emit("vessel.orbit", orbitFrame.payload, { validAt: NOW });
  // The id the recorded orbit frame names, since a reading about another craft than the active one is not shown.
  f.emit("ksp.activeVessel", {
    vesselId: String(orbitFrame.payload.meta.source).replace("vessel:", ""),
    name: "Kerbin Station",
  });
}

function Tile({
  w,
  h,
  children,
}: {
  w: number;
  h: number;
  children: ReactNode;
}) {
  return (
    <div
      style={{
        width: w,
        height: h,
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        border: "1px solid var(--color-border-subtle)",
        borderRadius: "var(--radius-regular)",
        background: "var(--color-surface-panel)",
      }}
    >
      {children}
    </div>
  );
}

function Widget({
  id,
  w,
  h,
  rows,
}: {
  id: string;
  w: number;
  h: number;
  rows: number;
}) {
  const Component = getComponent(id)?.component;
  if (!Component) throw new Error(`${id} is not registered`);
  return (
    <Tile w={w} h={h}>
      <DashboardItemContext.Provider value={{ instanceId: id }}>
        {/* Names the widget to its panel, as a dashboard tile does, so the sections other code adds to it are drawn. */}
        <WidgetMetaContext.Provider
          value={{ componentId: id, contributionSlots: [] }}
        >
          <ContributionsProvider>
            <Component config={{}} id={id} w={8} h={rows} />
          </ContributionsProvider>
        </WidgetMetaContext.Provider>
      </DashboardItemContext.Provider>
    </Tile>
  );
}

let root: Root | undefined;
let mod: ReturnType<typeof fakeMod> | undefined;

async function settle(ms = 250): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
  await new Promise((r) =>
    requestAnimationFrame(() => requestAnimationFrame(r)),
  );
}

/* A recorded frame is the wire's own JSON, where every figure is a plain number. */
const plain = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

/** A prediction shaped like the one a launch from the editor keeps: the recorded path, drawn `count` ways with its reach and its sideways drift varied. */
function madeUpPrediction(
  frames: readonly string[],
  count: number,
  craft: string,
) {
  const path = frames
    .map((raw) => JSON.parse(raw) as Recorded)
    .filter((m) => m.type === "stream-data" && m.topic === "vessel.flight")
    .flatMap((m) => {
      const p = m.payload as Record<string, unknown>;
      const latitude = plain(p.latitude);
      const longitude = plain(p.longitude);
      const altitude = plain(p.altitudeAsl);
      return latitude === undefined ||
        longitude === undefined ||
        altitude === undefined
        ? []
        : [{ ut: m.meta.validAt, latitude, longitude, altitude }];
    })
    .sort((a, b) => a.ut - b.ut);
  const head = path[0];
  if (!head) throw new Error("no flight path in the recording");
  const runs = Array.from({ length: count }, (_, k) => {
    // Deterministic draws, so a render is the same every time.
    const reach = 1 + 0.16 * Math.sin(k * 2.399) * Math.min(1, 0.4 + k / count);
    const drift = 0.5 * Math.cos(k * 1.713);
    return {
      weight: 1 / count,
      landed: false,
      track: path
        .filter((_, i) => i % 3 === 0)
        .map((p) => {
          const dLat = (p.latitude - head.latitude) * reach;
          const dLon = (p.longitude - head.longitude) * reach;
          return {
            t: p.ut - head.ut,
            latitude: head.latitude + dLat + drift * Math.abs(dLat) * 0.25,
            longitude: head.longitude + dLon + drift * Math.abs(dLat) * 0.12,
            altitude: p.altitude * reach,
          };
        }),
    };
  });
  return { craftName: craft, takenAt: 0, runs, marks: [] };
}

/** Keeps the recorded flight where the hosting screen keeps its recordings. */
async function keepFlight(
  recording: keyof typeof RECORDINGS,
  spread?: Scene["spread"],
): Promise<void> {
  const { fixture, craft } = RECORDINGS[recording];
  const { first, last } = spanOf(fixture.frames);
  const store = new MissionStore({ dbName: `replay-probe-${Date.now()}` });
  await store.saveMission({
    meta: {
      id: FLIGHT_ID,
      vesselName: craft,
      launchedAt: Date.UTC(2026, 10, 18, 20, 30),
      firstFrameUt: first,
      lastFrameUt: last,
      frameCount: fixture.frames.length,
      ...(spread?.tagged
        ? { tags: [{ id: "planted-simulation", label: "Simulation" }] }
        : {}),
    },
    fixture: fixture as never,
  });
  if (spread) {
    await store.saveMissionPrediction(
      FLIGHT_ID,
      madeUpPrediction(fixture.frames, spread.runs, craft),
    );
  }
  registerDataSource(new MissionHistorySource(store));
}

async function render(scene: Scene): Promise<void> {
  const host = document.getElementById("root");
  if (!host) throw new Error("#root missing");
  root?.unmount();
  clearInterval(feeding);
  if (scene.bodies) registerStockBodies(scene.bodies);
  predicted = scene.predicted;
  setModeLayer(undefined);
  resetModeViewForTests();
  if (scene.screen === "both") {
    root = createRoot(host);
    root.render(<Recording />);
    await settle(400);
    return;
  }
  // No margin round the screen: the picture's edge is the screen's edge.
  host.style.padding = "0";
  document.getElementById("probe-purple")?.remove();
  if (scene.purple) {
    const style = document.createElement("style");
    style.id = "probe-purple";
    style.textContent = `
      [data-mode="replay"] { --mode-rule: var(--color-tag-purple-fg) !important; }
      button[aria-label^="Replay "]:hover { color: var(--color-tag-purple-fg) !important; border-color: var(--color-tag-purple-fg) !important; }
    `;
    document.head.appendChild(style);
  }
  const kind: Kind = scene.screen;
  const linked = scene.link === true;
  const toOther = (message: unknown) => window.parent.postMessage(message, "*");
  const recording = scene.recording ?? "lowpass";
  const begins = spanOf(RECORDINGS[recording].fixture.frames).first;
  // A screen fed the recording as its live game stands at the recording's own time.
  const liveAt = scene.liveFed === undefined ? NOW : begins;
  const fixture = setupStreamFixture({ pinnedUt: liveAt + 1 });
  // A linked station has no mod of its own: its commands go to the main frame's, and that mod's word comes back.
  const remote = linked && kind === "station";
  mod = remote
    ? {
        say: () => {},
        answer: (command, args) => {
          toOther({ probe: "command", command, args });
          return { success: true };
        },
      }
    : fakeMod(
        [fixture],
        linked
          ? (state, tick) => toOther({ probe: "state", state, tick })
          : undefined,
        liveAt,
      );
  if (remote) fixture.transport.setCommandHandler(mod.answer);
  if (linked) {
    window.addEventListener("message", (event) => {
      const m = event.data as Record<string, unknown>;
      if (m?.probe === "command" && !remote) {
        mod?.answer(String(m.command), m.args);
        return;
      }
      if (m?.probe === "state" && remote) {
        fixture.emit("mode.state", m.state, { validAt: Number(m.tick) });
        return;
      }
      if (m?.probe === "layer" && remote) {
        setModeLayer((m.layer as ModeLayer | null) ?? undefined);
      }
    });
  }
  // The hosting screen keeps the recordings and runs the mode's source. A lone station in a still is given both, since nothing else is there to feed it.
  const hosts = kind === "main" || !linked;
  if (hosts) await keepFlight(recording, scene.spread);
  const relay = linked
    ? {
        setModeLayer: (layer: ModeLayer | null) =>
          toOther({ probe: "layer", layer }),
      }
    : undefined;

  root = createRoot(host);
  root.render(
    <ThemeProvider theme={harnessTheme}>
      <ModalProvider>
        <fixture.Provider>
          {hosts ? <ModeHost relay={relay} /> : null}
          <Screen scene={scene} kind={kind} />
        </fixture.Provider>
      </ModalProvider>
    </ThemeProvider>,
  );
  await settle(50);
  if (scene.liveFed === undefined) {
    emitLive(fixture);
    mod.say();
  } else {
    mod.say();
    await feedLive(
      fixture,
      RECORDINGS[recording].fixture.frames,
      begins + scene.liveFed,
      scene.liveRate,
    );
  }
  await settle();
  if (scene.predicted) {
    mod.answer("mode.enter", { mode: PLANNING_MODE });
    await settle(600);
    if (scene.at !== undefined) {
      mod.answer("mode.timeline.seek", {
        mode: PLANNING_MODE,
        ut: scene.predicted.launchUt + scene.at,
      });
      await settle();
    }
  }
  if (scene.replay) {
    mod.answer("mode.setInput", {
      mode: "replay",
      key: "flight",
      value: FLIGHT_ID,
    });
    mod.answer("mode.setInput", {
      mode: "replay",
      key: "title",
      value: RECORDINGS[recording].craft,
    });
    mod.answer("mode.enter", { mode: "replay" });
    await settle(600);
    if (scene.at !== undefined) {
      mod.answer("mode.timeline.seek", {
        mode: "replay",
        ut: spanOf(RECORDINGS[recording].fixture.frames).first + scene.at,
      });
      await settle();
    }
  }
}

/**
 * A recording's page: the main screen above a station, each in a frame of its
 * own as each is a browser of its own, with a line of words between that the
 * driver sets as it goes. What one frame says to the other passes through here.
 */
function Recording() {
  const here = window.location.href.split("#")[0];
  useEffect(() => {
    const pass = (event: MessageEvent) => {
      for (const frame of Array.from(document.querySelectorAll("iframe"))) {
        if (frame.contentWindow !== event.source) {
          frame.contentWindow?.postMessage(event.data, "*");
        }
      }
    };
    window.addEventListener("message", pass);
    return () => window.removeEventListener("message", pass);
  }, []);
  const frame = (kind: string) => (
    <iframe
      title={kind}
      data-screen={kind}
      src={`${here}#${kind}`}
      style={{ width: 1280, height: 710, border: 0, display: "block" }}
    />
  );
  return (
    <div style={{ display: "flex", flexDirection: "column" }}>
      {frame("main")}
      <div
        id="caption"
        style={{
          height: 60,
          width: 1280,
          boxSizing: "border-box",
          padding: "0 16px",
          display: "flex",
          alignItems: "center",
          fontSize: 20,
          color: "var(--color-text-primary)",
          background: "var(--color-surface-raised)",
          borderTop: "1px solid var(--color-border-strong)",
          borderBottom: "1px solid var(--color-border-strong)",
        }}
      />
      {frame("station")}
    </div>
  );
}

/** The mode's values laid over the header as well as the tiles, as a screen does it. */
function Layered({ on, children }: { on: boolean; children: ReactNode }) {
  return on ? <ModeLayerProvider>{children}</ModeLayerProvider> : children;
}

function Screen({ scene, kind }: { scene: Scene; kind: Kind }) {
  return (
    <ScreenProvider value={kind}>
      <div
        data-screen={kind}
        style={{
          width: scene.size.w,
          height: scene.size.h,
          position: "relative",
          // Anchors the pane and the Timeline, which are fixed to the screen, to this box.
          transform: "translateZ(0)",
          overflow: "hidden",
          padding: "var(--gutter-screen)",
          // The screen's own layout keeps clear of the docked pane, as the main screen's and a station's do.
          paddingLeft:
            "calc(var(--gutter-screen) + var(--mode-side-width, 0px))",
          boxSizing: "border-box",
        }}
      >
        {scene.header === "out" ? <MissionBanner /> : null}
        <Layered on={scene.header === "in"}>
          {scene.header === "in" ? <MissionBanner /> : null}
          <ModeFrame
            // The main screen names the pane by the craft in live and by the mode otherwise, and a station by the mode. A replay states its own title.
            titleFor={(m) =>
              kind === "main" && m.id === "live" ? "Kerbin Station" : m.name
            }
            ownPlace={kind !== "main"}
            layered={scene.header !== "in"}
          >
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 8,
                alignContent: "flex-start",
              }}
            >
              {scene.track ? (
                <Widget id="ground-track" w={820} h={560} rows={24} />
              ) : null}
              {scene.trackOnly ? null : (
                <Widget id="orbit-view" w={330} h={520} rows={22} />
              )}
              {scene.track ? null : (
                <Widget id="landing-status" w={330} h={520} rows={22} />
              )}
            </div>
          </ModeFrame>
        </Layered>
        {/* The app's own launcher: its button opens the flights list as a window, in the window layer above the stream. */}
        {scene.flights ? <FlightsFab /> : null}
      </div>
    </ScreenProvider>
  );
}

(window as unknown as { __renderReplay: typeof render }).__renderReplay =
  render;
/* Presses one of a widget's actions, as a mapped button on a controller does: Ground Track's Follow is an action. */
(
  window as unknown as { __press: (widget: string, action: string) => void }
).__press = (widget, action) =>
  void dispatchAction(widget, action, { kind: "button", value: true });
