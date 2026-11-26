import type { CommsLinkOrder } from "@ksp-gonogo/sitrep-sdk";

/**
 * One node's links in the order the game holds them. The game keeps them in a
 * `Dictionary`, which gives a removed entry's place to the next entry added,
 * the most recently freed place first, and enumerates by place.
 */
class Slots {
  private readonly slots: (string | undefined)[] = [];
  private readonly free: number[] = [];

  add(id: string): void {
    const at = this.free.pop() ?? this.slots.length;
    this.slots[at] = id;
  }

  remove(id: string): void {
    const at = this.slots.indexOf(id);
    if (at < 0) return;
    this.slots[at] = undefined;
    this.free.push(at);
  }

  /** A node's links as the game stated them: the id at each place, and the empty places in the order they are filled. */
  static stated(
    places: readonly (string | null)[],
    free: readonly number[],
  ): Slots {
    const out = new Slots();
    out.slots.push(...places.map((id) => id ?? undefined));
    out.free.push(...[...free].reverse());
    return out;
  }

  ids(): string[] {
    return this.slots.filter((id): id is string => id !== undefined);
  }

  copy(): Slots {
    const out = new Slots();
    out.slots.push(...this.slots);
    out.free.push(...this.free);
    return out;
  }
}

const keyOf = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** A route home with the product of the strengths along the way the search reached its last node. */
export interface LinkOrderRoute {
  route: string[];
  strength: number;
}

/**
 * The open links of a network whose game finds the route home in one pass
 * over each node's links in the order the links formed, which is what a
 * comms model's `routeSearch` of `"linkOrder"` states. The order outlives a
 * search, so one network is carried along a run from the order the game
 * stated: a link that opens is added and one that closes is removed, in the
 * order the game would.
 */
export class LinkOrderNetwork {
  private readonly nodes = new Map<string, Slots>();
  private readonly strengths = new Map<string, number>();

  /**
   * The network in the order the game stated, each link at full strength
   * until it is given its own, or `undefined` where the statement does not
   * hold together: an empty place not listed as free, or a link only one of
   * its ends holds.
   */
  static stated(order: CommsLinkOrder): LinkOrderNetwork | undefined {
    const out = new LinkOrderNetwork();
    for (const [id, { places, free }] of Object.entries(order.nodes)) {
      const empty = places.flatMap((p, i) => (p === null ? [i] : []));
      if (
        empty.length !== free.length ||
        !empty.every((i) => free.includes(i)) ||
        new Set(places.filter((p) => p !== null)).size !==
          places.length - empty.length
      )
        return undefined;
      out.nodes.set(id, Slots.stated(places, free));
      for (const other of places) {
        if (other === null) continue;
        if (!order.nodes[other]?.places.includes(id)) return undefined;
        out.strengths.set(keyOf(id, other), 1);
      }
    }
    return out;
  }

  has(a: string, b: string): boolean {
    return this.strengths.has(keyOf(a, b));
  }

  /** Opens the link, or gives an open one its strength now. `a` is the end the game lists first. */
  connect(a: string, b: string, strength: number): void {
    const key = keyOf(a, b);
    if (!this.strengths.has(key)) {
      this.slotsOf(a).add(b);
      this.slotsOf(b).add(a);
    }
    this.strengths.set(key, strength);
  }

  disconnect(a: string, b: string): void {
    if (!this.strengths.delete(keyOf(a, b))) return;
    this.slotsOf(b).remove(a);
    this.slotsOf(a).remove(b);
  }

  /** Every open link, as its two ends. */
  links(): [string, string][] {
    return [...this.strengths.keys()].map((k) => {
      const at = k.indexOf("|");
      return [k.slice(0, at), k.slice(at + 1)];
    });
  }

  copy(): LinkOrderNetwork {
    const out = new LinkOrderNetwork();
    for (const [id, slots] of this.nodes) out.nodes.set(id, slots.copy());
    for (const [key, strength] of this.strengths)
      out.strengths.set(key, strength);
    return out;
  }

  /**
   * The route the game's search gives from `start` to a node `isHome` is true
   * of, or `undefined` where the pass reaches none.
   */
  routeHome(
    start: string,
    isHome: (id: string) => boolean,
  ): LinkOrderRoute | undefined {
    const cost = new Map<string, number>([[start, 1]]);
    const via = new Map<string, string>();
    const queued = new Set<string>([start]);
    const crossed = new Set<string>();
    const queue = [start];
    let best: string | undefined;
    let bestCost = Number.NEGATIVE_INFINITY;
    for (let here = queue.shift(); here !== undefined; here = queue.shift()) {
      for (const next of this.nodes.get(here)?.ids() ?? []) {
        const key = keyOf(here, next);
        if (crossed.has(key)) continue;
        crossed.add(key);
        const strength = this.strengths.get(key) ?? 0;
        const reached = (cost.get(here) ?? 0) * strength;
        if (
          !(strength > 0) ||
          !(reached > (cost.get(next) ?? Number.NEGATIVE_INFINITY))
        )
          continue;
        cost.set(next, reached);
        via.set(next, here);
        /* A node joins the queue once in a pass, so a better way found after it has left is not carried on. */
        if (!queued.has(next)) {
          queued.add(next);
          queue.push(next);
        }
        if (isHome(next) && reached > bestCost) {
          best = next;
          bestCost = reached;
        }
      }
    }
    if (best === undefined) return undefined;
    const route = [best];
    for (
      let n = via.get(best);
      n !== undefined && route.length <= cost.size;
      n = via.get(n)
    )
      route.unshift(n);
    return route[0] === start ? { route, strength: bestCost } : undefined;
  }

  /**
   * The route home where the order the game holds its links in is not known:
   * `"none"` where no station can be reached, and `"order"` where that order
   * would decide the route.
   *
   * The best any order can give a station is the greatest product of
   * strengths over every way to it. The least is the craft's own link to it,
   * or for a station the craft does not link to, the best way through one
   * node the craft links to, since the pass visits every such node before a
   * station it only then finds. One station whose least is its best and is
   * above every other station's best is the route under every order.
   */
  static orderFreeRoute(
    links: readonly { a: string; b: string; strength: number }[],
    start: string,
    isHome: (id: string) => boolean,
  ): LinkOrderRoute | "none" | "order" {
    const carrying = links.filter((l) => l.strength > 0);
    const best = new Map<string, number>([[start, 1]]);
    const via = new Map<string, string>();
    for (let changed = true; changed; ) {
      changed = false;
      for (const l of carrying)
        for (const [from, to] of [
          [l.a, l.b],
          [l.b, l.a],
        ]) {
          const reached = (best.get(from) ?? 0) * l.strength;
          if (to !== start && reached > (best.get(to) ?? 0)) {
            best.set(to, reached);
            via.set(to, from);
            changed = true;
          }
        }
    }
    const direct = new Map<string, number>();
    for (const l of carrying) {
      if (l.a === start) direct.set(l.b, l.strength);
      if (l.b === start) direct.set(l.a, l.strength);
    }
    const least = (home: string): number => {
      const own = direct.get(home);
      if (own !== undefined) return own;
      let most = 0;
      for (const l of carrying) {
        const relay = l.a === home ? l.b : l.b === home ? l.a : undefined;
        const first = relay === undefined ? undefined : direct.get(relay);
        if (first !== undefined) most = Math.max(most, first * l.strength);
      }
      return most;
    };
    const homes = [...best.keys()].filter((id) => id !== start && isHome(id));
    const home = homes.find(
      (h) =>
        least(h) >= (best.get(h) ?? 0) &&
        homes.every((o) => o === h || least(h) > (best.get(o) ?? 0)),
    );
    if (homes.length === 0) return "none";
    if (home === undefined) return "order";
    const route = [home];
    for (
      let n = via.get(home);
      n !== undefined && route.length <= best.size;
      n = via.get(n)
    )
      route.unshift(n);
    return route[0] === start
      ? { route, strength: best.get(home) ?? 0 }
      : "order";
  }

  private slotsOf(id: string): Slots {
    let slots = this.nodes.get(id);
    if (!slots) {
      slots = new Slots();
      this.nodes.set(id, slots);
    }
    return slots;
  }
}
