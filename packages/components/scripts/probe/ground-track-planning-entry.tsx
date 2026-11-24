/**
 * A Ground Track on a descent, with a map source's base layer on its
 * `ground-track.base` slot, laid under a mode that answers for the craft. The
 * map source is a stand-in that reads a per-body biome Topic the way a real
 * one does, so what the render shows is whether the mode lets that Topic
 * through. The driver is `render-ground-track-planning`.
 */
import "./probe-install-host";
import { buildModeLayer } from "@ksp-gonogo/sitrep-client";
import {
  registerAugment,
  registerDynamicTopicPrefix,
  registerUplinkTopic,
  SettingKind,
  type SlotProps,
  useStream,
} from "@ksp-gonogo/sitrep-sdk";
import {
  heldFrames,
  isKeptAtHomeTopicFor,
  isWorldTopicFor,
  TelemetryOverlayProvider,
  useTelemetryClientOptional,
  useTelemetryStoreOptional,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import fixture from "../../src/GroundTrack/__fixtures__/kerbin-over-desert.json";
import { probePayload } from "./payload";
import { PLANTED_UPLINK } from "./plantedUplink";
import { mountProbe, type ProbeMount } from "./probe-entry";

const DOMAIN = "planted-biome";
const AVAILABLE = `${DOMAIN}.available`;
const BIOME_TOPIC = "scansat.biome.Kerbin";
const LAYER_ID = "planted-biome:base";
const BIOMES = [
  [96, 160, 72],
  [214, 188, 104],
  [88, 128, 176],
  [232, 232, 236],
] as const;

registerUplinkTopic(AVAILABLE);
registerDynamicTopicPrefix("scansat.biome.");

interface BiomePayload {
  width: number;
  height: number;
  cells: number[];
}

function StandInBiomeLayer(ctx: SlotProps<"ground-track.base">) {
  const reading = useStream<BiomePayload>(BIOME_TOPIC);
  const grid =
    reading.state === "observed" || reading.state === "held"
      ? reading.value
      : undefined;
  useEffect(() => {
    if (!grid) return;
    const canvas = document.createElement("canvas");
    canvas.width = 720;
    canvas.height = 360;
    const c2d = canvas.getContext("2d");
    if (!c2d) return;
    const cw = canvas.width / grid.width;
    const ch = canvas.height / grid.height;
    grid.cells.forEach((cell, at) => {
      const [r, g, b] = BIOMES[cell % BIOMES.length] ?? BIOMES[0];
      c2d.fillStyle = `rgba(${r}, ${g}, ${b}, 0.85)`;
      c2d.fillRect(
        (at % grid.width) * cw,
        Math.floor(at / grid.width) * ch,
        cw,
        ch,
      );
    });
    ctx.onLayer(LAYER_ID, canvas, Date.now());
    return () => ctx.onLayer(LAYER_ID, null, 0);
  }, [grid, ctx.onLayer]);
  return null;
}

registerAugment({
  id: LAYER_ID,
  augments: "ground-track.base",
  requires: DOMAIN,
  owner: PLANTED_UPLINK,
  label: "Biome",
  suppressesVanillaBase: true,
  component: StandInBiomeLayer,
  settings: [
    { key: "show", type: SettingKind.Bool, label: "Show biome", default: true },
  ],
});

export interface PlanningScene {
  mount(opts: {
    w: number;
    h: number;
    inMode: boolean;
    keptAtHome: boolean;
  }): Promise<void>;
}

/** The mode's layer over the live stream, built as the app's `ModeLayerProvider` builds it. */
function PlanningLayer({ children }: { children: ReactNode }) {
  // gonogo:reads none
  const client = useTelemetryClientOptional();
  // gonogo:reads none
  const store = useTelemetryStoreOptional();
  const overlay = useMemo(
    () =>
      client && store
        ? buildModeLayer(
            {
              mode: "design",
              entry: 1,
              modelled: true,
              frames: fixture._stream.emits
                .filter(
                  (e) =>
                    e.channel === "vessel.identity" ||
                    e.channel === "vessel.flight",
                )
                .map((e, index) =>
                  JSON.stringify({
                    type: "stream-data",
                    topic: e.channel,
                    payload: e.value,
                    meta: {
                      source: "mode",
                      validAt: fixture._stream.pinnedUt - 10,
                      seq: index + 1,
                      deliveredAt: fixture._stream.pinnedUt - 10,
                      vantage: "meta",
                      active: true,
                      staleness: 0,
                      timelineEpoch: 0,
                      sampleId: index + 1,
                      mode: "design",
                    },
                  }),
                ),
            },
            {
              isWorld: (topic) => isWorldTopicFor(store, topic),
              isKeptAtHome: (topic) => isKeptAtHomeTopicFor(store, topic),
              held: heldFrames(client),
            },
          )
        : undefined,
    [client, store],
  );
  useEffect(() => {
    overlay?.store.clock.scrubTo(fixture._stream.pinnedUt);
    overlay?.store.beginFrame();
  }, [overlay]);
  return (
    <TelemetryOverlayProvider overlay={overlay}>
      {children}
    </TelemetryOverlayProvider>
  );
}

let reveal: () => void = () => {};

/** Holds the widget back until the mod's roster has arrived, as it has by the time any tile mounts. */
function RosterGate({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  reveal = () => setOpen(true);
  return open ? <>{children}</> : null;
}

function frames(): Promise<void> {
  return new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
}

let mounted: ProbeMount | null = null;

const scene: PlanningScene = {
  async mount({ w, h, inMode, keptAtHome }) {
    mounted?.unmount();
    const root = document.getElementById("root");
    if (!root) throw new Error("ground-track-planning: #root missing");
    const ut = fixture._stream.pinnedUt;
    const payload = probePayload({
      widgetId: "ground-track",
      fixture,
      size: { w, h },
    });
    mounted = mountProbe(root, payload, {
      wrap: (tree) => (
        <RosterGate>
          {inMode ? <PlanningLayer>{tree}</PlanningLayer> : tree}
        </RosterGate>
      ),
    });
    await mounted.ready;
    const at = { validAt: ut - 5, deliveredAt: ut };
    mounted.emit(
      "system.uplinks",
      {
        uplinks: [],
        delayRoles: {
          trueNow: [AVAILABLE],
          heldAtHome: [],
          trueNowPrefixes: [],
          addressed: [],
          ...(keptAtHome
            ? { keptAtHome: [], keptAtHomePrefixes: ["scansat."] }
            : {}),
        },
      },
      at,
    );
    mounted.emit(AVAILABLE, true, at);
    await frames();
    await new Promise((resolve) => setTimeout(resolve, 300));
    reveal();
    await frames();
    await new Promise((resolve) => setTimeout(resolve, 300));
    mounted.emit(
      BIOME_TOPIC,
      {
        width: 12,
        height: 6,
        cells: Array.from(
          { length: 72 },
          (_, i) => Math.floor(i / 12 + (i % 12) / 3) % 4,
        ),
      },
      at,
    );
    mounted.scrubTo(ut);
    await frames();
    await new Promise((resolve) => setTimeout(resolve, 600));
  },
};

declare global {
  interface Window {
    __planningScene: PlanningScene;
  }
}

window.__planningScene = scene;
