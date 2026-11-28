import {
  Badge,
  Card,
  CheckIcon,
  Cluster,
  type CommandButtonHandle,
  NULL_DISPLAY,
  Row,
  RowName,
  Stack,
  Text,
  Unit,
  type UnitValue,
  VisuallyHidden,
} from "@ksp-gonogo/ui-kit";
import { type DisplayState, displayTone } from "./graph-layout";
import { NodeDescription, NodeParts, NodeRequires } from "./NodeFacts";
import { UnlockControl } from "./UnlockControl";
import type { UnlockHandlers } from "./unlock";
import type { TechNode } from "./wire";

interface NodeRowProps {
  node: TechNode;
  display: DisplayState;
  expanded: boolean;
  onToggleExpand: () => void;
  /** See `DetailPanelProps.unlockCmd`. */
  unlockCmd: CommandButtonHandle;
  unlock: UnlockHandlers;
  scienceShown: UnitValue<"science">;
  chargesScience: boolean;
  /** Every node's title by its tech id, for naming the parents. */
  titles: ReadonlyMap<string, string>;
}

/* The name breaks onto further lines rather than ending in an ellipsis. */
const WRAPPED_NAME = {
  whiteSpace: "normal",
  overflow: "visible",
  textOverflow: "clip",
  overflowWrap: "anywhere",
} as const;

const STATE_LABEL: Record<DisplayState, string> = {
  researched: "Researched",
  researchable: "Researchable",
  locked: "Locked",
};

function affordDataAttr(
  display: DisplayState,
  unlock: UnlockHandlers,
): "yes" | "no" | undefined {
  if (display !== "researchable" || !unlock.moneyDecides) return undefined;
  return unlock.canAfford ? "yes" : "no";
}

export function NodeRow({
  node,
  display,
  expanded,
  onToggleExpand,
  unlockCmd,
  unlock,
  scienceShown,
  chargesScience,
  titles,
}: Readonly<NodeRowProps>) {
  // Researchable but unaffordable: dim the row and colour the price.
  const unaffordable =
    display === "researchable" && unlock.moneyDecides && !unlock.canAfford;

  return (
    <Card
      as="li"
      tone={unaffordable ? "neutral" : displayTone(display)}
      dimmed={display === "locked" || unaffordable}
    >
      <Row
        as="button"
        type="button"
        interactive
        wrap
        onClick={onToggleExpand}
        aria-expanded={expanded}
      >
        <RowName style={WRAPPED_NAME}>
          <Text weight="semibold">{node.title}</Text>{" "}
          <Text level="faint" size="xs">
            ({node.id})
          </Text>
        </RowName>
        <Cluster gap="related" wrap>
          {display !== "researched" && (
            <Text
              tone={unaffordable ? "nogo" : undefined}
              level={display === "locked" ? "faint" : undefined}
              size="sm"
              // Exposed so the verdict can be asserted rather than read off a colour; absent where money decides nothing.
              data-afford={affordDataAttr(display, unlock)}
            >
              {node.scienceCost ?? NULL_DISPLAY}
              <Unit>science</Unit>
            </Text>
          )}
          {display === "researched" ? (
            <>
              <CheckIcon size={12} aria-hidden="true" />
              <VisuallyHidden>{STATE_LABEL[display]}</VisuallyHidden>
            </>
          ) : (
            <Badge tone={displayTone(display)} size="sm">
              {STATE_LABEL[display]}
            </Badge>
          )}
        </Cluster>
      </Row>
      {expanded && (
        <Stack gap="section">
          <NodeDescription node={node} />
          <NodeRequires node={node} titles={titles} />
          <NodeParts node={node} showEntryCost />
          {display !== "researched" && (
            <UnlockControl
              node={node}
              unlockCmd={unlockCmd}
              unlock={unlock}
              scienceShown={scienceShown}
              chargesScience={chargesScience}
            />
          )}
        </Stack>
      )}
    </Card>
  );
}
