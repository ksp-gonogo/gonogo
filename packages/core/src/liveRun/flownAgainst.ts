/** The seconds a game time moves by before it counts as changed. */
const TIME_WITHIN = 1;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a measured figure that read `was` and now reads `now` has moved by more than the share `within` of its size, where `name` is the field that holds it. */
function figureMoved(
  was: number,
  now: number,
  name: string,
  within: number,
): boolean {
  /* Two whole numbers are a count, an index or a mode, where the next one along is a different thing however large both are. */
  if (Number.isInteger(was) && Number.isInteger(now)) return true;
  const apart = Math.abs(now - was);
  /* A game time is as large as the save is old, so a share of its size would be hours. */
  if (name.endsWith("Ut")) return apart > TIME_WITHIN;
  return apart > within * Math.max(Math.abs(was), Math.abs(now));
}

function walk(
  was: unknown,
  now: unknown,
  path: string,
  name: string,
  within: number | undefined,
  out: string[],
): void {
  if (was === now) return;
  if (typeof was === "number" && typeof now === "number") {
    if (within === undefined || figureMoved(was, now, name, within))
      out.push(path);
    return;
  }
  if (Array.isArray(was) && Array.isArray(now)) {
    if (was.length !== now.length) {
      out.push(path);
      return;
    }
    for (let i = 0; i < now.length; i++) {
      const item: unknown = now[i];
      const id = isRecord(item) && typeof item.id === "string" ? item.id : i;
      walk(was[i], item, `${path}.${id}`, name, within, out);
    }
    return;
  }
  if (isRecord(was) && isRecord(now)) {
    for (const field of new Set([...Object.keys(was), ...Object.keys(now)]))
      walk(was[field], now[field], `${path}.${field}`, field, within, out);
    return;
  }
  out.push(path);
}

/**
 * Where what a run would be flown against now differs from what the run that
 * stands was flown against, as the path to each field that changed, and none
 * when a run flown now would be the same run.
 *
 * Both are plain data with the same top-level fields. A name, a switch, a
 * count and the shape of a list are compared exactly. Under each top-level
 * field named in `measured`, a figure that is not a whole number counts as
 * changed only once it has moved by more than the share `within` of its own
 * size, or a second for a game time, from the value the standing run was
 * flown with. Such a figure is a measurement that moves a little with every
 * reading, and the comparison is with the flown value so that one drifting
 * slowly is flown again each time it has drifted that far and never in
 * between.
 */
export function changedSince(
  was: Record<string, unknown>,
  now: Record<string, unknown>,
  measured: readonly string[],
  within: number,
): string[] {
  const out: string[] = [];
  for (const field of new Set([...Object.keys(was), ...Object.keys(now)]))
    walk(
      was[field],
      now[field],
      field,
      field,
      measured.includes(field) ? within : undefined,
      out,
    );
  return out;
}
