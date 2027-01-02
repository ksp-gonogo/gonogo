import type { PlotLayer } from "@ksp-gonogo/sitrep-sdk";
import { render } from "@ksp-gonogo/sitrep-sdk/testing";
import { describe, expect, it } from "vitest";
import { LineChart } from "./LineChart";
import { closeHalfPlane, type PlotLayerFrame } from "./plotLayers";
import { RELIEF_RESOLUTION } from "./reliefGrid";

/** A contributor supplies data only; these check the host's decisions: depth stack, clip, palette, and what it drops without room. */

const SIZE = { width: 420, height: 320 };

function chart(layers: PlotLayer[]) {
  return render(
    <LineChart
      series={[]}
      xDomain={[0, 100]}
      yDomainPrimary={[0, 1000]}
      layers={layers}
      aria-label="Test plot"
      {...SIZE}
    />,
  );
}

const drawn = (container: HTMLElement, id: string) =>
  container.querySelector(`[data-plot-layer="${id}"]`);

describe("a layer with a very large number of points", () => {
  it("is scaled and drawn without overflowing the call stack", () => {
    const points = Array.from({ length: 500_000 }, (_, i) => ({
      x: (i % 100) + 0.5,
      y: i % 1000,
    }));
    const { container } = render(
      <LineChart
        series={[]}
        xDomain={[0, 100]}
        layers={[{ kind: "series", id: "long", points }]}
        aria-label="Test plot"
        {...SIZE}
      />,
    );
    expect(drawn(container, "long")).not.toBeNull();
  }, 30_000);
});

describe("the vessel marker shape", () => {
  it("draws the shared vessel mark, in the state the layer names", () => {
    const { container } = chart([
      {
        kind: "marker",
        id: "craft",
        at: { x: 40, y: 400 },
        shape: "vessel",
        markState: "held",
      },
    ]);
    const layer = drawn(container, "craft");
    expect(layer).not.toBeNull();
    expect(layer?.querySelector("[data-vessel-mark]")).toHaveAttribute(
      "data-vessel-mark",
      "held",
    );
  });

  it("is current when the layer names no state", () => {
    const { container } = chart([
      {
        kind: "marker",
        id: "craft",
        at: { x: 40, y: 400 },
        shape: "vessel",
      },
    ]);
    expect(
      drawn(container, "craft")?.querySelector("[data-vessel-mark]"),
    ).toHaveAttribute("data-vessel-mark", "current");
  });
});

describe("a spatial plot's dot lattice", () => {
  const dots = (gridScale?: number) => {
    const { container } = render(
      <LineChart
        series={[]}
        xDomain={[0, 100]}
        yDomainPrimary={[0, 100]}
        spatial
        gridScale={gridScale}
        aria-label="Test plot"
        {...SIZE}
      />,
    );
    return container.querySelectorAll("circle[r='1']").length;
  };

  it("spreads its dots as the scale rises and packs them as it falls, between half and twice the usual gap", () => {
    expect(dots(0.5)).toBeGreaterThan(dots(1));
    expect(dots(1)).toBeGreaterThan(dots(2));
  });

  it("leaves out the dots that fall on the ground, so the lattice is in the sky only", () => {
    const withGround = (layers: PlotLayer[]) => {
      const { container } = render(
        <LineChart
          series={[]}
          xDomain={[0, 100]}
          yDomainPrimary={[0, 100]}
          spatial
          layers={layers}
          aria-label="Test plot"
          {...SIZE}
        />,
      );
      return [...container.querySelectorAll("circle[r='1']")].map((c) =>
        Number(c.getAttribute("cy")),
      );
    };
    const sky = withGround([]);
    const ground = withGround([
      {
        kind: "region",
        id: "ground",
        side: "below",
        boundary: [
          { x: 0, y: 50 },
          { x: 100, y: 50 },
        ],
      },
    ]);
    // Ground at half height: every dot left is above it (a smaller y on screen), and some dots went.
    expect(ground.length).toBeGreaterThan(0);
    expect(ground.length).toBeLessThan(sky.length);
    const mid = SIZE.height / 2;
    expect(Math.max(...ground)).toBeLessThanOrEqual(mid);
  });

  it("leaves out the dots that fall on a sampled relief, where nothing is missing to mark", () => {
    const { container } = render(
      <LineChart
        series={[]}
        xDomain={[0, 100]}
        yDomainPrimary={[0, 100]}
        spatial
        layers={[
          {
            kind: "relief",
            id: "terrain",
            values: [1, 2, 3, 4],
            size: 2,
            bounds: { x0: 0, y0: 0, x1: 50, y1: 100 },
          },
        ]}
        aria-label="Test plot"
        {...SIZE}
      />,
    );
    const xs = [...container.querySelectorAll("circle[r='1']")].map((c) =>
      Number(c.getAttribute("cx")),
    );
    expect(xs.length).toBeGreaterThan(0);
    // The relief covers the left half of the plot, so every dot left is in the right half.
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(SIZE.width / 2 - 1);
  });

  it("clamps the scale to half and twice the usual gap", () => {
    expect(dots(0.1)).toBe(dots(0.5));
    expect(dots(9)).toBe(dots(2));
  });
});

describe("plot layers", () => {
  it("draws a scatter dot given a radius in plot units at that size on screen, and one without at a fixed size", () => {
    const dot = (radius?: number) => {
      const { container, unmount } = chart([
        {
          kind: "series",
          id: "dots",
          style: "scatter",
          points: [{ x: 50, y: 500 }],
          ...(radius === undefined ? {} : { radius }),
        },
      ]);
      const r = Number(container.querySelector("circle")?.getAttribute("r"));
      unmount();
      return r;
    };
    expect(dot(10)).toBeCloseTo(2 * dot(5));
    expect(dot(10)).toBeGreaterThan(dot(1));
    expect(dot()).toBe(1.5);
  });

  it("draws one element per layer, tagged with the contributor's own id", () => {
    const { container } = chart([
      {
        kind: "series",
        id: "curve",
        points: [
          { x: 0, y: 0 },
          { x: 90, y: 900 },
        ],
      },
      { kind: "marker", id: "here", at: { x: 40, y: 400 } },
      { kind: "rule", id: "ceiling", along: "y", value: 700, label: "CEILING" },
    ]);
    expect(drawn(container, "curve")?.tagName.toLowerCase()).toBe("path");
    expect(drawn(container, "here")?.tagName.toLowerCase()).toBe("circle");
    expect(drawn(container, "ceiling")?.tagName.toLowerCase()).toBe("line");
  });

  it("scales data space to the plot rect, so a contributor never sees a pixel", () => {
    const { container } = chart([
      { kind: "marker", id: "corner", at: { x: 0, y: 0 } },
    ]);
    const mark = drawn(container, "corner") as SVGCircleElement;
    expect(Number(mark.getAttribute("cx"))).toBeGreaterThan(0);
    expect(Number(mark.getAttribute("cy"))).toBeLessThan(SIZE.height);
    expect(Number(mark.getAttribute("cy"))).toBeGreaterThan(SIZE.height / 2);
  });

  it("resolves a tone to a theme token, never letting a layer name a colour", () => {
    const { container } = chart([
      { kind: "marker", id: "bad", at: { x: 10, y: 10 }, tone: "nogo" },
    ]);
    expect(drawn(container, "bad")?.getAttribute("fill")).toBe(
      "var(--color-nogo-mark)",
    );
  });

  it("paints context under the readings, whatever order they were contributed", () => {
    // Depth is by kind, never by registration order.
    const { container } = chart([
      {
        kind: "series",
        id: "curve",
        points: [
          { x: 0, y: 0 },
          { x: 90, y: 900 },
        ],
      },
      {
        kind: "field",
        id: "haze",
        along: "y",
        stops: [
          { at: 0, intensity: 1 },
          { at: 1000, intensity: 0 },
        ],
      },
    ]);
    const all = Array.from(container.querySelectorAll("[data-plot-layer]"));
    expect(all.map((el) => el.getAttribute("data-plot-layer"))).toEqual([
      "haze",
      "curve",
    ]);
  });

  it("clips a layer to the plot rect, so a stray curve cannot escape the frame", () => {
    const { container } = chart([
      {
        kind: "series",
        id: "curve",
        points: [
          { x: 0, y: 0 },
          { x: 90, y: 900 },
        ],
      },
    ]);
    const group = drawn(container, "curve")?.closest("g[clip-path]");
    expect(group).not.toBeNull();
  });

  it("joins every layer's own clause into the chart's accessible name", () => {
    const { container } = chart([
      {
        kind: "region",
        id: "decel",
        boundary: [
          { x: 10, y: 0 },
          { x: 40, y: 1000 },
        ],
        side: "right",
        description: "right of the curve is decelerating",
      },
    ]);
    const label = container.querySelector("svg")?.getAttribute("aria-label");
    expect(label).toBe("Test plot; right of the curve is decelerating");
  });

  it("fills a hatched region with a pattern and a plain one with the tone", () => {
    const { container } = chart([
      {
        kind: "region",
        id: "unknown",
        boundary: [
          { x: 10, y: 0 },
          { x: 10, y: 1000 },
        ],
        side: "left",
        hatched: true,
      },
      {
        kind: "region",
        id: "known",
        boundary: [
          { x: 60, y: 0 },
          { x: 60, y: 1000 },
        ],
        side: "right",
      },
    ]);
    const hatched = drawn(container, "unknown");
    expect(hatched?.hasAttribute("data-hatched")).toBe(true);
    expect(hatched?.getAttribute("fill")).toMatch(/^url\(#/);
    expect(container.querySelector("pattern")).not.toBeNull();
    expect(drawn(container, "known")?.hasAttribute("data-hatched")).toBe(false);
  });

  it("adds no clause for a layer with nothing to say", () => {
    const { container } = chart([
      { kind: "marker", id: "here", at: { x: 40, y: 400 } },
    ]);
    expect(container.querySelector("svg")?.getAttribute("aria-label")).toBe(
      "Test plot",
    );
  });

  it("drops layer text on a plot too small to hold it, and keeps the marks", () => {
    const { container } = render(
      <LineChart
        series={[]}
        xDomain={[0, 100]}
        yDomainPrimary={[0, 1000]}
        layers={[
          {
            kind: "caption",
            id: "urgency",
            anchor: "bottom-left",
            text: "URGENT",
            description: "URGENT, slow now",
          },
          { kind: "marker", id: "here", at: { x: 40, y: 400 } },
        ]}
        aria-label="Test plot"
        width={150}
        height={110}
      />,
    );
    expect(drawn(container, "urgency")).toBeNull();
    expect(drawn(container, "here")).not.toBeNull();
    // The reading is not lost, only the room to print it.
    expect(
      container.querySelector("svg")?.getAttribute("aria-label"),
    ).toContain("URGENT, slow now");
  });

  it("breaks a readout wider than the plot onto further lines", () => {
    const { container } = render(
      <LineChart
        series={[]}
        xDomain={[0, 100]}
        yDomainPrimary={[0, 1000]}
        layers={[
          {
            kind: "caption",
            id: "awaiting",
            anchor: "top-left",
            text: "Awaiting a landing prediction",
          },
        ]}
        aria-label="Test plot"
        width={180}
        height={180}
      />,
    );
    const lines = [
      ...(drawn(container, "awaiting")?.querySelectorAll("tspan") ?? []),
    ];
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.map((l) => l.textContent).join("")).toBe(
      "Awaiting a landing prediction",
    );
  });

  it("gives every chart its own gradient ids, so two on a dashboard cannot collide", () => {
    const field: PlotLayer = {
      kind: "field",
      id: "haze",
      along: "y",
      stops: [{ at: 0, intensity: 1 }],
    };
    const a = chart([field]);
    const b = chart([field]);
    const idOf = (c: HTMLElement) =>
      c.querySelector("linearGradient")?.getAttribute("id");
    expect(idOf(a.container)).not.toBe(idOf(b.container));
  });
});

describe("closeHalfPlane", () => {
  const frame = {
    scaleX: (x: number) => x,
    plotX0: 50,
    plotX1: 400,
    plotY0: 10,
    plotY1: 300,
  } as PlotLayerFrame;

  it("returns along the far edge, END corner first, so the ring cannot cross itself", () => {
    // Closing the other way draws a self-crossing bow tie.
    const ring = closeHalfPlane(
      [
        { x: 100, y: 300 },
        { x: 200, y: 10 },
      ],
      "right",
      frame,
    );
    expect(ring.slice(-2)).toEqual([
      { x: 400, y: 10 },
      { x: 400, y: 300 },
    ]);
  });

  it("closes along whichever edge the side names", () => {
    const boundary = [
      { x: 100, y: 300 },
      { x: 200, y: 10 },
    ];
    expect(closeHalfPlane(boundary, "left", frame).slice(-2)).toEqual([
      { x: 50, y: 10 },
      { x: 50, y: 300 },
    ]);
    expect(closeHalfPlane(boundary, "above", frame).slice(-2)).toEqual([
      { x: 200, y: 10 },
      { x: 100, y: 10 },
    ]);
    expect(closeHalfPlane(boundary, "below", frame).slice(-2)).toEqual([
      { x: 200, y: 300 },
      { x: 100, y: 300 },
    ]);
  });
});

describe("open water", () => {
  const SEA: PlotLayer = {
    kind: "water",
    id: "sea",
    view: "plan",
    bounds: { x0: 10, y0: 100, x1: 90, y1: 900 },
    origin: { east: 1_000, north: 2_000 },
    gravity: 9.81,
    tone: "info",
    description: "sea around the site",
  };

  it("draws on a canvas, hidden from assistive technology with its frame, and the chart keeps one accessible description naming it once", () => {
    const { container } = chart([
      SEA,
      {
        kind: "marker",
        id: "site",
        at: { x: 50, y: 500 },
        description: "site",
      },
    ]);
    const water = drawn(container, "sea");
    expect(water?.querySelector("foreignObject")).not.toBeNull();
    expect(water).toHaveAttribute("aria-hidden", "true");
    expect(water?.querySelector("canvas")).not.toBeNull();
    const named = container.querySelectorAll("[aria-label]");
    expect(named.length).toBe(1);
    const label = named[0].getAttribute("aria-label") ?? "";
    expect(label.split("sea around the site").length - 1).toBe(1);
  });

  it("is shaded on the relief's own cells, one flat shade a cell, so the sea is as coarse as the land beside it", () => {
    const { container } = chart([SEA]);
    const canvas = drawn(container, "sea")?.querySelector("canvas");
    expect(canvas?.width).toBe(RELIEF_RESOLUTION);
    expect(canvas?.height).toBe(RELIEF_RESOLUTION);
    expect(canvas?.style.imageRendering).toBe("pixelated");
  });

  it("is drawn over the ground and under every mark", () => {
    const { container } = chart([
      { kind: "marker", id: "site", at: { x: 50, y: 500 } },
      SEA,
      {
        kind: "region",
        id: "ground",
        side: "below",
        boundary: [
          { x: 0, y: 300 },
          { x: 100, y: 300 },
        ],
      },
    ]);
    const order = [...container.querySelectorAll("[data-plot-layer]")].map(
      (n) => n.getAttribute("data-plot-layer"),
    );
    expect(order.indexOf("ground")).toBeLessThan(order.indexOf("sea"));
    expect(order.indexOf("sea")).toBeLessThan(order.indexOf("site"));
  });
});

describe("the relief layer's row order", () => {
  it("draws the first row of its values along the foot of the plot, where bounds.y0 is", () => {
    const { container } = chart([
      {
        kind: "relief",
        id: "r",
        size: 2,
        // The first row high, the second low.
        values: [1, 1, 0, 0],
        bounds: { x0: 0, y0: 0, x1: 100, y1: 1000 },
      },
    ]);
    const rects = [
      ...(drawn(container, "r")?.querySelectorAll("rect") ?? []),
    ].map((r) => ({
      y: Number(r.getAttribute("y")),
      fill: r.getAttribute("fill"),
    }));
    const lowest = rects.reduce((a, b) => (b.y > a.y ? b : a));
    const highest = rects.reduce((a, b) => (b.y < a.y ? b : a));
    // The high value is at the foot (the largest y on screen), the low one at the top.
    expect(lowest.fill).not.toBe(highest.fill);
    expect(lowest.fill).toBe("rgb(132, 130, 116)");
  });
});

describe("the relief layer's absolute bands", () => {
  const fills = (values: number[], bandMetres?: number) => {
    const { container } = chart([
      {
        kind: "relief",
        id: "r",
        size: 2,
        values,
        bounds: { x0: 0, y0: 0, x1: 100, y1: 1000 },
        bands: 6,
        ...(bandMetres === undefined ? {} : { bandMetres }),
      },
    ]);
    return new Set(
      [...(drawn(container, "r")?.querySelectorAll("rect") ?? [])].map((r) =>
        r.getAttribute("fill"),
      ),
    );
  };

  it("colours a height the same whatever else is drawn with it", () => {
    const alone = fills([40, 40, 40, 40], 20);
    const among = fills([40, 40, 900, 900], 20);
    for (const fill of alone) expect(among.has(fill)).toBe(true);
  });

  it("repeats up and down the ramp, so a height far above the first band still has a colour", () => {
    const low = fills([0, 0, 0, 0], 20);
    const highCycle = fills([200, 200, 200, 200], 20);
    expect(highCycle.size).toBe(1);
    expect(low).toEqual(fills([400, 400, 400, 400], 20));
  });

  it("normalises across the values when no band is named", () => {
    expect(fills([0, 0, 500, 500]).size).toBeGreaterThan(1);
  });
});

describe("the relief layer's empty cells", () => {
  const rects = (values: number[], veil?: number[]) => {
    const { container } = chart([
      {
        kind: "relief",
        id: "r",
        size: 2,
        values,
        veil,
        bounds: { x0: 0, y0: 0, x1: 100, y1: 1000 },
      },
    ]);
    return [...(drawn(container, "r")?.querySelectorAll("rect") ?? [])];
  };
  const area = (all: Element[]) =>
    all.reduce(
      (sum, r) =>
        sum +
        (Number(r.getAttribute("width")) - 0.5) *
          (Number(r.getAttribute("height")) - 0.5),
      0,
    );

  it("draws nothing where a cell is empty, and the rest as before", () => {
    const whole = area(rects([5, 5, 5, 5]));
    expect(area(rects([5, 5, 5, 5], [0, 4, 0, 4])) / whole).toBeCloseTo(0.5, 2);
    expect(rects([5, 5, 5, 5], [4, 4, 4, 4])).toHaveLength(0);
  });

  it("takes no colour from an empty cell's value", () => {
    const fills = (empty: number) =>
      rects([0, empty, 10, empty], [0, 4, 0, 4]).map((r) =>
        r.getAttribute("fill"),
      );
    expect(fills(-5000)).toEqual(fills(5000));
  });
});

describe("the relief layer's open water", () => {
  const relief = (values: number[], veil: number[], waterTint?: string) => {
    const { container } = chart([
      {
        kind: "relief",
        id: "r",
        size: 2,
        values,
        veil,
        waterTint,
        bounds: { x0: 0, y0: 0, x1: 100, y1: 1000 },
      },
    ]);
    const ground = [
      ...(drawn(container, "r")?.querySelectorAll(":scope > rect") ?? []),
    ].map((r) => r.getAttribute("fill"));
    return {
      ground,
      water: drawn(container, "r")?.querySelector("[data-open-water]"),
    };
  };

  it("leaves a sunken cell's depth out of the land's colours", () => {
    const land = (floor: number) =>
      relief([0, floor, 10, floor], [0, 5, 0, 5]).ground;
    expect(land(-5000)).toEqual(land(5000));
    expect(land(-5000).length).toBeGreaterThan(0);
  });

  it("colours no cell by height where all of it is water", () => {
    expect(relief([0, 50, 100, 150], [5, 5, 5, 5]).ground).toEqual([]);
  });

  it("draws no water on a theme with no water colour", () => {
    expect(relief([0, 0, 0, 0], [5, 5, 5, 5], "#AD94BE").water).toBeNull();
  });
});

describe("two reliefs drawn side by side", () => {
  it("meet on the line between them without lying over each other", () => {
    const half = (id: string, x0: number, x1: number): PlotLayer => ({
      kind: "relief",
      id,
      size: 2,
      values: [5, 5, 5, 5],
      bounds: { x0, y0: 0, x1, y1: 1000 },
    });
    const { container } = chart([half("left", 0, 50), half("right", 50, 100)]);
    const edges = (id: string) =>
      [...(drawn(container, id)?.querySelectorAll("rect") ?? [])].map((r) => {
        const x = Number(r.getAttribute("x"));
        return [x, x + Number(r.getAttribute("width"))];
      });
    const end = Math.max(...edges("left").map(([, x1]) => x1));
    const start = Math.min(...edges("right").map(([x0]) => x0));
    expect(end).toBeCloseTo(start, 3);
  });
});

describe("a caption on a true-scale plot", () => {
  const captioned = (xMax: number, width: number, height: number) =>
    drawn(
      render(
        <LineChart
          series={[]}
          spatial
          xDomain={[0, xMax]}
          yDomainPrimary={[0, 100]}
          layers={[
            {
              kind: "caption",
              id: "note",
              anchor: "bottom-left",
              text: "NOTE",
            },
          ]}
          aria-label="Test plot"
          width={width}
          height={height}
        />,
      ).container,
      "note",
    );

  it("is dropped from a low, wide one before it is dropped from a square one as tall", () => {
    expect(captioned(200, 220, 110)).toBeNull();
    expect(captioned(100, 140, 110)).not.toBeNull();
    expect(captioned(200, 560, 280)).not.toBeNull();
  });
});

describe("a marker with no shape", () => {
  it("draws its label alone, with no circle round it", () => {
    const { container } = chart([
      {
        kind: "marker",
        id: "m",
        at: { x: 1, y: 1 },
        shape: "none",
        label: "090°",
      },
    ]);
    expect(container.querySelector('[data-plot-layer="m"]')).toBeNull();
    expect(container.textContent).toContain("090°");
  });
});

describe("a marker whose shape the renderer does not know", () => {
  it("draws no mark, rather than falling back to a chevron", () => {
    const { container } = chart([
      {
        kind: "marker",
        id: "m",
        at: { x: 1, y: 1 },
        shape: "sparkle" as never,
        label: "090\u00b0",
      },
    ]);
    expect(container.querySelector("polyline")).toBeNull();
    expect(container.querySelector('[data-plot-layer="m"]')).toBeNull();
  });
});

describe("the label of a vertical rule", () => {
  const rule = (value: number) =>
    chart([{ kind: "rule", id: "edge", along: "x", value, label: "12:34" }]);

  it.each([
    ["stands right of the line", 40, "start"],
    [
      "stands left of a line at the right edge, so it stays on the plot",
      100,
      "end",
    ],
  ])("%s", (_, value, anchor) => {
    const { container } = rule(value);
    expect(container.querySelector("text[data-rule-label]")).toHaveAttribute(
      "text-anchor",
      anchor,
    );
  });
});

describe("the label of an annotation beside a corner readout", () => {
  const readouts: PlotLayer[] = [
    {
      kind: "caption",
      id: "word",
      anchor: "bottom-right",
      text: "CAUTION",
    },
    {
      kind: "caption",
      id: "speed",
      anchor: "bottom-right",
      caption: "TOUCHDOWN SPEED",
      text: "8 m/s",
    },
  ];
  const mark = (x: number, y: number): PlotLayer => ({
    kind: "annotation",
    id: "settle",
    at: { x, y },
    label: "SETTLES 958 m",
  });
  const labelY = (container: HTMLElement) =>
    Number(
      Array.from(container.querySelectorAll("text"))
        .find((el) => el.textContent === "SETTLES 958 m")
        ?.getAttribute("y"),
    );
  const top = (container: HTMLElement, id: string) =>
    Number(drawn(container, id)?.querySelector("rect")?.getAttribute("y"));

  it.each([
    0, 20, 60, 100,
  ])("stands clear above the readouts for a mark at height %d of 1000", (height) => {
    const { container } = chart([mark(70, height), ...readouts]);
    const y = labelY(container);
    expect(y).toBeGreaterThan(0);
    expect(y).toBeLessThanOrEqual(top(container, "speed"));
  });

  it("cuts the plot's own lines away behind its words", () => {
    const { container } = chart([mark(5, 60)]);
    const label = Array.from(container.querySelectorAll("text")).find(
      (el) => el.textContent === "SETTLES 958 m",
    );
    expect(label).toHaveAttribute("paint-order", "stroke");
  });

  it("stays beside its mark where the readouts are not in the way", () => {
    const { container: alone } = chart([mark(5, 60)]);
    const { container: beside } = chart([mark(5, 60), ...readouts]);
    expect(labelY(beside)).toBe(labelY(alone));
  });
});

describe("the heading of a corner readout", () => {
  const headings = (width: number) => {
    const { container } = render(
      <LineChart
        series={[]}
        xDomain={[0, 100]}
        layers={[
          {
            kind: "caption",
            id: "words",
            anchor: "bottom-left",
            caption: "TOUCHDOWN SPEED",
            text: "9 m/s",
          },
        ]}
        aria-label="Narrow plot"
        width={width}
        height={width}
      />,
    );
    const area = Number(
      container.querySelector("[data-plot-area]")?.getAttribute("width"),
    );
    const words = drawn(container, "words")?.querySelector("text");
    const lines = [...(words?.querySelectorAll("tspan") ?? [])];
    return {
      area,
      heading: (lines.length > 0 ? lines : [words]).map((t) =>
        t?.textContent?.trim(),
      ),
    };
  };

  it("runs on one line where it leaves the plot room beside it", () => {
    expect(headings(300).heading).toEqual(["TOUCHDOWN SPEED"]);
  });

  it("breaks at its spaces on a plot it would take most of the width of", () => {
    const { area, heading } = headings(175);
    expect(area).toBeLessThan(145);
    expect(heading).toEqual(["TOUCHDOWN", "SPEED"]);
  });
});

describe("the label of an annotation on a plot too narrow for it beside its mark", () => {
  const WORDS = "SETTLES 2 km";
  const narrow = (at: number, side?: "left" | "right") =>
    render(
      <LineChart
        series={[]}
        spatial
        yDomainPrimary={[0, 1000]}
        xDomain={[0, 100]}
        layers={[
          ...(side
            ? [
                {
                  kind: "region" as const,
                  id: "r",
                  boundary: [
                    { x: 50, y: 0 },
                    { x: 50, y: 1000 },
                  ],
                  side,
                  label: "OVER",
                },
              ]
            : []),
          {
            kind: "annotation",
            id: "settle",
            at: { x: at, y: 500 },
            label: WORDS,
          },
        ]}
        aria-label="Narrow plot"
        width={150}
        height={150}
      />,
    ).container;
  /** Where the label runs from and to, and its height, by the width of its letters. */
  const label = (container: HTMLElement) => {
    const el = [...container.querySelectorAll("text")].find(
      (t) => t.textContent === WORDS,
    );
    const x = Number(el?.getAttribute("x"));
    const width = WORDS.length * 5.8;
    const from = el?.getAttribute("text-anchor") === "end" ? x - width : x;
    return { from, to: from + width, y: Number(el?.getAttribute("y")) };
  };
  const plot = (container: HTMLElement) => {
    const clip = container.querySelector("clipPath rect");
    const x = Number(clip?.getAttribute("x"));
    return { from: x, to: x + Number(clip?.getAttribute("width")) };
  };
  const mark = (container: HTMLElement) =>
    Number(drawn(container, "settle")?.getAttribute("y1"));

  it.each([
    30, 45, 55, 70,
  ])("stays inside the plot with its mark at %d of 100 across", (at) => {
    const container = narrow(at);
    expect(label(container).from).toBeGreaterThanOrEqual(plot(container).from);
    expect(label(container).to).toBeLessThanOrEqual(plot(container).to);
  });

  it.each([
    "left",
    "right",
  ] as const)("keeps clear of a region worded up the %s edge", (side) => {
    const container = narrow(50, side);
    const { from, to } = label(container);
    if (side === "left") {
      expect(from).toBeGreaterThanOrEqual(plot(container).from + 13);
    } else {
      expect(to).toBeLessThanOrEqual(plot(container).to - 13);
    }
  });

  it("stands off its mark's line when it has to lie across it", () => {
    const container = narrow(50, "left");
    expect(Math.abs(label(container).y - 3 - mark(container))).toBeGreaterThan(
      8,
    );
  });
});

describe("the label of an annotation beside readouts taller than a few lines", () => {
  it("is moved past them rather than left underneath", () => {
    const { container } = render(
      <LineChart
        series={[]}
        spatial
        xDomain={[0, 100]}
        yDomainPrimary={[0, 1000]}
        layers={[
          {
            kind: "annotation",
            id: "settle",
            at: { x: 48, y: 900 },
            label: "SETTLES 656 m",
          },
          { kind: "caption", id: "word", anchor: "top-right", text: "CAUTION" },
          {
            kind: "caption",
            id: "speed",
            anchor: "top-right",
            caption: "TOUCHDOWN SPEED",
            text: "9 m/s",
          },
        ]}
        aria-label="Narrow plot"
        width={123}
        height={123}
      />,
    );
    const label = [...container.querySelectorAll("text")].find(
      (t) => t.textContent === "SETTLES 656 m",
    );
    const backing = drawn(container, "speed")?.querySelector("rect");
    const bottom =
      Number(backing?.getAttribute("y")) +
      Number(backing?.getAttribute("height"));
    expect(Number(label?.getAttribute("y")) - 8).toBeGreaterThanOrEqual(bottom);
  });
});

describe("the label of an annotation among the plot's own lines", () => {
  const WORDS = "SETTLES 958 m";
  /* A fall that slows onto the terminal curve and runs along it to the ground, with the mark where it joins. */
  const LINES = [
    {
      id: "curve",
      points: [
        { x: 60, y: 1000 },
        { x: 120, y: 150 },
        { x: 300, y: 140 },
      ],
    },
    {
      id: "trace",
      points: [
        { x: 15, y: 900 },
        { x: 100, y: 150 },
        { x: 290, y: 140 },
        { x: 290, y: 0 },
      ],
    },
  ];

  /** Whether a straight run enters the box, by walking along it. */
  const enters = (
    [ax, ay]: readonly number[],
    [bx, by]: readonly number[],
    box: { x0: number; x1: number; y0: number; y1: number },
  ) =>
    Array.from({ length: 401 }, (_, i) => i / 400).some((t) => {
      const x = ax + (bx - ax) * t;
      const y = ay + (by - ay) * t;
      return x > box.x0 && x < box.x1 && y > box.y0 && y < box.y1;
    });

  it.each([
    140, 190, 260, 420,
  ])("stands clear of every line on a plot %d px square", (size) => {
    const { container } = render(
      <LineChart
        series={[]}
        spatial
        xDomain={[0, 300]}
        yDomainPrimary={[0, 1000]}
        layers={[
          ...LINES.map((l) => ({ kind: "series" as const, ...l })),
          {
            kind: "annotation",
            id: "settle",
            at: { x: 100, y: 150 },
            label: WORDS,
          },
        ]}
        aria-label="Crowded plot"
        width={size}
        height={size}
      />,
    );
    const el = [...container.querySelectorAll("text")].find(
      (t) => t.textContent === WORDS,
    );
    const x = Number(el?.getAttribute("x"));
    const y = Number(el?.getAttribute("y"));
    const width = WORDS.length * 5.8;
    const from = el?.getAttribute("text-anchor") === "end" ? x - width : x;
    /* From the top of the capitals to the foot of the letters. */
    const box = { x0: from, x1: from + width, y0: y - 8, y1: y + 1 };
    for (const { id } of LINES) {
      const points = [
        ...(drawn(container, id)?.getAttribute("d") ?? "").matchAll(
          /[ML]([\d.-]+),([\d.-]+)/g,
        ),
      ].map((m) => [Number(m[1]), Number(m[2])]);
      expect(points.length).toBeGreaterThan(1);
      points.slice(1).forEach((to, i) => {
        expect(enters(points[i], to, box), `${id} run ${i}`).toBe(false);
      });
    }
  });
});

describe("a plot whose range is given highest first", () => {
  /** x falls from 100 at the left edge to 0 at the right. */
  const turned = (layers: PlotLayer[]) =>
    render(
      <LineChart
        series={[]}
        xDomain={[100, 0]}
        xTickFormat={(v) => `${v} m/s`}
        layers={layers}
        aria-label="Turned plot"
        {...SIZE}
      />,
    ).container;
  const boundary = [
    { x: 40, y: 0 },
    { x: 40, y: 1000 },
  ];
  const across = (el: Element | null) =>
    (el?.getAttribute("points") ?? "")
      .split(" ")
      .map((p) => Number.parseFloat(p));

  it("shades the side a region names in the data, and words it up that edge", () => {
    const container = turned([
      { kind: "region", id: "over", boundary, side: "right", label: "OVER" },
      { kind: "region", id: "under", boundary, side: "left", label: "UNDER" },
    ]);
    const line = across(drawn(container, "over"))[0];
    expect(Math.min(...across(drawn(container, "over")))).toBeLessThan(line);
    expect(Math.max(...across(drawn(container, "over")))).toBe(line);
    expect(Math.min(...across(drawn(container, "under")))).toBe(line);
    const words = (text: string) =>
      Number(
        [...container.querySelectorAll("text")]
          .find((t) => t.textContent === text)
          ?.getAttribute("x"),
      );
    expect(words("OVER")).toBeLessThan(line);
    expect(words("UNDER")).toBeGreaterThan(line);
  });

  it.each([
    ["has room for its words", 40, true],
    ["is narrower than its words", 97, false],
    ["leaves the line along it clear of its words", "touching", false],
  ])("words a region up its edge only where it %s", (_, at, worded) => {
    const width = Number(
      turned([]).querySelector("[data-plot-area]")?.getAttribute("width"),
    );
    const x = typeof at === "number" ? at : 100 * (1 - 14 / width);
    const container = turned([
      {
        kind: "region",
        id: "over",
        boundary: [
          { x, y: 0 },
          { x, y: 1000 },
        ],
        side: "right",
        label: "OVER",
      },
      { kind: "caption", id: "words", anchor: "bottom-left", text: "12" },
    ]);
    expect(drawn(container, "over")).not.toBeNull();
    const texts = [...container.querySelectorAll("text")];
    expect(texts.some((t) => t.textContent === "OVER")).toBe(worded);
    const readout = Number(
      drawn(container, "words")?.querySelector("text")?.getAttribute("x"),
    );
    const edge = Math.min(...across(drawn(container, "over")));
    expect(readout - edge > 13).toBe(worded);
  });

  it("keeps the break between two lines of a right-hand corner out of the space at the edge", () => {
    const lines = [
      ...(drawn(
        turned([
          {
            kind: "caption",
            id: "words",
            anchor: "bottom-right",
            text: "a sentence long enough that it has to be broken over two lines or more of the plot",
          },
        ]),
        "words",
      )?.querySelectorAll("tspan") ?? []),
    ].map((t) => t.textContent ?? "");
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.filter((l) => l.endsWith(" "))).toEqual([]);
    expect(lines.join("")).toContain("a sentence long enough that");
  });

  it("steps a corner's words in from the edge a region is worded up", () => {
    const caption = (layers: PlotLayer[]) => {
      const container = turned([
        ...layers,
        { kind: "caption", id: "words", anchor: "bottom-left", text: "12" },
      ]);
      return Number(
        drawn(container, "words")?.querySelector("text")?.getAttribute("x"),
      );
    };
    const alone = caption([]);
    expect(
      caption([
        { kind: "region", id: "r", boundary, side: "right", label: "OVER" },
      ]),
    ).toBeGreaterThan(alone);
    expect(
      caption([
        { kind: "region", id: "r", boundary, side: "left", label: "UNDER" },
      ]),
    ).toBe(alone);
  });

  it("keeps a caption up an edge clear of the region named there", () => {
    const layers = (named: boolean): PlotLayer[] => [
      {
        kind: "region",
        id: "over",
        boundary,
        side: "right",
        ...(named ? { label: "OVER" } : {}),
      },
      { kind: "caption", id: "note", anchor: "left-edge", text: "NOTE" },
      { kind: "caption", id: "words", anchor: "bottom-left", text: "12" },
    ];
    const x = (container: HTMLElement, text: string) =>
      Number(
        [...container.querySelectorAll("text")]
          .find((t) => t.textContent === text)
          ?.getAttribute("x"),
      );
    const alone = x(turned(layers(false)), "NOTE");
    const both = turned(layers(true));
    expect(x(both, "NOTE")).toBeGreaterThanOrEqual(alone + 12);
    expect(x(both, "12")).toBeGreaterThan(x(both, "NOTE"));
  });

  it("writes its ticks from the left edge to the right without mirroring one", () => {
    const container = turned([]);
    const tick = (text: string) =>
      [...container.querySelectorAll("text")].find(
        (t) => t.textContent === text,
      );
    const fastest = tick("100 m/s");
    const none = tick("0 m/s");
    expect(Number(fastest?.getAttribute("x"))).toBeLessThan(
      Number(none?.getAttribute("x")),
    );
    expect(fastest?.getAttribute("text-anchor")).toBe("start");
    expect(none?.getAttribute("text-anchor")).toBe("end");
  });
});
