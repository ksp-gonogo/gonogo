import { type PlotLayer, type PlotPoint, value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import {
  buildDescentLayers,
  classifyUrgency,
  type DescentProfileInputs,
  descentFrame,
  holdUrgency,
  nextShownUrgency,
} from "./descentLayers";
import { touchdownBand } from "./hazardVerdict";

/** The descent profile's own marks, tested as data: which layers exist and what they say, not how they are drawn. */

const KERBIN_G = 9.81;

/** A Kerbin entry at 28 km, still far above terminal. */
const ENTRY = {
  currentSpeed: 2200,
  currentAltitude: 28_000,
  terminalVelocity: 300,
  projectedTouchdownSpeed: 95,
  surfaceGravity: KERBIN_G,
};

const byId = (layers: PlotLayer[], id: string) =>
  layers.find((l) => l.id === id);
const ids = (layers: PlotLayer[]) => layers.map((l) => l.id);
const spoken = (layers: PlotLayer[]) =>
  layers
    .map((l) => l.description ?? "")
    .filter(Boolean)
    .join(" | ");

describe("descentFrame", () => {
  it("needs both terminal anchors and a positive altitude span", () => {
    expect(descentFrame(ENTRY)).not.toBeNull();
    expect(descentFrame({ ...ENTRY, terminalVelocity: null })).toBeNull();
    expect(
      descentFrame({ ...ENTRY, projectedTouchdownSpeed: null }),
    ).toBeNull();
    expect(descentFrame({ ...ENTRY, currentAltitude: 0 })).toBeNull();
    expect(descentFrame({ ...ENTRY, currentAltitude: Number.NaN })).toBeNull();
  });

  it("does not require a current speed: the curve stands without the mark", () => {
    expect(descentFrame({ ...ENTRY, currentSpeed: null })).not.toBeNull();
  });

  it("spans the ground to a little above the vessel, and zero to past the fastest", () => {
    const frame = descentFrame(ENTRY);
    expect(frame?.yDomain[0]).toBe(0);
    expect(frame?.yDomain[1]).toBeGreaterThan(28_000);
    // Fastest at the left edge, standing still at the right.
    expect(frame?.xDomain[1]).toBe(0);
    // The vessel is the fastest thing in play, so it sets the span and must not sit on the frame.
    expect(frame?.xDomain[0]).toBeGreaterThan(2200);
  });
});

describe("action urgency", () => {
  it("follows the landing verdict's own touchdown bands, so the two never disagree", () => {
    for (const speed of [0.5, 2, 2.01, 5.5, 6, 6.01, 12, 60]) {
      const band = touchdownBand(speed);
      const urgency = classifyUrgency(speed, 100_000);
      expect(urgency, `${speed} m/s`).toBe(
        band === "SAFE" ? "safe" : "caution",
      );
    }
  });

  it("follows the verdict for a craft whose touchdown limit is known", () => {
    const pod = value("m/s", 14);
    for (const speed of [6.2, 7, 7.01, 14, 14.01]) {
      const band = touchdownBand(speed, pod);
      expect(classifyUrgency(speed, 800, false, pod), `${speed} m/s`).toBe(
        { SAFE: "safe", MARGINAL: "caution", DIVERT: "urgent" }[band],
      );
    }
    /* A pod under its own open parachutes comes down at 6.2 m/s. */
    expect(classifyUrgency(6.2, 800, false, pod)).toBe("safe");
    expect(holdUrgency(undefined, 6.2, 800, true, pod)).toBe("safe");
  });

  it("puts exactly the boundary speed in the lower band, in both places", () => {
    // 2 m/s is SAFE and 6 m/s is MARGINAL, the safer band on the boundary, here and in the verdict.
    expect(touchdownBand(2)).toBe("SAFE");
    expect(classifyUrgency(2, 50)).toBe("safe");
    expect(touchdownBand(6)).toBe("MARGINAL");
    expect(classifyUrgency(6, 50)).toBe("caution");
  });

  it("is URGENT only when the touchdown is a crash (past the verdict's last band) AND altitude is critically low", () => {
    expect(classifyUrgency(60, 900)).toBe("urgent");
    expect(classifyUrgency(7, 900)).toBe("urgent");
    expect(classifyUrgency(60, 9_000)).toBe("caution");
    expect(classifyUrgency(6, 900)).toBe("caution");
  });

  it("names a tone rather than a colour, and carries the word to a reader", () => {
    const urgent = buildDescentLayers({
      ...ENTRY,
      projectedTouchdownSpeed: 60,
      currentAltitude: 900,
    });
    expect(byId(urgent, "vessel")?.tone).toBe("nogo");
    expect(byId(urgent, "urgency")).toMatchObject({
      kind: "caption",
      text: "URGENT",
      tone: "nogo",
    });
    // Colour is never the only channel carrying urgency (WCAG 1.4.1).
    expect(spoken(urgent)).toContain("URGENT, slow now");
  });
});

describe("buildDescentLayers", () => {
  it("contributes NOTHING at all when the plot cannot be drawn", () => {
    // No layers, so nothing is drawn and nothing is spoken.
    expect(buildDescentLayers({ ...ENTRY, terminalVelocity: null })).toEqual(
      [],
    );
  });

  it("draws the terminal curve from the ground to above the vessel", () => {
    const curve = byId(buildDescentLayers(ENTRY), "terminal-curve");
    expect(curve?.kind).toBe("series");
    const points = (curve as Extract<PlotLayer, { kind: "series" }>).points;
    expect(points[0]).toEqual({ x: 95, y: 0 });
    expect(points[points.length - 1].y).toBeGreaterThan(28_000);
    // Bold, so it reads against the trace laid over it.
    expect(
      (curve as Extract<PlotLayer, { kind: "series" }>).weight,
    ).toBeGreaterThan(1);
  });

  it("keeps the curve's tone off the SAFE mark's, so the two never blend", () => {
    const safe = buildDescentLayers({ ...ENTRY, projectedTouchdownSpeed: 1.5 });
    expect(byId(safe, "vessel")?.tone).toBe("go");
    expect(byId(safe, "terminal-curve")?.tone).toBe("neutral");
  });

  it("shades the DECELERATING half-plane on the faster side of the curve", () => {
    const region = byId(buildDescentLayers(ENTRY), "decelerating");
    expect(region).toMatchObject({ kind: "region", side: "right" });
    // The wash is named: it is the boundary the plot is built around.
    expect((region as Extract<PlotLayer, { kind: "region" }>).label).toBe(
      "DECELERATING",
    );
  });

  it("washes the plot with THIS body's sky, and a neutral one when unknown", () => {
    const duna = buildDescentLayers({ ...ENTRY, atmosphereColor: "#c1440e" });
    expect(byId(duna, "atmosphere-bands")?.kind).toBe("field");
    expect(
      (byId(duna, "atmosphere-bands") as Extract<PlotLayer, { kind: "field" }>)
        .tint,
    ).toBe("#c1440e");
    const unknown = buildDescentLayers(ENTRY);
    expect(
      (
        byId(unknown, "atmosphere-bands") as Extract<
          PlotLayer,
          { kind: "field" }
        >
      ).tint,
    ).toContain("var(--color");
  });

  it("makes the haze thickest at the ground and fades it toward nothing high up", () => {
    const field = byId(
      buildDescentLayers(ENTRY),
      "atmosphere-bands",
    ) as Extract<PlotLayer, { kind: "field" }>;
    const at = (alt: number) =>
      field.stops.reduce((best, s) =>
        Math.abs(s.at - alt) < Math.abs(best.at - alt) ? s : best,
      ).intensity;
    expect(at(0)).toBe(1);
    expect(at(14_000)).toBeLessThan(1);
    expect(at(31_000)).toBeLessThan(at(14_000));
  });

  it("fades the haze to NOTHING once the plot spans thin enough air", () => {
    // The halving bands stop below a floor, so a steep density column ends in clear air; the anchors' ratio decides it, not the altitude.
    const field = byId(
      buildDescentLayers({ ...ENTRY, terminalVelocity: 600 }),
      "atmosphere-bands",
    ) as Extract<PlotLayer, { kind: "field" }>;
    expect(field.stops[field.stops.length - 1].intensity).toBe(0);
  });

  it("draws NO trace at all without the body's surface gravity", () => {
    // An absent gravity renders as an absent trace, never one against a guessed body.
    const layers = buildDescentLayers({ ...ENTRY, surfaceGravity: null });
    expect(ids(layers)).not.toContain("trace-estimate");
    expect(ids(layers)).not.toContain("settle");
    // And the curve is still there: the plot loses the projection, not itself.
    expect(byId(layers, "terminal-curve")).toBeDefined();
  });

  it("draws no trace and no mark without a current speed to leave from", () => {
    const layers = buildDescentLayers({ ...ENTRY, currentSpeed: null });
    expect(ids(layers)).not.toContain("trace-estimate");
    expect(ids(layers)).not.toContain("vessel");
    expect(byId(layers, "terminal-curve")).toBeDefined();
  });

  it("runs the trace from the vessel down to the ground", () => {
    const trace = [
      byId(buildDescentLayers(ENTRY), "trace-estimate"),
      byId(buildDescentLayers(ENTRY), "trace-settled"),
    ].filter(Boolean) as Extract<PlotLayer, { kind: "series" }>[];
    const points = trace.flatMap((t) => t.points);
    expect(points.length).toBeGreaterThan(10);
    expect(Math.min(...points.map((p) => p.y))).toBe(0);
    expect(Math.max(...points.map((p) => p.y))).toBe(28_000);
  });

  it("dashes the part of the trace still to cross the transonic region", () => {
    const supersonic = buildDescentLayers({ ...ENTRY, mach: 7 });
    const subsonic = buildDescentLayers({
      currentSpeed: 105,
      currentAltitude: 900,
      terminalVelocity: 88,
      projectedTouchdownSpeed: 84,
      surfaceGravity: KERBIN_G,
      mach: 0.31,
    });
    expect(
      (
        byId(supersonic, "trace-estimate") as Extract<
          PlotLayer,
          { kind: "series" }
        >
      ).dashed,
    ).toBe(true);
    expect(
      (
        byId(subsonic, "trace-estimate") as Extract<
          PlotLayer,
          { kind: "series" }
        >
      ).dashed,
    ).toBe(false);
  });

  it("marks and names the height the descent settles at", () => {
    const layers = buildDescentLayers(ENTRY);
    const settle = byId(layers, "settle");
    expect(settle?.kind).toBe("annotation");
    expect(
      (settle as Extract<PlotLayer, { kind: "annotation" }>).label,
    ).toMatch(/^SETTLES /);
    // And to a reader, so the shape is never the only channel.
    expect(spoken(layers)).toContain("settles onto the terminal curve");
  });

  it("says so when the descent never settles before the ground", () => {
    // Arriving still slowing is the reading the plot exists for, so it must not be told by an absent tick alone.
    const layers = buildDescentLayers({
      currentSpeed: 2200,
      currentAltitude: 900,
      terminalVelocity: 1800,
      projectedTouchdownSpeed: 900,
      surfaceGravity: KERBIN_G,
    });
    expect(byId(layers, "settle")).toBeUndefined();
    expect(spoken(layers)).toContain("never settles onto the terminal curve");
  });

  it("puts exactly one vessel mark on the plot, as a dot", () => {
    const marks = buildDescentLayers(ENTRY).filter(
      (l) => l.kind === "marker" && l.id === "vessel",
    );
    expect(marks).toHaveLength(1);
    expect(marks[0]).toMatchObject({ shape: "dot" });
  });

  describe("the drag chevron", () => {
    const withRatio = (dragToWeight: number | null) =>
      byId(buildDescentLayers({ ...ENTRY, dragToWeight }), "drag") as
        | Extract<PlotLayer, { kind: "marker" }>
        | undefined;

    it("is absent without a positive, finite ratio", () => {
      expect(withRatio(null)).toBeUndefined();
      expect(withRatio(0)).toBeUndefined();
      expect(withRatio(Number.NaN)).toBeUndefined();
    });

    it("is an OPEN chevron above the mark, never a filled arrow through it", () => {
      const chevron = withRatio(1.6);
      expect(chevron).toMatchObject({ shape: "chevron-up" });
      // Drag pulls the vessel back, so the chevron sits above rather than trailing.
      expect(chevron?.offsetPx).toBeLessThan(0);
    });

    it("scales with the ratio and clamps, so a huge reading never runs away", () => {
      const small = withRatio(0.2)?.scale as number;
      const mid = withRatio(1.5)?.scale as number;
      expect(mid).toBeGreaterThan(small);
      expect(withRatio(3)?.scale).toBe(withRatio(50)?.scale);
    });

    it("never carries the ratio by size alone", () => {
      expect(
        spoken(buildDescentLayers({ ...ENTRY, dragToWeight: 2.4 })),
      ).toContain("drag 2.4× weight");
    });
  });

  it("labels the touchdown readout in full, not a cryptic abbreviation", () => {
    const readout = byId(buildDescentLayers(ENTRY), "touchdown") as Extract<
      PlotLayer,
      { kind: "caption" }
    >;
    expect(readout.caption).toBe("TOUCHDOWN SPEED");
    expect(readout.text).toContain("m/s");
  });

  /** A fall down to `altitude` at terminal speed, through air that thins with height. */
  const fallAt = (altitude: number): DescentProfileInputs => {
    const terminalVelocity = 8.5 * Math.exp(altitude / 2400);
    return {
      ...ENTRY,
      currentAltitude: altitude,
      currentSpeed: terminalVelocity,
      terminalVelocity,
      projectedTouchdownSpeed: 8.5,
    };
  };

  it.each([
    ["all the way down at the default size", 155, 95, 42, []],
    // The lines cross the middle of so small a plot between these heights, and no corner is clear of them.
    ["high up and low down at phone width", 111, 61, 54, [2400, 6000]],
  ])("keeps the touchdown speed and its urgency clear of the lines %s", (_, size, width, height, [
    from = 0,
    to = 0,
  ]) => {
    const PAD = 3;
    /** The region's own words, up the left edge. */
    const STRIP = 13;
    for (let altitude = 9000; altitude > 1; altitude *= 0.9) {
      if (altitude > from && altitude < to) continue;
      const inputs = fallAt(altitude);
      const layers = buildDescentLayers(inputs);
      const anchors = layers.flatMap((l) =>
        l.kind === "caption" ? [l.anchor] : [],
      );
      expect(new Set(anchors).size).toBe(1);
      const [anchor] = anchors;
      const { xDomain, yDomain } = descentFrame(inputs) ?? {
        xDomain: [1, 0],
        yDomain: [0, 1],
      };
      const crossed = layers.flatMap((l) =>
        l.kind !== "series"
          ? []
          : l.points.filter((p) => {
              const x = size * (1 - p.x / xDomain[0]);
              const fromTop = size * (1 - p.y / yDomain[1]);
              const across = anchor.endsWith("left")
                ? x < PAD + STRIP + width
                : x > size - PAD - width;
              const y = anchor.startsWith("top") ? fromTop : size - fromTop;
              return across && y < PAD + height;
            }),
      );
      expect({ altitude, anchor, crossed: crossed.length }).toEqual({
        altitude,
        anchor,
        crossed: 0,
      });
    }
  });

  it("has the touchdown speed at the left high up, and off the upright line at the left once it is low", () => {
    const anchorAt = (altitude: number) =>
      buildDescentLayers(fallAt(altitude)).flatMap((l) =>
        l.kind === "caption" ? [l.anchor] : [],
      );
    expect(anchorAt(9000)).toEqual(["bottom-left", "bottom-left"]);
    expect(anchorAt(5)).toEqual(["bottom-right", "bottom-right"]);
  });
});

describe("a parachute still to open", () => {
  /** 1767 m up at terminal speed under a streamer, with a canopy that opens fully at 1000 m. */
  const STREAMER = {
    currentSpeed: 200,
    currentAltitude: 1767,
    terminalVelocity: 200,
    projectedTouchdownSpeed: 173,
    surfaceGravity: KERBIN_G,
    fullDeploy: { touchdownSpeed: 8, altitude: 1000 },
  };

  const points = (
    id: string,
    inputs: DescentProfileInputs = STREAMER,
  ): readonly PlotPoint[] => {
    const layer = byId(buildDescentLayers(inputs), id);
    return layer?.kind === "series" ? layer.points : [];
  };

  it("steps the terminal curve at the height the canopy opens", () => {
    const curve = points("terminal-curve");
    const atOpening = curve.filter((p) => p.y === 1000);
    expect(atOpening).toHaveLength(2);
    expect(atOpening[0].x).toBeLessThan(10);
    expect(atOpening[1].x).toBeGreaterThan(180);
    expect(curve[0].x).toBeCloseTo(8, 6);
    expect([...curve].sort((a, b) => a.y - b.y)).toEqual(curve);
  });

  it("reads the outcome from the opened canopy", () => {
    const layers = buildDescentLayers(STREAMER);
    expect(byId(layers, "touchdown")).toMatchObject({
      text: "8\u00a0m/s",
    });
    expect(byId(layers, "urgency")).toMatchObject({ text: "CAUTION" });
    expect(spoken(layers)).toContain("projected touchdown 8\u00a0m/s");
  });

  it("holds the fall at the streamer's speed down to the opening, then slows it to the ground", () => {
    const trace = [...points("trace-estimate"), ...points("trace-settled")];
    const above = trace.filter((p) => p.y > 1000);
    expect(Math.min(...above.map((p) => p.x))).toBeGreaterThan(180);
    expect(trace[trace.length - 1].y).toBe(0);
    expect(trace[trace.length - 1].x).toBeCloseTo(8, 0);
  });

  it("puts the whole curve on the opening canopy once it has begun", () => {
    const opening = {
      ...STREAMER,
      currentAltitude: 800,
      fullDeploy: { touchdownSpeed: 8, altitude: null },
    };
    const below = points("terminal-curve", opening).filter((p) => p.y < 800);
    expect(Math.max(...below.map((p) => p.x))).toBeLessThan(10);
  });

  it("leaves the shading of the air as it is without the canopy", () => {
    const bands = (inputs: DescentProfileInputs) =>
      byId(buildDescentLayers(inputs), "atmosphere-bands");
    expect(bands(STREAMER)).toEqual(bands({ ...STREAMER, fullDeploy: null }));
  });
});

describe("a landing on wheels", () => {
  const plane = (sinkSpeed: number | null): DescentProfileInputs => ({
    currentSpeed: 73,
    currentAltitude: 40,
    terminalVelocity: 73,
    projectedTouchdownSpeed: 73,
    surfaceGravity: KERBIN_G,
    touchdownLimit: value("m/s", 12),
    sinkSpeed,
  });
  const urgencyOf = (inputs: DescentProfileInputs) =>
    byId(buildDescentLayers(inputs), "urgency");

  it("is urgent by the speed into the ground, not the speed over it", () => {
    expect(urgencyOf(plane(2))).toMatchObject({ text: "SAFE" });
    expect(urgencyOf(plane(25))).toMatchObject({ text: "URGENT" });
    expect(urgencyOf(plane(null))).toMatchObject({ text: "URGENT" });
  });

  it("still states the whole touchdown speed", () => {
    expect(byId(buildDescentLayers(plane(2)), "touchdown")).toMatchObject({
      text: expect.stringMatching(/^73\sm\/s$/),
    });
  });
});

describe("a descent on the engines", () => {
  const POWERED: DescentProfileInputs = {
    currentSpeed: 10,
    currentAltitude: 100,
    terminalVelocity: 255,
    projectedTouchdownSpeed: 253,
    surfaceGravity: KERBIN_G,
    touchdownLimit: value("m/s", 12),
    powered: { touchdownSpeed: 10 },
  };

  it("states the speed the thrust brings it down at and draws no fall under drag alone", () => {
    const layers = buildDescentLayers(POWERED);
    expect(byId(layers, "touchdown")).toMatchObject({
      text: expect.stringMatching(/^10\sm\/s$/),
    });
    expect(byId(layers, "urgency")).toMatchObject({ text: "CAUTION" });
    expect(byId(layers, "trace-estimate")).toBeUndefined();
    expect(byId(layers, "terminal-curve")).toBeDefined();
  });

  it("states no touchdown where the thrust stops the craft above the ground", () => {
    const layers = buildDescentLayers({
      ...POWERED,
      powered: { touchdownSpeed: null },
    });
    expect(byId(layers, "touchdown")).toBeUndefined();
    expect(byId(layers, "urgency")).toBeUndefined();
    expect(byId(layers, "vessel")).toMatchObject({ tone: "go" });
  });
});

describe("holdUrgency", () => {
  it("rises to a more urgent tier on the first sample past the band edge", () => {
    expect(holdUrgency("caution", 6.01, 800)).toBe("urgent");
    expect(holdUrgency("safe", 2.01, 800)).toBe("caution");
    expect(holdUrgency(undefined, 6.01, 800)).toBe("urgent");
  });

  it("keeps a tier through scatter just under its band edge", () => {
    expect(holdUrgency("urgent", 5.5, 800)).toBe("urgent");
    expect(holdUrgency("caution", 1.8, 800)).toBe("caution");
  });

  it("gives a tier up once the speed is clear of the edge by the margin", () => {
    expect(holdUrgency("urgent", 5.0, 800)).toBe("caution");
    expect(holdUrgency("caution", 1.5, 800)).toBe("safe");
  });

  it("falls straight past an intermediate tier when the speed is well clear of both", () => {
    expect(holdUrgency("urgent", 1.0, 800)).toBe("safe");
  });
});

describe("urgency under a settled canopy", () => {
  it("is not urgent for a descent at terminal speed under open parachutes whose speed scatters over the divert edge", () => {
    expect(classifyUrgency(6.34, 800)).toBe("urgent");
    expect(classifyUrgency(6.34, 800, true)).toBe("caution");
    expect(holdUrgency("urgent", 5.7, 800, true)).toBe("caution");
  });

  it("is still urgent when the settled speed is well past the divert edge", () => {
    expect(classifyUrgency(29, 800, true)).toBe("urgent");
  });
});

describe("nextShownUrgency", () => {
  const at = (ut: number, vesselId = "v1") => ({
    vesselId,
    at: value("ut", ut),
  });
  const urgent = nextShownUrgency(null, at(100), 8, 800);

  it("holds a tier within one descent", () => {
    expect(nextShownUrgency(urgent, at(101), 5.5, 800).tier).toBe("urgent");
  });

  it("classifies fresh after a revert into a gentle descent", () => {
    expect(urgent.tier).toBe("urgent");
    expect(nextShownUrgency(urgent, at(40), 5.5, 800).tier).toBe("caution");
  });

  it("classifies fresh for another vessel", () => {
    expect(nextShownUrgency(urgent, at(101, "v2"), 5.5, 800).tier).toBe(
      "caution",
    );
  });

  it("classifies fresh after the descent data went absent", () => {
    expect(nextShownUrgency(null, at(101), 5.5, 800).tier).toBe("caution");
  });
});
