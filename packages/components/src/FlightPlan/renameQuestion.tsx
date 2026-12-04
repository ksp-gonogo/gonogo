import { Button, Stack, Text } from "@ksp-gonogo/ui-kit";
import { craftNameOf, type RenameChoice } from "./planStore";

/**
 * Asks the operator what becomes of a plan when its craft is saved under a new
 * name: the new craft starts with no plan, shares the plan the old one has, or
 * is given a copy of it. Used by the main screen when the editor saves a craft
 * that has a plan under another name.
 */
export function RenamePlanQuestion({
  from,
  to,
  planName,
  onChoose,
}: {
  /** The craft id the plan was recorded for. */
  from: string;
  /** The craft id it was saved as. */
  to: string;
  planName: string;
  onChoose: (choice: RenameChoice) => void;
}) {
  const fromName = craftNameOf(from);
  const toName = craftNameOf(to);
  return (
    <Stack gap="related">
      <Text>
        {`${fromName} was saved as ${toName}. What happens to its plan, ${planName}?`}
      </Text>
      <Stack gap="related-dense">
        <Button variant="primary" onClick={() => onChoose("fresh")}>
          {`Start ${toName} with no plan`}
        </Button>
        <Button onClick={() => onChoose("keep")}>
          {`Use ${planName} for both craft`}
        </Button>
        <Button onClick={() => onChoose("clone")}>
          {`Give ${toName} a copy of ${planName}`}
        </Button>
      </Stack>
    </Stack>
  );
}
