import type { CoverageSourceDefinition } from "@ksp-gonogo/core";
import { clearCoverageSources, registerCoverageSource } from "@ksp-gonogo/core";
import type { BodyMask } from "@ksp-gonogo/data";
import { CoverageMaskCacheProvider } from "@ksp-gonogo/data";
import { act, renderHook, waitFor } from "@ksp-gonogo/test-utils";
import type { ReactNode } from "react";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { compositeCoverage, useCoverageGate } from "./useCoverageGate";

// Unmounted in afterEach before clearCoverageSources() notifies subscribers, which would be a state update outside act(); RTL's auto-cleanup runs too late.
const renderedTrees: Array<() => void> = [];

afterEach(() => {
  for (const unmount of renderedTrees) unmount();
  renderedTrees.length = 0;
  clearCoverageSources();
});

function mask(data: number[]): BodyMask {
  return {
    bodyId: "Kerbin",
    layerId: "x",
    width: data.length,
    height: 1,
    data: new Uint8Array(data),
  };
}

describe("compositeCoverage: pure per-cell math", () => {
  it("takes the MAX of weighted intensities across enabled sources at one pixel", () => {
    const sources: CoverageSourceDefinition[] = [
      { id: "example-uplink:altimetry-lo", weight: 192 },
      { id: "example-uplink:altimetry-hi", weight: 255 },
    ];
    const masks = new Map([
      ["example-uplink:altimetry-lo", mask([255])], // 255 * 192/255 = 192
      ["example-uplink:altimetry-hi", mask([100])], // 100 * 255/255 = 100
    ]);
    expect([...compositeCoverage(sources, masks, undefined, 1)]).toEqual([192]); // lo wins here
  });

  it("excludes a source whose augmentSettings.show is explicitly false", () => {
    const sources: CoverageSourceDefinition[] = [
      { id: "example-uplink:biome", weight: 255 },
    ];
    const masks = new Map([["example-uplink:biome", mask([255])]]);
    expect([
      ...compositeCoverage(
        sources,
        masks,
        { "example-uplink:biome": { show: false } },
        1,
      ),
    ]).toEqual([0]);
  });

  it("returns 0 (not fully-dark) when zero sources are enabled, no-coverage-system case", () => {
    expect([...compositeCoverage([], new Map(), undefined, 1)]).toEqual([0]);
  });
});

describe("useCoverageGate: hook integration", () => {
  it("hasAnySource is false with nothing registered, true once a source registers", async () => {
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(CoverageMaskCacheProvider, { children });
    const { result, rerender, unmount } = renderHook(
      () => useCoverageGate("Kerbin", undefined),
      { wrapper },
    );
    renderedTrees.push(unmount);
    expect(result.current.hasAnySource).toBe(false);

    act(() => {
      registerCoverageSource({
        id: "example-uplink:altimetry-hi",
        weight: 255,
      });
      rerender();
    });
    await waitFor(() => expect(result.current.hasAnySource).toBe(true));
  });

  it("picks up a coverage source registered before ANY hook instance is mounted", () => {
    // A source registered before any instance mounts must still be in the cache when the first one does.
    registerCoverageSource({
      id: "example-uplink:altimetry-hi",
      weight: 255,
    });

    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(CoverageMaskCacheProvider, { children });
    const { result, unmount } = renderHook(
      () => useCoverageGate("Kerbin", undefined),
      { wrapper },
    );
    renderedTrees.push(unmount);

    expect(result.current.hasAnySource).toBe(true);
  });

  it("never hands a consumer an open gate for a body whose masks are not built yet", () => {
    registerCoverageSource({
      id: "example-uplink:altimetry-hi",
      weight: 255,
    });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(CoverageMaskCacheProvider, { children });
    const seen: { body: string | undefined; data: Uint8Array | null }[] = [];
    const { rerender, unmount } = renderHook(
      ({ body }: { body: string | undefined }) => {
        const gate = useCoverageGate(body, undefined);
        seen.push({ body, data: gate.data });
        return gate;
      },
      { wrapper, initialProps: { body: undefined as string | undefined } },
    );
    renderedTrees.push(unmount);
    rerender({ body: "Kerbin" });
    rerender({ body: "Mun" });

    const forABody = seen.filter((s) => s.body !== undefined);
    expect(forABody.length).toBeGreaterThan(0);
    for (const s of forABody) expect(s.data?.every((v) => v === 0)).toBe(true);
  });

  it("reports fully-open (hasAnySource false), not a null-data gated state, when no CoverageMaskCacheProvider is mounted", async () => {
    // A source with no cache provider must degrade to open, never blank the map.
    registerCoverageSource({
      id: "example-uplink:altimetry-hi",
      weight: 255,
    });

    const { result, unmount } = renderHook(() =>
      useCoverageGate("Kerbin", undefined),
    );
    renderedTrees.push(unmount);

    await waitFor(() => expect(result.current.hasAnySource).toBe(false));
    expect(result.current.data).toBeNull();
  });
});
