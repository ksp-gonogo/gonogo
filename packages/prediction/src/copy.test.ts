import { describe, expect, it } from "vitest";
import { deepCopy, sharedWith } from "./copy";

describe("the objects a run shares rather than copies", () => {
  it("walks each input once, for every run that reads it", () => {
    const craft = { parts: [{ id: "a" }, { id: "b" }] };
    const input = { craft };
    let walked = 0;
    const counted = new Proxy(input, {
      get(target, key, receiver) {
        walked += 1;
        return Reflect.get(target, key, receiver);
      },
    });
    const first = sharedWith(counted);
    const once = walked;
    const second = sharedWith(counted);
    expect(walked).toBe(once);
    expect(first(craft.parts[0])).toBe(true);
    expect(second(craft.parts[1])).toBe(true);
  });

  it("shares what a run reads and copies what it changes", () => {
    const craft = { parts: [{ id: "a" }] };
    const shared = sharedWith({ craft });
    const state = { craft, flown: [1, 2] };
    const copy = deepCopy(state, shared);
    expect(copy.craft).toBe(craft);
    expect(copy.flown).not.toBe(state.flown);
    expect(copy.flown).toEqual([1, 2]);
  });
});
