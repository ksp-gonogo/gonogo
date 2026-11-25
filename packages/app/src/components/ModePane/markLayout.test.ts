import { describe, expect, it } from "vitest";
import { type MarkSpec, MIN_CUT_PX, placeMarks } from "./markLayout";

const mark = (
  x: number,
  w: number,
  rest: Partial<MarkSpec> = {},
): MarkSpec => ({
  x,
  w,
  ...rest,
});

describe("placeMarks", () => {
  it("centres each label on its own bar in the first row with room", () => {
    const placed = placeMarks([mark(100, 40), mark(400, 60)], 800);
    expect(placed.labels).toEqual([
      { left: 80, above: true },
      { left: 370, above: true },
    ]);
    expect(placed.tags).toEqual([]);
  });

  it("puts two labels that collide on the two rows, one above and one below", () => {
    const placed = placeMarks([mark(100, 90), mark(120, 90)], 800);
    expect(placed.labels.map((l) => l?.above)).toEqual([true, false]);
    expect(placed.tags).toEqual([]);
  });

  it("holds a label inside the track's ends", () => {
    const placed = placeMarks([mark(5, 60), mark(795, 60)], 800);
    expect(placed.labels[0]?.left).toBe(0);
    expect(placed.labels[1]?.left).toBe(740);
  });

  it("uses a tag only for what fits in neither row, and never when a label could be printed instead", () => {
    // Five marks within a label's width of each other: two rows hold two labels.
    const crowd = [100, 104, 108, 112, 116].map((x) => mark(x, 60));
    const placed = placeMarks(crowd, 800);
    const printed = placed.labels.filter((l) => l !== undefined).length;
    expect(printed).toBe(2);
    expect(placed.tags.flatMap((t) => t.members).length).toBe(3);
    for (const tag of placed.tags)
      expect(tag.members.length).toBeGreaterThan(1);
  });

  it("prints a failure whole before a condition, a condition before a plan step, and a step before the rest", () => {
    const placed = placeMarks(
      [
        mark(100, 60),
        mark(104, 60, { priority: 1 }),
        mark(108, 60, { tone: "caution" }),
        mark(112, 60, { tone: "no-go" }),
      ],
      800,
    );
    // The two rows hold the failure and the condition, and the step and the rest go in a tag.
    expect(placed.labels[3]).toBeDefined();
    expect(placed.labels[2]).toBeDefined();
    expect(placed.labels[1]).toBeUndefined();
    expect(placed.labels[0]).toBeUndefined();
    expect(placed.tags[0]?.members.sort()).toEqual([0, 1]);
  });

  it("never merges a failure: with no room in either row it moves along to the nearest gap", () => {
    const placed = placeMarks(
      [
        mark(100, 80, { tone: "no-go" }),
        mark(104, 80, { tone: "no-go" }),
        mark(108, 80, { tone: "no-go" }),
      ],
      800,
    );
    const lefts = placed.labels.map((l) => l?.left);
    expect(lefts.every((l) => l !== undefined)).toBe(true);
    expect(placed.tags).toEqual([]);
    const spans = placed.labels.flatMap((l) =>
      l ? [{ l: l.left, r: l.left + 80, above: l.above }] : [],
    );
    for (const a of spans)
      for (const b of spans)
        if (a !== b && a.above === b.above)
          expect(a.r <= b.l || b.r <= a.l).toBe(true);
  });

  it("puts every mark in a label or in exactly one tag, and never draws two things over each other in a row", () => {
    const marks = [
      mark(100, 300),
      mark(110, 300),
      mark(120, 300),
      mark(130, 300),
      mark(400, 90, { tone: "caution" }),
      mark(410, 90, { tone: "caution" }),
      mark(420, 90, { tone: "caution" }),
    ];
    const placed = placeMarks(marks, 800);
    const inTags = placed.tags.flatMap((t) => t.members);
    marks.forEach((_, i) => {
      const labelled = placed.labels[i] !== undefined;
      expect(labelled !== inTags.includes(i)).toBe(true);
    });
    expect(new Set(inTags).size).toBe(inTags.length);
    const spans = [
      ...placed.labels.flatMap((l, i) =>
        l
          ? [
              {
                l: l.left,
                r: l.left + (l.width ?? (marks[i] as MarkSpec).w),
                above: l.above,
              },
            ]
          : [],
      ),
      ...placed.tags.map((t) => ({
        l: t.left,
        r: t.left + 26,
        above: t.above,
      })),
    ];
    for (const a of spans)
      for (const b of spans)
        if (a !== b && a.above === b.above)
          expect(a.r <= b.l || b.r <= a.l).toBe(true);
  });

  it("takes a plan step's label into a tag that has no room, rather than draw the tag over it", () => {
    const placed = placeMarks(
      [
        mark(100, 200, { priority: 1 }),
        mark(100, 200),
        mark(105, 60),
        mark(110, 60),
      ],
      800,
    );
    const spans = [
      ...placed.labels.flatMap((l, i) =>
        l
          ? [{ l: l.left, r: l.left + (l.width ?? 200), above: l.above, i }]
          : [],
      ),
      ...placed.tags.map((t) => ({
        l: t.left,
        r: t.left + 26,
        above: t.above,
        i: -1,
      })),
    ];
    for (const a of spans)
      for (const b of spans)
        if (a !== b && a.above === b.above)
          expect(a.r <= b.l || b.r <= a.l).toBe(true);
  });

  it("prints a mark that would be alone in a tag as its label cut to the room it has", () => {
    // A long label with a neighbour in each row leaves a lone mark room for only part of its label.
    const placed = placeMarks(
      [
        mark(60, 100),
        mark(60, 100),
        mark(240, 100),
        mark(240, 100),
        mark(150, 200),
      ],
      400,
    );
    const cut = placed.labels[4];
    expect(cut).toBeDefined();
    expect(cut?.width).toBeGreaterThanOrEqual(MIN_CUT_PX);
    expect(cut?.width).toBeLessThan(200);
    expect(placed.tags).toEqual([]);
    expect(placed.lone).toEqual([]);
  });

  it("reports a mark with no room for a legible cut as lone, and leaves it in a tag", () => {
    const placed = placeMarks(
      [
        mark(50, 100),
        mark(50, 100),
        mark(100, 100),
        mark(100, 100),
        mark(75, 100),
      ],
      800,
    );
    // Every mark bunched in 50 px: whatever prints, the one left over cannot be cut to 40 px.
    expect(
      placed.labels.filter((l) => l !== undefined).length,
    ).toBeGreaterThanOrEqual(2);
    for (const i of placed.lone)
      expect(placed.tags.some((t) => t.members.includes(i))).toBe(true);
  });

  describe("a recorded plan's marks", () => {
    /* [x, label width, tone (g no-go, c caution), priority] of each mark of a rendered plan, with the track's width. */
    const plan = (
      marks: readonly (readonly [number, number, string, number])[],
    ) =>
      marks.map(([x, w, tone, priority]) => ({
        x,
        w,
        priority,
        ...(tone
          ? { tone: tone === "g" ? ("no-go" as const) : ("caution" as const) }
          : {}),
      }));
    const ordinary = plan([
      [8, 56, "", 0],
      [175, 50, "", 1],
      [220, 56, "", 0],
      [354, 219, "", 0],
      [755, 92, "", 0],
      [771, 50, "", 1],
      [771, 134, "", 0],
    ]);
    const busy = plan([
      [8, 56, "", 0],
      [10, 50, "", 1],
      [10, 56, "", 0],
      [13, 219, "", 0],
      [18, 92, "", 0],
      [18, 50, "", 1],
      [18, 134, "", 0],
      [48, 50, "", 1],
      [48, 369, "", 0],
      [103, 86, "c", 0],
      [114, 98, "c", 0],
      [165, 86, "c", 0],
      [176, 98, "c", 0],
      [226, 86, "c", 0],
      [237, 98, "c", 0],
      [287, 86, "c", 0],
      [298, 98, "c", 0],
      [346, 116, "", 1],
      [349, 86, "c", 0],
      [360, 98, "c", 0],
      [410, 86, "c", 0],
      [421, 50, "", 1],
      [421, 98, "c", 0],
      [441, 50, "", 1],
      [461, 50, "", 1],
    ]);
    const phone = plan([
      [8, 56, "", 0],
      [9, 50, "", 1],
      [9, 56, "", 0],
      [10, 219, "", 0],
      [12, 92, "", 0],
      [12, 50, "", 1],
      [12, 134, "", 0],
      [25, 50, "", 1],
      [25, 369, "", 0],
      [49, 86, "c", 0],
      [54, 98, "c", 0],
      [76, 86, "c", 0],
      [80, 98, "c", 0],
      [102, 86, "c", 0],
      [107, 98, "c", 0],
      [128, 86, "c", 0],
      [133, 98, "c", 0],
      [154, 116, "", 1],
      [155, 86, "c", 0],
      [160, 98, "c", 0],
      [181, 86, "c", 0],
      [186, 50, "", 1],
      [186, 98, "c", 0],
      [195, 50, "", 1],
      [203, 50, "", 1],
    ]);
    const counts = (marks: readonly MarkSpec[], total: number) => {
      const placed = placeMarks(marks, total);
      return {
        labels: placed.labels.filter((l) => l !== undefined).length,
        tags: placed.tags.map((t) => t.members.length),
        lone: placed.lone.length,
        placed,
      };
    };

    it("prints six of an ordinary plan's seven marks and leaves one with no room anywhere in a tag of its own", () => {
      const { labels, tags, lone } = counts(ordinary, 779);
      expect(labels).toBe(6);
      expect(tags).toEqual([1]);
      expect(lone).toBe(1);
    });

    it("prints nine of a busy plan's twenty-five marks, and the mark with no room joins the nearest tag, so no tag holds one", () => {
      const { labels, tags, lone } = counts(busy, 837);
      expect(labels).toBe(9);
      expect(tags).toEqual([6, 2, 2, 3, 3]);
      expect(lone).toBe(0);
    });

    it("prints a lone mark's label cut short on a phone, and draws no tag over a label", () => {
      const { placed } = counts(phone, 370);
      expect(placed.labels.some((l) => l?.width !== undefined)).toBe(true);
      const spans = [
        ...placed.labels.flatMap((l, i) =>
          l
            ? [
                {
                  l: l.left,
                  r: l.left + (l.width ?? (phone[i] as MarkSpec).w),
                  above: l.above,
                },
              ]
            : [],
        ),
        ...placed.tags.map((t) => ({
          l: t.left,
          r: t.left + 26,
          above: t.above,
        })),
      ];
      for (const a of spans)
        for (const b of spans)
          if (a !== b && a.above === b.above)
            expect(a.r <= b.l || b.r <= a.l).toBe(true);
    });
  });
});

describe("placeMarks with a higher priority", () => {
  it("prints the label of the higher-priority mark where the labels collide and the lower one goes into a tag", () => {
    // Three marks stacked on one place fill both rows with the two highest priorities.
    const crowd = [
      mark(300, 120, { priority: 1 }),
      mark(302, 120, { priority: 2 }),
      mark(304, 120, { priority: 1 }),
      mark(306, 120, { priority: 2 }),
    ];
    const placed = placeMarks(crowd, 800);
    expect(placed.labels[1]).toBeDefined();
    expect(placed.labels[3]).toBeDefined();
    expect(placed.labels[0]).toBeUndefined();
    expect(placed.labels[2]).toBeUndefined();
  });

  it("keeps the higher-priority label when a tag takes a nearby label in", () => {
    const placed = placeMarks(
      [
        mark(200, 110, { priority: 1 }),
        mark(210, 110, { priority: 2 }),
        mark(220, 110, { priority: 1 }),
      ],
      800,
    );
    expect(placed.labels[1]).toBeDefined();
  });
});

describe("placeMarks on the mixed comms scene's Timeline", () => {
  /* The marks of the Planning scene with a loss for two causes, at their drawn places on an 800 px track: the loss falls on the correction burn's mark. */
  const scene = [
    mark(436, 182, { priority: 1 }), // Plane correction burn to Mun
    mark(460, 146, { priority: 1 }), // Correction burn to Mun
    mark(460, 285, { priority: 2 }), // Loss of signal: out of range or behind Kerbin
    mark(637, 46, { priority: 1 }), // Step 3
    mark(637, 100, { priority: 1 }), // Enter Mun SOI
    mark(792, 120, { priority: 1 }), // Mun periapsis
  ];

  it("draws the loss of signal's label and not the correction burn's it falls on", () => {
    const placed = placeMarks(scene, 800);
    expect(placed.labels[2]).toBeDefined();
    expect(placed.labels[1]).toBeUndefined();
  });

  it("hid the loss's label under the correction burn's when the loss had no priority above the step's", () => {
    const placed = placeMarks(
      scene.map((m, i) => (i === 2 ? { ...m, priority: 1 } : m)),
      800,
    );
    expect(placed.labels[1]).toBeDefined();
    expect(placed.labels[2]).toBeUndefined();
  });
});
