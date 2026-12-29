import type { Reading, Value } from "@ksp-gonogo/sitrep-sdk";
import type { ReactNode } from "react";
import styled from "styled-components";
import { HeldFigure } from "./HeldMark";
import { MODELLED_TO_SCET, modelledBeyondReceived } from "./readingCurrency";
import { standsApart, writtenAs, writtenQuantity } from "./standsApart";
import { Unit } from "./Unit";
import { useMarkedApart } from "./useMarkedApart";

const ModelledAlongside__Figure = styled.span`
  margin-left: 0.6em;
  color: var(--color-text-muted);
`;

/**
 * Props for {@link ModelledAlongside} with a `Value` pair: a modelled quantity
 * beside the quantity observed, drawn through {@link Unit}. Useful for showing
 * the operator what a quantity is estimated to be now beside the last quantity
 * received. Taken by {@link ModelledAlongside}.
 *
 * @category Unit
 */
export interface ModelledQuantityAlongsideProps<UnitSymbol extends string> {
  /** The observation the caller has drawn just before this. */
  observed: Value<UnitSymbol> | null | undefined;
  /** The model's figure; nothing is drawn without one. */
  modelled: Value<UnitSymbol> | null | undefined;
  /** Absent in this form: a `Value` pair is written by {@link Unit}, so no writer is given. */
  write?: undefined;
}

/**
 * Props for {@link ModelledAlongside} with any other figure: a modelled figure
 * beside the figure observed, both written by `write`. Useful for showing the
 * operator what a figure is estimated to be now beside the last figure
 * received. Taken by {@link ModelledAlongside}.
 *
 * @category Unit
 */
export interface ModelledFigureAlongsideProps<Figure> {
  /** The observation the caller has drawn just before this, written by `write`. */
  observed: Figure | null | undefined;
  /** The model's figure; nothing is drawn without one. */
  modelled: Figure | null | undefined;
  /** How the caller writes the observation, which is how the modelled figure is written and compared. */
  write: (figure: Figure) => string;
}

/**
 * A modelled figure drawn beside the observation it was carried from, with the
 * modelled mark. The caller draws the observation first, and the modelled
 * figure never replaces it. Useful for showing the operator what a vessel's
 * state is estimated to be now, next to the last value received from it. Used
 * by {@link ReckonedUnit}.
 *
 * Drawn from the moment the figure stands apart from the observation at the
 * precision both are drawn (see {@link standsApart}) until the two have read
 * the same for five seconds without a break, or until there is no modelled
 * figure. A `Value` pair is drawn through {@link Unit}; anything else goes
 * through `write`.
 *
 * @category Unit
 */
export function ModelledAlongside<UnitSymbol extends string>(
  props: ModelledQuantityAlongsideProps<UnitSymbol>,
): ReactNode;
export function ModelledAlongside<Figure>(
  props: ModelledFigureAlongsideProps<Figure>,
): ReactNode;
export function ModelledAlongside(
  props:
    | ModelledFigureAlongsideProps<unknown>
    | ModelledQuantityAlongsideProps<string>,
) {
  return props.write === undefined ? (
    <QuantityAlongside observed={props.observed} modelled={props.modelled} />
  ) : (
    <FigureAlongside {...props} />
  );
}

function QuantityAlongside({
  observed,
  modelled,
}: ModelledQuantityAlongsideProps<string>) {
  const drawn = useMarkedApart(
    modelled == null
      ? undefined
      : standsApart(observed, modelled, writtenQuantity()),
  );
  if (!drawn) return null;
  return (
    <ModelledMark>
      <Unit value={modelled} />
    </ModelledMark>
  );
}

function FigureAlongside({
  observed,
  modelled,
  write,
}: ModelledFigureAlongsideProps<unknown>) {
  const drawn = useMarkedApart(
    modelled == null
      ? undefined
      : standsApart(observed, modelled, writtenAs(write)),
  );
  if (!drawn) return null;
  return <ModelledMark>{write(modelled)}</ModelledMark>;
}

function ModelledMark({ children }: { children: ReactNode }) {
  return (
    <ModelledAlongside__Figure data-modelled-alongside="">
      <HeldFigure data-held="" kind="modelled" caption={MODELLED_TO_SCET}>
        {children}
      </HeldFigure>
    </ModelledAlongside__Figure>
  );
}

/**
 * A reading's observation through {@link Unit}, followed by the model's figure
 * with the modelled mark where the model reaches past the newest data
 * received (see {@link ModelledAlongside} for when it shows). Useful for
 * showing the operator both the last value received from a vessel and the value
 * estimated for now. Used by the almanac rows of the system view.
 *
 * @category Unit
 */
export function ReckonedUnit<UnitSymbol extends string>({
  value,
}: {
  value: Reading<Value<UnitSymbol>>;
}) {
  return (
    <>
      <Unit value={value} />
      <ModelledAlongside
        observed={value.value}
        modelled={modelledBeyondReceived(value)}
      />
    </>
  );
}
