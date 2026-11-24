import { Countdown, heldGradeOf, ObjectiveRow } from "@ksp-gonogo/ui-kit";
import type { CSSProperties } from "react";
import type { ObjectiveAwaitingHome, ObjectiveSection } from "./types";

/** Renders one source's items, or nothing when empty so the frame's fallback can show. */
export function ObjectivesSection({
  items,
  renderAlarm,
  held,
}: ObjectiveSection) {
  if (items.length === 0) return null;
  const grade = heldGradeOf(held);
  return (
    <ul aria-label="Objectives" style={LIST}>
      {items.map((o) => (
        <ObjectiveRow
          key={o.id}
          state={o.state}
          title={o.title}
          optional={o.optional}
          depth={o.depth}
          description={o.description}
          held={grade}
          source={
            <>
              {o.source}
              {o.awaitingHome && <AwaitingHome awaiting={o.awaitingHome} />}
            </>
          }
          trailing={renderAlarm?.(o)}
        />
      ))}
    </ul>
  );
}

/**
 * Appended to a contract's line when a vessel has completed it and home has
 * not heard: inline caption text, so the row keeps its shape.
 */
function AwaitingHome({
  awaiting,
}: Readonly<{ awaiting: ObjectiveAwaitingHome }>) {
  if (awaiting.homeHearsInSeconds === null) {
    return <> · complete, home cannot hear yet</>;
  }
  return (
    <>
      {" · complete, home hears in "}
      <Countdown value={awaiting.homeHearsInSeconds} />
    </>
  );
}

const LIST: CSSProperties = {
  listStyle: "none",
  margin: 0,
  padding: 0,
  display: "flex",
  flexDirection: "column",
  gap: "var(--gap-related)",
};
