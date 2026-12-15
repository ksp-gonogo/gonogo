/**
 * Wraps a state setter so a value equal to the last one it was given is
 * dropped instead of handed to React. The first value always goes through.
 *
 * A setter called with the state it already holds schedules no render, but
 * React still parks the update on the hook's queue, and only a render of that
 * same component empties it. A screen whose own state never changes again
 * therefore keeps one queued update per call for as long as the page is open.
 * Use it for a subscription that can repeat itself, such as a retry that
 * reports the same failure each time.
 */
export function onlyOnChange<T>(set: (value: T) => void): (value: T) => void {
  let shown: { value: T } | null = null;
  return (value) => {
    if (shown !== null && Object.is(shown.value, value)) return;
    shown = { value };
    set(value);
  };
}
