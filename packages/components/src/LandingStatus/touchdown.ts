/** One reading of a craft's descent, as the touchdown speed is picked from it. */
export interface DescentSample {
  ut: number;
  /** m/s, negative while coming down. */
  verticalSpeed: number;
  /** m/s, over the ground and into it together. */
  speed: number;
  /** Height of the craft's lowest point above the surface, m. */
  height: number | null;
  /** The most the engines can be slowing the fall: thrust over mass less gravity where that is known, m/s². Zero where they cannot, null when no thrust is reported. */
  brakingAcceleration: number | null;
  /** Wings or a parachute still to open can take the sink off a craft just above the ground. */
  airCanBrake: boolean;
  landed: boolean;
}

export interface TouchdownSpeed {
  speed: number;
  sink: number;
}

interface Track {
  last: DescentSample | null;
  held: TouchdownSpeed | null;
  /** When the craft left the ground again after first touching it; null while still on it, or before it has touched. */
  airborneSince: number | null;
  touched: boolean;
}

/** The track up to the newest instant, and as it stood before it, so a topic arriving late for that instant re-judges it rather than following it. */
export interface TouchdownTrack {
  before: Track;
  after: Track;
}

const UNFLOWN: Track = {
  last: null,
  held: null,
  airborneSince: null,
  touched: false,
};

export const NO_TOUCHDOWN: TouchdownTrack = { before: UNFLOWN, after: UNFLOWN };

/** Near enough to the ground for something to have struck it since the last reading, m. */
const CONTACT_HEIGHT = 10;
/** A craft off the ground this long is flying again rather than bouncing, s. */
const FLYING_AGAIN_SECONDS = 10;
/** A sink can waver by this between two readings of a steady fall, m/s. */
const STEADY_FALL_WAVER = 1;

/** Whether the craft met the ground between these two readings: its sink collapsed, or turned upward, by more than its engines could have done. */
function struck(prior: DescentSample, now: DescentSample): boolean {
  if (now.airCanBrake || now.height === null || now.height > CONTACT_HEIGHT)
    return false;
  const lost = now.verticalSpeed - prior.verticalSpeed;
  if (prior.verticalSpeed >= 0 || lost <= STEADY_FALL_WAVER) return false;
  const braking = [prior.brakingAcceleration, now.brakingAcceleration].filter(
    (a) => a !== null,
  );
  if (braking.length === 0) return false;
  return Math.max(...braking) * (now.ut - prior.ut) + STEADY_FALL_WAVER < lost;
}

/** A reading of a craft still in the air: a descending one gives the figure, a rising or level one leaves it. */
function flown(track: Track, now: DescentSample, touched: boolean): Track {
  if (now.verticalSpeed >= 0)
    return { ...track, last: now, airborneSince: null, touched };
  return {
    last: now,
    held: { speed: now.speed, sink: Math.abs(now.verticalSpeed) },
    airborneSince: null,
    touched,
  };
}

/** A reading after the first contact, which counts only once the craft has been off the ground long enough to be flying again. */
function followAfterContact(track: Track, now: DescentSample): Track {
  const airborneSince = track.airborneSince ?? now.ut;
  if (now.ut - airborneSince <= FLYING_AGAIN_SECONDS)
    return { ...track, last: now, airborneSince };
  return flown(track, now, false);
}

function follow(track: Track, now: DescentSample): Track {
  if (track.touched) return followAfterContact(track, now);
  if (track.last !== null && struck(track.last, now))
    return { ...track, last: now, touched: true, airborneSince: now.ut };
  return flown(track, now, false);
}

/**
 * Takes the next reading into the speed the craft had when it first touched:
 * the last reading taken while it was still falling freely. Readings from
 * inside the impact, after it, and from a bounce leave that figure standing.
 */
export function followTouchdown(
  track: TouchdownTrack,
  now: DescentSample,
): TouchdownTrack {
  /* The flag can arrive after the last airborne reading, at that reading's instant, so it must not judge the instant again and lose it. */
  if (now.landed) {
    const down = { ...track.after, touched: true, airborneSince: null };
    return { before: down, after: down };
  }
  const before = track.after.last?.ut === now.ut ? track.before : track.after;
  return { before, after: follow(before, now) };
}
