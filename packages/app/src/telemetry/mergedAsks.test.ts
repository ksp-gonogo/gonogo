import { MOST_ASKS_PER_REQUEST, mergedAsks } from "./mergedAsks";

/** A turn that opens when the test says so. */
function turns() {
  const open: (() => void)[] = [];
  return {
    wait: () => new Promise<void>((resolve) => open.push(resolve)),
    open: () => open.shift()?.(),
    waiting: () => open.length,
  };
}

const double = (asks: readonly number[]) =>
  Promise.resolve(asks.map((a) => a * 2));

describe("mergedAsks", () => {
  it("sends the asks made before a turn opens as one request and gives each caller its own answers", async () => {
    const t = turns();
    const sent: (readonly number[])[] = [];
    const ask = mergedAsks<number, number>(t.wait, (asks) => {
      sent.push(asks);
      return double(asks);
    });
    const a = ask([1, 2]);
    const b = ask([3]);
    const c = ask([4, 5, 6]);
    expect(t.waiting()).toBe(1);
    t.open();
    expect(await a).toEqual([2, 4]);
    expect(await b).toEqual([6]);
    expect(await c).toEqual([8, 10, 12]);
    expect(sent).toEqual([[1, 2, 3, 4, 5, 6]]);
  });

  it("takes a turn of its own for asks made after a request went out", async () => {
    const t = turns();
    const sent: (readonly number[])[] = [];
    const ask = mergedAsks<number, number>(t.wait, (asks) => {
      sent.push(asks);
      return double(asks);
    });
    const a = ask([1]);
    t.open();
    await a;
    const b = ask([2]);
    expect(t.waiting()).toBe(1);
    t.open();
    await b;
    expect(sent).toEqual([[1], [2]]);
  });

  it("answers as an unmerged ask would, whatever else travels with it", async () => {
    const t = turns();
    const merged = mergedAsks<number, number>(t.wait, double);
    const alone = await double([7, 8]);
    const a = merged([7, 8]);
    const b = merged([9]);
    t.open();
    expect(await a).toEqual(alone);
    expect(await b).toEqual([18]);
  });

  it("carries on in the next request what a full one cannot hold", async () => {
    const t = turns();
    const sent: number[] = [];
    const ask = mergedAsks<number, number>(t.wait, (asks) => {
      sent.push(asks.length);
      return double(asks);
    });
    const half = Array.from(
      { length: MOST_ASKS_PER_REQUEST / 2 + 1 },
      (_, i) => i,
    );
    const a = ask(half);
    const b = ask(half);
    const c = ask([1]);
    t.open();
    expect(await a).toEqual(half.map((x) => x * 2));
    expect(t.waiting()).toBe(1);
    t.open();
    expect(await b).toEqual(half.map((x) => x * 2));
    expect(await c).toEqual([2]);
    expect(sent).toEqual([half.length, half.length + 1]);
  });

  it("gives every caller no answers when the game gave none", async () => {
    const t = turns();
    const ask = mergedAsks<number, number>(t.wait, async () => undefined);
    const a = ask([1]);
    const b = ask([2]);
    t.open();
    expect(await a).toBeUndefined();
    expect(await b).toBeUndefined();
  });

  it("fails every caller of a request that throws", async () => {
    const t = turns();
    const ask = mergedAsks<number, number>(t.wait, async () => {
      throw new Error("lost");
    });
    const a = ask([1]);
    const b = ask([2]);
    t.open();
    await expect(a).rejects.toThrow("lost");
    await expect(b).rejects.toThrow("lost");
  });
});
