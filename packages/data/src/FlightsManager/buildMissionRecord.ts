import type { RecordedSpan, ReplayFixture } from "@ksp-gonogo/sitrep-client";
import type { FlightEndReason } from "@ksp-gonogo/sitrep-sdk";
import type { MissionMeta, MissionRecord } from "../storage/MissionStore";

export function makeMissionId(): string {
  return typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `mission-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * The span of a recording read from its frames, for a fixture that does not
 * state one. Every frame is parsed, so on a recording of many megabytes this
 * holds the page for as long as that takes.
 */
function spanOfFrames(frames: readonly string[]): RecordedSpan {
  const span: RecordedSpan = { arrived: 0 };
  for (const raw of frames) {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      span.arrived += 1;
      continue;
    }
    // A frame the recorder carried in from before the recording began is not part of the flight's span.
    if (Reflect.get(parsed, "carried") === true) continue;
    span.arrived += 1;
    const frameMeta: unknown = Reflect.get(parsed, "meta");
    if (typeof frameMeta !== "object" || frameMeta === null) continue;
    const deliveredAt: unknown = Reflect.get(frameMeta, "deliveredAt");
    if (typeof deliveredAt !== "number") continue;
    span.firstDeliveredAt = Math.min(
      span.firstDeliveredAt ?? deliveredAt,
      deliveredAt,
    );
    span.lastDeliveredAt = Math.max(
      span.lastDeliveredAt ?? deliveredAt,
      deliveredAt,
    );
    const validAt: unknown = Reflect.get(frameMeta, "validAt");
    if (typeof validAt !== "number") continue;
    span.firstValidAt = Math.min(span.firstValidAt ?? validAt, validAt);
    span.lastValidAt = Math.max(span.lastValidAt ?? validAt, validAt);
  }
  return span;
}

/**
 * Turns a finished `StreamRecorder` session into a saveable `MissionRecord`,
 * shared by `AutoRecordController` (auto-record on flight boundaries).
 * Returns `null` for an empty fixture: nothing was captured, so there is no
 * mission worth saving.
 *
 * `firstFrameUt`/`lastFrameUt` are the span's `deliveredAt` times and
 * `firstValidUt`/`lastValidUt` its `validAt` times, taken from the fixture's
 * own `span` where the recorder counted one and read from the frames otherwise.
 */
export function buildMissionRecord(params: {
  vesselName: string;
  /** The name the vessel launched with, kept when the vessel has been renamed since. */
  launchName?: string;
  launchedAt: number;
  fixture: ReplayFixture;
  /** The mission this fixture is a later part of. Omitted, a new id is made. */
  id?: string;
  /** The flight the fixture records. */
  flightId?: string;
  /** Why the flight ended, when the end is known. */
  endReason?: FlightEndReason;
  /** The kerbals who went on EVA from the vessel so far, in the order they went. */
  evaKerbals?: readonly string[];
  /** The craft a docked flight joined. */
  joinedVesselId?: string;
  joinedVesselName?: string;
  /** The tags the flight carries. */
  tags?: readonly { id: string; label: string }[];
}): MissionRecord | null {
  const { fixture } = params;
  if (fixture.frames.length === 0) return null;

  const span = fixture.span ?? spanOfFrames(fixture.frames);
  // A recording that holds only the state it began from recorded nothing.
  if (span.arrived === 0) return null;
  const firstFrameUt = span.firstDeliveredAt ?? 0;
  const lastFrameUt = Math.max(0, span.lastDeliveredAt ?? 0);
  const { firstValidAt: firstValidUt, lastValidAt: lastValidUt } = span;

  const meta: MissionMeta = {
    id: params.id ?? makeMissionId(),
    ...(params.flightId === undefined ? {} : { flightId: params.flightId }),
    vesselName: params.vesselName || "Unnamed vessel",
    ...(params.launchName && params.launchName !== params.vesselName
      ? { launchName: params.launchName }
      : {}),
    launchedAt: params.launchedAt,
    firstFrameUt,
    lastFrameUt,
    ...(firstValidUt !== undefined && lastValidUt !== undefined
      ? { firstValidUt, lastValidUt }
      : {}),
    frameCount: fixture.frames.length,
    ...(params.endReason === undefined ? {} : { endReason: params.endReason }),
    ...(params.evaKerbals?.length
      ? { evaKerbals: [...params.evaKerbals] }
      : {}),
    ...(params.joinedVesselId === undefined
      ? {}
      : { joinedVesselId: params.joinedVesselId }),
    ...(params.joinedVesselName === undefined
      ? {}
      : { joinedVesselName: params.joinedVesselName }),
    ...(params.tags?.length
      ? { tags: params.tags.map((t) => ({ ...t })) }
      : {}),
  };
  return { meta, fixture };
}

/**
 * The size at which a recording in progress is stored as a part and carried
 * on, as the length of its frames' JSON text in characters: 16 MiB. One
 * part is one stored record and is held in memory whole until it is written,
 * so the limit bounds both. A dashboard showing an orbit alone records about
 * 2.2 kB for each second of game time, at 570 characters a frame.
 */
export const MISSION_PART_SIZE_LIMIT = 16 * 1024 * 1024;

/**
 * The page time, in seconds, after which a recording in progress is stored as
 * a part and carried on whatever its size. The part in hand lives only in
 * memory, so this is the most of a flight a closed or crashed tab can lose.
 */
export const MISSION_PART_SECONDS = 60;

/**
 * A mission's meta once a further part of its recording is counted: the span
 * of both, and the frames of both. `part` is the meta `buildMissionRecord`
 * gives for that part's own fixture.
 */
export function withMissionPart(
  mission: MissionMeta,
  part: MissionMeta,
): MissionMeta {
  const validFrom = [mission.firstValidUt, part.firstValidUt].filter(
    (ut): ut is number => ut !== undefined,
  );
  const validTo = [mission.lastValidUt, part.lastValidUt].filter(
    (ut): ut is number => ut !== undefined,
  );
  return {
    ...mission,
    vesselName: part.vesselName,
    launchName: part.launchName,
    firstFrameUt: Math.min(mission.firstFrameUt, part.firstFrameUt),
    lastFrameUt: Math.max(mission.lastFrameUt, part.lastFrameUt),
    ...(validFrom.length === 0 ? {} : { firstValidUt: Math.min(...validFrom) }),
    ...(validTo.length === 0 ? {} : { lastValidUt: Math.max(...validTo) }),
    frameCount: mission.frameCount + part.frameCount,
    ...(part.endReason === undefined ? {} : { endReason: part.endReason }),
    ...(part.evaKerbals === undefined ? {} : { evaKerbals: part.evaKerbals }),
    ...(part.joinedVesselId === undefined
      ? {}
      : { joinedVesselId: part.joinedVesselId }),
    ...(part.joinedVesselName === undefined
      ? {}
      : { joinedVesselName: part.joinedVesselName }),
    ...(part.tags === undefined ? {} : { tags: part.tags }),
  };
}
