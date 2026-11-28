import { NULL_DISPLAY, TONE_TEXT, Unit } from "@ksp-gonogo/ui-kit";
import { useMemo } from "react";
import {
  CARD_H,
  CARD_W,
  displayState,
  layoutGraph,
  type PlacedNode,
} from "./graph-layout";
import {
  EdgeLayer,
  GraphCanvas,
  GraphCard,
  GraphCardMeta,
  GraphCardTitle,
  GraphCost,
  GraphResearched,
  GraphScroll,
} from "./styles";
import type { TechNode } from "./wire";

interface TechGraphProps {
  nodes: TechNode[];
  tiers: Map<string, number>;
  researchable: Set<string>;
  /** Whether a search has filtered this node out. */
  dimmed: (n: TechNode) => boolean;
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export function TechGraph({
  nodes,
  tiers,
  researchable,
  dimmed: isDimmed,
  selectedId,
  onSelect,
}: Readonly<TechGraphProps>) {
  const { placed, width, height } = useMemo(
    () => layoutGraph(nodes, tiers),
    [nodes, tiers],
  );
  const posById = useMemo(() => {
    const m = new Map<string, PlacedNode>();
    for (const p of placed) m.set(p.node.id, p);
    return m;
  }, [placed]);

  /*
   * The selected node and every unresearched node it still depends on: the
   * nodes left to buy before it. Each edge into one of them is on that path
   * and draws in the researchable tone; the selected node's other links keep
   * the accent.
   */
  const toBuy = useMemo(() => {
    const set = new Set<string>();
    const start = selectedId === null ? undefined : posById.get(selectedId);
    if (!start || start.node.state === "Available") return set;
    const queue = [start.node];
    while (queue.length > 0) {
      const n = queue.pop() as TechNode;
      if (set.has(n.id)) continue;
      set.add(n.id);
      for (const parentId of n.parents) {
        const parent = posById.get(parentId)?.node;
        if (parent && parent.state !== "Available") queue.push(parent);
      }
    }
    return set;
  }, [posById, selectedId]);

  // Edges run parent to child, drawn from actual positions.
  const edges = useMemo(() => {
    const list: {
      key: string;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      highlit: "path" | "selected" | null;
    }[] = [];
    for (const p of placed) {
      const child = p;
      for (const parentId of p.node.parents) {
        const parent = posById.get(parentId);
        if (!parent) continue;
        const highlit = toBuy.has(child.node.id)
          ? "path"
          : selectedId !== null &&
              (selectedId === child.node.id || selectedId === parentId)
            ? "selected"
            : null;
        list.push({
          key: `${parentId}->${child.node.id}`,
          x1: parent.x + CARD_W,
          y1: parent.y + CARD_H / 2,
          x2: child.x,
          y2: child.y + CARD_H / 2,
          highlit,
        });
      }
    }
    return list;
  }, [placed, posById, selectedId, toBuy]);

  return (
    <GraphScroll>
      <GraphCanvas style={{ width, height }}>
        <EdgeLayer
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          aria-hidden="true"
        >
          {edges.map((e) => {
            const midX = (e.x1 + e.x2) / 2;
            return (
              <path
                key={e.key}
                data-edge={e.key}
                d={`M ${e.x1} ${e.y1} C ${midX} ${e.y1}, ${midX} ${e.y2}, ${e.x2} ${e.y2}`}
                fill="none"
                stroke={
                  e.highlit === "path"
                    ? TONE_TEXT.info
                    : e.highlit === "selected"
                      ? "var(--color-accent-fg)"
                      : "var(--color-border-strong)"
                }
                strokeWidth={e.highlit ? 2 : 1}
                opacity={e.highlit ? 0.9 : 0.5}
              />
            );
          })}
        </EdgeLayer>
        {placed.map((p) => {
          const ds = displayState(p.node, researchable);
          const dimmed = isDimmed(p.node);
          return (
            <GraphCard
              key={p.node.id}
              type="button"
              $ds={ds}
              $selected={selectedId === p.node.id}
              $dimmed={dimmed}
              style={{ left: p.x, top: p.y, width: CARD_W, height: CARD_H }}
              onClick={() => onSelect(p.node.id)}
              aria-pressed={selectedId === p.node.id}
              aria-label={`${p.node.title}, ${ds}, ${p.node.scienceCost ?? "unknown"} science`}
            >
              <GraphCardTitle $reserve={ds === "researched" ? "1.4em" : "7ch"}>
                {p.node.title}
              </GraphCardTitle>
              <GraphCardMeta $researched={ds === "researched"}>
                {ds === "researched" ? (
                  <GraphResearched $dimmed={dimmed} aria-hidden="true">
                    ✓
                  </GraphResearched>
                ) : (
                  <GraphCost $ds={ds} $dimmed={dimmed}>
                    {p.node.scienceCost ?? NULL_DISPLAY}
                    <Unit>science</Unit>
                  </GraphCost>
                )}
              </GraphCardMeta>
            </GraphCard>
          );
        })}
      </GraphCanvas>
    </GraphScroll>
  );
}
