import { type LiveRun, runFromRelay } from "@ksp-gonogo/sitrep-sdk/spine";
import { pressureFor } from "../../../AtmosphereProfile/pressureCurve";
import { bodyFromStream } from "../../../shared/streamBody";
import type { EntryDrawing } from "../../entryLayers";
import { type EntryMoments, momentsOf } from "../../entryMoments";
import {
  aheadFrom,
  alongGround,
  type EntryPath,
  flownFrom,
  pointAt,
  runOnPath,
  touchdownUt,
} from "../../entryPath";
import {
  bodyOf,
  entryScene,
  type FlownEntry,
  type SceneOptions,
} from "./entryScene";

export interface Seen {
  path: EntryPath;
  run: LiveRun;
  moments: EntryMoments;
}

/** What is known at one instant of a flight, with or without a run to say what is next. */
export function seenAt(
  flown: FlownEntry,
  options: SceneOptions,
  { before, withRun = true }: { before?: EntryMoments; withRun?: boolean } = {},
): Seen {
  const scene = entryScene(flown, options);
  const of = (topic: string) =>
    scene.emits
      .filter((e) => e.channel === topic)
      .map((e) => ({ validAt: e.at, payload: e.value }));
  const run = runFromRelay(scene.run);
  const behind = flownFrom(
    of("vessel.flight"),
    of("vessel.propulsion"),
    flown.body.depth,
  );
  const last = behind.at(-1);
  if (!last) throw new Error("nothing flown");
  const path = {
    flown: behind,
    ahead: withRun ? [last, ...aheadFrom(run, last.ut, flown.body.depth)] : [],
  };
  const onPath = runOnPath(run, path, flown.body.depth);
  const received = { parts: of("vessel.parts"), landing: of("vessel.landing") };
  return {
    path,
    run: onPath,
    moments: momentsOf(path, received, withRun ? onPath : undefined, before),
  };
}

/** What the two plots are drawn from at one instant of a flight. */
export function drawingAt(
  flown: FlownEntry,
  options: SceneOptions,
  more: { before?: EntryMoments; withRun?: boolean } = {},
): EntryDrawing {
  const scene = entryScene(flown, options);
  const { path, run, moments } = seenAt(flown, options, more);
  const body = bodyFromStream(bodyOf(flown));
  if (!body) throw new Error("the scene has no body");
  const withRun = more.withRun ?? true;
  const craft = pointAt(path, scene.ut);
  const ground = pressureFor(body, 0) ?? 0;
  const { depth, radius, mu } = flown.body;
  const close = (craft?.altitude ?? depth) <= (depth * 3) / 7;
  return {
    path,
    moments,
    nowUt: scene.ut,
    craft,
    along: alongGround(path, radius),
    touchesDown: withRun && touchdownUt(run) !== undefined,
    touchdownSpeed:
      withRun && run.outcome?.kind === "impact" ? run.outcome.speed : undefined,
    chuteSafe: withRun ? run.chuteSafe : undefined,
    body: {
      airDepth: depth,
      radius,
      gravity: mu / radius ** 2,
      airAt: (altitude) =>
        ground > 0 ? (pressureFor(body, altitude) ?? 0) / ground : 0,
      tint: body.atmosphereColor,
    },
    ceiling: depth * (close ? 16 / 35 : 8 / 7),
  };
}
