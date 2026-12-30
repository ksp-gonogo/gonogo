import type { BodyDefinition, CurrentOrbit, DataKey } from "@ksp-gonogo/core";
import type { OrbitTrajectory } from "@ksp-gonogo/sitrep-client";
import {
  type AnyBoundCommand,
  type CarriedCurrency,
  delayVisibility,
  type Value,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { Button } from "@ksp-gonogo/ui";
import {
  ContainerBreak,
  Countdown,
  Notice,
  NULL_DISPLAY,
  type ReckoningMarking,
  SignalDelayBadge,
  Stack,
  Tooltip,
  Unit,
} from "@ksp-gonogo/ui-kit";
import type { CSSProperties, ReactNode } from "react";
import {
  projectionDiffersFromTrajectory,
  TwoBodyProjectionNote,
} from "../shared/twoBodyProjection";
import { AvailableRow } from "./AvailableRow";
import { ManeuverDiagram } from "./ManeuverDiagram";
import { ProjectedRows } from "./ProjectedRows";
import { isSequence, type PlanResult } from "./planning";
import { SequencePreview } from "./SequencePreview";
import { ShortfallBanner } from "./ShortfallBanner";
import { Label, PreviewGrid, PreviewValue } from "./styles";
import { TransferPreview } from "./TransferPreview";
import { TriggerEditor } from "./TriggerEditor";
import type { ThresholdOp } from "./triggerTypes";
import { untilBurn } from "./untilBurn";
import type { SendDelay } from "./useNodeCommands";

export interface ManeuverPreviewProps {
  plan: PlanResult | null;
  currentOrbit: CurrentOrbit | null;
  body: BodyDefinition | undefined;
  preset: string;
  burnTrueAnomaly: number | null;
  /** False when successive samples scatter the apsis wider than the countdown resolves; undefined until enough samples are in. */
  apsisDefined?: boolean;
  /** The propagation seam's answer for the current orbit, the base curve; `null` when it could not be asked. */
  currentTrajectory: OrbitTrajectory | null;
  /** Live orbit scalars used by the diagram. */
  diagram: {
    sma: number | undefined;
    ecc: number | undefined;
    ApR: number | undefined;
    PeR: number | undefined;
    trueAnomaly: number | undefined;
    argPe: number | undefined;
  };
  prograde: number;
  radial: number;
  normal: number;
  setPrograde: (n: number) => void;
  setRadial: (n: number) => void;
  /** Vessel-total ΔV in m/s off the shared budget, `null` when there is no usable figure. */
  availableDeltaV: number | null;
  availableMarking?: ReckoningMarking | null;
  /** The mark of the current orbit the diagram's craft rides on; null while it is a current observation. */
  orbitMarking: ReckoningMarking | null;
  /** The mark the planned figures inherit from the orbit (and the target, where the preset reads one) they were computed from. */
  planMarking: ReckoningMarking | null;
  /** The currency of the orbit (and target) the plan was computed from, dating the burn countdowns. */
  planFrom?: readonly CarriedCurrency[];
  feasible: boolean | null;
  requiredDeltaV: number;
  currentUT: Value<"ut"> | undefined;
  error: string | null;
  committing: boolean;
  /** The signal delay a node crosses on its way to the craft, stated beside the send control. */
  sendDelay: SendDelay;
  triggerEditorOpen: boolean;
  setTriggerEditorOpen: (next: boolean | ((prev: boolean) => boolean)) => void;
  numericKeys: DataKey[];
  /** The command that adds the plan's burns as nodes, or null when there is no plan. */
  commitCommand: AnyBoundCommand | null;
  onArm: (input: { dataKey: string; op: ThresholdOp; value: number }) => void;
  triggersAccepted: boolean;
  triggersBlockedReason?: string;
}

export function ManeuverPreview(props: ManeuverPreviewProps) {
  const { plan } = props;
  if (!plan) return null;
  const nodes = isSequence(plan) ? plan.burns.length : 1;
  const addLabel = nodes > 1 ? `Add ${nodes} nodes` : "Add node";
  return (
    <Stack style={PREVIEW_STYLE}>
      <div style={CONTAINER_STYLE}>
        <ContainerBreak
          at={460}
          narrow={PREVIEW_MAIN_NARROW}
          wide={PREVIEW_MAIN_WIDE}
        >
          <ContainerBreak
            at={460}
            narrow={PREVIEW_READOUTS_NARROW}
            wide={PREVIEW_READOUTS_WIDE}
          >
            <PreviewBody {...props} />
          </ContainerBreak>
          <ManeuverDiagram {...props} />
        </ContainerBreak>
      </div>
      {/* Above the plane caveat: it qualifies every readout, that one only the drawing. */}
      {projectionDiffersFromTrajectory(props.currentTrajectory) && (
        <Note>
          <TwoBodyProjectionNote />
        </Note>
      )}
      {props.normal !== 0 && (
        <Note>
          Normal component tilts the plane; projection shows in-plane shape
          only.
        </Note>
      )}
      <ShortfallBanner
        feasible={props.feasible}
        plan={plan}
        requiredDeltaV={props.requiredDeltaV}
        availableDeltaV={props.availableDeltaV}
        availableMarking={props.availableMarking}
        marking={props.planMarking}
      />
      <CommitRow>
        <Button
          variant="ghost"
          type="button"
          onClick={() => props.setTriggerEditorOpen((o) => !o)}
          disabled={props.committing || !plan || !props.triggersAccepted}
          disabledReason={
            props.committing
              ? "The node is being added"
              : plan
                ? props.triggersBlockedReason
                : "There is no plan yet"
          }
          aria-expanded={props.triggerEditorOpen}
        >
          Add Node When...
        </Button>
        {/* One group, so a narrow row wraps the light time with the control it qualifies. */}
        <SendGroup>
          {delayVisibility(props.sendDelay.oneWaySeconds) === "shown" && (
            <SignalDelayBadge
              oneWaySeconds={props.sendDelay.oneWaySeconds as number}
              delayReading={props.sendDelay.reading}
            />
          )}
          {props.commitCommand !== null && (
            <Button
              data-add-node=""
              command={props.commitCommand}
              blockedAriaLabel={addLabel}
              unavailable={props.committing ? "The node is being added" : null}
              advise={
                props.feasible === false
                  ? "the vessel does not have the delta-v for this plan"
                  : null
              }
            >
              {addLabel}
            </Button>
          )}
        </SendGroup>
      </CommitRow>
      {/* Below the row that opens it, so opening it moves nothing above. */}
      <TriggerEditor
        open={props.triggerEditorOpen}
        numericKeys={props.numericKeys}
        externallyDisabled={!plan || !props.triggersAccepted}
        onClose={() => props.setTriggerEditorOpen(false)}
        onArm={props.onArm}
      />
      {props.error && <Notice tone="warn">{props.error}</Notice>}
    </Stack>
  );
}

const PREVIEW_STYLE: CSSProperties = { gap: "var(--gap-related)" };

function PreviewBody({
  plan,
  body,
  availableDeltaV,
  availableMarking,
  feasible,
  currentUT,
  planMarking,
  planFrom,
  preset,
  apsisDefined,
}: ManeuverPreviewProps) {
  if (!plan) return null;
  if (isSequence(plan)) {
    return (
      <SequencePreview
        seq={plan}
        body={body}
        availableDeltaV={availableDeltaV}
        availableMarking={availableMarking}
        feasible={feasible}
        currentUT={currentUT}
        marking={planMarking}
        from={planFrom}
      />
    );
  }
  if (plan.transfer) {
    return (
      <TransferPreview
        plan={plan}
        transfer={plan.transfer}
        availableDeltaV={availableDeltaV}
        availableMarking={availableMarking}
        feasible={feasible}
        currentUT={currentUT}
        marking={planMarking}
        from={planFrom}
      />
    );
  }
  // A burn placed at an apsis has no instant where the apsis is not a place the samples agree on.
  const apsisUndefined = apsisDefined === false && APSIS_PRESETS.has(preset);
  return (
    <PreviewGrid>
      <Label>ΔV</Label>
      <PreviewValue>
        <Unit
          value={value("m/s", plan.requiredDeltaV)}
          marked={planMarking}
          decimals={1}
        />
      </PreviewValue>

      <Label>Burn in</Label>
      <PreviewValue>
        {apsisUndefined ? (
          <Tooltip text="The apsis is not defined on this orbit: it is too nearly circular for the samples to fix where it is. The burn can be placed anywhere on it.">
            <span>{NULL_DISPLAY}</span>
          </Tooltip>
        ) : (
          <Countdown value={untilBurn(plan.ut, currentUT, planFrom)} />
        )}
      </PreviewValue>

      <AvailableRow
        availableDeltaV={availableDeltaV}
        availableMarking={availableMarking}
        feasible={feasible}
      />

      <ProjectedRows
        projected={plan.projected}
        body={body}
        marking={planMarking}
      />
    </PreviewGrid>
  );
}

const APSIS_PRESETS: ReadonlySet<string> = new Set([
  "circularize-apo",
  "circularize-peri",
  "custom-apo",
  "custom-peri",
]);

const CONTAINER_STYLE: CSSProperties = { containerType: "inline-size" };

const PREVIEW_MAIN_NARROW: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--gap-related)",
};

const PREVIEW_MAIN_WIDE: CSSProperties = {
  flexDirection: "row",
  alignItems: "flex-start",
  gap: "var(--gap-section)",
};

const PREVIEW_READOUTS_NARROW: CSSProperties = { minWidth: 0 };

const PREVIEW_READOUTS_WIDE: CSSProperties = { flex: "0 0 auto" };

function Note({ children }: Readonly<{ children?: ReactNode }>) {
  return <div style={NOTE_STYLE}>{children}</div>;
}

const NOTE_STYLE: CSSProperties = {
  fontSize: "var(--font-size-compact)",
  color: "var(--color-text-dim)",
  fontStyle: "italic",
};

function CommitRow({ children }: Readonly<{ children?: ReactNode }>) {
  return <div style={COMMIT_ROW_STYLE}>{children}</div>;
}

const COMMIT_ROW_STYLE: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  justifyContent: "flex-end",
  alignItems: "center",
  gap: "var(--gap-related)",
  paddingTop: "var(--gap-actions)",
};

function SendGroup({ children }: Readonly<{ children?: ReactNode }>) {
  return <div style={SEND_GROUP_STYLE}>{children}</div>;
}

const SEND_GROUP_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "var(--gap-related)",
};
