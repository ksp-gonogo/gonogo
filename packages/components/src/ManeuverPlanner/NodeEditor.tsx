import type { ParsedManeuverNode } from "@ksp-gonogo/data";
import { type Value, value } from "@ksp-gonogo/sitrep-sdk";
import { Countdown } from "@ksp-gonogo/ui-kit";
import { useState } from "react";
import { type NodeDraft, NodeFields } from "./NodeFields";
import type { NodeEditPatch } from "./NodeRow";
import {
  CompactPrimaryButton,
  EditActions,
  EditGrid,
  EditHint,
  SecondaryButton,
} from "./styles";

interface NodeEditorProps {
  node: ParsedManeuverNode;
  currentUT: Value<"ut"> | undefined;
  /** True while the edit is on its way to the game. */
  saving: boolean;
  /** True once the edit was sent and the node still lists its old figures. */
  landing?: boolean;
  onSave: (patch: NodeEditPatch) => Promise<void>;
  onCancel: () => void;
}

export function NodeEditor({
  node,
  currentUT,
  saving,
  landing = false,
  onSave,
  onCancel,
}: NodeEditorProps) {
  const [draft, setDraft] = useState<NodeDraft>({
    time: value("ut", node.UT),
    radial: value("m/s", node.deltaV[0]),
    normal: value("m/s", node.deltaV[1]),
    prograde: value("m/s", node.deltaV[2]),
  });
  const timeTo = currentUT && draft.time.minus(currentUT);
  const dirty =
    !draft.time.equals(node.UT) ||
    !draft.radial.equals(node.deltaV[0]) ||
    !draft.normal.equals(node.deltaV[1]) ||
    !draft.prograde.equals(node.deltaV[2]);
  return (
    <EditGrid>
      <NodeFields
        draft={draft}
        onChange={setDraft}
        frame={node.frame}
        hint={
          <EditHint>
            {timeTo?.isNegative() ? (
              <>
                burn was <Countdown value={timeTo.abs()} /> ago
              </>
            ) : (
              <>
                burn in <Countdown value={timeTo} />
              </>
            )}
          </EditHint>
        }
      />
      <EditActions>
        <SecondaryButton
          type="button"
          onClick={onCancel}
          disabled={saving}
          disabledReason="The node is being saved"
        >
          Cancel
        </SecondaryButton>
        <CompactPrimaryButton
          type="button"
          onClick={() =>
            // The rejection is drawn by the planner's error line and the delay rail.
            onSave({
              ut: draft.time.magnitude,
              radial: draft.radial.magnitude,
              normal: draft.normal.magnitude,
              prograde: draft.prograde.magnitude,
            }).catch(() => undefined)
          }
          disabled={saving || landing || !dirty}
          disabledReason={
            saving || landing
              ? "The node is being saved"
              : "Nothing has changed"
          }
        >
          {saving || landing ? "Saving..." : "Save"}
        </CompactPrimaryButton>
      </EditActions>
    </EditGrid>
  );
}
