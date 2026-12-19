import { value } from "@ksp-gonogo/sitrep-sdk";
import {
  Badge,
  Button,
  Cluster,
  DeleteIcon,
  EmptyState,
  IconButton,
  Inline,
  LayersIcon,
  MenuIcon,
  Notice,
  PlusIcon,
  SendIcon,
  Stack,
  Text,
  TextField,
  useModal,
} from "@ksp-gonogo/ui-kit";
import { useEffect, useRef, useState } from "react";
import { useCraftKey, useCraftPlanId } from "./craftPlan";
import type { FlightPlan, PlanStep } from "./plan";
import {
  applyPlan,
  applyPlanUnsent,
  type PlanCraft,
  removePlan,
  savePlan,
  sendPlan,
  unusedPlanId,
  updatePlan,
  useFlightPlanChangeBlock,
  useFlightPlans,
  useSentPlan,
} from "./planStore";

/** Why a plan cannot be made without a craft to open it on. */
export const NO_CRAFT_FOR_PLAN = "No craft to apply a plan to";

/** Why Send changes does nothing: the craft is already flying the plan as it stands. */
export const CRAFT_HAS_THIS_PLAN = "The craft has this plan";

/**
 * A plan to start from, holding the steps still ahead of the craft: the first
 * step of a flight from the hangar it is built in, or no step where the craft
 * has `launched`.
 */
export function starterPlan(
  id: string,
  hangar: boolean,
  launched: boolean,
): FlightPlan {
  const first: PlanStep = hangar
    ? {
        id: "s1",
        kind: "take-off",
        inputs: { pitch: value("°", 12), until: value("m", 150) },
      }
    : {
        id: "s1",
        kind: "launch",
        inputs: { heading: value("°", 90), clearAltitude: value("km", 10) },
      };
  return {
    id,
    name: "New plan",
    reserve: 0.1,
    steps: launched ? [] : [first],
  };
}

/** Saves `plan` and opens it on the craft, which Planning predicts from; it reaches the craft only when it is sent. */
function openPlan(craft: PlanCraft | undefined, plan: FlightPlan): void {
  savePlan(plan);
  if (craft) applyPlanUnsent(craft, plan.id);
}

/** Whether the craft is flying something other than `plan` as it stands: another plan, or the same plan with other steps. */
export function craftDiffersFrom(
  sent: FlightPlan | undefined,
  plan: FlightPlan,
): boolean {
  return (
    sent === undefined ||
    sent.id !== plan.id ||
    JSON.stringify(sent.steps) !== JSON.stringify(plan.steps)
  );
}

function stepCount(plan: FlightPlan): string {
  return `${plan.steps.length} ${plan.steps.length === 1 ? "step" : "steps"}`;
}

/**
 * The question asked before a plan is deleted, with Delete and Cancel. For the
 * plan the craft carries it says so and that the craft is left with no plan,
 * and confirming clears the craft's plan as well. Used by {@link PlansDialog}
 * and by the delete button of {@link PlanHeader}.
 */
function DeletePlan({
  plan,
  craft,
  onDone,
}: {
  plan: FlightPlan;
  craft: PlanCraft | undefined;
  onDone: () => void;
}) {
  const onCraft = useCraftPlanId();
  return (
    <Notice
      tone="warn"
      footer={
        <Inline gap="related-compact">
          <Button
            variant="primary"
            onClick={() => {
              if (craft && plan.id === onCraft) applyPlan(craft, undefined);
              removePlan(plan.id);
              onDone();
            }}
          >
            Delete
          </Button>
          <Button variant="ghost" onClick={onDone}>
            Cancel
          </Button>
        </Inline>
      }
    >
      {plan.id === onCraft
        ? `${plan.name} is the plan on this craft. Deleting it leaves the craft with no plan.`
        : `Delete ${plan.name}?`}
    </Notice>
  );
}

/**
 * The saved plans of the loaded save, each with its step count and the craft's
 * marked, with the controls that use a plan on the craft, start a new one, copy
 * and delete one. Used by the Flight Plan widget and the Planning pane
 * through {@link PlanHeader}.
 */
export function PlansDialog({
  craft,
  hangar,
  launched,
}: {
  craft: PlanCraft | undefined;
  hangar: boolean;
  launched: boolean;
}) {
  const plans = useFlightPlans();
  const onCraft = useCraftPlanId();
  const block = useFlightPlanChangeBlock();
  const [deleting, setDeleting] = useState<string>();
  const needsCraft =
    block ?? (craft === undefined ? NO_CRAFT_FOR_PLAN : undefined);
  const open = (plan: FlightPlan) => openPlan(craft, plan);
  const doomed = plans.find((p) => p.id === deleting);
  return (
    <Stack gap="related">
      {plans.length === 0 ? <EmptyState>No saved plans</EmptyState> : null}
      <Stack gap="related-dense">
        {plans.map((p) => (
          <Stack
            key={p.id}
            gap="related-dense"
            role="group"
            aria-label={p.name}
          >
            <Inline gap="related-compact" wrap>
              <Text>{p.name}</Text>
              <Text size="sm" level="muted">
                {stepCount(p)}
              </Text>
              {p.id === onCraft ? (
                <Badge size="sm" tone="go">
                  On craft
                </Badge>
              ) : null}
              <Button
                disabled={needsCraft !== undefined || p.id === onCraft}
                disabledReason={needsCraft ?? CRAFT_HAS_THIS_PLAN}
                onClick={() => craft && applyPlan(craft, p.id)}
              >
                Use
              </Button>
              <Button
                disabled={needsCraft !== undefined}
                disabledReason={needsCraft}
                onClick={() =>
                  open({
                    ...p,
                    id: unusedPlanId(plans.length + 1),
                    name: `${p.name} copy`,
                  })
                }
              >
                Duplicate
              </Button>
              <Button
                disabled={block !== undefined}
                disabledReason={block}
                onClick={() => setDeleting(p.id)}
              >
                Delete
              </Button>
            </Inline>
          </Stack>
        ))}
      </Stack>
      {doomed ? (
        <DeletePlan
          plan={doomed}
          craft={craft}
          onDone={() => setDeleting(undefined)}
        />
      ) : null}
      <Inline gap="related-compact">
        <Button
          variant="primary"
          disabled={needsCraft !== undefined}
          disabledReason={needsCraft}
          onClick={() =>
            open(starterPlan(unusedPlanId(plans.length + 1), hangar, launched))
          }
        >
          New
        </Button>
      </Inline>
    </Stack>
  );
}

/**
 * A plan's name as the title of a plan: a text button that becomes a text field
 * when pressed. Enter or leaving the field keeps the new name, Escape keeps the
 * old one, and an empty name is not kept. Used by {@link PlanHeader}.
 */
function PlanTitle({
  plan,
  locked,
}: {
  plan: FlightPlan;
  /** Why the name cannot be changed, when it cannot. */
  locked: string | undefined;
}) {
  const [draft, setDraft] = useState<string>();
  const form = useRef<HTMLFormElement>(null);
  const editing = draft !== undefined;
  useEffect(() => {
    if (!editing) return;
    const input = form.current?.querySelector("input");
    input?.focus();
    input?.select();
  }, [editing]);
  const keep = () => {
    const name = draft?.trim();
    if (name) updatePlan(plan.id, (x) => ({ ...x, name }));
    setDraft(undefined);
  };
  if (editing)
    return (
      <form
        ref={form}
        onSubmit={(e) => {
          e.preventDefault();
          keep();
        }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) keep();
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            setDraft(undefined);
          }
        }}
      >
        <TextField label="Plan name" value={draft} onChange={setDraft} />
      </form>
    );
  return (
    <Button
      variant="text"
      disabled={locked !== undefined}
      disabledReason={locked}
      onClick={() => setDraft(plan.name)}
    >
      <Text size="lg" weight="semibold">
        {plan.name}
      </Text>
    </Button>
  );
}

/**
 * The head of a flight plan: its name as a title that is edited in place, and
 * on the same row icon buttons to switch plan, start a new one, duplicate and
 * delete the plan, and, in flight, to send changes to the craft. Send changes
 * is enabled only while the craft's copy differs from the plan; while it
 * matches, an "On craft" badge says so. Before launch there is no send, and a
 * line below says the plan goes with the craft at launch. Without a plan the
 * row holds the switch and new buttons alone. With `titleOnly` the name is plain
 * text beside a badge saying whether the craft has the plan, and the row of
 * buttons is left out while a plan is shown. Used at the head of the Planning
 * pane, and with `titleOnly` at the head of the Flight Plan widget.
 */
export function PlanHeader({
  plan,
  planning,
  hangar,
  launched,
  titleOnly = false,
}: {
  plan: FlightPlan | undefined;
  /** Whether the craft is being built, in the editor, rather than flying. */
  planning: boolean;
  hangar: boolean;
  launched: boolean;
  /** Show a shown plan's name as plain text with no buttons. */
  titleOnly?: boolean;
}) {
  const craft = useCraftKey();
  const applied = useCraftPlanId();
  const sent = useSentPlan(craft);
  const block = useFlightPlanChangeBlock();
  const { open, close } = useModal();
  const plans = useFlightPlans();
  const needsCraft =
    block ?? (craft === undefined ? NO_CRAFT_FOR_PLAN : undefined);
  const openPlans = () => {
    open(<PlansDialog craft={craft} hangar={hangar} launched={launched} />, {
      title: "Plans",
    });
  };
  const ofCraft = plan !== undefined && plan.id === applied;
  const differs = plan !== undefined && craftDiffersFrom(sent, plan);
  const askDelete = () => {
    if (!plan) return;
    const id = open(
      <DeletePlan plan={plan} craft={craft} onDone={() => close(id)} />,
      { title: "Delete plan" },
    );
  };
  if (titleOnly && plan) {
    return (
      <Stack gap="related-dense">
        <Inline gap="related-compact" wrap>
          <Text>{plan.name}</Text>
          {ofCraft && !planning ? (
            differs ? (
              <Badge size="sm" tone="warn">
                Changes not sent
              </Badge>
            ) : (
              <Badge size="sm" tone="go">
                On craft
              </Badge>
            )
          ) : null}
        </Inline>
        {ofCraft && planning ? (
          <Text size="sm" level="muted">
            Goes with the craft at launch
          </Text>
        ) : null}
      </Stack>
    );
  }
  return (
    <Stack gap="related-dense">
      <Cluster justify="start" align="start" wrap>
        {plan ? <PlanTitle plan={plan} locked={block} /> : null}
        <Cluster
          justify="end"
          gap="related-compact"
          wrap
          style={{ marginLeft: "auto" }}
        >
          <IconButton aria-label="Plans" onClick={openPlans}>
            <MenuIcon />
          </IconButton>
          <IconButton
            aria-label="New plan"
            disabled={needsCraft !== undefined}
            disabledReason={needsCraft}
            onClick={() =>
              openPlan(
                craft,
                starterPlan(unusedPlanId(plans.length + 1), hangar, launched),
              )
            }
          >
            <PlusIcon />
          </IconButton>
          {plan ? (
            <>
              <IconButton
                aria-label="Duplicate plan"
                disabled={needsCraft !== undefined}
                disabledReason={needsCraft}
                onClick={() =>
                  openPlan(craft, {
                    ...plan,
                    id: unusedPlanId(plans.length + 1),
                    name: `${plan.name} copy`,
                  })
                }
              >
                <LayersIcon />
              </IconButton>
              <IconButton
                aria-label="Delete plan"
                disabled={block !== undefined}
                disabledReason={block}
                onClick={askDelete}
              >
                <DeleteIcon />
              </IconButton>
            </>
          ) : null}
          {ofCraft && !planning ? (
            <>
              <IconButton
                aria-label="Send changes"
                disabled={!differs || block !== undefined}
                disabledReason={block ?? CRAFT_HAS_THIS_PLAN}
                onClick={() => craft && sendPlan(craft)}
              >
                <SendIcon />
              </IconButton>
              {differs ? null : (
                <Badge size="sm" tone="go">
                  On craft
                </Badge>
              )}
            </>
          ) : null}
        </Cluster>
      </Cluster>
      {ofCraft && planning ? (
        <Text size="sm" level="muted">
          Goes with the craft at launch
        </Text>
      ) : null}
    </Stack>
  );
}
