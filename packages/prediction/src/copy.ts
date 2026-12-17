/* What an object holds that a walk of its contents goes on to. */
function contents(v: object): Iterable<unknown> {
  if (v instanceof Map) return [...v].flat();
  if (v instanceof Set) return v;
  return ArrayBuffer.isView(v) ? [] : Object.values(v);
}

/**
 * Every object reachable from `roots`, for {@link deepCopy} to share rather
 * than copy: the inputs a run reads and never changes.
 */
export function reachable(...roots: unknown[]): WeakSet<object> {
  const seen = new WeakSet<object>();
  const stack: unknown[] = [...roots];
  while (stack.length > 0) {
    const v = stack.pop();
    if (typeof v !== "object" || v === null || seen.has(v)) continue;
    seen.add(v);
    stack.push(...contents(v));
  }
  return seen;
}

/* Each input's reachable objects, walked once and kept while the input is: every run of a prediction reads the same inputs. */
const walked = new WeakMap<object, WeakSet<object>>();

/**
 * Whether an object is reachable from one of `roots`, for {@link deepCopy}
 * to share rather than copy. Each root is walked once, however many runs ask.
 */
export function sharedWith(...roots: unknown[]): (o: object) => boolean {
  const sets: WeakSet<object>[] = [];
  for (const root of roots) {
    if (typeof root !== "object" || root === null) continue;
    let set = walked.get(root);
    if (!set) {
      set = reachable(root);
      walked.set(root, set);
    }
    sets.push(set);
  }
  return (o) => {
    for (const set of sets) if (set.has(o)) return true;
    return false;
  };
}

/**
 * A deep copy of `value` that keeps each object's prototype, so a class
 * instance copies as an instance of its class with every field it holds.
 * Maps, sets, arrays and typed arrays are copied; functions are shared, so
 * a closure's own state is not copied. An object `shared` answers true for
 * is kept as it is, and so is anything frozen.
 */
export function deepCopy<T>(value: T, shared: (o: object) => boolean): T;
export function deepCopy(
  value: unknown,
  shared: (o: object) => boolean,
): unknown {
  const copies = new Map<object, unknown>();
  const copy = (v: unknown): unknown => {
    if (typeof v !== "object" || v === null) return v;
    if (Object.isFrozen(v) || shared(v)) return v;
    const had = copies.get(v);
    if (had !== undefined) return had;
    if (ArrayBuffer.isView(v)) {
      const out = structuredClone(v);
      copies.set(v, out);
      return out;
    }
    if (Array.isArray(v)) {
      const out: unknown[] = [];
      copies.set(v, out);
      for (const x of v) out.push(copy(x));
      return out;
    }
    if (v instanceof Map) {
      const out = new Map();
      copies.set(v, out);
      for (const [k, x] of v) out.set(copy(k), copy(x));
      return out;
    }
    if (v instanceof Set) {
      const out = new Set();
      copies.set(v, out);
      for (const x of v) out.add(copy(x));
      return out;
    }
    const out: object = Object.create(Object.getPrototypeOf(v));
    copies.set(v, out);
    for (const key of Reflect.ownKeys(v)) {
      const d = Object.getOwnPropertyDescriptor(v, key);
      if (!d) continue;
      if ("value" in d) d.value = copy(d.value);
      /* An ordinary field is set directly, which costs far less than defining it, unless its prototype has something of that name a set would reach. */
      if (d.writable && d.enumerable && d.configurable && !(key in out))
        (out as Record<PropertyKey, unknown>)[key] = d.value;
      else Object.defineProperty(out, key, d);
    }
    return out;
  };
  return copy(value);
}
