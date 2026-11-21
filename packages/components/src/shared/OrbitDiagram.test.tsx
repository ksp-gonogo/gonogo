import { value } from "@ksp-gonogo/sitrep-sdk";
import { act, render } from "@ksp-gonogo/test-utils";
import {
  expectNoA11yViolations,
  installFixedSizeResizeObserver,
} from "@ksp-gonogo/ui-kit/testing";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OrbitDiagram } from "./OrbitDiagram";

const BASE = {
  sma: 700_000,
  ecc: 0.1,
  apoapsis: 770_000,
  periapsis: 630_000,
  craft: { current: 0 },
  argPe: 0,
};

describe("OrbitDiagram projected overlay", () => {
  it("renders only the current orbit when no projected prop is supplied", () => {
    const { container } = render(<OrbitDiagram {...BASE} />);
    expect(container.querySelectorAll("ellipse")).toHaveLength(1);
  });

  it("renders two ellipses when a projected orbit is supplied", () => {
    const { container } = render(
      <OrbitDiagram
        {...BASE}
        projected={{
          sma: 770_000,
          ecc: 0,
          apoapsis: 770_000,
          periapsis: 770_000,
        }}
      />,
    );
    const ellipses = container.querySelectorAll("ellipse");
    expect(ellipses).toHaveLength(2);
    // Projected ellipse is drawn first (underneath) and is the dashed one.
    expect(ellipses[0].getAttribute("stroke-dasharray")).not.toBeNull();
    expect(ellipses[1].getAttribute("stroke-dasharray")).toBeNull();
  });

  // A single closed path would be a blob covering the gap the corridor exists to show.
  it("fills the region between the two conics as a two-subpath even-odd ring", () => {
    const { container } = render(
      <OrbitDiagram
        {...BASE}
        projected={{
          sma: 800_000,
          ecc: 0.12,
          apoapsis: 896_000,
          periapsis: 704_000,
        }}
        corridor
      />,
    );

    const ring = container.querySelector('path[fill-rule="evenodd"]');
    expect(ring).not.toBeNull();
    const d = ring?.getAttribute("d") ?? "";
    expect(d.match(/M/g) ?? []).toHaveLength(2);
    expect(d.match(/Z/g) ?? []).toHaveLength(2);
  });

  it("draws no corridor without the prop, so every other caller is untouched", () => {
    const { container } = render(
      <OrbitDiagram
        {...BASE}
        projected={{
          sma: 800_000,
          ecc: 0.12,
          apoapsis: 896_000,
          periapsis: 704_000,
        }}
      />,
    );

    expect(container.querySelector('path[fill-rule="evenodd"]')).toBeNull();
  });

  it("withholds the corridor when either conic is unbounded", () => {
    const { container } = render(
      <OrbitDiagram
        {...BASE}
        projected={{ sma: -900_000, ecc: 1.4, apoapsis: 0, periapsis: 650_000 }}
        corridor
      />,
    );

    expect(container.querySelector('path[fill-rule="evenodd"]')).toBeNull();
  });

  it("bakes each conic's own argPe into the ring rather than a shared transform", () => {
    const projected = {
      sma: 800_000,
      ecc: 0.12,
      apoapsis: 896_000,
      periapsis: 704_000,
      argPe: 90,
    };
    const aligned = render(
      <OrbitDiagram
        {...BASE}
        projected={{ ...projected, argPe: 0 }}
        corridor
      />,
    );
    const rotated = render(
      <OrbitDiagram {...BASE} projected={projected} corridor />,
    );

    const of = (r: { container: Element }) =>
      r.container.querySelector('path[fill-rule="evenodd"]')?.getAttribute("d");

    expect(of(aligned)).not.toBeUndefined();
    expect(of(rotated)).not.toEqual(of(aligned));
  });

  it("expands the mini viewBox to contain an argPe-rotated orbit", () => {
    const { container } = render(
      <OrbitDiagram {...BASE} variant="mini" argPe={90} />,
    );
    const vb = container.querySelector("svg")?.getAttribute("viewBox") ?? "";
    const [, , wStr, hStr] = vb.split(" ");
    const w = Number.parseFloat(wStr ?? "0");
    const h = Number.parseFloat(hStr ?? "0");
    // At argPe 90 the long axis is vertical.
    expect(h).toBeGreaterThan(w);
  });

  it("names the apoapsis and its altitude on hover, then goes back to the short label", async () => {
    const user = userEvent.setup();
    // Apoapsis 770 km on a 600 km body is 170 km up.
    const { container } = render(
      <OrbitDiagram {...BASE} bodyRadius={600_000} />,
    );
    const texts = () =>
      Array.from(container.querySelectorAll("text")).map((t) => t.textContent);
    expect(texts()).toContain("Ap");
    const apMarker = container.querySelector(
      'circle[fill="var(--color-apoapsis-mark)"]',
    );
    expect(apMarker).toBeTruthy();
    if (!apMarker) return;
    await user.hover(apMarker);
    expect(texts()).not.toContain("Ap");
    expect(texts().some((t) => /^Apoapsis, .*170\.0\s*km/.test(t ?? ""))).toBe(
      true,
    );
    await user.unhover(apMarker);
    expect(texts()).toContain("Ap");
  });

  it("names the periapsis and its altitude on hover too", async () => {
    const user = userEvent.setup();
    // Periapsis 630 km on a 600 km body is 30 km up.
    const { container } = render(
      <OrbitDiagram {...BASE} bodyRadius={600_000} />,
    );
    const peMarker = container.querySelector(
      'circle[fill="var(--color-periapsis-mark)"]',
    );
    if (!peMarker) throw new Error("no periapsis marker");
    await user.hover(peMarker);
    expect(
      Array.from(container.querySelectorAll("text")).some((t) =>
        /^Periapsis, .*30\.0\s*km/.test(t.textContent ?? ""),
      ),
    ).toBe(true);
  });

  it("names a marker on hover in the mini variant, which draws no labels otherwise", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <OrbitDiagram {...BASE} bodyRadius={600_000} variant="mini" />,
    );
    expect(container.querySelectorAll("text")).toHaveLength(0);
    const apMarker = container.querySelector(
      'circle[fill="var(--color-apoapsis-mark)"]',
    );
    if (!apMarker) throw new Error("no apoapsis marker");
    await user.hover(apMarker);
    expect(
      Array.from(container.querySelectorAll("text")).map((t) => t.textContent),
    ).toEqual([expect.stringMatching(/^Apoapsis, .*170\.0\s*km/)]);
    await user.unhover(apMarker);
    expect(container.querySelectorAll("text")).toHaveLength(0);
  });

  it("names a marker on keyboard focus, and leaves the pointer as it was", () => {
    const { container } = render(
      <OrbitDiagram {...BASE} bodyRadius={600_000} variant="mini" />,
    );
    const apMarker = container.querySelector(
      'circle[fill="var(--color-apoapsis-mark)"]',
    ) as SVGCircleElement | null;
    if (!apMarker) throw new Error("no apoapsis marker");
    act(() => apMarker.focus());
    expect(container.querySelectorAll("text")).toHaveLength(1);
    expect(getComputedStyle(apMarker).cursor).not.toBe("help");
  });

  it("omits the rotation marker when rotationAngleDeg is not supplied", () => {
    const { container } = render(
      <OrbitDiagram {...BASE} bodyRadius={600_000} />,
    );
    // The rotation marker is the only translucent white line.
    const lines = Array.from(container.querySelectorAll("line"));
    const rotationLine = lines.find((l) =>
      (l.getAttribute("stroke") ?? "").includes("--color-highlight"),
    );
    expect(rotationLine).toBeUndefined();
  });

  it("renders the rotation marker when rotationAngleDeg is supplied", () => {
    const { container } = render(
      <OrbitDiagram {...BASE} bodyRadius={600_000} rotationAngleDeg={45} />,
    );
    const lines = Array.from(container.querySelectorAll("line"));
    const rotationLine = lines.find((l) =>
      (l.getAttribute("stroke") ?? "").includes("--color-highlight"),
    );
    expect(rotationLine).toBeTruthy();
  });

  it("names the rotation marker on the full diagram and only then", () => {
    const named = render(
      <OrbitDiagram {...BASE} bodyRadius={600_000} rotationAngleDeg={45} />,
    );
    expect(named.container.textContent).toContain("Spin");
    const unmarked = render(<OrbitDiagram {...BASE} bodyRadius={600_000} />);
    expect(unmarked.container.textContent).not.toContain("Spin");
  });

  it("draws the atmosphere band only when atmosphereDepthM is supplied", () => {
    const without = render(<OrbitDiagram {...BASE} bodyRadius={600_000} />);
    const withBand = render(
      <OrbitDiagram {...BASE} bodyRadius={600_000} atmosphereDepthM={70_000} />,
    );
    const isAtmoCircle = (el: Element) =>
      (el.getAttribute("fill") ?? "").includes(
        "--color-diagram-atmosphere-inert",
      );
    expect(
      Array.from(without.container.querySelectorAll("circle")).some(
        isAtmoCircle,
      ),
    ).toBe(false);
    expect(
      Array.from(withBand.container.querySelectorAll("circle")).some(
        isAtmoCircle,
      ),
    ).toBe(true);
  });

  it("expands the viewBox to contain a larger projected apoapsis", () => {
    const { container: plain } = render(<OrbitDiagram {...BASE} />);
    const { container: withProj } = render(
      <OrbitDiagram
        {...BASE}
        projected={{
          sma: 2_000_000,
          ecc: 0.5,
          apoapsis: 3_000_000,
          periapsis: 1_000_000,
        }}
      />,
    );
    const plainVb = plain.querySelector("svg")?.getAttribute("viewBox") ?? "";
    const withVb = withProj.querySelector("svg")?.getAttribute("viewBox") ?? "";
    const widthOf = (vb: string) => Number.parseFloat(vb.split(" ")[2] ?? "0");
    const rxOf = (c: HTMLElement) =>
      Number.parseFloat(c.querySelector("ellipse")?.getAttribute("rx") ?? "0");
    // The frame is drawn in a fixed number of units across the orbit's extent, so containing a larger orbit shrinks the main one within it.
    expect(rxOf(withProj) / widthOf(withVb)).toBeLessThan(
      rxOf(plain) / widthOf(plainVb),
    );
  });
});

/** A short supplied arc heading straight along +x, so its stop mark is vertical. */
const SUPPLIED = [
  { x: 600_000, y: 0 },
  { x: 650_000, y: 0 },
  { x: 700_000, y: 0 },
];

describe("OrbitDiagram horizon mark", () => {
  it("marks a path that stopped after one revolution", () => {
    const { container } = render(
      <OrbitDiagram
        {...BASE}
        trajectoryPath={SUPPLIED}
        trajectoryFarEnd="revolution"
      />,
    );
    const mark = container.querySelector("[data-trajectory-mark]");
    expect(mark).not.toBeNull();
    expect(mark?.getAttribute("data-trajectory-mark")).toBe("revolution");
  });

  it("does NOT mark a path that merely reached its horizon", () => {
    // Every integrated path is bounded, so a horizon mark would sit on nearly every arc.
    const { container } = render(
      <OrbitDiagram
        {...BASE}
        trajectoryPath={SUPPLIED}
        trajectoryFarEnd="horizon"
      />,
    );

    expect(container.querySelector("[data-trajectory-mark]")).toBeNull();
  });

  it("draws it as a bar across the curve, not as a fade", () => {
    // Geometry, not existence: a zero-length mark or one along the heading would pass an existence check.
    const { container } = render(
      <OrbitDiagram
        {...BASE}
        trajectoryPath={SUPPLIED}
        trajectoryFarEnd="revolution"
      />,
    );
    const mark = container.querySelector("line[data-trajectory-mark]");
    expect(mark).not.toBeNull();
    const x1 = Number.parseFloat(mark?.getAttribute("x1") ?? "0");
    const x2 = Number.parseFloat(mark?.getAttribute("x2") ?? "0");
    const y1 = Number.parseFloat(mark?.getAttribute("y1") ?? "0");
    const y2 = Number.parseFloat(mark?.getAttribute("y2") ?? "0");
    expect(x1).toBeCloseTo(x2, 6);
    expect(Math.abs(y2 - y1)).toBeGreaterThan(0);
    // The scene draws in units of a thousandth of the apoapsis.
    expect(x1).toBeCloseTo(700_000 / (BASE.apoapsis / 1000), 6);
    const path = container.querySelector('path[data-trajectory="supplied"]');
    expect(path?.getAttribute("stroke")).not.toMatch(/url\(#/);
    expect(path?.getAttribute("opacity")).toBeNull();
  });

  it("says a revolution is a drawing convention, not a horizon", () => {
    const { container } = render(
      <OrbitDiagram
        {...BASE}
        trajectoryPath={SUPPLIED}
        trajectoryFarEnd="revolution"
      />,
    );
    const mark = container.querySelector("[data-trajectory-mark]");
    expect(mark?.getAttribute("data-trajectory-mark")).toBe("revolution");
    expect(mark?.textContent).toContain("One revolution drawn");
  });

  it("draws no mark where there is no supplied path to end", () => {
    const { container } = render(<OrbitDiagram {...BASE} />);
    expect(container.querySelector("[data-trajectory-mark]")).toBeNull();
  });

  it("draws no mark from a single point, which has no heading", () => {
    const { container } = render(
      <OrbitDiagram
        {...BASE}
        trajectoryPath={[{ x: 700_000, y: 0 }]}
        trajectoryFarEnd="horizon"
      />,
    );
    expect(container.querySelector("[data-trajectory-mark]")).toBeNull();
  });

  it("has no accessibility violations with the mark drawn", async () => {
    const { container } = render(
      <OrbitDiagram
        {...BASE}
        trajectoryPath={SUPPLIED}
        trajectoryFarEnd="horizon"
      />,
    );
    await expectNoA11yViolations(container);
  });
});

describe("OrbitDiagram craft marks", () => {
  const marks = (container: HTMLElement) =>
    Array.from(container.querySelectorAll("[data-vessel-mark]"));

  it("draws each place the craft is known at with its own mark", () => {
    const { container } = render(
      <OrbitDiagram {...BASE} craft={{ held: 0, modelled: 90 }} />,
    );
    expect(
      marks(container).map((m) => m.getAttribute("data-vessel-mark")),
    ).toEqual(["held", "modelled"]);
  });

  it("draws no vessel where the craft's place is not known", () => {
    const { container } = render(<OrbitDiagram {...BASE} craft={null} />);
    expect(marks(container)).toHaveLength(0);
  });

  it("drops a place the one nearest to now covers, so two marks never sit on each other", () => {
    const { container } = render(
      <OrbitDiagram {...BASE} craft={{ held: 0, modelled: 0.5 }} />,
    );
    expect(
      marks(container).map((m) => m.getAttribute("data-vessel-mark")),
    ).toEqual(["modelled"]);
  });

  it("keeps the vessel mark upright however the orbit is turned", () => {
    const { container } = render(
      <OrbitDiagram {...BASE} argPe={70} craft={{ modelled: 30 }} />,
    );
    const [mark] = marks(container);
    // The orbit's own group is the only thing that turns with the argument of periapsis, and the mark is outside it.
    expect(mark.closest('g[transform^="rotate"]')).toBeNull();
    // Periapsis sits at -argPe on screen, and the craft 30 degrees further round from there.
    const [x, y] = (mark.getAttribute("transform") ?? "")
      .replace(/^translate\(|\)$/g, "")
      .split(" ")
      .map(Number);
    expect((Math.atan2(-y, x) * 180) / Math.PI).toBeCloseTo(100, 5);
  });

  it("colours neither apsis in a reckoning hue", () => {
    const { container } = render(<OrbitDiagram {...BASE} />);
    const fills = Array.from(
      container.querySelectorAll('circle[role="img"]'),
    ).map((c) => c.getAttribute("fill"));
    expect(fills).toEqual([
      "var(--color-apoapsis-mark)",
      "var(--color-periapsis-mark)",
    ]);
  });
});

describe("OrbitDiagram spread arc", () => {
  let restore: () => void;
  beforeEach(() => {
    restore = installFixedSizeResizeObserver({ width: 400, height: 400 });
  });
  afterEach(() => {
    restore();
  });

  it("gives each apsis marker a pointer target wider than the dot, and hovers through it", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <OrbitDiagram {...BASE} bodyRadius={600_000} />,
    );
    const [, , w = 0, h = 0] = (
      container.querySelector("svg")?.getAttribute("viewBox") ?? ""
    )
      .split(" ")
      .map(Number);
    const vbPerPx = Math.max(w / 400, h / 400);
    for (const [apsis, mark, label] of [
      ["ap", "apoapsis", /^Apoapsis, /],
      ["pe", "periapsis", /^Periapsis, /],
    ] as const) {
      const hit = container.querySelector(`[data-apsis-hit="${apsis}"]`);
      const dot = container.querySelector(
        `circle[fill="var(--color-${mark}-mark)"]`,
      );
      if (!hit || !dot) throw new Error(`no ${apsis} marker`);
      expect(hit.getAttribute("cx")).toBe(dot.getAttribute("cx"));
      expect(Number(hit.getAttribute("r"))).toBeCloseTo(12 * vbPerPx, 5);
      expect(Number(hit.getAttribute("r"))).toBeGreaterThan(
        Number(dot.getAttribute("r")),
      );
      await user.hover(hit);
      expect(
        Array.from(container.querySelectorAll("text")).some((t) =>
          label.test(t.textContent ?? ""),
        ),
      ).toBe(true);
      await user.unhover(hit);
    }
  });

  /** True anomalies centred on the craft at 0 degrees, `half` degrees either side. */
  const spreadOf = (half: number) => ({
    anomalies: Array.from({ length: 9 }, (_, i) => -half + (i * half) / 4),
    halfWidth: value("°", half),
  });

  it("draws an arc along the orbit, under the craft marks, with the spread in its tooltip", () => {
    const { container } = render(
      <OrbitDiagram {...BASE} spread={spreadOf(30)} />,
    );

    const arc = container.querySelector("path[data-spread]");
    expect(arc).not.toBeNull();
    expect(arc?.querySelector("title")?.textContent).toContain("30");
    const markGroup = container.querySelector("svg > g > g:last-of-type");
    expect(
      arc && markGroup
        ? arc.compareDocumentPosition(markGroup) &
            Node.DOCUMENT_POSITION_FOLLOWING
        : 0,
    ).toBeTruthy();
  });

  it("draws nothing extra when the reading carries no spread", () => {
    const { container } = render(<OrbitDiagram {...BASE} spread={null} />);
    expect(container.querySelector("path[data-spread]")).toBeNull();
  });

  it("draws nothing for a spread smaller than a pixel, never a minimum width", () => {
    const { container } = render(
      <OrbitDiagram {...BASE} spread={spreadOf(0.00001)} />,
    );
    expect(container.querySelector("path[data-spread]")).toBeNull();
  });
});

/** Kerbin orbit with periapsis 80 km up and apoapsis 6.4 Mm up, in metres. */
const STRETCHED = (() => {
  const sma = 3_855_000;
  const ecc = 0.8236;
  return {
    sma,
    ecc,
    apoapsis: sma * (1 + ecc),
    periapsis: sma * (1 - ecc),
    craft: { current: 20 },
    argPe: 45,
    bodyRadius: 600_000,
  };
})();

/** The closed orbit as a supplied path, points even in eccentric anomaly with periapsis on +x. */
function ringPath(count: number) {
  const { sma, ecc } = STRETCHED;
  const b = sma * Math.sqrt(1 - ecc * ecc);
  return Array.from({ length: count + 1 }, (_, i) => {
    const e = (2 * Math.PI * i) / count;
    return { x: sma * (Math.cos(e) - ecc), y: b * Math.sin(e) };
  });
}

function pathPoints(d: string): { x: number; y: number }[] {
  return d
    .replace(/[ML]/g, " ")
    .trim()
    .split(/\s+/)
    .map((pair) => {
      const [x, y] = pair.split(",").map(Number);
      return { x, y };
    });
}

describe("OrbitDiagram geometry of a stretched closed orbit", () => {
  it("draws every length in drawing units, never in metres", () => {
    // A browser's GPU rasteriser paints a shape millions of units wide as a lens with points at both apsides.
    const { container } = render(
      <OrbitDiagram {...STRETCHED} trajectoryPath={ringPath(128)} />,
    );
    const attributes = ["cx", "cy", "rx", "ry", "r", "stroke-width"];
    const lengths = Array.from(container.querySelectorAll("svg *")).flatMap(
      (el) => attributes.map((a) => Number(el.getAttribute(a) ?? 0)),
    );
    const vb = (container.querySelector("svg")?.getAttribute("viewBox") ?? "")
      .split(" ")
      .map(Number);
    expect(
      Math.max(...lengths.map(Math.abs), ...vb.map(Math.abs)),
    ).toBeLessThan(10_000);
  });

  it("draws the orbit path with no corner, the turn between segments staying small", () => {
    const { container } = render(
      <OrbitDiagram {...STRETCHED} trajectoryPath={ringPath(128)} />,
    );
    const d =
      container
        .querySelector('path[data-trajectory="supplied"]')
        ?.getAttribute("d") ?? "";
    const points = pathPoints(d);
    expect(points.length).toBe(129);
    let widest = 0;
    for (let i = 1; i < points.length - 1; i++) {
      const [a, b, c] = [points[i - 1], points[i], points[i + 1]];
      const turn = Math.abs(
        Math.atan2(
          (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x),
          (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y),
        ),
      );
      widest = Math.max(widest, turn);
    }
    expect((widest * 180) / Math.PI).toBeLessThan(10);
  });

  it("names the apsis altitudes in metres however the scene is scaled", () => {
    const { container } = render(<OrbitDiagram {...STRETCHED} />);
    const labels = Array.from(container.querySelectorAll("[aria-label]")).map(
      (el) => el.getAttribute("aria-label"),
    );
    expect(labels).toContain("Apoapsis altitude 6.4\u00a0Mm");
    expect(labels).toContain("Periapsis altitude 80.0\u00a0km");
  });
});
