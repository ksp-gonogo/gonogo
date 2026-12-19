import {
  type TelemetryOverlay,
  TelemetryOverlayProvider,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { emitAt, KERBIN, MUN } from "../test/bodyEmits";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { LANDING_FIELD, landingField } from "./runDensity";
import { TrackAnnotations } from "./TrackAnnotations";

function flight(i: number) {
  return {
    latitude: 0,
    longitude: -70 + i,
    altitudeAsl: 1000 + i,
    dynamicPressureKPa: 0,
    mach: 0,
    surfaceSpeed: 100,
    verticalSpeed: 10,
  };
}

describe("the event ticks on the map", () => {
  it("draws none for an event of the craft's flight over the body it left", () => {
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    const { container } = render(
      <fixture.Provider>
        <TrackAnnotations
          project={(lat, lon) => ({ x: lon, y: lat })}
          period={360}
        />
      </fixture.Provider>,
    );
    fixture.client.subscribe("vessel.flight", () => {});
    fixture.client.subscribe("vessel.identity", () => {});
    act(() => {
      emitAt(fixture, KERBIN, [KERBIN, MUN], 1);
      for (let i = 1; i <= 40; i++) {
        if (i === 21) emitAt(fixture, MUN, [KERBIN, MUN], 21);
        if (i === 5 || i === 10)
          fixture.emit(
            "vessel.structure",
            { currentStage: i === 5 ? 3 : 2 },
            { validAt: i, deliveredAt: i * 1000 },
          );
        fixture.emit("vessel.flight", flight(i), {
          validAt: i,
          deliveredAt: i * 1000,
        });
      }
      fixture.scrubTo(40);
    });
    expect(container.querySelectorAll("line")).toHaveLength(0);
  });
});

describe("a prediction's runs over another body", () => {
  /** A map whose cursor is over `body`, after the craft left Kerbin for the Mun, with two runs that flew about Kerbin. */
  function mapOver(at: number) {
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    const landing = (longitude: number) => ({
      weight: 1,
      landed: true,
      samples: [
        { validAt: 1, payload: { latitude: 0, longitude: 10 } },
        { validAt: 2, payload: { latitude: -1, longitude } },
      ],
    });
    const { container } = render(
      <fixture.Provider>
        <TelemetryOverlayProvider
          overlay={{
            mode: "planning",
            topics: ["vessel"],
            client: fixture.client,
            store: fixture.store,
            runs: () => [landing(20), landing(30)],
          }}
        >
          <TrackAnnotations
            project={(lat, lon) => ({ x: lon, y: -lat })}
            period={360}
          />
        </TelemetryOverlayProvider>
      </fixture.Provider>,
    );
    fixture.client.subscribe("vessel.identity", () => {});
    act(() => {
      emitAt(fixture, KERBIN, [KERBIN, MUN], 1);
      emitAt(fixture, MUN, [KERBIN, MUN], 21);
      fixture.scrubTo(at);
    });
    return container;
  }

  it("draws them over the body they flew about", () => {
    expect(mapOver(10).querySelector("canvas")).not.toBeNull();
  });

  it("draws none over a body they did not fly about, whose map their places would land on", () => {
    expect(mapOver(30).querySelector("canvas")).toBeNull();
  });
});

describe("a forming prediction's paths over another body", () => {
  /** A map whose cursor is over the Mun, with a prediction still forming whose runs flew about Kerbin. */
  function formingOver(at: number) {
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    const places = (latitude: number) => [
      { latitude: 0, longitude: -70 },
      { latitude, longitude: -65 },
    ];
    const { container } = render(
      <fixture.Provider>
        <TelemetryOverlayProvider
          overlay={{
            mode: "planning",
            topics: ["vessel"],
            client: fixture.client,
            store: fixture.store,
            runs: () => [],
            forming: {
              superseded: false,
              paths: [
                { main: true, places: places(1) },
                { places: places(2) },
                { places: places(3) },
              ],
            },
          }}
        >
          <TrackAnnotations
            project={(lat, lon) => ({ x: lon, y: -lat })}
            period={360}
          />
        </TelemetryOverlayProvider>
      </fixture.Provider>,
    );
    fixture.client.subscribe("vessel.identity", () => {});
    act(() => {
      emitAt(fixture, KERBIN, [KERBIN, MUN], 1);
      emitAt(fixture, MUN, [KERBIN, MUN], 21);
      fixture.scrubTo(at);
    });
    return container;
  }

  const drawn = (container: HTMLElement, kind: string) =>
    container.querySelectorAll(`[data-track-line="${kind}"]`);

  it("draws them over the body they flew about", () => {
    const container = formingOver(10);
    expect(drawn(container, "run")).toHaveLength(2);
    expect(drawn(container, "main")).toHaveLength(1);
  });

  it("draws none over a body they did not fly about, whose map their places would land on", () => {
    const container = formingOver(30);
    expect(drawn(container, "run")).toHaveLength(0);
    expect(drawn(container, "main")).toHaveLength(0);
  });
});

describe("the landing heat across the map's seam", () => {
  it("is drawn the width of its square where the square crosses the antimeridian", () => {
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    const landing = (longitude: number) => ({
      weight: 1,
      landed: true,
      samples: [
        { validAt: 1, payload: { latitude: 0, longitude: 178 } },
        { validAt: 2, payload: { latitude: -1, longitude } },
      ],
    });
    const { container } = render(
      <fixture.Provider>
        <TelemetryOverlayProvider
          overlay={{
            mode: "planning",
            topics: ["vessel"],
            client: fixture.client,
            store: fixture.store,
            runs: () => [landing(179.9), landing(-179.9)],
          }}
        >
          {/* One repeat of the world is 360 pixels, and longitude 0 is at x 0. */}
          <TrackAnnotations
            project={(lat, lon) => ({
              x: ((((lon + 180) % 360) + 360) % 360) - 180,
              y: -lat,
            })}
            period={360}
          />
        </TelemetryOverlayProvider>
      </fixture.Provider>,
    );
    const canvas = container.querySelector("canvas");
    const width = Number.parseFloat(canvas?.style.width ?? "");
    const height = Number.parseFloat(canvas?.style.height ?? "");
    expect(height).toBeGreaterThan(0);
    expect(width).toBeCloseTo(height, 6);
  });

  it("keeps each landing at its own latitude where the landings are spread wider than the map is tall", () => {
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    const longitudes = [-100, -40, 0, 40, 100];
    const landing = (longitude: number) => ({
      weight: 1,
      landed: true,
      samples: [
        { validAt: 1, payload: { latitude: 0, longitude: longitude - 1 } },
        { validAt: 2, payload: { latitude: 0, longitude } },
      ],
    });
    const { container } = render(
      <fixture.Provider>
        <TelemetryOverlayProvider
          overlay={{
            mode: "planning",
            topics: ["vessel"],
            client: fixture.client,
            store: fixture.store,
            runs: () => longitudes.map(landing),
          }}
        >
          {/* The map ends at its poles, so a latitude past one is placed at it. */}
          <TrackAnnotations
            project={(lat, lon) => ({
              x: lon,
              y: -Math.max(-90, Math.min(90, lat)),
            })}
            period={360}
          />
        </TelemetryOverlayProvider>
      </fixture.Provider>,
    );
    const bounds = landingField(
      longitudes.map((lon) => ({
        weight: 1,
        landed: true,
        path: [{ ut: 0, lat: 0, lon }],
      })),
      LANDING_FIELD,
    )?.field.bounds;
    if (!bounds) throw new Error("no landing field");
    expect(bounds.north).toBeGreaterThan(90);
    const canvas = container.querySelector("canvas");
    const top = Number.parseFloat(canvas?.style.top ?? "");
    const width = Number.parseFloat(canvas?.style.width ?? "");
    const height = Number.parseFloat(canvas?.style.height ?? "");
    expect(height).toBeCloseTo(width, 6);
    /* The equator is at y 0, and every landing is on it. */
    expect(top + (height * bounds.north) / bounds.side).toBeCloseTo(0, 6);
  });
});

describe("a prediction as it forms", () => {
  const project = (lat: number, lon: number) => ({ x: lon, y: -lat });
  const run = (latitude: number, weight = 0.5) => ({
    weight,
    landed: true,
    samples: [
      { validAt: 1, payload: { latitude: 0, longitude: -60 } },
      { validAt: 2, payload: { latitude, longitude: -50 } },
    ],
  });
  const places = (latitude: number) => [
    { latitude: 0, longitude: -70 },
    { latitude, longitude: -65 },
  ];

  /** The map over a planned flight whose path the store holds, laid over again as the prediction goes on. */
  function planned() {
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    const over = (
      runs: ReturnType<typeof run>[],
      forming?: TelemetryOverlay["forming"],
    ) => (
      <fixture.Provider>
        <TelemetryOverlayProvider
          overlay={{
            mode: "planning",
            topics: ["vessel"],
            client: fixture.client,
            store: fixture.store,
            runs: () => runs,
            ...(forming ? { forming } : {}),
          }}
        >
          <TrackAnnotations project={project} period={360} />
        </TelemetryOverlayProvider>
      </fixture.Provider>
    );
    const view = render(over([run(1), run(2)]));
    fixture.client.subscribe("vessel.flight", () => {});
    act(() => {
      for (let i = 1; i <= 5; i++)
        fixture.emit("vessel.flight", flight(i), {
          validAt: i,
          deliveredAt: i * 1000,
        });
      fixture.scrubTo(5);
    });
    const drawn = (kind: string) =>
      view.container.querySelectorAll(`[data-track-line="${kind}"]`);
    return { view, over, drawn };
  }

  it("draws the planned path as a clear line of its own", () => {
    const { drawn } = planned();
    expect(drawn("main")).toHaveLength(1);
    expect(drawn("main")[0]?.getAttribute("stroke-opacity")).toBe("1");
    expect(drawn("run")).toHaveLength(2);
    expect(drawn("old-main")).toHaveLength(0);
  });

  it("fades what was on show and draws the paths being flown, while the old result is still the one published", () => {
    const { view, over, drawn } = planned();
    view.rerender(
      over([run(1), run(2)], {
        superseded: true,
        paths: [{ main: true, places: places(3) }, { places: places(4) }],
      }),
    );
    expect(drawn("old-main")).toHaveLength(1);
    expect(drawn("old-run")).toHaveLength(2);
    expect(drawn("main")).toHaveLength(1);
    expect(drawn("main")[0]?.getAttribute("points")).toBe("-70,0 -65,-3");
    expect(drawn("run")).toHaveLength(1);
    expect(view.container.querySelector("canvas")?.dataset.trackHeat).toBe(
      "old",
    );
  });

  /** `count` finished runs of a prediction that draws 96. */
  const finished = (count: number) =>
    Array.from({ length: count }, (_, i) => run(5 + i / 10, 1 / 96));

  it("keeps the old result faded beside the new one until the finished new runs are a twelfth of it", () => {
    const { view, over, drawn } = planned();
    view.rerender(over([run(1), run(2)], { superseded: true, paths: [] }));
    view.rerender(
      over([], { superseded: false, paths: [{ places: places(4) }] }),
    );
    expect(drawn("old-run")).toHaveLength(2);
    expect(drawn("old-main")).toHaveLength(1);
    expect(drawn("run")).toHaveLength(1);
    /* No run of the new one has landed, so the old landing heat stays. */
    expect(view.container.querySelector("canvas")?.dataset.trackHeat).toBe(
      "old",
    );

    /* Landed runs of the new one do not replace the old landing heat before the old lines go. */
    for (const count of [1, 7]) {
      view.rerender(over(finished(count), { superseded: false, paths: [] }));
      expect(view.container.querySelector("canvas")?.dataset.trackHeat).toBe(
        "old",
      );
      expect(drawn("old-run")).toHaveLength(2);
      expect(drawn("old-main")).toHaveLength(1);
    }

    view.rerender(over(finished(8), { superseded: false, paths: [] }));
    expect(view.container.querySelector("canvas")?.dataset.trackHeat).toBe(
      "new",
    );
    expect(drawn("old-run")).toHaveLength(0);
    expect(drawn("old-main")).toHaveLength(0);
    expect(drawn("run")).toHaveLength(8);
  });

  it("shows the new landing heat at once where the old result had none", () => {
    const { view, over } = planned();
    view.rerender(over([]));
    view.rerender(over(finished(1), { superseded: false, paths: [] }));
    expect(view.container.querySelector("canvas")?.dataset.trackHeat).toBe(
      "new",
    );
  });

  it("keeps the last finished result as the old one when a forming one is itself replaced", () => {
    const { view, over, drawn } = planned();
    view.rerender(over([run(1), run(2)], { superseded: true, paths: [] }));
    /* The new one has its main run back and none of the others, and is then replaced. */
    view.rerender(over([], { superseded: false, paths: [] }));
    view.rerender(over([], { superseded: true, paths: [] }));
    expect(drawn("old-run")).toHaveLength(2);
    expect(drawn("old-main")).toHaveLength(1);
    const canvas = view.container.querySelector<HTMLCanvasElement>("canvas");
    expect(canvas?.dataset.trackHeat).toBe("old");
    expect(canvas?.style.display).toBe("block");
  });

  it("drops the old landing heat with the old lines, though no new run has landed", () => {
    const { view, over, drawn } = planned();
    view.rerender(over([run(1), run(2)], { superseded: true, paths: [] }));
    view.rerender(
      over(
        finished(8).map((r) => ({ ...r, landed: false })),
        { superseded: false, paths: [] },
      ),
    );
    expect(drawn("old-run")).toHaveLength(0);
    expect(view.container.querySelector("[data-track-annotations]")).not.toBe(
      null,
    );
    expect(
      view.container.querySelector<HTMLElement>("canvas")?.style.display,
    ).toBe("none");
  });

  it("drops the old result once the new one is finished", () => {
    const { view, over, drawn } = planned();
    view.rerender(over([run(1), run(2)], { superseded: true, paths: [] }));
    view.rerender(over([run(5)]));
    expect(drawn("old-run")).toHaveLength(0);
    expect(drawn("old-main")).toHaveLength(0);
    expect(drawn("run")).toHaveLength(1);
  });
});

describe("a map drawn again with what it was drawn from", () => {
  it("does not place the runs on the map a second time", () => {
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    const landing = (longitude: number) => ({
      weight: 1,
      landed: true,
      samples: [
        { validAt: 1, payload: { latitude: 0, longitude: 10 } },
        { validAt: 2, payload: { latitude: -1, longitude } },
      ],
    });
    const given = [landing(20), landing(30)];
    const overlay: TelemetryOverlay = {
      mode: "planning",
      topics: ["vessel"],
      client: fixture.client,
      store: fixture.store,
      runs: () => given,
    };
    let placed = 0;
    const project = (lat: number, lon: number) => {
      placed++;
      return { x: lon, y: -lat };
    };
    const tree = () => (
      <fixture.Provider>
        <TelemetryOverlayProvider overlay={overlay}>
          <TrackAnnotations project={project} period={360} />
        </TelemetryOverlayProvider>
      </fixture.Provider>
    );
    const view = render(tree());
    expect(placed).toBeGreaterThan(0);
    const before = placed;
    view.rerender(tree());
    expect(placed).toBe(before);
  });

  /** A map over a prediction of a hundred runs of three hundred places each, with how often a place on the map was worked out and how often one was read. */
  function heavy() {
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    const finished = Array.from({ length: 100 }, (_, run) => ({
      weight: 0.001,
      landed: true,
      samples: Array.from({ length: 300 }, (_, i) => ({
        validAt: i,
        payload: { latitude: run / 10, longitude: -150 + i },
      })),
    }));
    const counts = { placed: 0, read: 0 };
    const project = (lat: number, lon: number) => {
      counts.placed++;
      return {
        get x() {
          counts.read++;
          return lon;
        },
        y: -lat,
      };
    };
    let given = finished;
    const runs = () => given;
    /* The prediction gains a run of two places, and is published with the runs it had. */
    const gain = () => {
      given = [
        ...given.map((run) => ({ ...run })),
        {
          weight: 0.001,
          landed: true,
          samples: [
            { validAt: 0, payload: { latitude: 30, longitude: 0 } },
            { validAt: 1, payload: { latitude: 30, longitude: 1 } },
          ],
        },
      ];
    };
    const tree = (forming?: TelemetryOverlay["forming"]) => (
      <fixture.Provider>
        <TelemetryOverlayProvider
          overlay={{
            mode: "planning",
            topics: ["vessel"],
            client: fixture.client,
            store: fixture.store,
            runs,
            ...(forming ? { forming } : {}),
          }}
        >
          <TrackAnnotations project={project} period={360} />
        </TelemetryOverlayProvider>
      </fixture.Provider>
    );
    return { tree, counts, gain };
  }

  it("places only the run a prediction gained when it is published with one more", () => {
    const { tree, counts, gain } = heavy();
    const view = render(tree());
    const before = counts.placed;
    gain();
    view.rerender(tree());
    expect(
      view.container.querySelectorAll('[data-track-line="run"]'),
    ).toHaveLength(101);
    /* Its two places, and the corner of the landing heat its landing moved. */
    expect(counts.placed - before).toBe(3);
  });

  it("does not write its lines out a second time", () => {
    const { tree, counts } = heavy();
    const view = render(tree());
    expect(
      view.container.querySelectorAll('[data-track-line="run"]'),
    ).toHaveLength(100);
    const before = counts.read;
    expect(before).toBeGreaterThanOrEqual(30_000);
    view.rerender(tree());
    expect(counts.read).toBe(before);
  });

  it("sets how faint the other runs are by how many there are, however many pieces each is drawn in", () => {
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    const run = (...longitudes: number[]) => ({
      weight: 0.5,
      landed: false,
      samples: longitudes.map((longitude, i) => ({
        validAt: i,
        payload: { latitude: 0, longitude },
      })),
    });
    const faintness = (runs: ReturnType<typeof run>[]) => {
      const view = render(
        <fixture.Provider>
          <TelemetryOverlayProvider
            overlay={{
              mode: "planning",
              topics: ["vessel"],
              client: fixture.client,
              store: fixture.store,
              runs: () => runs,
            }}
          >
            <TrackAnnotations
              project={(lat, lon) => ({ x: lon, y: -lat })}
              period={360}
            />
          </TelemetryOverlayProvider>
        </fixture.Provider>,
      );
      const lines = view.container.querySelectorAll('[data-track-line="run"]');
      const said = lines[0]?.getAttribute("stroke-opacity");
      view.unmount();
      return { lines: lines.length, said };
    };
    const crossed = faintness([run(170, 179, -179, -170), run(10, 20, 30)]);
    const kept = faintness([run(10, 20, 30), run(40, 50, 60)]);
    expect(crossed.lines).toBe(3);
    expect(kept.lines).toBe(2);
    expect(crossed.said).toBe(kept.said);
  });

  it("places only the path that grew when a forming prediction is laid over it again", () => {
    const { tree, counts } = heavy();
    const flown = (to: number) => ({
      superseded: false,
      paths: [
        {
          places: Array.from({ length: to }, (_, i) => ({
            latitude: 20,
            longitude: -150 + i,
          })),
        },
      ],
    });
    const view = render(tree(flown(50)));
    const before = { ...counts };
    view.rerender(tree(flown(60)));
    expect(
      view.container.querySelectorAll('[data-track-line="run"]'),
    ).toHaveLength(101);
    expect(counts.placed - before.placed).toBe(60);
    expect(counts.read - before.read).toBeLessThan(1_000);
  });
});

describe("a run with a place that is not a number", () => {
  it("draws its line through the places that are, and no point that is not", () => {
    const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
    const run = (longitude: number) => ({
      weight: 1,
      landed: false,
      samples: [
        { validAt: 1, payload: { latitude: 0, longitude: 10 } },
        { validAt: 2, payload: { latitude: -1, longitude } },
        {
          validAt: 3,
          payload: { latitude: Number.NaN, longitude: Number.NaN },
        },
      ],
    });
    const gap = { latitude: Number.NaN, longitude: Number.NaN };
    const { container } = render(
      <fixture.Provider>
        <TelemetryOverlayProvider
          overlay={{
            mode: "planning",
            topics: ["vessel"],
            client: fixture.client,
            store: fixture.store,
            runs: () => [run(20), run(30)],
            forming: {
              superseded: false,
              paths: [
                {
                  places: [
                    { latitude: 0, longitude: -70 },
                    { latitude: 1, longitude: -65 },
                    gap,
                  ],
                },
              ],
            },
          }}
        >
          <TrackAnnotations
            project={(lat, lon) => ({ x: lon, y: -lat })}
            period={360}
          />
        </TelemetryOverlayProvider>
      </fixture.Provider>,
    );
    fixture.client.subscribe("vessel.identity", () => {});
    act(() => {
      emitAt(fixture, KERBIN, [KERBIN], 1);
      fixture.scrubTo(1);
    });
    const lines = [...container.querySelectorAll("[data-track-line]")];
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines)
      expect(line.getAttribute("points")).not.toContain("NaN");
  });
});
