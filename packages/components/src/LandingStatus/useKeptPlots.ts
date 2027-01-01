import { useTelemetry } from "@ksp-gonogo/core";
import { useTimelineKey } from "@ksp-gonogo/data";
import type { Value } from "@ksp-gonogo/sitrep-sdk";
import { useEffect, useRef } from "react";
import type { MergedPlot } from "../Plots/mergePlots";
import { lastValue } from "../shared/drawnFrom";
import { bodyAtIndex } from "../shared/streamBody";
import { useTrajectoryKind } from "../shared/useTrajectoryKind";
import { greatCircle } from "./geo";
import type { FromSite } from "./landedSideView";
import type { LandingModel, SurfacePoint } from "./useLandingModel";

/** How far a craft may climb above its height at the last landing reading before the pictures of that descent go. */
const CLIMB_KEPT = 1.5;

/** The height under which no climb takes them, m. Near the ground half as high again is a metre or two, which a hover or a bounce covers. */
const LOW_M = 50;

/** One flight of one craft: what is remembered of a descent is forgotten with it. */
export interface Flight {
  vesselId: string | undefined;
  /** Changes when a revert, a load or a restart of the game takes the flight back. */
  timeline: unknown;
}

export const sameFlight = (a: Flight, b: Flight): boolean =>
  a.vesselId === b.vesselId && Object.is(a.timeline, b.timeline);

/** The ground a landing reading describes, and how high the craft was over it. */
interface Ground {
  site: SurfacePoint;
  /** How wide the square of ground around the site is. */
  width: Value<"m"> | undefined;
  height: Value<"m"> | undefined;
}

interface Picture {
  plot: MergedPlot;
  /** What the landing reading it was last drawn with described. */
  ground: Ground | undefined;
  /** It has nothing more to show, and only leaves the screen. */
  over: boolean;
}

interface Memory {
  flight: Flight;
  /** The craft has been switched away from, so only its crash brings these back. */
  left: boolean;
  ground: Ground | undefined;
  /** In the order they stand on the board. */
  pictures: ReadonlyMap<string, Picture>;
}

export interface KeptPlots {
  flight: Flight;
  /** What there is to show, in the order it stands. */
  plots: readonly MergedPlot[];
  /** The last picture of every plot of the flight, one that is leaving the screen included. */
  pictures: ReadonlyMap<string, MergedPlot>;
  /** Where the craft is now about the site each picture shows, for those whose site and craft are both known. */
  craftFrom: ReadonlyMap<string, FromSite>;
}

/**
 * The plots to show: every one with something to draw now, and the last
 * picture of one that has stopped. Once the craft is down, or has crashed, the
 * picture stays for as long as the craft does. In flight it stays while the
 * craft is still over the ground it shows and has not climbed away, so a
 * hover, a bounce or a missed reading changes nothing. `order` gives the
 * subjects that stand first; any other follows as its author placed it.
 */
export function useKeptPlots(
  live: readonly MergedPlot[],
  model: LandingModel,
  order: readonly string[],
): KeptPlots {
  const identity = lastValue(useTelemetry("vessel.identity"));
  const bodies = lastValue(useTelemetry("trackingStation.bodies"));
  const timeline = useTimelineKey();
  const inOrbit = useTrajectoryKind() === "orbit";
  const radius = bodyAtIndex(bodies, identity?.parentBodyIndex)?.radius;
  const vesselId = identity?.vesselId;
  const { crash, landed, flightReading } = model;

  const kept = useRef<Memory>();
  const was = kept.current;
  const flight = { vesselId, timeline };
  /* A crash moves the player on to the wreck, and the descent shown is still the craft's that crashed. */
  const crashed =
    crash !== undefined &&
    (crash.vesselId === vesselId || crash.vesselId === was?.flight.vesselId);
  const same = was !== undefined && !was.left && sameFlight(was.flight, flight);
  const before =
    same ||
    (crashed && was !== undefined && Object.is(was.flight.timeline, timeline))
      ? was
      : undefined;

  const ground = groundOf(model, before?.ground) ?? before?.ground;
  const stands = (picture: Picture): boolean =>
    !picture.over &&
    (crashed || landed || (!inOrbit && isOver(picture.ground, model, radius)));
  const heldNow =
    flightReading.state === "held"
      ? flightReading.grade
      : crashed
        ? ("held" as const)
        : undefined;

  const pictures = new Map<string, Picture>();
  for (const subject of placed(live, before?.pictures, order)) {
    const plot = live.find((p) => p.subject === subject);
    const picture = before?.pictures.get(subject);
    if (plot) {
      pictures.set(subject, { plot, ground, over: false });
      continue;
    }
    if (picture)
      pictures.set(
        subject,
        stands(picture)
          ? { ...picture, plot: { ...picture.plot, held: heldNow } }
          : { ...picture, over: true },
      );
  }

  const next: Memory =
    was !== undefined && before === undefined && pictures.size === 0
      ? { ...was, left: true }
      : { flight: before?.flight ?? flight, left: false, ground, pictures };
  /* Kept only once the draw is on screen: one React repeats or drops must not count twice. */
  useEffect(() => {
    kept.current = next;
  });

  return {
    flight: before?.flight ?? flight,
    plots: [...pictures.values()].flatMap((p) => (p.over ? [] : [p.plot])),
    pictures: new Map([...pictures].map(([subject, p]) => [subject, p.plot])),
    craftFrom: new Map(
      [...pictures].flatMap(([subject, { ground }]) => {
        const at = fromSite(ground?.site, model.craftAt, radius);
        return at ? [[subject, at] as const] : [];
      }),
    ),
  };
}

function fromSite(
  site: SurfacePoint | undefined,
  craft: SurfacePoint | undefined,
  radius: number | undefined,
): FromSite | undefined {
  if (!site || !craft || radius === undefined) return undefined;
  const { distanceMeters, bearingDeg } = greatCircle(
    site.latitude,
    site.longitude,
    craft.latitude,
    craft.longitude,
    radius,
  );
  const bearing = (bearingDeg * Math.PI) / 180;
  return {
    east: distanceMeters * Math.sin(bearing),
    north: distanceMeters * Math.cos(bearing),
  };
}

/** What the landing reading in hand describes, or nothing where there is none. A reading with no square of ground stands on the width of the last that had one. */
function groundOf(
  { landing, siteAt, heightFromTerrain }: LandingModel,
  last: Ground | undefined,
): Ground | undefined {
  if (siteAt === undefined) return undefined;
  return {
    site: siteAt,
    width: landing?.siteHeightsExtentMeters ?? last?.width,
    height: heightFromTerrain ?? undefined,
  };
}

/** Whether the craft is still over the ground a picture shows, and no higher than the descent it shows allows. */
function isOver(
  ground: Ground | undefined,
  { craftAt, heightFromTerrain }: LandingModel,
  radius: number | undefined,
): boolean {
  if (
    ground?.width === undefined ||
    ground.height === undefined ||
    radius === undefined ||
    heightFromTerrain == null ||
    craftAt === undefined
  )
    return false;
  const away = greatCircle(
    craftAt.latitude,
    craftAt.longitude,
    ground.site.latitude,
    ground.site.longitude,
    radius,
  ).distanceMeters;
  return (
    ground.width.greaterThanOrEqual(away) &&
    (heightFromTerrain.lessThanOrEqual(LOW_M) ||
      heightFromTerrain.lessThanOrEqual(ground.height.times(CLIMB_KEPT)))
  );
}

/** Every subject there is a picture of, in order: a plot new to the board goes in after the one its author placed before it, and moves none of those there. */
function placed(
  live: readonly MergedPlot[],
  before: ReadonlyMap<string, Picture> | undefined,
  order: readonly string[],
): string[] {
  const others = [...(before?.keys() ?? [])].filter((s) => !order.includes(s));
  const contributed = live
    .map((p) => p.subject)
    .filter((s) => !order.includes(s));
  contributed.forEach((subject, i) => {
    if (others.includes(subject)) return;
    others.splice(
      i === 0 ? 0 : others.indexOf(contributed[i - 1]) + 1,
      0,
      subject,
    );
  });
  return [...order, ...others];
}
