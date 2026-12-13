import type { ComponentProps } from "@ksp-gonogo/core";
import {
  defineTopicManifest,
  registerComponent,
  useGameContext,
} from "@ksp-gonogo/core";
import { useCommand } from "@ksp-gonogo/sitrep-client";
import {
  GameMode,
  readingOf,
  stillTrue,
  type TinyEssential,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { magnitudeOf } from "../shared/magnitude";
import { noCareerLabel } from "../shared/noCareerLabel";
import { computeResearchable } from "./graph-layout";
import { ResearchAndDevelopmentView } from "./ResearchAndDevelopmentView";
import read from "./research-and-development.declarations.g";
import { parseTechNodes } from "./wire";

export type { TechNode, TechNodeState, TechPart } from "./wire";
export { parseTechNodes } from "./wire";

const topics = defineTopicManifest({
  channels: ["career.status"],
  optionalChannels: read.optionalChannels,
  fields: [
    "career.status.tech.nodes",
    "career.status.tech.unlockedCount",
    "career.status.tech.unlockedIds",
    "career.status.balances.science",
    "career.mode",
  ],
});

type ResearchAndDevelopmentConfig = Record<string, never>;

/**
 * Resolves career telemetry into the typed shape the view renders, then hands off.
 * One record, two currency decisions. The node list is a fact (nobody can spend down a link that is not delivering), so a held tree is still the tree.
 * The science balance feeds the price readout's `canAfford`, a claim about now, so only a current balance colours it. Whether Unlock is available is the command's per-node gate.
 */
function ResearchAndDevelopmentComponent({
  w,
}: Readonly<ComponentProps<ResearchAndDevelopmentConfig>>) {
  const career = topics.useTelemetry("career.status");
  const tech = stillTrue(career, undefined)?.tech;
  /*
   * A node that never says whether it is unlocked is still unlocked when the
   * mod lists its id: that list is built from the same node walk, so it only
   * ever confirms a node and never refutes one.
   */
  const confirmed = new Set(tech?.unlockedIds ?? []);
  const nodesRaw = tech?.nodes?.map((n) =>
    n.unlocked == null && n.id != null && confirmed.has(n.id)
      ? { ...n, unlocked: true }
      : n,
  );
  const careerScience =
    career.state === "observed" ? career.value.balances?.science : undefined;
  // The balance as drawn: a held one stays on screen and Unit marks it.
  const scienceShown = readingOf(
    career,
    (c) => c.balances?.science ?? undefined,
  );
  const { chargesScience } = useGameContext();
  // A sandbox save sends no tech tree, so the mode is the only word that none is coming. Science mode has one.
  const mode = stillTrue(topics.useTelemetry("career.mode"), undefined)?.mode;
  const noTree =
    mode === GameMode.Sandbox ? noCareerLabel(mode, "tech tree") : null;
  const unlockCmd = useCommand("career.tech.unlock");
  // A career model that refuses `career.tech.unlock` (one that researches through a queue of its own) refuses for a reason the balance has no part in, so no affordability verdict is drawn.
  const unlockBlocked = unlockCmd.gate?.blocked === true;

  const allNodes = parseTechNodes(nodesRaw);
  // Unwrapped because the Unlock button compares it against a node's cost.
  const sciAvailable = magnitudeOf(careerScience);

  return (
    <ResearchAndDevelopmentView
      w={w}
      allNodes={allNodes}
      unlockedCount={tech?.unlockedCount ?? null}
      sciAvailable={sciAvailable}
      scienceShown={scienceShown}
      chargesScience={chargesScience}
      unlockCmd={unlockCmd}
      unlockBlocked={unlockBlocked}
      noTree={noTree}
    />
  );
}

/** How many nodes the balance can buy now, and the balance. */
function useResearchAndDevelopmentEssentials(): readonly TinyEssential[] {
  const career = topics.useTelemetry("career.status");
  return [
    {
      label: "Researchable",
      value: readingOf(career, (c) => {
        const science = c.balances?.science;
        const nodes = parseTechNodes(c.tech?.nodes) ?? [];
        const reachable = computeResearchable(nodes);
        // The tile counts what the balance can buy now, so a reachable node it cannot pay for is left out.
        const affordable = nodes.filter(
          (n) =>
            reachable.has(n.id) &&
            (science == null ||
              n.scienceCost === null ||
              science.compare(n.scienceCost) >= 0),
        );
        return value("count", affordable.length);
      }),
    },
    {
      label: "Science",
      value: readingOf(career, (c) => c.balances?.science ?? undefined),
      decimals: 0,
    },
  ];
}

registerComponent<ResearchAndDevelopmentConfig>({
  id: "research-and-development",
  name: "Research and Development",
  description: "Browse and research the tech tree.",
  tags: ["career", "tech"],
  defaultSize: { w: 12, h: 12 },
  // Three columns and rows hold the two essentials the tiny form draws.
  minSize: { w: 6, h: 4 },
  component: ResearchAndDevelopmentComponent,
  tiny: { title: "R&D", useEssentials: useResearchAndDevelopmentEssentials },
  channels: topics.channels,
  ...read,
  fields: topics.fields,
  defaultConfig: {},
  actions: [],
  augmentSlots: ["research-and-development.sections"],
  pushable: true,
});

export { ResearchAndDevelopmentComponent };
