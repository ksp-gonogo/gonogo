import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type {
  CommandCentreEntry,
  SystemBodies,
  TrackingStationCatalog,
} from "../__generated__/contract";
import type { Transport, TransportStatus } from "../api/transport";
import { parseServerMessage } from "../client";
import type { ClientMessage, ServerMessage } from "../envelope";
import { registerLegacyOrbitReckoner } from "../testing/legacy-reckoners";
import { pathSourceStandIn } from "../testing/path-source-stand-in";
import { TelemetryClient } from "./client";
import { DelayAuthority } from "./delay-authority";
import { estimateOneWayDelaySeconds } from "./delay-estimate";
import { setPathSource } from "./path-source";
import { TimelineStore } from "./timeline-store";
import { ViewClock } from "./view-clock";

/** A transport the recording is delivered through, subscribing nothing of its own. */
class RecordedTransport implements Transport {
  status: TransportStatus = "connected";
  private readonly listeners = new Set<(m: ServerMessage) => void>();
  send(_message: ClientMessage) {}
  onMessage(listener: (m: ServerMessage) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  onStatusChange() {
    return () => {};
  }
  deliver(message: ServerMessage) {
    for (const listener of this.listeners) listener(message);
  }
}

/**
 * A switch from MkI to Mun Probe, replayed from frames recorded off a real
 * game through the same store, delay authority and view clock the app builds.
 * `linked-craft` is a switch to a craft with a link (a 30 s delay); `unlinked-craft`
 * is a switch to one with none. Times are milliseconds from the click.
 */
interface Row {
  ms: number;
  frame: string | object;
}

/** Whether a recorded frame is a delivery of the craft's own reading with no delay at all: its stamp says it arrived the instant it was made. */
function arrivedAtOnce(row: Row): boolean {
  const frame = row.frame as {
    topic?: string;
    meta?: { validAt?: number; deliveredAt?: number };
    payload?: { meta?: { source?: string } } | null;
  };
  const named = frame.payload?.meta?.source;
  return (
    frame.topic?.startsWith("vessel.") === true &&
    typeof named === "string" &&
    named.includes("6667a929") &&
    (frame.meta?.deliveredAt ?? 0) - (frame.meta?.validAt ?? 0) < 1
  );
}

/** The Topic the recording's mod lists as following the active craft whose name ends in `suffix`. */
function followedTopicEndingIn(name: string, suffix: string): string {
  for (const row of readRows(name)) {
    const text = JSON.stringify(
      typeof row.frame === "string" ? JSON.parse(row.frame) : row.frame,
    );
    if (!text.includes('"topic":"system.uplinks"')) continue;
    const listed = /"followsActiveCraft":\[([^\]]*)\]/.exec(text)?.[1] ?? "";
    for (const quoted of listed.match(/"[^"]*"/g) ?? []) {
      const topic = quoted.slice(1, -1);
      if (topic.endsWith(suffix)) return topic;
    }
  }
  throw new Error(
    `no Topic ending in ${suffix} follows the active craft in ${name}`,
  );
}

function readRows(name: string): Row[] {
  return readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "__fixtures__/switch",
      `${name}.jsonl`,
    ),
    "utf8",
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function withLinkFlipped(
  row: Row,
  flip: ((source: string, validAt: number) => boolean) | undefined,
): Row {
  const frame = row.frame as {
    topic?: string;
    meta?: { validAt?: number };
    payload?: { connected?: boolean; meta?: { source?: string } } | null;
  };
  const source = frame.payload?.meta?.source;
  if (
    flip === undefined ||
    frame.topic !== "comms.link" ||
    source === undefined ||
    !flip(source, frame.meta?.validAt ?? 0)
  ) {
    return row;
  }
  return {
    ...row,
    frame: { ...frame, payload: { ...frame.payload, connected: false } },
  };
}

function replay(
  name: string,
  options: {
    withoutEarlyCopy?: boolean;
    station?: boolean;
    /** Turns a recorded link report to "no link" when it returns true for the craft the report names and the UT it was taken at. */
    flipLink?: (source: string, validAt: number) => boolean;
  } = {},
) {
  const rows: Row[] = readRows(name)
    .filter((row: Row) => !(options.withoutEarlyCopy && arrivedAtOnce(row)))
    .map((row) => withLinkFlipped(row, options.flipLink));
  let wallMs = rows[0].ms;
  const authority = new DelayAuthority();
  const store = new TimelineStore(
    new ViewClock({
      nowWall: () => wallMs / 1000,
      warpRate: () => 1,
      delaySeconds: authority.delaySeconds,
      delayEpoch: authority.delayEpoch,
    }),
  );
  if (options.station) store.setHistorySource({ request: async () => [] });
  const transport = new RecordedTransport();
  const client = new TelemetryClient(transport);
  client.attachStore(store);
  authority.attach(client);
  for (const topic of new Set(
    rows.map((r) => (r.frame as { topic: string }).topic),
  )) {
    client.subscribe(topic, () => {});
  }
  let next = 0;
  const advanceTo = (ms: number) => {
    while (next < rows.length && rows[next].ms <= ms) {
      wallMs = rows[next].ms;
      transport.deliver(parseServerMessage(JSON.stringify(rows[next].frame)));
      store.beginFrame();
      next++;
    }
    wallMs = ms;
    store.beginFrame();
    return {
      orbit: store.sampleReading<{ sma: unknown }>(
        "vessel.orbit",
        store.currentFrame(),
      ),
      catalogOrbit: store.isCatalogFallback(
        "vessel.orbit",
        store.currentFrame(),
      ),
    };
  };
  return { advanceTo, store, client };
}

/** The scene and bodies the game last sent, read as the dashboard reads them. */
function sceneAndBodies(store: TimelineStore) {
  const frame = store.currentFrame();
  return {
    scene: store.sampleReading<{ scene: string }>("spaceCenter.scene", frame),
    bodies: store.sampleReading<unknown>("trackingStation.bodies", frame),
  };
}

/* These replays read the craft's own orbit through the conic model: they test the order frames land in, not which model carries them. */
registerLegacyOrbitReckoner();

describe("a switch from MkI to Mun Probe, from recorded frames", () => {
  it("shows the linked craft's own orbit as soon as the mod sends it, before its delay is known", () => {
    const { advanceTo } = replay("linked-craft");

    // Before the switch: MkI, in the atmosphere, which the orbit model does not carry.
    expect(advanceTo(1_000).orbit.state).not.toBe("pending");

    // 5 s: the game has named Mun Probe, and Mun Probe's own orbit has arrived, stamped now. The delay to it is not known yet.
    const five = advanceTo(5_000);
    expect(five.catalogOrbit).toBe(false);
    expect(five.orbit.state === "observed" || five.orbit.state === "held").toBe(
      true,
    );
    expect(five.orbit.reckoning.status).toBe("available");

    // And it stays, through the 30 s the delay takes to be learned.
    for (const ms of [15_000, 35_000]) {
      const read = advanceTo(ms);
      expect(
        read.orbit.state === "observed" || read.orbit.state === "held",
      ).toBe(true);
    }
  });

  it("waits for the delayed copy when the mod sends nothing early, modelling the catalog's orbit in the meantime and showing the craft's own once it lands", () => {
    const { advanceTo } = replay("linked-craft", { withoutEarlyCopy: true });
    advanceTo(1_000);

    // Nothing of the craft's own has crossed yet, and the bodies are not known: nothing to show but the wait.
    expect(advanceTo(5_000).orbit.state).toBe("pending");

    // Once the bodies are known the catalog's orbit stands in, modelled.
    const meanwhile = advanceTo(20_000);
    expect(meanwhile.catalogOrbit).toBe(true);
    expect(meanwhile.orbit.reckoning.status).toBe("available");

    // The delayed copy lands about 31 s after the switch and replaces it.
    const landed = advanceTo(37_000);
    expect(landed.catalogOrbit).toBe(false);
    expect(landed.orbit.state).toBe("observed");
  });

  it("models the unlinked craft's catalog orbit instead of declining it for want of history", () => {
    const { advanceTo } = replay("unlinked-craft");
    advanceTo(1_000);

    // Once the bodies are known, the craft sends nothing and the catalog's orbit stands in, modelled.
    for (const ms of [15_000, 35_000, 45_000]) {
      const read = advanceTo(ms);
      expect(read.catalogOrbit).toBe(true);
      expect(read.orbit.state).toBe("held");
      expect(read.orbit.reckoning.status).toBe("available");
    }
  });

  it("keeps the scene and the bodies through the game's load, which the mod does not send again until its next keyframe", () => {
    const { advanceTo, store } = replay("switch-with-scene");
    advanceTo(1_000);
    for (const ms of [5_000, 10_000, 20_000]) {
      advanceTo(ms);
      const { scene, bodies } = sceneAndBodies(store);
      expect(scene.state === "observed" || scene.state === "held").toBe(true);
      expect(bodies.state === "observed" || bodies.state === "held").toBe(true);
    }
  });

  it("models the catalog's orbit as soon as the catalog arrives, in the same replay", () => {
    const { advanceTo } = replay("switch-with-scene");
    advanceTo(1_000);
    const read = advanceTo(8_000);
    expect(read.catalogOrbit).toBe(true);
    expect(read.orbit.reckoning.status).toBe("available");
  });

  it("has what the first-signal estimate needs, so the strip can name a figure from the catalog's arrival and not from the next keyframe", async () => {
    const { advanceTo, store } = replay("switch-with-scene");
    advanceTo(1_000);
    advanceTo(8_000);
    const frame = store.currentFrame();
    const held = <Payload>(topic: string): Payload | undefined => {
      const reading = store.sampleReading<Payload>(topic, frame);
      return reading.state === "observed" || reading.state === "held"
        ? reading.value
        : undefined;
    };
    const active = held<{ vesselId: string }>("ksp.activeVessel");
    setPathSource(pathSourceStandIn);
    const input = {
      /* The rig's light is slowed, so one metre takes the figure the game's own comms.delay frames measured. */
      secondsPerMetre: 2.4923e-6,
      roster: held<CommandCentreEntry[]>("commandCentre.roster"),
      bodies: held<SystemBodies>("trackingStation.bodies"),
      catalog: held<TrackingStationCatalog>("trackingStation.catalog"),
      vesselId: active?.vesselId ?? "",
      atUt: 7_143,
    };
    /* A moon is asked for once its planet is placed, so a craft at one takes a call for each. */
    for (let call = 0; call < 3; call++) {
      estimateOneWayDelaySeconds(input);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const seconds = estimateOneWayDelaySeconds(input);
    setPathSource(undefined);
    expect(seconds).not.toBeNull();
    expect(seconds).toBeGreaterThan(27);
    expect(seconds).toBeLessThan(31);
  });

  it("knows the craft's own reading has arrived while the view still holds it back for a delay not yet known, which is when the strip must not show", () => {
    const { advanceTo, store } = replay("back-to-craft");
    const flight = () =>
      store.sampleReading<unknown>("vessel.flight", store.currentFrame());
    const arrived = () => store.hasArrivedFromActiveCraft("vessel.flight");

    // Back on the first craft: the withdrawal of the other's readings is at 5.14 s and the game names it at 5.17 s.
    advanceTo(5_200);
    expect(arrived()).toBe(false);

    // Its own reading is in at 5.24 s, but its delay is not known until its comms.delay frame at 6.21 s, so the view reads nothing.
    advanceTo(5_500);
    expect(flight().state).toBe("pending");
    expect(arrived()).toBe(true);

    // Once the delay lands the reading shows.
    advanceTo(6_600);
    expect(flight().state).toBe("observed");
    expect(arrived()).toBe(true);
  });
});

/**
 * Two switches off a real game with a life support Uplink, MkI to Mun Probe and
 * back, read by the main screen's store and by a station's, which keeps only the
 * window its readers hold. Times are milliseconds from the first click.
 */
describe("a station across switches, from recorded frames", () => {
  const lifeSupport = followedTopicEndingIn("station-trim", ".lifesupport");
  const read = (store: TimelineStore, topic: string) => {
    const reading = store.sampleReading<unknown>(topic, store.currentFrame());
    if (reading.state === "observed") {
      return { state: reading.state, ut: reading.atUt.magnitude };
    }
    if (reading.state === "held") {
      return { state: reading.state, ut: reading.asOfUt.magnitude };
    }
    return { state: reading.state };
  };

  it("shows the probe's life support on the first visit as soon as it arrives, though the game names the probe just after", () => {
    const station = replay("station-trim", { station: true });
    for (const ms of [6_000, 15_000, 25_000]) {
      station.advanceTo(ms);
      expect(read(station.store, lifeSupport).state).not.toBe("pending");
    }
  });

  it("shows MkI's link and life support on the return while the delay to it is not yet known", () => {
    const station = replay("station-trim", { station: true });
    station.advanceTo(56_100);
    expect(read(station.store, "comms.link").state).not.toBe("pending");
    expect(read(station.store, lifeSupport).state).not.toBe("pending");
  });

  it("reads each craft's readings as the main screen does at every moment", () => {
    const main = replay("station-trim");
    const station = replay("station-trim", { station: true });
    for (let ms = 0; ms <= 61_000; ms += 100) {
      main.advanceTo(ms);
      station.advanceTo(ms);
      for (const topic of ["comms.link", lifeSupport]) {
        expect({ ms, topic, ...read(station.store, topic) }).toEqual({
          ms,
          topic,
          ...read(main.store, topic),
        });
      }
    }
  });
});

/**
 * A switch back to MkI off a real game. In the load's replay the mod sends
 * `system.uplink.delays` (built first, at UT 239.32) after a
 * `system.uplink.gates.craft` built 1.1 ms of game time later, which carries
 * MkI's delay in its stamp. Times are milliseconds from the click.
 */
describe("a frame the mod built earlier and sent later, from recorded frames", () => {
  it("is not read as a rewind, so every Topic keeps what it had", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { advanceTo, store } = replay("late-sent-frame");
    advanceTo(4_000);
    const before = store.sampleReading<unknown>(
      "ksp.activeVessel",
      store.currentFrame(),
    );
    advanceTo(5_100);
    const said = warn.mock.calls.map((call) => String(call[0])).join("\n");
    warn.mockRestore();
    expect(said).not.toContain("rewind");
    expect(before.state).toBe("observed");
    expect(
      store.sampleReading<unknown>("ksp.activeVessel", store.currentFrame())
        .state,
    ).toBe("observed");
  });
});

/**
 * The same station recording with one craft's link reports turned to "no link",
 * so the two craft differ and a reading taken from the wrong one shows. The
 * active craft is MkI, then Mun Probe from 5.3 s, then MkI again from 56 s.
 */
describe("the link of the active craft across switches, from recorded frames", () => {
  const MKI = "fe9bd1e1";
  const PROBE = "6667a929";
  const linkAt = (store: TimelineStore) => {
    const frame = store.currentFrame();
    const link = store.sampleReading<{
      connected?: boolean | null;
      meta?: { source?: string };
    }>("comms.link", frame);
    /* A held reading still reaches a badge as the link's last word. */
    const shown = link.state === "observed" || link.state === "held";
    const active = store.sampleReading<{ vesselId?: string }>(
      "ksp.activeVessel",
      frame,
    );
    return {
      connected: shown ? link.value.connected : undefined,
      craft: shown
        ? link.value.meta?.source?.slice("vessel:".length)
        : undefined,
      active:
        active.state === "observed" || active.state === "held"
          ? active.value.vesselId
          : undefined,
    };
  };

  /*
   * A reading can change when a frame arrives and when the view clock moves on,
   * so each case reads at every recorded frame and every 100 ms between.
   */
  const moments = [
    ...new Set([
      ...readRows("station-trim").map((row) => row.ms),
      ...Array.from({ length: 1171 }, (_, i) => -56_000 + i * 100),
    ]),
  ].sort((a, b) => a - b);

  for (const station of [false, true]) {
    for (const unlinked of [MKI, PROBE]) {
      it(`never reads another craft's link as the active craft's (${station ? "station" : "main screen"}, ${unlinked === MKI ? "MkI" : "Mun Probe"} unlinked)`, () => {
        const screen = replay("station-trim", {
          station,
          flipLink: (source) => source.includes(unlinked),
        });
        const changes: boolean[] = [];
        for (const ms of moments) {
          screen.advanceTo(ms);
          const { connected, craft, active } = linkAt(screen.store);
          if (connected === undefined || connected === null) continue;
          expect({ ms, craft }).toEqual({ ms, craft: active });
          expect({ ms, connected }).toEqual({
            ms,
            connected: !craft?.startsWith(unlinked),
          });
          if (changes[changes.length - 1] !== connected)
            changes.push(connected);
        }
        const first = unlinked !== MKI;
        expect(changes).toEqual([first, !first, first]);
      });
    }
  }

  it("shows a loss on the active craft at the first frame after its report arrives", () => {
    const screen = replay("station-trim", {
      flipLink: (source, validAt) => source.includes(PROBE) && validAt > 90,
    });
    screen.advanceTo(26_885);
    expect(linkAt(screen.store).connected).toBe(true);
    screen.advanceTo(26_886);
    expect(linkAt(screen.store)).toMatchObject({
      connected: false,
      craft: expect.stringContaining(PROBE),
    });
  });
});
