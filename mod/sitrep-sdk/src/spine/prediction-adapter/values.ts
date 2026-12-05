import { dynamicValue } from "../../unit-system/value";
import type { RunInstant } from "./instant";
import {
  answeredRows,
  PREDICTION_FIELDS,
  type PredictedField,
  type PredictedTopic,
} from "./table";

/** How a figure is written: a plain number as the wire carries it, or a value with its unit as a reading holds it. */
type Form = "wire" | "reading";

const AMOUNT_FIELDS = ["current", "max"];

const figure = (form: Form, unit: string | undefined, n: unknown): unknown =>
  form === "reading" && unit !== undefined && typeof n === "number"
    ? dynamicValue(unit, n)
    : n;

/** Resource amounts by name, each with its `current` and `max` in units. */
function amounts(form: Form, held: unknown): unknown {
  if (form === "wire" || held === null || typeof held !== "object") return held;
  return Object.fromEntries(
    Object.entries(held).map(([name, amount]) => [
      name,
      amount === null || typeof amount !== "object"
        ? amount
        : Object.fromEntries(
            Object.entries(amount).map(([key, n]) => [
              key,
              AMOUNT_FIELDS.includes(key) ? figure(form, "units", n) : n,
            ]),
          ),
    ]),
  );
}

function written(form: Form, row: PredictedField, raw: unknown): unknown {
  if (raw === null) return null;
  if (row.shape === "vector" && Array.isArray(raw))
    return {
      x: figure(form, row.unit, raw[0]),
      y: figure(form, row.unit, raw[1]),
      z: figure(form, row.unit, raw[2]),
    };
  if (row.column === "resources" || row.key === "resources")
    return amounts(form, raw);
  return figure(form, row.unit, raw);
}

/** The fields of `topic` that `instant` answers with nothing but the instant: the rows whose column it carries. */
export function answeredFields(
  topic: PredictedTopic,
  instant: RunInstant,
): string[] {
  return answeredRows(topic)
    .filter(([, row]) => row.via === undefined)
    .filter(([, row]) => instant[row.column] !== undefined)
    .map(([field]) => field);
}

function fieldsOf(
  form: Form,
  topic: PredictedTopic,
  instant: RunInstant,
): Record<string, unknown> | Record<string, unknown>[] {
  const rows = answeredRows(topic).filter(([, row]) => row.via === undefined);
  const listed = rows.find(([, row]) => row.key !== undefined)?.[1].column;
  if (listed !== undefined) {
    const entries = instant[listed];
    if (!Array.isArray(entries)) return [];
    return entries.map((entry: Readonly<Record<string, unknown>>) => {
      const out: Record<string, unknown> = {};
      for (const [field, row] of rows) {
        const raw = row.key === undefined ? undefined : entry[row.key];
        if (raw !== undefined) out[field] = written(form, row, raw);
      }
      return out;
    });
  }
  const out: Record<string, unknown> = {};
  for (const [field, row] of rows) {
    const raw = instant[row.column];
    if (raw !== undefined) out[field] = written(form, row, raw);
  }
  return out;
}

/**
 * The fields of `topic` that `instant` answers, as the wire carries them:
 * plain numbers, and no field the instant has no column for. A list Topic
 * gives one entry per entry of its column.
 */
export function wireFields(
  topic: PredictedTopic,
  instant: RunInstant,
): Record<string, unknown> | Record<string, unknown>[] {
  return fieldsOf("wire", topic, instant);
}

/** The same fields as a reading holds them, each figure a value in the unit its row names. */
export function readingFields(
  topic: PredictedTopic,
  instant: RunInstant,
): Record<string, unknown> | Record<string, unknown>[] {
  return fieldsOf("reading", topic, instant);
}

/** Every Topic field the table gives a row, as `topic` and `field` pairs with the row. */
export function everyPredictedField(): {
  topic: PredictedTopic;
  field: string;
  row: PredictedField;
}[] {
  const all: { topic: PredictedTopic; field: string; row: PredictedField }[] =
    [];
  for (const topic of Object.keys(PREDICTION_FIELDS) as PredictedTopic[])
    for (const [field, row] of answeredRows(topic))
      all.push({ topic, field, row });
  return all;
}
