import { registerStockBodies } from "@ksp-gonogo/core";
import { RosterPlaceSource, Situation } from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { beforeEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { LandingStatusComponent } from "./index";

/*
 * A piece of a crashed craft the game has moved to: no core, no link, never
 * heard from. The command centre saw it on the ground one signal delay later,
 * and the catalog entry below is the one it was given, place and orbit.
 */

const PIECE = "bdb6e56e-347f-4a56-8b79-9d265049a0d0";
const SEEN_AT = 78141.96;
const NOW = 78297.16;
const MINMUS = 3;

describe("LandingStatus for a craft known only from the catalog", () => {
  let stream: ReturnType<typeof setupStreamFixture>;

  beforeEach(() => {
    registerStockBodies();
    stream = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
  });

  function mount() {
    return render(
      <stream.Provider>
        <LandingStatusComponent config={{}} id="landing-status" w={12} h={20} />
      </stream.Provider>,
    );
  }

  /** Async, so the orbit solve these readings ask for settles inside it. */
  async function emitCatalog(
    placeSource: RosterPlaceSource,
    situation: Situation,
  ) {
    await act(async () => {
      stream.emit("trackingStation.bodies", {
        bodies: [
          {
            name: "Minmus",
            index: MINMUS,
            parentIndex: 1,
            radius: 60_000,
            gravParameter: 1.7658e9,
            orbit: null,
          },
        ],
      });
      stream.emit("ksp.activeVessel", { vesselId: PIECE, name: "Split Probe" });
      stream.emit("comms.delay", {
        oneWaySeconds: null,
        source: 0,
        meta: { source: `vessel:${PIECE}` },
      });
      stream.emit("trackingStation.catalog", {
        entries: [
          {
            vesselId: PIECE,
            name: "Split Probe",
            vesselType: 3,
            situation,
            bodyIndex: MINMUS,
            orbit: {
              sma: 30839.1178145913,
              ecc: 0.998916853061378,
              inc: 8.959361988430958,
              lan: 295.90631989293246,
              argPe: 0.27911734686787376,
              meanAnomalyAtEpoch: 3.319839775662467,
              epoch: SEEN_AT - 0.02,
            },
            latitude: -0.062,
            longitude: -90.0147,
            placeSource,
            placeAsOfUt: SEEN_AT,
            contact: 1,
            lastContactUt: null,
          },
        ],
      });
    });
  }

  it("does not confirm a touchdown for a craft that was only seen on the ground", async () => {
    const { container } = mount();
    await emitCatalog(RosterPlaceSource.Seen, Situation.Landed);
    const text = visibleText(container);
    expect(text).not.toMatch(/TOUCHDOWN CONFIRMED|LANDED/i);
    expect(text).toMatch(/No landing in progress/);
    expect(text).not.toMatch(/IMPACT/i);
  });

  it("does not confirm a splashdown for a craft that was only seen on the water", async () => {
    const { container } = mount();
    await emitCatalog(RosterPlaceSource.Seen, Situation.Splashed);
    expect(visibleText(container)).not.toMatch(/SPLASHED|CONFIRMED/i);
  });

  it("confirms the touchdown of a craft that said where it was over a link", async () => {
    mount();
    await emitCatalog(RosterPlaceSource.Heard, Situation.Landed);
    expect(screen.getByText("TOUCHDOWN CONFIRMED")).toBeInTheDocument();
  });

  it("confirms the touchdown once the craft itself reports it", async () => {
    mount();
    await emitCatalog(RosterPlaceSource.Seen, Situation.Landed);
    await act(async () => {
      stream.emit("vessel.identity", {
        vesselId: PIECE,
        name: "Split Probe",
        vesselType: 3,
        situation: Situation.Landed,
        parentBodyIndex: MINMUS,
        launchUt: null,
        meta: { source: `vessel:${PIECE}` },
      });
    });
    expect(screen.getByText("TOUCHDOWN CONFIRMED")).toBeInTheDocument();
  });

  it("still says a craft seen waiting on the pad has not launched", async () => {
    mount();
    await emitCatalog(RosterPlaceSource.Seen, Situation.PreLaunch);
    expect(screen.getByText("PRE-LAUNCH")).toBeInTheDocument();
  });
});
