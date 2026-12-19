// GroundTrack's paint gate, not an overlay: a base-layer augment reads the composite grid while painting its own surface, 0 uncovered (paint nothing) to 255 covered (full opacity).
import {
  type CoverageSourceDefinition,
  getCoverageSources,
  onCoverageSourcesChange,
} from "@ksp-gonogo/core";
import { type BodyMask, useCoverageMaskCache } from "@ksp-gonogo/data";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";

export interface CoverageGate {
  /** Composite reveal intensity, one byte per cell, row-major, `width` by `height`. */
  data: Uint8Array | null;
  version: number;
  width: number;
  height: number;
  /**
   * True when a coverage source is registered and a
   * `CoverageMaskCacheProvider` can resolve its masks. False means paint fully
   * open, never a blanked map.
   */
  hasAnySource: boolean;
}

const DEFAULT_WEIGHT = 255;

/* One uncovered cell. A gate with no data at all reads as fully revealed, so a source whose masks are not resolved hands this out instead. */
const UNCOVERED = { data: new Uint8Array(1), width: 1, height: 1 };

/**
 * The brightest weighted mask at every one of `length` cells, over the sources
 * not switched off in `augmentSettings`.
 */
export function compositeCoverage(
  sources: readonly CoverageSourceDefinition[],
  masksByLayer: ReadonlyMap<string, BodyMask>,
  augmentSettings: Record<string, Record<string, unknown>> | undefined,
  length: number,
): Uint8Array {
  /*
   * A mask has two million cells and this runs on the page thread, so each
   * source is one pass over its bytes with the weighting looked up: nothing
   * is called, iterated or searched per cell.
   */
  const out = new Uint8Array(length);
  for (const source of sources) {
    if (augmentSettings?.[source.id]?.show === false) continue;
    const data = masksByLayer.get(source.id)?.data;
    if (!data) continue;
    const weight = source.weight ?? DEFAULT_WEIGHT;
    const weighted = new Uint8Array(256);
    for (let v = 0; v < 256; v++) weighted[v] = Math.round((v * weight) / 255);
    for (let i = 0; i < length; i++) {
      const v = weighted[data[i]];
      if (v > out[i]) out[i] = v;
    }
  }
  return out;
}

// A stable snapshot, since getCoverageSources() allocates per call and would loop useSyncExternalStore. Refreshed by a module-load subscription, so a source registered while no instance is mounted is not missed.
let cachedSources: CoverageSourceDefinition[] = getCoverageSources();
onCoverageSourcesChange(() => {
  cachedSources = getCoverageSources();
});
function getSourcesSnapshot(): CoverageSourceDefinition[] {
  return cachedSources;
}

export function useCoverageGate(
  bodyId: string | undefined,
  augmentSettings: Record<string, Record<string, unknown>> | undefined,
): CoverageGate {
  // Subscribed only to re-render on registry change; the cache is kept fresh at module scope.
  const sources = useSyncExternalStore(
    onCoverageSourcesChange,
    getSourcesSnapshot,
    getSourcesSnapshot,
  );
  const cache = useCoverageMaskCache();
  const [gate, setGate] = useState<CoverageGate & { bodyId?: string }>({
    data: null,
    version: 0,
    width: 0,
    height: 0,
    hasAnySource: cache != null && sources.length > 0,
  });

  useEffect(() => {
    // No cache provider: masks can never resolve, so degrade to fully open.
    if (!cache) {
      setGate((g) => ({ ...g, data: null, hasAnySource: false }));
      return;
    }
    if (!bodyId || sources.length === 0) {
      setGate((g) => ({ ...g, data: null, hasAnySource: sources.length > 0 }));
      return;
    }
    let cancelled = false;
    const masksByLayer = new Map<string, BodyMask>();
    const unsubs: Array<() => void> = [];
    let width = 0;
    let height = 0;

    function recompute(): void {
      if (cancelled || width === 0) return;
      const out = compositeCoverage(
        sources,
        masksByLayer,
        augmentSettings,
        width * height,
      );
      setGate((g) => ({
        bodyId,
        data: out,
        version: g.version + 1,
        width,
        height,
        hasAnySource: true,
      }));
    }

    for (const source of sources) {
      const m = cache.acquire(bodyId, source.id);
      width = m.width;
      height = m.height;
      masksByLayer.set(source.id, m);
      unsubs.push(cache.onChange(bodyId, source.id, recompute));
    }
    recompute();
    return () => {
      cancelled = true;
      for (const u of unsubs) u();
    };
  }, [bodyId, sources, augmentSettings, cache]);

  /*
   * A consumer paints from its own effect, which runs before the one above has
   * built this body's composite, so the gate held for another body (or none)
   * is never handed out as this one's.
   */
  const unresolved =
    cache != null &&
    bodyId !== undefined &&
    sources.length > 0 &&
    (gate.bodyId !== bodyId || gate.data === null);
  /* A new object per body, so a consumer repaints on the change. */
  const closed = useMemo(
    () => ({ ...UNCOVERED, version: 0, hasAnySource: true, bodyId }),
    [bodyId],
  );
  return unresolved ? closed : gate;
}
