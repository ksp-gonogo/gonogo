import {
  type ComponentProps,
  DashboardItemContext,
  getComponent,
  registerStockBodies,
} from "@ksp-gonogo/core";
import { act, cleanup } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import type { ComponentType } from "react";
import { describe, expect, it } from "vitest";
import { listWidgets } from "../../scripts/widgets";
import "../index";
import { AlarmsLauncherProvider } from "../shared/AlarmsLauncher";
import { renderOverRestart } from "./renderOverRestart";
import { type StreamFixture, setupStreamFixture } from "./setupStreamFixture";
import {
  installSizedResizeObserver,
  WidgetContributions,
} from "./widgetDomSnapshot";

interface Block {
  pinnedUt?: number;
  emits: { channel: string; value: unknown; meta?: object }[];
}

const FIXTURE_MODULES = import.meta.glob<{ default: Record<string, unknown> }>(
  "../*/__fixtures__/*.json",
  { eager: true },
);

function blockOf(raw: unknown): Block | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  if (!("emits" in raw) || !Array.isArray(raw.emits)) return undefined;
  return raw as Block;
}

function blocksIn(fixturesPath: string): [string, Block][] {
  const needle = `../${fixturesPath}/`;
  return Object.entries(FIXTURE_MODULES).flatMap(([path, mod]) => {
    const block = blockOf(mod.default._stream);
    return path.startsWith(needle) && block
      ? [[path.slice(needle.length), block] as [string, Block]]
      : [];
  });
}

async function frames(stream: StreamFixture, n = 6) {
  await act(async () => {
    for (let i = 0; i < n; i++) {
      stream.emitFrame();
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
    }
    await new Promise<void>((r) => setTimeout(r, 0));
  });
}

/** Runs one game, which reports each block in turn. */
async function play(stream: StreamFixture, blocks: readonly Block[]) {
  await frames(stream);
  for (const block of blocks) {
    act(() => {
      for (const e of block.emits) stream.emit(e.channel, e.value, e.meta);
    });
    await frames(stream, 2);
  }
  await frames(stream);
}

const start = (ut?: number) =>
  setupStreamFixture({ pinnedUt: ut, suspendFrames: true });

type Widget = ComponentType<ComponentProps<Record<string, unknown>>>;

async function mount(
  widgetId: string,
  mode: { w: number; h: number; config?: Record<string, unknown> },
  ut: number | undefined,
  games: readonly (readonly Block[])[],
) {
  registerStockBodies();
  const def = getComponent(widgetId);
  if (!def) throw new Error(widgetId);
  const Widget = def.component as Widget;
  const restore = installSizedResizeObserver({
    w: mode.w * 41 - 20,
    h: mode.h * 33 - 20,
  });
  const first = start(ut);
  localStorage.clear();
  const { container, restart } = renderOverRestart(
    <DashboardItemContext.Provider value={{ instanceId: "kept" }}>
      <WidgetContributions Widget={Widget}>
        <AlarmsLauncherProvider
          launcher={() => {}}
          creator={() => {}}
          manager={{ find: () => null, remove: () => {} }}
        >
          <Widget
            config={{ ...def.defaultConfig, ...mode.config }}
            id="kept"
            w={mode.w}
            h={mode.h}
          />
        </AlarmsLauncherProvider>
      </WidgetContributions>
    </DashboardItemContext.Provider>,
    first,
  );
  await play(first, games[0]);
  for (const game of games.slice(1)) {
    const next = start(ut);
    restart(next);
    await play(next, game);
  }
  const text = visibleText(container);
  cleanup();
  restore();
  return text;
}

describe("a widget kept over a restart of the game", () => {
  for (const widget of listWidgets()) {
    const blocks = blocksIn(widget.fixturesPath);
    if (blocks.length === 0) continue;
    const mode = widget.modes.reduce((a, b) =>
      a.w * a.h >= b.w * b.h ? a : b,
    );
    it(`${widget.widgetId} says what it would say had the game before never run`, async () => {
      const ut = blocks[0][1].pinnedUt;
      const before = blocks.map(([, block]) => block);
      const kept = await mount(widget.widgetId, mode, ut, [before, []]);
      const fresh = await mount(widget.widgetId, mode, ut, [[]]);
      expect(kept).toBe(fresh);
    });
  }
});
