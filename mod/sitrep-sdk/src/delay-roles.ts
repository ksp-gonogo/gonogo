// Runtime accessor for the contract's channel delay roles.
//
// A delay role is declared PER CHANNEL, in C# (`ChannelDeclaration.Delay` and `ChannelDeclaration.HeldAtHome`), and reaches the client two ways.
//
// The AUTHORITY is the running mod: `system.uplinks` carries a `delayRoles`
// block the engine builds from every channel it has registered, core and Uplink
// alike, so an Uplink built outside this repo is read in the right lane without
// anything here knowing its name. `readDeclaredDelayRoles` decodes that block and
// `TimelineStore` holds the newest one it was delivered.
//
// The FALLBACK is ./__generated__/delay-roles.ts, which `scripts/gen-delay-roles.mjs`
// scans out of the core declarations. It answers before the roster has arrived,
// against a mod that predates the block, and for replays recorded from one, and
// it is the typed union for core topics. It cannot see an Uplink channel, which
// is why it stops answering the moment the mod states its own roles.
//
// Two views, because two layers ask different questions, the same split
// reckonability.ts makes. The TYPE layer wants the topic union, so a caller can
// branch on a role at compile time rather than looking one up. The RUNTIME layer
// wants the predicate, because `TimelineStore` reads by a `string` topic that
// may be a field subtopic of a declared one, or a dynamic topic that has no
// declaration at all.
//
// ABSENT MEANS DELAYED, and that is a statement rather than an omission. The
// contract's own default is `DelayRole.Delayed`, and it is the safe direction:
// reading a ground-side fact late is merely late, where reading a craft's state
// early shows an operator the future.

import {
  GENERATED_ADDRESSED_TOPICS,
  GENERATED_HELD_AT_HOME_TOPICS,
  GENERATED_TRUENOW_TOPICS,
  type GeneratedHeldAtHomeTopic,
  type GeneratedTrueNowTopic,
} from "./__generated__/delay-roles";

/**
 * Which instant a Topic is read at. Useful for deciding whether the operator sees
 * a value as of now or as of the signal delay ago. Returned by
 * {@link delayLaneOf} and used by the stream's timeline store and view clock.
 * The lanes are:
 *
 * - `"delayed"`: the view time minus the signal delay to the active vessel. The
 *   default for every Topic that declares nothing else
 * - `"true-now"`: the newest value received, with no delay subtracted. For a
 *   Topic that is true at the command centre rather than out at a vessel, such
 *   as the warp state, and for one whose delay the mod has already applied
 *   before sending it
 *
 * @category Delay and vantage
 */
export type DelayLane = "delayed" | "true-now";

/**
 * A Gonogo Topic that is read with no signal delay, because what it describes
 * is true at the command centre and not out at a vessel: uplink health, the
 * celestial bodies, the alarms, the warp state and the comms network's
 * layout. Useful for knowing which Topics the operator sees at once even when the
 * vessel is far away. Returned as a guard by {@link isTrueNowTopic}.
 *
 * @category Delay and vantage
 */
export type TrueNowTopic = GeneratedTrueNowTopic;

/**
 * A Gonogo Topic held at the home command centre, such as the career's
 * finances and the space centre's records. Each command centre reads it at its
 * own delay from home rather than at the active craft's delay. The mod applies
 * that delay before it sends the Topic, so the client reads it in the
 * `"true-now"` {@link DelayLane} and subtracts nothing more. Useful for knowing
 * which Topics each command centre sees at its own delay from home. Returned as
 * a guard by {@link isHeldAtHomeTopic}.
 *
 * @category Delay and vantage
 */
export type HeldAtHomeTopic = GeneratedHeldAtHomeTopic;

/**
 * How the running mod says each Topic is delayed, as carried on the
 * `delayRoles` field of `system.uplinks`. It covers Uplink Topics as well as
 * Gonogo's own. A Topic in none of the sets, and not under a prefix in
 * `trueNowPrefixes` or `heldAtHomePrefixes`, is delayed. Useful for reading an Uplink's Topics in the
 * right delay lane. Returned by {@link readDeclaredDelayRoles} and taken by
 * {@link delayLaneOf}.
 *
 * @category Delay and vantage
 */
export interface DeclaredDelayRoles {
  /** Topics read with no signal delay. See {@link TrueNowTopic}. */
  readonly trueNow: ReadonlySet<string>;
  /** Topics held at the home command centre. See {@link HeldAtHomeTopic}. */
  readonly heldAtHome: ReadonlySet<string>;
  /** Prefixes under which every Topic is read with no signal delay. */
  readonly trueNowPrefixes: readonly string[];
  /**
   * Prefixes under which every Topic is held at the home command centre, such
   * as one record per saved craft. The mod applies each centre's delay home
   * before it sends them, so they are read as received. A mod that predates the
   * list sends none.
   */
  readonly heldAtHomePrefixes?: readonly string[];
  /**
   * Addressed Topics: those whose values are each sent to one particular
   * command centre, such as that centre's own contact plan. The mod delivers
   * each value after its own delay, so it is read as received.
   */
  readonly addressed: ReadonlySet<string>;
  /**
   * Topics that describe whichever craft is active, each kept per craft, such
   * as an Uplink's life-support reading. A screen shows the active craft's own
   * newest reading of each. A mod that predates the list sends none.
   */
  readonly followsActiveCraft?: ReadonlySet<string>;
  /**
   * Topics whose delivered values are records the home command holds, such as
   * a map a craft has scanned and downlinked. They are read at the active
   * craft's delay like any other. A mode that answers for a craft leaves them
   * to the live game. A mod that predates the list sends none.
   */
  readonly keptAtHome?: ReadonlySet<string>;
  /** Prefixes under which every Topic is kept at home. See {@link keptAtHome}. */
  readonly keptAtHomePrefixes?: readonly string[];
}

const GENERATED_ROLES: DeclaredDelayRoles = {
  trueNow: new Set(GENERATED_TRUENOW_TOPICS),
  heldAtHome: new Set(GENERATED_HELD_AT_HOME_TOPICS),
  trueNowPrefixes: [],
  addressed: new Set(GENERATED_ADDRESSED_TOPICS),
};

function stringsOf(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((entry): entry is string => typeof entry === "string");
}

/**
 * Returns the {@link DeclaredDelayRoles} carried on a `system.uplinks`
 * payload, or `undefined` when it carries none or is missing one of the
 * `trueNow`, `heldAtHome` and `trueNowPrefixes` lists. A missing `addressed`
 * list reads as empty. Useful for picking up what the mod says about each
 * Topic's delay as soon as the Uplink roster arrives. Used by the stream's
 * timeline store.
 *
 * @category Delay and vantage
 */
// A partial block reads as absent: trusting it would move every core true-now channel to the delayed lane.
export function readDeclaredDelayRoles(
  rosterPayload: unknown,
): DeclaredDelayRoles | undefined {
  if (rosterPayload === null || typeof rosterPayload !== "object") {
    return undefined;
  }
  const block = (rosterPayload as { delayRoles?: unknown }).delayRoles;
  if (block === null || typeof block !== "object") return undefined;
  const raw = block as Record<string, unknown>;
  const trueNow = stringsOf(raw.trueNow);
  const heldAtHome = stringsOf(raw.heldAtHome);
  const trueNowPrefixes = stringsOf(raw.trueNowPrefixes);
  if (!trueNow || !heldAtHome || !trueNowPrefixes) return undefined;
  return {
    trueNow: new Set(trueNow),
    heldAtHome: new Set(heldAtHome),
    trueNowPrefixes,
    heldAtHomePrefixes: stringsOf(raw.heldAtHomePrefixes) ?? [],
    addressed: new Set(stringsOf(raw.addressed) ?? []),
    followsActiveCraft: new Set(stringsOf(raw.followsActiveCraft) ?? []),
    keptAtHome: new Set(stringsOf(raw.keptAtHome) ?? []),
    keptAtHomePrefixes: stringsOf(raw.keptAtHomePrefixes) ?? [],
  };
}

/**
 * Returns whether `topic` is a {@link TrueNowTopic}. Uplink Topics are not
 * covered; use {@link delayLaneOf} with the mod's {@link DeclaredDelayRoles}
 * for those. Useful for narrowing a Topic id to one the operator sees without
 * signal delay.
 *
 * @category Delay and vantage
 */
export function isTrueNowTopic(topic: string): topic is TrueNowTopic {
  return GENERATED_ROLES.trueNow.has(topic);
}

/**
 * Returns whether `topic` is a {@link HeldAtHomeTopic}. Uplink Topics are not
 * covered. Useful for narrowing a Topic id to one read at the home command
 * centre's delay.
 *
 * @category Delay and vantage
 */
export function isHeldAtHomeTopic(topic: string): topic is HeldAtHomeTopic {
  return GENERATED_ROLES.heldAtHome.has(topic);
}

/* The game's statement of which craft is active. A store takes it as the craft every craft reading is about, so a mode that answers for a craft must never be handed the live game's. */
const NAMES_THE_ACTIVE_CRAFT = "ksp.activeVessel";

/**
 * Returns whether `topic` is about the game's world or the home command, and
 * not about a craft: one the mod declares read with no signal delay, or held
 * at the home command centre. The bodies, the calendar and the career are
 * world Topics; a craft's telemetry and its link to a command centre are not.
 * Useful for telling which Topics a mode leaves to the live game while it
 * answers for the craft.
 *
 * One Topic is a craft's whatever its role: `ksp.activeVessel`, which says
 * which craft is the active one. It is read with no signal delay, but what it
 * names is the craft, and every reading about a craft is judged against it.
 *
 * Pass the mod's `roles`, from {@link readDeclaredDelayRoles}, to cover Uplink
 * Topics. Without them only Gonogo's own Topics are known, and every Uplink
 * Topic reads as a craft's. A field path such as `time.warp.warpRate` reads as
 * its Topic does.
 *
 * @category Delay and vantage
 */
export function isWorldTopic(
  topic: string,
  roles: DeclaredDelayRoles = GENERATED_ROLES,
): boolean {
  const within = (declared: string) =>
    topic === declared || topic.startsWith(`${declared}.`);
  if (within(NAMES_THE_ACTIVE_CRAFT)) return false;
  for (const declared of roles.trueNow) if (within(declared)) return true;
  for (const declared of roles.heldAtHome) if (within(declared)) return true;
  return (
    roles.trueNowPrefixes.some((prefix) => topic.startsWith(prefix)) ||
    (roles.heldAtHomePrefixes ?? []).some((prefix) => topic.startsWith(prefix))
  );
}

/**
 * Returns whether `topic` is one the mod says is kept at home once delivered:
 * a record the home command holds, such as a map a craft has scanned and
 * downlinked, which is still read at the active craft's delay. Useful for
 * telling which Topics a mode that answers for a craft leaves to the live game
 * although they are not about the world. Used by the mode layer.
 *
 * Pass the mod's `roles`, from {@link readDeclaredDelayRoles}. Without them no
 * Topic is known to be kept at home. A field path such as
 * `scansat.biome.Kerbin.map` reads as its Topic does.
 *
 * @category Delay and vantage
 */
export function isKeptAtHomeTopic(
  topic: string,
  roles: DeclaredDelayRoles | undefined,
): boolean {
  if (!roles) return false;
  for (const declared of roles.keptAtHome ?? []) {
    if (topic === declared || topic.startsWith(`${declared}.`)) return true;
  }
  return (roles.keptAtHomePrefixes ?? []).some((prefix) =>
    topic.startsWith(prefix),
  );
}

/**
 * Returns the {@link DelayLane} `topic` is read in. Useful for deciding whether
 * the operator sees a value as of now or as of the signal delay ago. Used by
 * the stream's timeline store.
 *
 * Pass the mod's `roles`, from {@link readDeclaredDelayRoles}, to cover Uplink
 * Topics. Without them only Gonogo's own Topics are known, and every Uplink
 * Topic reads `"delayed"`.
 *
 * A Topic held at the home command centre, and an addressed Topic, are read
 * `"true-now"`: the mod has already applied their delay before sending them.
 *
 * Pass a whole Topic id. A field path such as `time.warp.warpRate` is not a
 * Topic and reads `"delayed"`; split it first with
 * {@link splitRawFieldSubtopic}.
 *
 * @category Delay and vantage
 */
export function delayLaneOf(
  topic: string,
  roles: DeclaredDelayRoles = GENERATED_ROLES,
): DelayLane {
  if (
    roles.trueNow.has(topic) ||
    roles.heldAtHome.has(topic) ||
    roles.addressed.has(topic)
  ) {
    return "true-now";
  }
  const heldPrefixes = roles.heldAtHomePrefixes ?? [];
  return roles.trueNowPrefixes.some((prefix) => topic.startsWith(prefix)) ||
    heldPrefixes.some((prefix) => topic.startsWith(prefix))
    ? "true-now"
    : "delayed";
}
