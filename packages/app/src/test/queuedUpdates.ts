type Update = { next: Update };
type Hook = {
  memoizedState: unknown;
  queue?: { pending: Update | null } | null;
  next: Hook | null;
};
type Fiber = { return: Fiber | null; memoizedState: Hook | null };

/**
 * How many state updates are parked on the hooks of the component that renders
 * `host`, waiting for a render of that component to empty them. Pass an
 * element the component renders directly.
 */
export function queuedUpdates(host: HTMLElement): number {
  const key = Object.keys(host).find((k) => k.startsWith("__reactFiber$"));
  if (!key) throw new Error("no fiber on the probe element");
  let total = 0;
  const fiber: Fiber | undefined = Reflect.get(host, key);
  let hook = fiber?.return?.memoizedState;
  while (hook) {
    const first = hook.queue?.pending;
    if (first) {
      let update = first;
      do {
        total += 1;
        update = update.next;
      } while (update !== first);
    }
    hook = hook.next;
  }
  return total;
}
