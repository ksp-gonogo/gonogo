/** Readouts through `Unit` at this widget's own precision: on a descent the last kilometre is read to the metre. */
import {
  type CarriedCurrency,
  datedFrom,
  type Value as Quantity,
  type Reading,
  type Tone,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import {
  Countdown,
  magnitudeOf,
  NULL_DISPLAY,
  ReadoutCaption,
  Text,
  type TextLevel,
  Unit,
} from "@ksp-gonogo/ui-kit";
import type { ReactNode } from "react";

/** A quantity or a bare number, parameterised by unit so a length handed to `Mps` is a compile error. */
export type Quantityish<UnitSymbol extends string> =
  | Quantity<UnitSymbol>
  | number
  | null
  | undefined;

/** Dates a figure by the inputs it was computed from, so a held input draws the held mark; undated where the caller names no inputs. */
function datedBy<UnitSymbol extends string>(
  from: readonly CarriedCurrency[] | undefined,
  figure: Quantity<UnitSymbol>,
) {
  return from === undefined ? figure : datedFrom(from, figure);
}

/** Nearer than this to its moment, a figure says it is happening, s. */
const NOW_WITHIN = 1.5;

/** A moment `ahead` seconds from the instant on show, negative once it has passed: how long until it, or how long since. */
export function When({
  ahead,
  from,
}: Readonly<{ ahead: number; from?: readonly CarriedCurrency[] }>) {
  if (Math.abs(ahead) < NOW_WITHIN) return "now";
  const until = (
    <Countdown value={datedBy(from, value("s", Math.abs(ahead)))} precise />
  );
  return ahead > 0 ? <>in {until}</> : <>{until} ago</>;
}

/** The label and figure of the row that says when the craft comes down: `countdown` until then, and how long ago it was due once `since` counts from a touchdown nobody has heard of. */
export function impactRow(
  since: number | null,
  from: readonly CarriedCurrency[],
  countdown: ReactNode,
): { label: string; children: ReactNode } {
  return since === null
    ? { label: "Impact in", children: countdown }
    : {
        label: "Impact expected",
        children: <When ahead={-since} from={from} />,
      };
}

/** A speed, read finer the slower it is: a touchdown is decided in cm/s. */
export function Mps({
  v,
  from,
}: {
  v: Quantityish<"m/s">;
  from?: readonly CarriedCurrency[];
}) {
  const n = magnitudeOf(v);
  if (n === null) return NULL_DISPLAY;
  return (
    <Unit
      value={datedBy(from, value("m/s", n))}
      format="m/s"
      decimals={speedDecimals(n)}
    />
  );
}

function speedDecimals(n: number): number {
  const abs = Math.abs(n);
  return abs < 10 ? 2 : abs < 100 ? 1 : 0;
}

/** A speed as its own reading carries it, so one the model moved is marked as modelled. */
export function ReadingMps({
  reading,
  figure,
}: {
  reading: Reading<Quantity<"m/s">>;
  /** The number the reading draws, which sets how finely it is written. */
  figure: number | null;
}) {
  if (figure === null) return NULL_DISPLAY;
  return (
    <Unit
      value={reading}
      reckoned
      format="m/s"
      decimals={speedDecimals(figure)}
    />
  );
}

const ONE_KM = value("m", 1000);
const TEN_KM = value("m", 10_000);
const HALF_METRE = value("m", 0.5);

/** This widget's precision ladder for a height, shared by the AGL and ASL readouts; the rungs compare as lengths, not bare numbers. */
export function altitudeDecimals(m: Quantity<"m">): number {
  const abs = m.abs();
  return abs.greaterThanOrEqual(TEN_KM)
    ? 1
    : abs.greaterThanOrEqual(ONE_KM)
      ? 2
      : 0;
}

/**
 * A height as the widget writes it: under half a metre is no metres, since the whole-metre rung would otherwise hand a small nonzero figure to the kit's scientific notation, which a player never reads as an altitude.
 * Only for a figure that is shown; the reading itself is untouched.
 */
export function roundedHeight(m: Quantity<"m">): Quantity<"m"> {
  return m.abs().lessThan(HALF_METRE) ? m.minus(m) : m;
}

/** An altitude or a distance, on the shared length ladder. */
export function Metres({
  m,
  from,
}: {
  m: Quantityish<"m">;
  from?: readonly CarriedCurrency[];
}) {
  const n = magnitudeOf(m);
  if (n === null) return NULL_DISPLAY;
  const height = roundedHeight(value("m", n));
  return (
    <Unit value={datedBy(from, height)} decimals={altitudeDecimals(height)} />
  );
}

/** A delta-v budget, in whole m/s. */
export function Dv({
  v,
  from,
}: {
  v: Quantityish<"m/s">;
  from?: readonly CarriedCurrency[];
}) {
  const n = magnitudeOf(v);
  if (n === null) return NULL_DISPLAY;
  return (
    <Unit value={datedBy(from, value("m/s", n))} format="m/s" decimals={0} />
  );
}

/** A labelled value row inside a two-column readout grid. */
export function GridCellPair({
  label,
  children,
  tone,
  level,
}: {
  label: string;
  children: ReactNode;
  tone?: Tone;
  level?: TextLevel;
}) {
  return (
    <>
      <ReadoutCaption>{label}</ReadoutCaption>
      <Text tone={tone} level={level}>
        {children}
      </Text>
    </>
  );
}

/** A caption over its value, for the reticle's narrow side column where side by side would wrap. */
export function StackedField({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column" }}>
      <ReadoutCaption>{label}</ReadoutCaption>
      <Text>{children}</Text>
    </div>
  );
}
