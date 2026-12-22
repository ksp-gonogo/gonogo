import type { HeldGrade } from "@ksp-gonogo/sitrep-client";
import type { CommandReply } from "@ksp-gonogo/sitrep-sdk";
import {
  Badge,
  Cluster,
  type CommandButtonHandle,
  CommandedPaddle,
  Divider,
  Inline,
  RowName,
  type Severity,
  Stack,
  Text,
  Tooltip,
} from "@ksp-gonogo/ui-kit";
import type { LabStatus } from "./parse";

function operationalBadge(isOperational: boolean | null): {
  severity: Severity;
  label: string;
} {
  if (isOperational === null) return { severity: "warn", label: "UNREAD" };
  if (isOperational) return { severity: "go", label: "OPERATIONAL" };
  return { severity: "nogo", label: "OFFLINE" };
}

interface LabSectionProps {
  labs: LabStatus[] | null;
  /** `science.lab` stopped arriving: every badge and count below is held. */
  heldGrade: HeldGrade | undefined;
  /** The lab start command. Omit for a read-only listing. */
  startCmd?: CommandButtonHandle<CommandReply<"science.lab.start">>;
  /** The lab stop command. Omit for a read-only listing. */
  stopCmd?: CommandButtonHandle<CommandReply<"science.lab.stop">>;
}

/** The one sentence on a lab card for each run state: producing, switched on and idle, or off. */
const RUN_MEANING = {
  running: "Research is switched on and generating science",
  runningIdle: "Research is switched on, but not generating science right now",
  stopped: "Research is switched off",
} as const;

function runMeaning(lab: LabStatus): string | undefined {
  if (lab.running === null) return undefined;
  if (!lab.running) return RUN_MEANING.stopped;
  return lab.producing === false
    ? RUN_MEANING.runningIdle
    : RUN_MEANING.running;
}

/** The lab's research switch, or a badge saying the same where there is nothing to switch it with. */
function LabSwitch({
  lab,
  startCmd,
  stopCmd,
}: Pick<LabSectionProps, "startCmd" | "stopCmd"> & { lab: LabStatus }) {
  const meaning = runMeaning(lab);
  const tone = lab.producing === false ? "warn" : "go";
  if (lab.partId !== null && startCmd && stopCmd) {
    const args = { partId: lab.partId };
    return (
      <Cluster justify="start" align="center" wrap={false}>
        <Text level="muted" size="xs">
          Research
        </Text>
        <CommandedPaddle
          on={startCmd.with(args, {
            label: `Start research on ${lab.partName}`,
          })}
          off={stopCmd.with(args, {
            label: `Stop research on ${lab.partName}`,
          })}
          state={lab.running}
          name={`Research on ${lab.partName}`}
          onWord="Running"
          offWord="Stopped"
          tone={tone}
          tip={meaning}
          aria-label={`Research on ${lab.partName}`}
        />
      </Cluster>
    );
  }
  if (lab.running === null) return null;
  return (
    <Tooltip text={meaning}>
      <Badge tone={lab.running ? tone : undefined}>
        {lab.running ? "RUNNING" : "STOPPED"}
      </Badge>
    </Tooltip>
  );
}

/** Mobile Processing Lab status. Renders nothing while loading or when the vessel carries no lab. */
export function LabSection({
  labs,
  heldGrade: labGrade,
  startCmd,
  stopCmd,
}: Readonly<LabSectionProps>) {
  if (labs === null || labs.length === 0) return null;
  return (
    <>
      <Stack>
        {labs.map((lab, i) => {
          const operational = operationalBadge(lab.isOperational);
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: no stable id on science.lab entries
            <Stack key={`${lab.partName}-${i}`}>
              <Cluster>
                <RowName>{lab.partName}</RowName>
                <Inline>
                  <Badge held={labGrade} tone={operational.severity}>
                    {operational.label}
                  </Badge>
                  {lab.processingData === true && (
                    <Badge held={labGrade}>PROCESSING</Badge>
                  )}
                </Inline>
              </Cluster>
              <Cluster justify="start" align="center" wrap>
                <LabSwitch lab={lab} startCmd={startCmd} stopCmd={stopCmd} />
                {lab.scientistCount !== null && (
                  <Text level="muted" size="xs">
                    {lab.scientistCount} scientist
                    {lab.scientistCount === 1 ? "" : "s"}
                  </Text>
                )}
                {lab.dataStored !== null && lab.dataStorage !== null && (
                  <Text level="muted" size="xs">
                    {lab.dataStored.toFixed(0)}/{lab.dataStorage.toFixed(0)}{" "}
                    data
                  </Text>
                )}
                {lab.valueModel !== null && lab.valueModel !== "stock" && (
                  <Text level="muted" size="xs">
                    {lab.valueModel} model
                  </Text>
                )}
              </Cluster>
              {lab.running === true && lab.runIssue !== null && (
                <Text level="muted" size="xs">
                  {lab.runIssue}
                </Text>
              )}
            </Stack>
          );
        })}
      </Stack>
      <Divider space="related-dense" />
    </>
  );
}
