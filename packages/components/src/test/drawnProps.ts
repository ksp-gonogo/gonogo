import type { ElementType } from "react";

function field(target: unknown, key: string): unknown {
  return typeof target === "object" && target !== null
    ? Reflect.get(target, key)
    : undefined;
}

/**
 * The props each mounted `component` was last rendered with, in tree
 * order. React hands a component a fresh props object whenever its parent
 * renders it, and leaves the old one in place when a `memo` holds it back, so
 * the same object across a commit means the component was not drawn again.
 *
 * Read off React's own tree, since neither the DOM nor a `Profiler` around the
 * widget can say which component inside it rendered.
 */
export function drawnProps(
  container: Element,
  component: ElementType,
): unknown[] {
  // A `memo` mounts as two nodes, and the inner one holds the props of the last draw.
  const drawn = field(component, "type") ?? component;
  const key = Object.keys(container).find((k) =>
    k.startsWith("__reactContainer$"),
  );
  if (!key) throw new Error("drawnProps was given no React container");
  const current = field(field(field(container, key), "stateNode"), "current");
  const found: unknown[] = [];
  const walk = (fiber: unknown): void => {
    for (let at = fiber; at != null; at = field(at, "sibling")) {
      if (field(at, "type") === drawn) found.push(field(at, "memoizedProps"));
      walk(field(at, "child"));
    }
  };
  walk(current);
  if (found.length === 0) throw new Error("no such component is mounted");
  return found;
}
