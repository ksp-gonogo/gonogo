import { registerStockBodies } from "@ksp-gonogo/core";
import type { PlotLayer } from "@ksp-gonogo/sitrep-sdk";
import { beforeAll, describe, expect, it } from "vitest";
import { drawingAt } from "./__fixtures__/entry/entrySeen";
import { FLIGHTS } from "./__fixtures__/entry/flights";
import {
  type Box,
  boxAround,
  isClear,
  labelBox,
  type Spot,
} from "./captionPlacing";
import {
  type EntryPlot,
  entryHeight,
  entryProfile,
  type PlotSize,
  trajectory,
} from "./entryLayers";

const KERBIN = FLIGHTS.kerbin;
const opened = (opening: string) =>
  KERBIN.run.events?.find((e) => e.opening === opening)?.ut ?? 0;
const PART = opened("semi-deployed");

const SIZES: PlotSize[] = [
  { width: 440, height: 268 },
  { width: 440, height: 150 },
  { width: 300, height: 183 },
  { width: 300, height: 102 },
  { width: 210, height: 130 },
  { width: 210, height: 80 },
];

const ids = (plot: EntryPlot | undefined) =>
  plot?.layers.map((l) => l.id) ?? [];
const words = (plot: EntryPlot) =>
  plot.layers.filter(
    (l): l is Extract<PlotLayer, { kind: "marker" }> =>
      l.kind === "marker" && l.shape === "none",
  );

/** The room the corner readouts take, and the words a region has up an edge of the plot. */
function fixedWords(plot: EntryPlot, size: PlotSize) {
  const found: { id: string; box: Box }[] = [];
  const turned = plot.xDomain[0] > plot.xDomain[1];
  const named = plot.layers.filter((l) => l.kind === "region" && l.label);
  for (const l of named) {
    if (l.kind !== "region") continue;
    const onLeft = (l.side === "left") !== turned;
    const x = onLeft ? 7 : size.width - 7;
    found.push({
      id: `${l.id}-edge`,
      box: boxAround({ x, y: size.height / 2 }, 9, (l.label ?? "").length * 6),
    });
  }
  const filled = new Map<string, number>();
  for (const l of plot.layers) {
    if (l.kind !== "caption") continue;
    const lines = l.caption ? 2 : 1;
    const from = filled.get(l.anchor) ?? 6;
    filled.set(l.anchor, from + lines * 12);
    const width = Math.max(l.text.length, l.caption?.length ?? 0) * 5.4 + 2;
    const height = lines * 12 - 2;
    const inset = 6 + 13;
    found.push({
      id: l.id,
      box: boxAround(
        {
          x: l.anchor.endsWith("left")
            ? inset + width / 2
            : size.width - inset - width / 2,
          y: l.anchor.startsWith("top")
            ? from + height / 2
            : size.height - from - height / 2,
        },
        width,
        height,
      ),
    });
  }
  return found;
}

/** Each word drawn that lies over a line, over another or off the edge. */
function touching(plot: EntryPlot, size: PlotSize): string[] {
  const toPx = (p: { x: number; y: number }): Spot => ({
    x:
      ((p.x - plot.xDomain[0]) / (plot.xDomain[1] - plot.xDomain[0])) *
      size.width,
    y:
      size.height *
      (1 - (p.y - plot.yDomain[0]) / (plot.yDomain[1] - plot.yDomain[0])),
  });
  const curves = plot.layers.flatMap((l) => {
    if (l.kind === "series") return [l.points.map(toPx)];
    if (l.kind !== "rule" || l.along !== "y" || typeof l.value !== "number")
      return [];
    const y = l.value;
    return [plot.xDomain.map((x) => toPx({ x, y }))];
  });
  const labels = [
    ...words(plot).map((l) => ({
      id: l.id,
      box: labelBox(toPx(l.at), l.label ?? ""),
    })),
    ...fixedWords(plot, size),
  ];
  return labels.flatMap(({ id, box }) => {
    /* A hair in, so words placed edge to edge do not read as touching. */
    const inner = {
      x0: box.x0 + 0.1,
      x1: box.x1 - 0.1,
      y0: box.y0 + 0.1,
      y1: box.y1 - 0.1,
    };
    const others = labels.filter((l) => l.id !== id).map((l) => l.box);
    return isClear(inner, { ...size, curves, boxes: others }) ? [] : [id];
  });
}

describe("what the plots of an entry draw", () => {
  beforeAll(() => registerStockBodies());

  it("keeps every label in the plot and off the lines and the other labels, on every flight and size", () => {
    const found: string[] = [];
    for (const [name, flown] of Object.entries(FLIGHTS)) {
      const end = flown.run.columns.t.at(-1) ?? 0;
      for (let share = 0.02; share < 0.9; share += 0.08)
        for (const size of SIZES) {
          const drawing = drawingAt(flown, { at: end * share });
          for (const [plotName, plot] of [
            ["profile", entryProfile(drawing, size)],
            ["trajectory", trajectory(drawing, size)],
          ] as const)
            if (plot)
              for (const id of touching(plot, size))
                found.push(
                  `${name} ${share.toFixed(2)} ${size.width}x${size.height} ${plotName} ${id}`,
                );
        }
    }
    expect(found).toEqual([]);
  });

  it("words every moment at the default size, and leaves words off as it shrinks rather than crowd them", () => {
    const drawing = drawingAt(KERBIN, { at: 60 });
    const worded = (size: PlotSize) =>
      ids(entryProfile(drawing, size)).filter((id) => id.endsWith("-words"));
    for (const id of [
      "chutes-part-words",
      "peak-heat-words",
      "peak-load-words",
    ])
      expect(worded(SIZES[0])).toContain(id);
    expect(worded({ width: 120, height: 70 }).length).toBeLessThan(
      worded(SIZES[0]).length,
    );
  });

  it("keeps the touchdown speed at the default size on a body with the top of its air in every clear corner", () => {
    const end = FLIGHTS.duna.run.columns.t.at(-1) ?? 0;
    const plot = entryProfile(
      drawingAt(FLIGHTS.duna, { at: end * 0.1 }),
      SIZES[0],
    );
    expect(ids(plot)).toEqual(expect.arrayContaining(["touchdown", "air"]));
    expect(touching(plot, SIZES[0])).toEqual([]);
  });

  it("writes a parachute set to open at a kilometre as opening at one", () => {
    expect(entryHeight(998)).toMatch(/^1\.0\s*km$/);
    expect(entryHeight(700)).toMatch(/^700\s*m$/);
    expect(entryHeight(17_083)).toMatch(/^17\s*km$/);
  });

  it("draws what has been flown solid and what is predicted dashed", () => {
    const plot = entryProfile(drawingAt(KERBIN, { at: PART - 40 }), SIZES[0]);
    const line = (id: string) => plot.layers.find((l) => l.id === id);
    expect(line("flown")).not.toHaveProperty("dashed");
    expect(line("trace-estimate")).toMatchObject({ dashed: true });
  });

  it("draws only what was flown where there is no prediction", () => {
    const drawing = drawingAt(KERBIN, { at: PART - 40 }, { withRun: false });
    expect(ids(entryProfile(drawing, SIZES[0]))).toContain("flown");
    for (const plot of [
      entryProfile(drawing, SIZES[0]),
      trajectory(drawing, SIZES[0]),
    ])
      for (const id of [
        "trace-estimate",
        "touchdown",
        "to-touchdown",
        "chute-safe",
      ])
        expect(ids(plot)).not.toContain(id);
  });

  it("marks the speeds safe for a parachute until the last is out", () => {
    const at = (t: number) =>
      ids(entryProfile(drawingAt(KERBIN, { at: t }), SIZES[0]));
    expect(at(PART - 5)).toContain("chute-safe");
    expect(at(PART + 5)).not.toContain("chute-safe");
    expect(
      ids(entryProfile(drawingAt(FLIGHTS.noChutes, { at: 60 }), SIZES[0])),
    ).not.toContain("chute-safe");
  });

  it("states no urgency once the predicted touchdown has gone by, and keeps its speed", () => {
    const heard = (KERBIN.run.peakHeat?.ut ?? 0) - 40;
    const landsAt = KERBIN.run.outcome?.ut ?? 0;
    const shown = (at: number) =>
      ids(entryProfile(drawingAt(KERBIN, { at, heard }), SIZES[0]));
    expect(shown(landsAt - 20)).toContain("urgency");
    expect(shown(landsAt + 20)).not.toContain("urgency");
    expect(shown(landsAt + 20)).toContain("touchdown");
  });

  it.each([
    { flight: "a skip", flown: FLIGHTS.skip },
    {
      flight: "a skip that lands on a later pass",
      flown: FLIGHTS.skipThenLands,
    },
  ])("gives no touchdown on the pass that leaves the air, for $flight", ({
    flown,
  }) => {
    const drawing = drawingAt(flown, { at: 20 });
    const side = ids(trajectory(drawing, SIZES[0]));
    expect(side).toContain("flown");
    expect(side).not.toContain("to-touchdown");
    expect(side).not.toContain("touchdown-place");
    const profile = ids(entryProfile(drawing, SIZES[0]));
    expect(profile).not.toContain("touchdown");
    expect(profile).not.toContain("urgency");
  });

  it("marks the touchdown once the craft is on the pass it lands on", () => {
    const drawing = drawingAt(FLIGHTS.skipThenLands, { at: 1_520 });
    expect(ids(trajectory(drawing, SIZES[0]))).toContain("touchdown-place");
    expect(ids(entryProfile(drawing, SIZES[0]))).toContain("touchdown");
  });
});
