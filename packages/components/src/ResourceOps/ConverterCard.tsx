import type { TopicReading } from "@ksp-gonogo/sitrep-client";
import {
  type IsruConverterEntry,
  type Tone,
  transferResourceLabel,
} from "@ksp-gonogo/sitrep-sdk";
import {
  Badge,
  Button,
  Card,
  Inline,
  resourceColor,
  Stack,
  Text,
  Tooltip,
} from "@ksp-gonogo/ui-kit";
import { ResourceCells, ResourceTable, RunStateBadge } from "./ProcessCells";
import { ProcessSwitch, type ProcessSwitchHandles } from "./ProcessSwitch";
import { isStarved, reportedStarved } from "./rates";

const NO_RESOURCES: readonly string[] = [];

function converterTone(
  starved: boolean,
  held: boolean,
  running: boolean | null | undefined,
): Tone {
  if (starved) return "warn";
  if (!held && running) return "go";
  return "neutral";
}

function NoFlows() {
  return (
    <Text level="faint" size="sm">
      none
    </Text>
  );
}

export function ConverterCard({
  converter,
  highlighted,
  held: converterHeld,
  from,
  switchHandles,
  transferable = NO_RESOURCES,
  onTransfer,
}: Readonly<{
  /** The resources this converter handles that the craft could transfer between tanks. */
  transferable?: readonly string[];
  /** Opens the transfer picker for a resource. */
  onTransfer?: (resource: string) => void;
  switchHandles: ProcessSwitchHandles;
  converter: IsruConverterEntry;
  highlighted: boolean;
  /** The recipe still holds; the rates, run state and starved diagnostic do not. */
  held: boolean;
  /** The converter channel's reading while it stands through a scene load. */
  from?: TopicReading<unknown>;
}>) {
  // The game's own figure when it reports one, else every output reading zero; a process with no outputs (a scrubber) is exempt from the fallback.
  const starved = !converterHeld && isStarved(converter);

  // Identity colour, never status: what it makes if it makes anything, else what it consumes.
  const primaryResource =
    converter.outputs[0]?.resource ?? converter.inputs[0]?.resource;

  return (
    <Card
      aria-current={highlighted ? "true" : undefined}
      tone={converterTone(starved, converterHeld, converter.running)}
      identityColor={
        primaryResource ? resourceColor(primaryResource) : undefined
      }
      title={converter.partTitle ?? converter.partId ?? "Converter"}
      titleRight={
        <Inline wrap>
          {converterHeld ? (
            <Badge tone="info">run state held</Badge>
          ) : (
            // The switch below says running or stopped, so the badge is for a unit that has none
            (!converter.partId || converter.running == null) && (
              <RunStateBadge running={converter.running} />
            )
          )}
          {starved && (
            <Tooltip text={converter.shortfall ?? undefined}>
              <Badge tone="warn">no output</Badge>
            </Tooltip>
          )}
        </Inline>
      }
    >
      <Stack>
        {/* Either recipe side can be genuinely empty, and reads as a "none" row. */}
        <ResourceTable>
          {converter.inputs.length === 0 && <NoFlows />}
          {converter.inputs.map((flow, index) => (
            <ResourceCells
              key={`in-${flow.resource ?? index}`}
              flow={flow}
              direction="in"
              ratesHeld={converterHeld || reportedStarved(converter)}
              from={from}
            />
          ))}
          {converter.outputs.length === 0 && <NoFlows />}
          {converter.outputs.map((flow, index) => (
            <ResourceCells
              key={`out-${flow.resource ?? index}`}
              flow={flow}
              direction="out"
              ratesHeld={converterHeld || reportedStarved(converter)}
              from={from}
            />
          ))}
        </ResourceTable>
        {onTransfer && transferable.length > 0 && (
          <Inline wrap>
            {transferable.map((resource) => (
              <Button
                key={resource}
                size="sm"
                variant="ghost"
                onClick={() => onTransfer(resource)}
              >
                Transfer {transferResourceLabel(resource)}
              </Button>
            ))}
          </Inline>
        )}
        <ProcessSwitch
          from={from}
          handles={switchHandles}
          partId={converter.partId}
          converterName={converter.converterName}
          title={converter.partTitle ?? converter.partId ?? "converter"}
          running={converter.running}
          held={converterHeld}
          extensions={converter.extensions}
        />
      </Stack>
    </Card>
  );
}
