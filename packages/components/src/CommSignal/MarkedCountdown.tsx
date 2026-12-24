import type { Value } from "@ksp-gonogo/sitrep-sdk";
import {
  Countdown,
  HeldFigure,
  type ReckoningMarking,
} from "@ksp-gonogo/ui-kit";

/** A delay to the millisecond, with the held mark when `marking` gives one. */
export function MarkedCountdown({
  value,
  marking,
}: {
  value: Value<"s">;
  marking: ReckoningMarking | null;
}) {
  const figure = <Countdown value={value} precise />;
  if (marking === null) return figure;
  return (
    <HeldFigure data-held="" kind={marking.kind} caption={marking.caption}>
      {figure}
    </HeldFigure>
  );
}
