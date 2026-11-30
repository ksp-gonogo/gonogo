/**
 * The browser half of `render-live-run.ts`: the altitude of a craft on a
 * descent as the store reads it, once with the per-branch descent model that
 * used to carry it and once with the live run, and the three ways the live run
 * says a figure is not known. Everything drawn is a real `TimelineStore`
 * reading handed to the real `Meter` and `DeclinedEmptyState`; the captions
 * are produced by the same functions the widgets call.
 */

import { reasonSamples } from "@ksp-gonogo/core";
import {
  TimelineStore,
  type TopicReading,
  ViewClock,
} from "@ksp-gonogo/sitrep-client";
import { Quality, type Value, value } from "@ksp-gonogo/sitrep-sdk";
import {
  clearReckoners,
  type LiveRun,
  registerCoreReckoners,
  setLiveRun,
} from "@ksp-gonogo/sitrep-sdk/spine";
import {
  makeMeta,
  registerLegacyFlightReckoner,
  registerLegacyOrbitReckoner,
} from "@ksp-gonogo/sitrep-sdk/testing";
import {
  DeclinedEmptyState,
  Meter,
  MeterStack,
  reckoningBasisPhrase,
  writeQuantity,
} from "@ksp-gonogo/ui-kit";
import { createRoot } from "react-dom/client";

const LIGHT_TIME = 4;

interface FlightSample {
  altitudeAsl: Value<"m">;
  verticalSpeed: Value<"m/s">;
  orbitalSpeed: Value<"m/s">;
  gForce: Value<"g">;
}

const SYSTEM = {
  bodies: [
    {
      name: "Kerbin",
      index: 1,
      parentIndex: 0,
      radius: 600_000,
      orbit: null,
      atmosphere: { depth: 70_000 },
    },
  ],
};

const ORBIT = {
  referenceBodyIndex: 1,
  sma: value("m", 700_000),
  ecc: value("1", 0),
  inc: value("°", 0),
  lan: value("°", 0),
  argPe: value("°", 0),
  meanAnomalyAtEpoch: value("rad", 0),
  epoch: value("ut", 0),
  mu: value("m³/s²", 3.5316e12),
  horizon: { kind: 1, trajectoryKind: 1 },
};

const point = <Payload,>(validAt: number, payload: Payload) => ({
  validAt,
  payload,
  meta: makeMeta({
    validAt,
    deliveredAt: validAt + LIGHT_TIME,
    quality: Quality.OnRails,
    source: "vessel:descent",
  }),
  epoch: 0,
});

/** A gentle powered descent, `h(t) = 600 - 10t - t²`, sampled at four uneven instants and read twelve seconds in. */
function read(): TopicReading<FlightSample> {
  let wall = LIGHT_TIME;
  const store = new TimelineStore(
    new ViewClock({
      nowWall: () => wall,
      warpRate: () => 1,
      delaySeconds: () => LIGHT_TIME,
    }),
  );
  store.setTransportConnected(false);
  store.ingest("trackingStation.bodies", point(0, SYSTEM));
  store.ingest("vessel.orbit", point(0, ORBIT));
  for (const t of [0, 1.5, 3.5, 6]) {
    wall = t + LIGHT_TIME;
    store.ingest(
      "vessel.flight",
      point<FlightSample>(t, {
        altitudeAsl: value("m", 600 - 10 * t - t * t + (t === 1.5 ? 5 : 0)),
        verticalSpeed: value("m/s", -10 - 2 * t),
        orbitalSpeed: value("m/s", 2200),
        gForce: value("g", 2),
      }),
    );
  }
  wall = 12;
  store.beginFrame();
  return store.sampleReading<FlightSample>("vessel.flight");
}

const state = (ut: number) => ({
  altitudeAsl: 600 - 10 * ut - ut * ut,
  orbitalSpeed: 2200,
  referenceBodyIndex: 1,
  sma: 700_000,
  ecc: 0,
  inc: 0,
  lan: 0,
  argPe: 0,
  meanAnomalyAtEpoch: 0,
  mu: 3.5316e12,
});

const run = (over: Partial<LiveRun> = {}): LiveRun => ({
  startUt: 6,
  endUt: 60,
  endReason: "the craft reaches the ground",
  gaps: [
    "terrain ahead of the craft is not known; the ground is taken as the height below it now",
  ],
  stateAt: (ut) => (ut >= 6 && ut <= 60 ? state(ut) : undefined),
  spreadAt: (ut) =>
    ut - 6 <= 10 ? { altitudeAsl: 3 + 0.9 * (ut - 6) } : undefined,
  ...over,
});

const verdict = (reading: TopicReading<FlightSample>) => {
  const { reckoning } = reading;
  if (reckoning.status !== "available") return null;
  const band = reckoning.bands?.altitudeAsl;
  return {
    basis: reckoningBasisPhrase(reckoning.basis),
    band: band
      ? {
          kind: band.kind,
          half: writeQuantity(band.hi.minus(band.lo).scaled(0.5), {
            decimals: 1,
          }),
        }
      : undefined,
    gaps: reckoning.gaps ?? [],
  };
};

const muted = {
  fontSize: 10,
  lineHeight: 1.5,
  color: "var(--color-text-muted)",
};

function Sheet({
  title,
  blurb,
  children,
}: {
  title: string;
  blurb: string;
  children: React.ReactNode;
}) {
  return (
    <div
      data-sheet=""
      style={{
        width: 560,
        padding: 20,
        background: "var(--color-surface-base, #0d0d0d)",
        color: "var(--color-text-primary)",
        fontFamily: "var(--font-family-sans, ui-sans-serif, system-ui)",
      }}
    >
      <h2
        style={{
          margin: "0 0 4px",
          fontSize: 12,
          fontWeight: 600,
          letterSpacing: "0.08em",
          textTransform: "uppercase",
        }}
      >
        {title}
      </h2>
      <p style={{ margin: "0 0 16px", ...muted }}>{blurb}</p>
      {children}
    </div>
  );
}

function Altitude({ tag }: { tag: "before" | "after" }) {
  clearReckoners();
  if (tag === "before") {
    registerCoreReckoners();
    registerLegacyFlightReckoner();
    registerLegacyOrbitReckoner();
    setLiveRun(undefined);
  } else {
    registerCoreReckoners();
    setLiveRun(run());
  }
  const reading = read();
  const said = verdict(reading);
  return (
    <Sheet
      title={`Altitude, modelled: ${tag}`}
      blurb={
        tag === "before"
          ? "The descent as the per-branch model carried it, from the observed rate of falling."
          : "The same readings, the altitude read off the live run flown from them with the controls as they are."
      }
    >
      <MeterStack>
        <Meter
          label="Altitude"
          value={reading.altitudeAsl}
          capacity={value("m", 700)}
        />
      </MeterStack>
      <div style={{ ...muted, marginTop: 12, display: "grid", gap: 4 }}>
        {said ? (
          <>
            <div>Reckoning basis: {said.basis}</div>
            <div>
              In a chart's trace label: "Altitude: part of this trace is
              reckoned, {said.basis}, not measured"
            </div>
            <div>In the rendezvous readout: "Modelled, {said.basis}"</div>
            <div>
              Band: kind {said.band ? `"${said.band.kind}"` : "none offered"}
              {said.band ? `, ±${said.band.half}` : ""}
              {said.band
                ? ` (drawn on a chart ${said.band.kind === "bound" ? "as an outlined region" : "as a shaded region with no outline"}; no words name the kind)`
                : ""}
            </div>
            <div>
              Named gaps:{" "}
              {said.gaps.length === 0 ? "none" : said.gaps.join("; ")}
            </div>
          </>
        ) : (
          <div>model declined</div>
        )}
      </div>
    </Sheet>
  );
}

function NotKnown() {
  clearReckoners();
  registerCoreReckoners();
  const cases: { label: string; set: () => void }[] = [
    {
      label: "No run has been flown from the readings yet",
      set: () => setLiveRun(undefined),
    },
    {
      label: "A fly-by-wire override is steering the craft",
      set: () =>
        setLiveRun(
          run({
            notKnown: "a fly-by-wire override is steering the craft",
            endUt: 6,
            stateAt: () => undefined,
          }),
        ),
    },
    {
      label: "The run ends before the instant shown, for want of time",
      set: () =>
        setLiveRun(
          run({
            endUt: 8,
            endsForWantOfTime: true,
            endReason: "one orbit ahead",
          }),
        ),
    },
    {
      label: "The run ends at the ground",
      set: () => setLiveRun(run({ endUt: 8 })),
    },
  ];
  return (
    <Sheet
      title="Altitude, not known"
      blurb="What the figure says, and the sentence on hover, for each way the live run has no value for the instant shown."
    >
      <div style={{ display: "grid", gap: 16 }}>
        {cases.map((c) => {
          c.set();
          const { reckoning } = read();
          return (
            <div key={c.label} style={{ display: "grid", gap: 4 }}>
              <div style={muted}>{c.label}</div>
              <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                <span style={{ minWidth: 70, fontSize: 12 }}>Altitude</span>
                {reckoning.status === "declined" ? (
                  <DeclinedEmptyState declined={reckoning.declined} />
                ) : (
                  <span>available</span>
                )}
              </div>
              <div style={muted}>
                On hover:{" "}
                {reckoning.status === "declined"
                  ? `"${reckoning.declined.note}"`
                  : "nothing"}
              </div>
            </div>
          );
        })}
      </div>
    </Sheet>
  );
}

/** A `vessel.target` reading through the store, so the hover is what the live-run model says for the target. */
function readTarget(): TopicReading<Record<string, unknown>> {
  let wall = LIGHT_TIME;
  const store = new TimelineStore(
    new ViewClock({
      nowWall: () => wall,
      warpRate: () => 1,
      delaySeconds: () => LIGHT_TIME,
    }),
  );
  store.setTransportConnected(false);
  store.ingest(
    "vessel.target",
    point(0, {
      name: "Target",
      kind: 0,
      vesselId: "t1",
      relativePosition: {
        x: value("m", 1),
        y: value("m", 2),
        z: value("m", 3),
      },
      relativeVelocity: {
        x: value("m/s", 0),
        y: value("m/s", 0),
        z: value("m/s", 0),
      },
    }),
  );
  wall = 12;
  store.beginFrame();
  return store.sampleReading<Record<string, unknown>>("vessel.target");
}

/** One row per target sentence: the relative position as it reads, and the sentence its hover gives. */
function TargetReasons() {
  clearReckoners();
  registerCoreReckoners();
  const rows: { label: string; set: () => void }[] = [
    ...reasonSamples.targetNotPlaced.map((sentence) => ({
      label: sentence,
      set: () => setLiveRun(run({ targetNotKnown: sentence })),
    })),
  ];
  return (
    <Sheet
      title="Target, not known"
      blurb="Each reason the live run gives for having no placement of the target, as the hover on the figure reads."
    >
      <div style={{ display: "grid", gap: 12 }}>
        {rows.map((row) => {
          row.set();
          const { reckoning } = readTarget();
          return (
            <div key={row.label} style={{ display: "grid", gap: 2 }}>
              <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                <span style={{ minWidth: 110, fontSize: 12 }}>
                  Relative position
                </span>
                {reckoning.status === "declined" ? (
                  <DeclinedEmptyState declined={reckoning.declined} />
                ) : (
                  <span>available</span>
                )}
              </div>
              <div style={muted}>
                On hover:{" "}
                {reckoning.status === "declined"
                  ? `"${reckoning.declined.note}"`
                  : "nothing"}
              </div>
            </div>
          );
        })}
      </div>
    </Sheet>
  );
}

function readDelay() {
  let wall = LIGHT_TIME;
  const store = new TimelineStore(
    new ViewClock({
      nowWall: () => wall,
      warpRate: () => 1,
      delaySeconds: () => LIGHT_TIME,
    }),
  );
  store.setTransportConnected(false);
  store.ingest(
    "comms.delay",
    point(0, {
      oneWaySeconds: value("s", 4.2),
      source: 1,
      meta: { source: "vessel:descent" },
    }),
  );
  wall = 12;
  store.beginFrame();
  return store.sampleReading<Record<string, unknown>>("comms.delay");
}

/** One row per delay sentence, and one row for a delay the run states with what it takes for granted. */
function DelayReasons() {
  clearReckoners();
  registerCoreReckoners();
  const rows: { label: string; set: () => void }[] = [
    {
      label: "A delay the run states",
      set: () =>
        setLiveRun(
          run({
            delayAt: () => ({
              oneWaySeconds: 4.2,
              route: ["vessel:descent", "vessel:relay", "ground:KSC"],
              gaps: reasonSamples.delayGaps,
            }),
          }),
        ),
    },
    {
      label: "No link home open",
      set: () => setLiveRun(run({ delayAt: () => ({ noRoute: true }) })),
    },
    ...reasonSamples.delayNotKnown.map((sentence) => ({
      label: sentence,
      set: () => setLiveRun(run({ delayAt: () => ({ notKnown: sentence }) })),
    })),
  ];
  return (
    <Sheet
      title="Signal delay, along the route home"
      blurb="The one-way delay the live run states, with what it takes for granted, and each reason it gives for not stating it, as the hover on the figure reads."
    >
      <div style={{ display: "grid", gap: 12 }}>
        {rows.map((row) => {
          row.set();
          const { reckoning } = readDelay();
          return (
            <div key={row.label} style={{ display: "grid", gap: 2 }}>
              <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                <span style={{ minWidth: 110, fontSize: 12 }}>
                  One-way delay
                </span>
                {reckoning.status === "declined" ? (
                  <DeclinedEmptyState declined={reckoning.declined} />
                ) : reckoning.status !== "available" ? (
                  <span>none</span>
                ) : (
                  <span>
                    {(reckoning.value as { oneWaySeconds: Value<"s"> | null })
                      .oneWaySeconds === null ? (
                      <span style={{ color: "var(--color-caution-text)" }}>
                        No path
                      </span>
                    ) : (
                      String(
                        writeQuantity(
                          (reckoning.value as { oneWaySeconds: Value<"s"> })
                            .oneWaySeconds,
                          { decimals: 1 },
                        ),
                      )
                    )}
                  </span>
                )}
              </div>
              <div style={muted}>
                {reckoning.status === "declined"
                  ? `On hover: "${reckoning.declined.note}"`
                  : `Takes for granted: ${
                      reckoning.status === "available" && reckoning.gaps?.length
                        ? reckoning.gaps.join("; ")
                        : "nothing"
                    }`}
              </div>
            </div>
          );
        })}
      </div>
    </Sheet>
  );
}

/** One row per sentence: the figure as it reads, and the sentence its hover gives, read through the store like any figure. */
function Reasons({
  title,
  blurb,
  sentences,
  set,
}: {
  title: string;
  blurb: string;
  sentences: readonly string[];
  set: (sentence: string) => void;
}) {
  clearReckoners();
  registerCoreReckoners();
  return (
    <Sheet title={title} blurb={blurb}>
      <div style={{ display: "grid", gap: 12 }}>
        {sentences.map((sentence) => {
          set(sentence);
          const { reckoning } = read();
          return (
            <div key={sentence} style={{ display: "grid", gap: 2 }}>
              <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                <span style={{ minWidth: 70, fontSize: 12 }}>Altitude</span>
                {reckoning.status === "declined" ? (
                  <DeclinedEmptyState declined={reckoning.declined} />
                ) : (
                  <span>available</span>
                )}
              </div>
              <div style={muted}>
                On hover:{" "}
                {reckoning.status === "declined"
                  ? `"${reckoning.declined.note}"`
                  : "nothing"}
              </div>
            </div>
          );
        })}
      </div>
    </Sheet>
  );
}

const axis = (x: number, y: number, z: number) => ({
  x: value("1", x),
  y: value("1", y),
  z: value("1", z),
});
const metres = (x: number, y: number, z: number) => ({
  x: value("m", x),
  y: value("m", y),
  z: value("m", z),
});

const HOLDING = {
  sas: true,
  sasMode: 0,
  translationX: value("1", 0),
  translationY: value("1", 0),
  translationZ: value("1", 0),
};

const DOCK = {
  relativePosition: metres(1, 2, 30),
  relativeVelocity: {
    x: value("m/s", 0),
    y: value("m/s", 0),
    z: value("m/s", -1),
  },
  distance: value("m", Math.hypot(1, 2, 30)),
  ownPortRight: axis(1, 0, 0),
  ownPortUp: axis(0, 1, 0),
  ownPortForward: axis(0, 0, 1),
  targetLoaded: true,
  targetSasOn: true,
  targetSasMode: 0,
  targetTranslating: false,
};

const closing = (over: Partial<LiveRun> = {}): LiveRun =>
  run({
    startUt: 0,
    endUt: 1_000,
    targetAt: (ut) => ({
      id: "t1",
      orbitRelativePosition: [0, 0, 0],
      orbitRelativeVelocity: [0, 0, 0],
      relativePosition: [ut, 0, 30 - ut],
      relativeVelocity: [1, 0, -1],
      sceneStill: true,
    }),
    ...over,
  });

/** The reading of a Topic the store models at the instant shown, handed the control reading too. */
function readTopic<Payload>(
  topic: "vessel.dock" | "science.lab",
  payload: Payload,
  control?: Record<string, unknown>,
) {
  let wall = LIGHT_TIME;
  const store = new TimelineStore(
    new ViewClock({
      nowWall: () => wall,
      warpRate: () => 1,
      delaySeconds: () => LIGHT_TIME,
    }),
  );
  store.setTransportConnected(false);
  if (control) store.ingest("vessel.control", point(0, control));
  store.ingest(topic, point(0, payload));
  store.beginFrame();
  wall = 50;
  store.beginFrame();
  return store.sampleReading<unknown>(topic);
}

/** One row for each way the dock and the lab are not known, each through the store and the real empty state. */
function DockAndLab() {
  clearReckoners();
  registerCoreReckoners();
  const lab = (partId: string) => ({
    partId,
    storedScience: value("science", 3),
    scienceCap: value("science", 500),
    scienceRate: value("science/day", 21_600),
    scienceRatePerMit: value("science/day", 216),
    scienceYield: value("1", 5),
  });
  const rows: {
    label: string;
    when: string;
    /** The observed figure the lab widget draws for this row, where it has one. */
    observed?: Value<"science">;
    read: () => TopicReading<unknown>;
  }[] = [
    {
      label: "Distance",
      when: "no live run has been flown",
      read: () => {
        setLiveRun(undefined);
        return readTopic("vessel.dock", DOCK, HOLDING);
      },
    },
    {
      label: "Distance",
      when: "the craft is not in stability assist",
      read: () => {
        setLiveRun(closing());
        return readTopic("vessel.dock", DOCK, { ...HOLDING, sasMode: 1 });
      },
    },
    {
      label: "Distance",
      when: "the craft is translating with RCS",
      read: () => {
        setLiveRun(closing());
        return readTopic("vessel.dock", DOCK, {
          ...HOLDING,
          translationZ: value("1", 1),
        });
      },
    },
    {
      label: "Distance",
      when: "the target is not loaded",
      read: () => {
        setLiveRun(closing());
        return readTopic(
          "vessel.dock",
          { ...DOCK, targetLoaded: false },
          HOLDING,
        );
      },
    },
    {
      label: "Distance",
      when: "the target is in another SAS mode",
      read: () => {
        setLiveRun(closing());
        return readTopic("vessel.dock", { ...DOCK, targetSasMode: 1 }, HOLDING);
      },
    },
    {
      label: "Distance",
      when: "the target is translating with RCS",
      read: () => {
        setLiveRun(closing());
        return readTopic(
          "vessel.dock",
          { ...DOCK, targetTranslating: true },
          HOLDING,
        );
      },
    },
    {
      label: "Distance",
      when: "the scene axes turn with the body at this height",
      read: () => {
        setLiveRun(
          closing({
            targetAt: (ut) => ({
              id: "t1",
              orbitRelativePosition: [0, 0, 0],
              orbitRelativeVelocity: [0, 0, 0],
              relativePosition: [ut, 0, 30 - ut],
              relativeVelocity: [1, 0, -1],
            }),
          }),
        );
        return readTopic("vessel.dock", DOCK, HOLDING);
      },
    },
    {
      label: "Stored science",
      when: "no stock lab is read on the craft",
      observed: value("science", 3),
      read: () => {
        setLiveRun(closing());
        return readTopic("science.lab", []);
      },
    },
    {
      label: "Stored science",
      when: "a lab gives no stock converter to read",
      observed: value("science", 3),
      read: () => {
        setLiveRun(closing({ storeAt: () => undefined }));
        return readTopic("science.lab", [
          {
            partId: "7",
            storedScience: value("science", 3),
            scienceRate: null,
            scienceRatePerMit: null,
            scienceYield: null,
          },
        ]);
      },
    },
    {
      label: "Stored science",
      when: "the run drains no lab",
      observed: value("science", 3),
      read: () => {
        setLiveRun(closing({ storeAt: () => undefined }));
        return readTopic("science.lab", [lab("7")]);
      },
    },
  ];
  return (
    <Sheet
      title="Dock and lab, not known"
      blurb="Each way the live run leaves the dock distance or a lab's stored science not known, as the hover on the figure reads."
    >
      <div style={{ display: "grid", gap: 12 }}>
        {rows.map((row) => {
          const { reckoning } = row.read();
          return (
            <div key={row.when} style={{ display: "grid", gap: 2 }}>
              <div style={muted}>When {row.when}</div>
              <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                <span style={{ minWidth: 90, fontSize: 12 }}>{row.label}</span>
                {row.observed !== undefined ? (
                  <div style={{ width: 260 }}>
                    <MeterStack>
                      <Meter
                        label=""
                        value={row.observed}
                        capacity={value("science", 500)}
                      />
                    </MeterStack>
                  </div>
                ) : reckoning.status === "declined" ? (
                  <DeclinedEmptyState declined={reckoning.declined} />
                ) : (
                  <span>available</span>
                )}
              </div>
              <div style={muted}>
                {row.observed !== undefined
                  ? "The lab shows the observed stored science, with no modelled marker. "
                  : ""}
                On hover:{" "}
                {reckoning.status === "declined"
                  ? `"${reckoning.declined.note}"`
                  : "nothing"}
              </div>
            </div>
          );
        })}
      </div>
    </Sheet>
  );
}

const wanted = new URLSearchParams(location.search).get("sheet");
const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("#root missing");
createRoot(rootEl).render(
  wanted === "altitude-before" ? (
    <Altitude tag="before" />
  ) : wanted === "altitude-after" ? (
    <Altitude tag="after" />
  ) : wanted === "not-known" ? (
    <NotKnown />
  ) : wanted === "target" ? (
    <TargetReasons />
  ) : wanted === "dock-and-lab" ? (
    <DockAndLab />
  ) : wanted === "delay" ? (
    <DelayReasons />
  ) : wanted === "could-not-be-flown" ? (
    <Reasons
      title="Altitude, could not be flown"
      blurb="Each reason the live run gives for having no run at all from the readings, as the hover on the figure reads."
      sentences={reasonSamples.couldNotBeFlown}
      set={(sentence) =>
        setLiveRun(
          run({ notKnown: sentence, endUt: 6, stateAt: () => undefined }),
        )
      }
    />
  ) : wanted === "ends-here" ? (
    <Reasons
      title="Altitude, run ends here"
      blurb="Each reason the live run gives for ending before the instant shown, as the hover on the figure reads."
      sentences={reasonSamples.endsHere.map((e) => e.reason)}
      set={(sentence) =>
        setLiveRun(
          run({
            endUt: 8,
            endReason: sentence,
            endsForWantOfTime: reasonSamples.endsHere.find(
              (e) => e.reason === sentence,
            )?.forWantOfTime,
          }),
        )
      }
    />
  ) : (
    (() => {
      throw new Error(`no sheet "${wanted}"`);
    })()
  ),
);
requestAnimationFrame(() =>
  requestAnimationFrame(() => rootEl.setAttribute("data-sheet-ready", "1")),
);
