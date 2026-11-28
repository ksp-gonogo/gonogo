import { render } from "@ksp-gonogo/test-utils";
import { TONE_TEXT } from "@ksp-gonogo/ui-kit";
import { describe, expect, it } from "vitest";
import { computeTiers } from "./graph-layout";
import { TechGraph } from "./TechGraph";
import type { TechNode } from "./wire";

const node = (
  id: string,
  state: TechNode["state"],
  parents: string[] = [],
): TechNode => ({
  id,
  title: `Title ${id}`,
  description: "",
  scienceCost: 45,
  state,
  parents,
  parts: [],
});

/* start and basic are researched; general is researchable; adv and heavy are locked behind it; side hangs off start. */
const NODES = [
  node("start", "Available"),
  node("basic", "Available", ["start"]),
  node("general", "Unavailable", ["basic"]),
  node("adv", "Unavailable", ["general"]),
  node("heavy", "Unavailable", ["adv"]),
  node("side", "Unavailable", ["start"]),
];

function strokes(selectedId: string | null): Record<string, string | null> {
  const { container } = render(
    <TechGraph
      nodes={NODES}
      tiers={computeTiers(NODES)}
      researchable={new Set(["general", "side"])}
      dimmed={() => false}
      selectedId={selectedId}
      onSelect={() => {}}
    />,
  );
  const out: Record<string, string | null> = {};
  for (const path of container.querySelectorAll("path[data-edge]")) {
    out[path.getAttribute("data-edge") as string] = path.getAttribute("stroke");
  }
  return out;
}

describe("the tech graph's path to a selected node", () => {
  it("draws every link still to buy on the way to a locked node in the researchable tone", () => {
    const s = strokes("heavy");
    expect(s["basic->general"]).toBe(TONE_TEXT.info);
    expect(s["general->adv"]).toBe(TONE_TEXT.info);
    expect(s["adv->heavy"]).toBe(TONE_TEXT.info);
    expect(s["start->basic"]).toBe("var(--color-border-strong)");
    expect(s["start->side"]).toBe("var(--color-border-strong)");
  });

  it("keeps a researched node's own links in the accent colour", () => {
    const s = strokes("basic");
    expect(s["start->basic"]).toBe("var(--color-accent-fg)");
    expect(s["basic->general"]).toBe("var(--color-accent-fg)");
    expect(s["general->adv"]).toBe("var(--color-border-strong)");
  });

  it("draws no path with nothing selected", () => {
    const s = strokes(null);
    expect(Object.keys(s)).toHaveLength(5);
    expect(
      Object.values(s).every((v) => v === "var(--color-border-strong)"),
    ).toBe(true);
  });
});
