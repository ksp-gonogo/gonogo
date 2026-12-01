import { CORE_STEPS, WAIT_INPUTS, waitUntil } from "@ksp-gonogo/prediction";

/** The input of each core step kind that names a body, by the step kind's id. */
const BODY_INPUTS: Readonly<Record<string, string>> = {
  [CORE_STEPS.reachOrbit.id]: "body",
  [CORE_STEPS.transfer.id]: "to",
  [CORE_STEPS.land.id]: "on",
  [CORE_STEPS.wait.id]: "to",
};

/** Whether the input `key` of a step of kind `kind` names a body, which the pilot matches to a body by its exact name. */
export function namesABody(kind: string, key: string): boolean {
  return BODY_INPUTS[kind] === key;
}

/**
 * The body a step names that is none of `bodies`, or `undefined` when it
 * names one of them, names none, or `bodies` is empty because no list has
 * been heard yet. The pilot flies no step that names a body it does not know.
 */
export function unknownBodyOf(
  step: {
    kind: string;
    inputs: Readonly<Record<string, unknown>>;
  },
  bodies: readonly string[],
): string | undefined {
  const until = waitUntil(step as Parameters<typeof waitUntil>[0]);
  const key =
    step.kind === CORE_STEPS.wait.id &&
    (until === undefined || !WAIT_INPUTS[until].includes("to"))
      ? undefined
      : BODY_INPUTS[step.kind];
  const named = key === undefined ? undefined : step.inputs[key];
  if (typeof named !== "string" || bodies.length === 0) return undefined;
  return bodies.includes(named) ? undefined : named;
}

/** A body's name as typed, given the spelling of the one of `bodies` it matches ignoring case, or as typed when it matches none. */
export function bodySpelling(typed: string, bodies: readonly string[]): string {
  const trimmed = typed.trim();
  if (bodies.includes(trimmed)) return trimmed;
  const lower = trimmed.toLowerCase();
  return bodies.find((b) => b.toLowerCase() === lower) ?? trimmed;
}
