/**
 * Low-level Web Audio helpers shared by the alarm chime and the GO/NO-GO
 * countdown/abort tones. Deliberately free of any settings import so the
 * gating layer (soundSettings.ts) can import these without a cycle.
 *
 * A single shared AudioContext is reused across every tone so the browser
 * doesn't accumulate contexts (browsers cap the number you can create).
 */

let sharedAudioContext: AudioContext | null = null;

/**
 * Lazily create (and resume) the shared AudioContext. Returns null when
 * Web Audio is unavailable (SSR, jsdom without a fake, or a browser that
 * exposes neither `AudioContext` nor `webkitAudioContext`).
 */
export function getSharedAudioContext(): AudioContext | null {
  try {
    const context = existingOrNewContext();
    if (!context) return null;
    sharedAudioContext = context;
    if (sharedAudioContext.state === "suspended") {
      void sharedAudioContext.resume();
    }
    return sharedAudioContext;
  } catch {
    // Autoplay policy or context-limit error: caller treats null as "no audio right now"; the paired visual cue still alerts the operator.
    return null;
  }
}

/** The shared context, built now if no tone has needed one yet. Throws what the constructor throws. */
function existingOrNewContext(): AudioContext | null {
  if (sharedAudioContext) return sharedAudioContext;
  if (typeof window === "undefined") return null;
  /* Safari still ships the prefixed constructor and no other, so a browser
     with one and not the other is the case this reads for. */
  const prefixed: unknown = Reflect.get(window, "webkitAudioContext");
  const Ctor =
    window.AudioContext ??
    (typeof prefixed === "function" ? (prefixed as typeof AudioContext) : null);
  return Ctor ? new Ctor() : null;
}

/**
 * Build the shared AudioContext ahead of the first tone, without asking it to
 * play. Call while the page is still starting.
 *
 * The first context a browser builds takes a few hundred milliseconds of the
 * main thread while it opens the sound output. Left to the first tone, that
 * pause lands in the middle of a flight, at the moment an alarm fires.
 */
export function warmSharedAudioContext(): void {
  try {
    sharedAudioContext = existingOrNewContext();
  } catch {
    // The first tone tries again and reports nothing either: the paired visual cue still alerts the operator.
  }
}

/** Test-only: drop the cached context so a fresh fake AudioContext takes. */
export function __resetSharedAudioContextForTests(): void {
  sharedAudioContext = null;
}

/**
 * Play a single short square-wave pulse with a soft attack/decay envelope
 * so it reads as a clean blip rather than a click. `start` is an absolute
 * AudioContext time (use `ctx.currentTime` for "now").
 */
export function pulse(
  ctx: AudioContext,
  freq: number,
  start: number,
  durationS: number,
  peakGain = 0.18,
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "square";
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(peakGain, start + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + durationS);
  osc.connect(gain).connect(ctx.destination);
  osc.start(start);
  osc.stop(start + durationS + 0.05);
}
