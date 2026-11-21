// @vitest-environment node
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  CONTRAST_FLOOR,
  contrastRatio,
  parseColorTokens,
} from "../../theme/src/contrast";
import {
  type Finding,
  judgeTokenUses,
  type ScanOptions,
  scanTokenUses,
} from "../../ui-kit/src/test/tokenUse";

/**
 * The call-site contrast gate over the app's widgets and chrome: every colour
 * token `components` and `ui` draw, measured against the ground it is drawn
 * on, including a token handed to a kit component's prop, which is followed
 * into the kit to the property it paints and judged at the call site that
 * handed it over. ui-kit's own call sites are gated by ui-kit's
 * `tokenCallSites.test.ts` with the same scan.
 */
const PACKAGES = fileURLToPath(new URL("../../../packages/", import.meta.url));
const src = (pkg: string) => join(PACKAGES, pkg, "src");
const tokens = parseColorTokens(
  readFileSync(join(PACKAGES, "theme", "src", "tokens.css"), "utf8"),
);

const KIT = { "@ksp-gonogo/ui-kit": src("ui-kit") };
const SCANNED: Readonly<Record<string, ScanOptions>> = {
  components: { libraries: { ...KIT, "@ksp-gonogo/ui": src("ui") } },
  ui: { libraries: KIT },
};

/**
 * Real contrast findings that no token swap fixes, so the design itself has to
 * change. Each entry is `package/file site: token property on ground`.
 */
const AWAITING_RULING: Readonly<Record<string, string>> = {
  "components/Graph/GraphView.tsx <Graph referenceCurves>: go-mark fill on surface-panel":
    "the circular-orbit reference curve is green as a mark, and Graph also draws a series colour as its label's text, 4.07:1 where text needs 4.5:1",
};

/**
 * Pairs the scan forms that the component never draws, each with what decides
 * the real ground and that the scan cannot see.
 */
const NOT_DRAWN_TOGETHER: Readonly<Record<string, string>> = {
  "components/VesselSchematic/partMeters.tsx <rect>: text-inverse fill on surface-panel":
    "the fuel gauge track is drawn over the part's own colour inside the diagram, and its dark fill is what separates it from that colour",
  "components/VesselSchematic/balanceOverlay.tsx <circle>: surface-app stroke on surface-panel":
    "a balance mark's dark edge lies on the diagram's ground and the craft's parts, which the balance mark check below measures",
  "components/VesselSchematic/balanceOverlay.tsx <polyline>: surface-app stroke on surface-panel":
    "a balance mark's dark edge lies on the diagram's ground and the craft's parts, which the balance mark check below measures",
};

/** Token literals the scan cannot follow to what paints them, each with why. */
const UNTRACED: Readonly<Record<string, string>> = {
  "components/LandingStatus/descentLayers.ts info-mark":
    "the haze tint travels in a plot layer the widget contributes through a registry, not a component it renders",
};

const BALANCE = join(src("components"), "VesselSchematic/balanceOverlay.tsx");
const PARTS = join(src("components"), "VesselSchematic/partShape.tsx");

const tokenOf = (text: string) => /var\(--color-([\w-]+)\)/.exec(text)?.[1];

const opaque = (token: string): string => {
  const value = tokens.get(token);
  if (!value) throw new Error(`the theme declares no ${token}`);
  return value;
};

const channelsOf = (hex: string): number[] => {
  const h = hex.slice(1);
  const full = h.length === 3 ? [...h].map((c) => c + c).join("") : h;
  return [0, 2, 4].map((i) => Number.parseInt(full.slice(i, i + 2), 16));
};

/* What `color-mix(in srgb, ...)` makes of a part's colour for one shaded face. */
const mixed = (hex: string, toward: string, share: number): string => {
  const end = toward === "white" ? 255 : 0;
  const parts = channelsOf(hex).map((c) =>
    Math.round(c + (end - c) * share)
      .toString(16)
      .padStart(2, "0"),
  );
  return `#${parts.join("")}`;
};

/** Every colour a part can show: each fill `colorFor` returns, on each shaded face. */
function partGrounds(source: string): Map<string, string> {
  const body = source.slice(source.indexOf("export function colorFor"));
  const end = body.indexOf("\n}\n");
  const fills = new Set(
    [...body.slice(0, end).matchAll(/return "(var\(--color-[\w-]+\))"/g)].map(
      (m) => tokenOf(m[1]) as string,
    ),
  );
  const faces = [
    ...source.matchAll(/toward: "(black|white)", share: "(\d+)%"/g),
  ].map((m) => ({ toward: m[1], share: Number(m[2]) / 100 }));
  const grounds = new Map<string, string>();
  for (const fill of fills) {
    grounds.set(fill, opaque(fill));
    for (const { toward, share } of faces)
      grounds.set(
        `${fill} ${share * 100}% ${toward}`,
        mixed(opaque(fill), toward, share),
      );
  }
  return grounds;
}

/**
 * Each balance mark against everything it can lie on. A mark reads where its
 * colour clears its dark edge, and either that colour or that edge clears the
 * ground: on the black ground the colour does it, and on a part the same
 * colour as the mark the edge does.
 */
function judgeBalanceMarks(overlay: string, parts: string) {
  const edge = tokenOf(/const HALO = "([^"]+)"/.exec(overlay)?.[1] ?? "");
  if (!edge) throw new Error("the overlay names no edge colour");
  const marks = [...overlay.matchAll(/colour: "(var\(--color-[\w-]+\))"/g)].map(
    (m) => tokenOf(m[1]) as string,
  );
  const grounds = new Map([
    ["surface-app", opaque("surface-app")],
    ...partGrounds(parts),
  ]);
  const floor = CONTRAST_FLOOR["non-text"];
  const faults: string[] = [];
  for (const mark of marks) {
    const hex = opaque(mark);
    const onEdge = contrastRatio(hex, opaque(edge));
    if (onEdge < floor)
      faults.push(`${mark} on its edge ${edge}, ${onEdge.toFixed(2)}:1`);
    for (const [name, ground] of grounds) {
      const best = Math.max(
        contrastRatio(hex, ground),
        contrastRatio(opaque(edge), ground),
      );
      if (best < floor) faults.push(`${mark} on ${name}, ${best.toFixed(2)}:1`);
    }
  }
  return { marks, grounds: grounds.size, faults };
}

function judgeAll() {
  const findings: Finding[] = [];
  const unknown: string[] = [];
  const unplaced: string[] = [];
  let uses = 0;
  for (const [pkg, options] of Object.entries(SCANNED)) {
    const scan = scanTokenUses(src(pkg), options);
    uses += scan.uses.length;
    const judged = judgeTokenUses(scan, tokens);
    findings.push(
      ...judged.findings.map((f) => ({ ...f, key: `${pkg}/${f.key}` })),
    );
    unknown.push(...judged.unknown.map((u) => `${pkg}/${u}`));
    unplaced.push(
      ...scan.unplaced.map((u) => `${pkg}/${u.file}:${u.line} ${u.token}`),
    );
  }
  return { findings, unknown, unplaced, uses };
}

describe("colour tokens at their call sites in components and ui", () => {
  const { findings, unknown, unplaced, uses } = judgeAll();
  const listed = new Set([
    ...Object.keys(AWAITING_RULING),
    ...Object.keys(NOT_DRAWN_TOGETHER),
  ]);
  const untraced = (u: string) => u.replace(/:\d+ /, " ");

  it("traces every colour token to what it paints", () => {
    expect(uses).toBeGreaterThan(1400);
    expect(unplaced.filter((u) => !UNTRACED[untraced(u)])).toEqual([]);
  });

  it("lists no untraced token the scan now follows", () => {
    const still = new Set(unplaced.map(untraced));
    expect(Object.keys(UNTRACED).filter((k) => !still.has(k))).toEqual([]);
  });

  it("names only tokens the theme declares", () => {
    expect(unknown).toEqual([]);
  });

  it("draws every token on grounds it clears", () => {
    expect(
      findings.filter((f) => !listed.has(f.key)).map((f) => f.detail),
    ).toEqual([]);
  });

  it("lists no exception that the scan no longer finds", () => {
    const found = new Set(findings.map((f) => f.key));
    expect([...listed].filter((k) => !found.has(k))).toEqual([]);
  });
});

describe("the balance marks on the Vessel Schematic", () => {
  const overlay = readFileSync(BALANCE, "utf8");
  const parts = readFileSync(PARTS, "utf8");

  it("read on the diagram's ground and on every part colour", () => {
    const judged = judgeBalanceMarks(overlay, parts);
    expect(judged.marks).toHaveLength(3);
    expect(judged.grounds).toBeGreaterThan(20);
    expect(judged.faults).toEqual([]);
  });

  it("fails a mark too dim to read on its own edge", () => {
    const planted = overlay.replace(
      'colour: "var(--color-info-mark)"',
      'colour: "var(--color-surface-raised)"',
    );
    expect(planted).not.toBe(overlay);
    expect(judgeBalanceMarks(planted, parts).faults).toContainEqual(
      expect.stringContaining("surface-raised on its edge surface-app"),
    );
  });

  it("fails an edge that a mark and a part both blend into", () => {
    const planted = overlay.replace(
      'const HALO = "var(--color-surface-app)"',
      'const HALO = "var(--color-text-muted)"',
    );
    expect(planted).not.toBe(overlay);
    const { faults } = judgeBalanceMarks(planted, parts);
    expect(faults).toContainEqual(
      expect.stringContaining("info-mark on its edge text-muted"),
    );
    expect(faults).toContainEqual(
      expect.stringContaining("info-mark on text-muted"),
    );
  });
});

describe("the call-site scan sees a misuse in a widget", () => {
  const root = mkdtempSync(join(tmpdir(), "contrast-call-sites-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const plant = (name: string, source: string): string[] => {
    const dir = join(root, name);
    mkdirSync(dir);
    writeFileSync(join(dir, "Planted.tsx"), source);
    return judgeTokenUses(scanTokenUses(dir, SCANNED.components), tokens)
      .findings.map((f) => f.key)
      .sort();
  };

  it("in a colour handed to a kit component's prop", () => {
    expect(
      plant(
        "prop",
        [
          'import { Meter } from "@ksp-gonogo/ui-kit";',
          "export const Fuel = () => (",
          '  <Meter label="LF" value={1} capacity={2} fillColor="var(--color-go-status)" />',
          ");",
        ].join("\n"),
      ),
    ).toEqual([
      "Planted.tsx <Meter fillColor>: go-status background on surface-raised",
    ]);
  });

  it("in a style object held in a constant", () => {
    expect(
      plant(
        "style",
        [
          'import type { CSSProperties } from "react";',
          "const LABEL: CSSProperties = {",
          '  color: "var(--color-warn-on-status)",',
          "};",
          "export const Label = () => <span style={LABEL}>NET</span>;",
        ].join("\n"),
      ),
    ).toEqual([
      "Planted.tsx <span> style: warn-on-status color on surface-panel",
    ]);
  });

  it("in a tone map read through the widget's own component", () => {
    expect(
      plant(
        "tone",
        [
          "const TONE = {",
          '  go: "var(--color-go-status)",',
          '  nogo: "var(--color-nogo-text)",',
          "} as const;",
          "function Dot({ colour }: { colour: string }) {",
          "  return <svg><circle r={4} fill={colour} /></svg>;",
          "}",
          'export const Link = ({ tone }: { tone: "go" | "nogo" }) => (',
          "  <Dot colour={TONE[tone]} />",
          ");",
        ].join("\n"),
      ),
    ).toEqual(["Planted.tsx <circle>: go-status fill on surface-panel"]);
  });
});
