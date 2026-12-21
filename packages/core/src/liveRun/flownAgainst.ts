/** The least seconds a game time moves by before it counts as changed. */
const TIME_WITHIN = 1;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a measured figure that read `was` and now reads `now` is a different thing to fly against, where `name` is the field that holds it and `within` the seconds a game time may move by. */
function figureMoved(
  was: number,
  now: number,
  name: string,
  within: number,
): boolean {
  /* Two whole numbers are a count, an index or a mode, where the next one along is a different thing however large both are. */
  if (Number.isInteger(was) && Number.isInteger(now)) return true;
  /* A game time is when something is due, which the game sets and a reading only rounds. */
  if (name.endsWith("Ut")) return Math.abs(now - was) > within;
  /* Any other figure is a reading of the craft or of where it is, and how far it moved says nothing of whether the run that stands still holds. */
  return false;
}

function walk(
  was: unknown,
  now: unknown,
  path: string,
  name: string,
  measured: boolean,
  within: number,
  out: string[],
): void {
  if (was === now) return;
  if (typeof was === "number" && typeof now === "number") {
    if (!measured || figureMoved(was, now, name, within)) out.push(path);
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
      walk(was[i], item, `${path}.${id}`, name, measured, within, out);
    }
    return;
  }
  if (isRecord(was) && isRecord(now)) {
    for (const field of new Set([...Object.keys(was), ...Object.keys(now)]))
      walk(
        was[field],
        now[field],
        `${path}.${field}`,
        field,
        measured,
        within,
        out,
      );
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
 * count and the shape of a list are compared exactly, and so is every figure
 * outside the fields named in `measured`. Under a field named there, a figure
 * that is not a whole number never counts as changed, however far it moved,
 * and a game time counts once it has moved by more than a second, or by
 * more than `clockStep` where that is longer: the seconds the game's clock
 * moved by in one step, which is as finely as the game places a time. Such a
 * figure is a reading of the craft or of where it is, so it tells of a change
 * only through what the run foretold: the caller compares the readings with
 * the run's own results for that.
 */
export function changedSince(
  was: Record<string, unknown>,
  now: Record<string, unknown>,
  measured: readonly string[],
  clockStep = 0,
): string[] {
  const out: string[] = [];
  const within = Math.max(TIME_WITHIN, clockStep);
  for (const field of new Set([...Object.keys(was), ...Object.keys(now)]))
    walk(
      was[field],
      now[field],
      field,
      field,
      measured.includes(field),
      within,
      out,
    );
  return out;
}
