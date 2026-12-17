/**
 * Whether two values hold the same content: primitives by `Object.is`, arrays
 * and objects by what is in them. For a `memo` whose props are built again on
 * every render of the parent from data that has often not moved.
 *
 * Anything it cannot read through its own keys (a function, a `Map`, a DOM
 * node, a React element) is the same only when it is the same object, so a
 * wrong answer is a spare render and never a stale picture.
 */
export function sameContent(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null
  ) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => sameContent(item, b[i]))
    );
  }
  if (
    Object.getPrototypeOf(a) !== Object.getPrototypeOf(b) ||
    Object.prototype.toString.call(a) !== "[object Object]" ||
    "$$typeof" in a
  ) {
    return false;
  }
  const keys = Object.keys(a);
  return (
    keys.length > 0 &&
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) =>
        Object.hasOwn(b, key) &&
        sameContent(Reflect.get(a, key), Reflect.get(b, key)),
    )
  );
}
