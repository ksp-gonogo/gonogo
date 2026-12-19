import { type Value, value } from "@ksp-gonogo/sitrep-sdk";
import type { CommandButtonHandle, UnitValue } from "@ksp-gonogo/ui-kit";
import {
  Cluster,
  EmptyState,
  FilterChip,
  FramedDisplay,
  Grid,
  Panel,
  Section,
  Stack,
  Stat,
  Unit,
  useRowFilter,
  writeQuantity,
} from "@ksp-gonogo/ui-kit";
import { type CSSProperties, useMemo, useState } from "react";
import { DetailPanel } from "./DetailPanel";
import {
  computeResearchable,
  computeTiers,
  displayState,
  GRAPH_MIN_COLS,
} from "./graph-layout";
import { NodeRow } from "./NodeRow";
import { TechGraph } from "./TechGraph";
import { unlockHandlersFor } from "./unlock";
import { sortNodes, type TechNode } from "./wire";

export interface ResearchAndDevelopmentViewProps {
  w?: number;
  allNodes: TechNode[] | null;
  /** The mod's own count of unlocked nodes; `null` when it did not arrive. */
  unlockedCount?: Value<"count"> | null;
  sciAvailable: number | null;
  /** The science balance as drawn, held included so Unit can mark it. */
  scienceShown: UnitValue<"science">;
  chargesScience: boolean;
  unlockCmd: CommandButtonHandle;
  unlockBlocked: boolean;
  /** Why this save will never send a tree, shown in place of the wait for one. */
  noTree?: string | null;
}

/** The frame takes the section's height, so the graph scrolls inside it instead of the frame stopping at the graph's own height. */
const GRAPH_FRAME: CSSProperties = { flex: 1, minHeight: 0 };

type ListFilter = "all" | "researchable" | "unlocked";

/* Parts are on their own lines so a typed term never matches across two part titles. */
function searchText(n: TechNode): string {
  return [
    `${n.title} ${n.id} ${n.description}`,
    ...n.parts.map((p) => p.title),
  ].join("\n");
}

/**
 * The core figures. The balance stays on screen when missing, since that is when Unlock refuses; it is drawn wherever science is charged or a balance has arrived.
 */
function TechStats({
  unlocked,
  total,
  researchable,
  showScience,
  scienceShown,
  matches,
}: Readonly<{
  /** How many nodes the search finds, or null when nothing is typed or toggled. */
  matches: number | null;
  unlocked: Value<"count">;
  total: number;
  researchable: number;
  showScience: boolean;
  scienceShown: UnitValue<"science">;
}>) {
  return (
    <Grid
      role="status"
      aria-live="polite"
      // The match count is a fourth tile, which would otherwise wrap and push the tree down as the operator types.
      minColWidth={matches === null ? "7rem" : "6rem"}
      fit
      align="stretch"
      gap="related-compact"
    >
      <Stat label="Unlocked">
        {writeQuantity(unlocked, { decimals: 0 })}/{total}
      </Stat>
      <Stat label="Researchable">{researchable}</Stat>
      {matches !== null && <Stat label="Matches">{matches}</Stat>}
      {showScience && (
        <Stat label="Science">
          <Unit value={scienceShown} decimals={0} />
        </Stat>
      )}
    </Grid>
  );
}

export function ResearchAndDevelopmentView({
  w,
  allNodes,
  unlockedCount = null,
  sciAvailable,
  scienceShown,
  chargesScience,
  unlockCmd,
  unlockBlocked,
  noTree = null,
}: Readonly<ResearchAndDevelopmentViewProps>) {
  const [listFilter, setListFilter] = useState<ListFilter>("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const filter = useRowFilter({
    label: "Search tech nodes",
    placeholder: "Search by name or description...",
  });

  const researchable = useMemo(
    () => computeResearchable(allNodes ?? []),
    [allNodes],
  );
  const tiers = useMemo(() => computeTiers(allNodes ?? []), [allNodes]);
  const titles = useMemo(
    () => new Map((allNodes ?? []).map((n) => [n.id, n.title])),
    [allNodes],
  );

  if (noTree !== null || allNodes === null) {
    return (
      <Panel
        panelTitle="Research and Development"
        compactTitle={["R&D"]}
        sections={
          <Section full>
            <EmptyState>{noTree ?? "Awaiting tech telemetry"}</EmptyState>
          </Section>
        }
      />
    );
  }
  if (allNodes.length === 0) {
    return (
      <Panel
        panelTitle="Research and Development"
        compactTitle={["R&D"]}
        sections={
          <Section full>
            <EmptyState>No tech nodes loaded</EmptyState>
          </Section>
        }
      />
    );
  }

  // Each source can only undercount (the mod's count falls back to a list built from loaded parts), so the larger is the better figure.
  const unlockedNodes = allNodes.filter((n) => n.state === "Available").length;
  const unlocked =
    unlockedCount === null
      ? value("count", unlockedNodes)
      : unlockedCount.max(unlockedNodes);
  const unlockContext = {
    researchable,
    chargesScience,
    unlockBlocked,
    sciAvailable,
  };

  const statsSection = (matches: number) => (
    <Section key="stats" full>
      <TechStats
        matches={filter.active ? matches : null}
        unlocked={unlocked}
        total={allNodes.length}
        researchable={researchable.size}
        showScience={chargesScience || sciAvailable !== null}
        scienceShown={scienceShown}
      />
    </Section>
  );

  if (w !== undefined && w >= GRAPH_MIN_COLS) {
    const selectedNode = allNodes.find((n) => n.id === selectedId) ?? null;

    return (
      <Panel
        panelTitle="Research and Development"
        compactTitle={["R&D"]}
        panelFilter={filter}
        panelSidebar={
          selectedNode ? (
            <DetailPanel
              node={selectedNode}
              onClose={() => setSelectedId(null)}
              unlockCmd={unlockCmd}
              unlock={unlockHandlersFor(selectedNode, unlockContext)}
              scienceShown={scienceShown}
              chargesScience={chargesScience}
              titles={titles}
            />
          ) : undefined
        }
        sections={[
          statsSection(
            allNodes.filter((n) => filter.matches(searchText(n))).length,
          ),
          <Section key="graph" fill>
            <FramedDisplay style={GRAPH_FRAME}>
              <TechGraph
                nodes={allNodes}
                tiers={tiers}
                researchable={researchable}
                dimmed={(n) => !filter.matches(searchText(n))}
                selectedId={selectedId}
                onSelect={(id) =>
                  setSelectedId((cur) => (cur === id ? null : id))
                }
              />
            </FramedDisplay>
          </Section>,
        ]}
      />
    );
  }

  const sorted = sortNodes(
    allNodes
      .filter((n) => {
        if (listFilter === "researchable") return researchable.has(n.id);
        if (listFilter === "unlocked") return n.state === "Available";
        return true;
      })
      .filter((n) => filter.matches(searchText(n))),
    researchable,
  );

  return (
    <Panel
      panelTitle="Research and Development"
      compactTitle={["R&D"]}
      panelToolbar={
        <Cluster
          role="group"
          aria-label="Filter tech nodes"
          justify="start"
          gap="related"
          wrap
        >
          <FilterChip
            label="All"
            selected={listFilter === "all"}
            onToggle={() => setListFilter("all")}
          />
          <FilterChip
            label="Researchable"
            selected={listFilter === "researchable"}
            onToggle={() => setListFilter("researchable")}
          />
          <FilterChip
            label="Unlocked"
            selected={listFilter === "unlocked"}
            onToggle={() => setListFilter("unlocked")}
          />
        </Cluster>
      }
      panelFilter={filter}
      sections={[
        statsSection(sorted.length),
        <Section key="nodes" full>
          {sorted.length === 0 ? (
            <EmptyState>No nodes match</EmptyState>
          ) : (
            <Stack as="ul">
              {sorted.map((n) => (
                <NodeRow
                  key={n.id}
                  node={n}
                  display={displayState(n, researchable)}
                  expanded={expandedId === n.id}
                  onToggleExpand={() =>
                    setExpandedId((current) => (current === n.id ? null : n.id))
                  }
                  unlockCmd={unlockCmd}
                  unlock={unlockHandlersFor(n, unlockContext)}
                  scienceShown={scienceShown}
                  chargesScience={chargesScience}
                  titles={titles}
                />
              ))}
            </Stack>
          )}
        </Section>,
      ]}
    />
  );
}
