import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * TrueNow-allowlist guardrail (G2): prevent a new delay-bypassing channel
 * (`Delay = DelayRole.TrueNow`) from being declared anywhere in `mod/`
 * without a reviewed, justified allowlist edit.
 *
 * `DelayRole.TrueNow` means a channel skips gonogo's signal-delay reveal
 * gate entirely: it is read/write "as of now", not "as of ut - delay". That
 * is the right call for facts no place holds and no signal carries (uplink
 * health, DLC ownership, the body catalogue, what KSC can establish about the
 * link from its own end). It is not the right call for a record held at the
 * home command (career funds, the launch-site roster), which is
 * `HeldAtHome` and reaches each vantage after its own delay to home, and it
 * is never the right call for vessel
 * telemetry: anything that describes the state of a craft in flight must
 * ride the delay so operators can't see the future. This test is the
 * backstop: every production TrueNow declaration is enumerated below with
 * a one-line justification, and any new/changed one fails the build until
 * a human adds/edits that line.
 *
 * Same shape as `uplink-boundary.test.ts`'s ratchet (seeded allowlist,
 * fails on new/removed/stale entries) but per-file count rather than
 * per-file presence, because a single file can legitimately declare
 * several TrueNow channels (SystemUplink.cs has 6).
 *
 * Why a source scan, not runtime enumeration: every production uplink that
 * declares a TrueNow channel lives in a KSP-dependent assembly (Gonogo.KSP)
 * that no test project references: there is no way to load the real registered
 * declarations at test time. This is the same ratchet shape as its sibling
 * uplink-boundary.test.ts, keyed on the TrueNow declaration form instead of
 * a mod token.
 *
 * The walk/root helpers below are intentionally copied from
 * uplink-boundary.test.ts rather than shared: each ratchet keeps its own
 * scaffolding so a change to one can't silently reshape the other's scan.
 */

/**
 * Matches the explicit declaration form, `Delay = DelayRole.TrueNow,`. The
 * single `=` (not `==`) is what keeps this from matching the runtime comparison
 * `decl.Delay == DelayRole.TrueNow` in ChannelEngine.cs.
 */
const EXPLICIT_TRUENOW = /Delay\s*=\s*DelayRole\.TrueNow/g;

/**
 * A command's delay disposition, which is the same property name and the same
 * enum since the two spellings were consolidated, and is not what this file
 * counts.
 *
 * This gate is about channels: its name, its prose and every justification
 * below are about what a console may read before the light carrying it could
 * have arrived. A command's own disposition is about what it may write, it is
 * declared on an attribute rather than in a manifest, and it is gated
 * separately in `styleguide-command-delay-single-source.test.ts`. Counting both
 * here would fold fifteen instant commands into a channel allowlist and change
 * every arithmetic note in it.
 */
const COMMAND_ATTRIBUTE = /\[\s*SitrepCommand\s*\([^\]]*\)\s*\]/g;

/** What the channel scan is entitled to read: C# with the command tags taken out. */
const channelsOnly = (source: string): string =>
  source.replace(COMMAND_ATTRIBUTE, " ");

/**
 * Matches the helper-factory form used by CommsCoreUplink.cs: both the
 * `private static ChannelDeclaration TrueNow(string topic) => ...` declaration
 * line itself and every `TrueNow(SomeTopic)` call site. Counting call sites is
 * deliberate: a new `TrueNow("comms.foo")` channel built through the helper adds
 * no `Delay =` line for EXPLICIT_TRUENOW to catch.
 */
const HELPER_TRUENOW = /(?<![.\w])TrueNow\s*\(/g;

/**
 * Known blind spot: the helper regex closes the hole only
 * for a helper literally named `TrueNow`. A helper that sets the same
 * `Delay = DelayRole.TrueNow` under any other name contributes exactly one
 * match, the line inside its own body, no matter how many channels are built
 * through it.
 *
 * Two exist today: `VesselUplink.WarpChannel()` and `CalendarChannel()` each
 * carry 1 channel and score 1, which happens to be the right number. The
 * numbers in this file total 19 against 17 real channels; the gap is
 * `CommsCoreUplink`'s helper body and helper declaration line, which its entry
 * below explains.
 *
 * The hole itself is still open: a new helper under any other name hides every
 * channel after its first, so nothing asks whether the next one is ground-side.
 * Counting per channel would rewrite every count and every arithmetic note in
 * this file.
 */

const SCAN_EXTENSION = /\.cs$/;
const SKIP_DIRS = new Set(["bin", "obj", "node_modules"]);
const SKIP_DIR_PATTERN = /\.(Tests|IntegrationTests)$/;

// ---------------------------------------------------------------------
// Seeded allowlist. One entry per file that legitimately declares one or
// more TrueNow channels, each with a one-line justification for why that
// channel is a ground-side fact rather than vessel telemetry. A file
// scoring 0 has no entry.
//
// To ratchet: a NEW TrueNow declaration (new file, or a higher count in
// an existing file) fails the build until this list is edited alongside
// it, WITH a justification. A count that drops (a TrueNow channel was
// removed/reclassified) fails until the number here is lowered to match,
// that's what keeps this a ratchet and not just a snapshot.
// ---------------------------------------------------------------------
const ALLOWED_TRUENOW: Record<string, number> = {
  // ksp.saves and ksp.gameLoaded: which save files exist and whether a load finished, facts about files and the game with no craft link to cross.
  "mod/Gonogo.KSP/FlightOpsUplink.cs": 1,

  // parts.shape.<key>: a kind of part's 3D model, read from the install's part
  // prefab. A fact about the install, the same for every craft and every
  // vantage, like the body catalogue; there is no craft whose link it crosses.
  "mod/Gonogo.KSP/PartShapeChannels.cs": 1,

  // bodies.texture.<body>: a body's surface map, read from the install's art. A fact about the install, the same for every vantage, like the body catalogue; there is no craft whose link it crosses.
  "mod/Gonogo.KSP/BodyTextureChannels.cs": 1,

  // spaceCenter.scene: which screen the game is showing, a session fact held nowhere, same class as time.warp.
  //
  // The other six (launch sites, crew roster, saved craft, parts available,
  // POIs, the Astronaut Complex) LEFT this list and are HeldAtHome: the space
  // centre's own records, which reach each vantage after its delay to home
  // rather than everywhere at once. 1 explicit declaration.
  "mod/Gonogo.KSP/SpaceCenterUplink.cs": 1,

  // time.warp: the game's own time acceleration. A meta-state of the
  // simulation, effectively the scene changing, not an observation of a craft:
  // BuildGameMeta stamps it Source = "game", it is read with or without an
  // active vessel, and the channel has always been recordable: false on the
  // grounds that it was never a reading taken aboard the craft. A fact the whole
  // simulation shares is vantage-independent by construction, so there is no
  // light-time for it to cross, and this is the read side agreeing with the
  // write side: time.setWarpIndex is TrueNow for exactly this reason.
  //
  // time.calendar: how long a minute, hour, day and year are in the running
  // game, read off the formatter RSS and Kopernicus replace. A fact about the
  // install rather than a craft, same Source = "game" and recordable: false as
  // time.warp. Delayed, it froze with the active vessel's link, and with no
  // vessel at the Space Center the backend reports no link, so it never
  // published there and the app formatted UT with the stock 6-hour day.
  //
  // Each declared through its own helper (WarpChannel(), CalendarChannel())
  // rather than the shared Channel() one, so the count stays honest: a further
  // delay-bypassing channel on that uplink has to declare itself.
  // 2 explicit declarations.
  "mod/Gonogo.KSP/VesselUplink.cs": 2,

  // alarm.activeList and alarm.scet.fired: the SCET alarm arm.
  //
  // The ROSTER is ground-side in the plainest sense: a list of things the
  // operator asked the simulation to watch for, which never described a craft
  // and never travelled down a link. Same class as commandCentre.roster below.
  //
  // The FIRE NOTICE is the exception, and the only one this feature
  // makes. A SCET alarm stops the warp universally, because warp is a
  // meta-game concept, and an operator's readings will still show the craft a
  // light-time ago when it does (an alarm for SCET at 100km altitude could
  // trigger and show the command centre altitude as 82km). For them to
  // observe that mismatch at all the notice has to arrive WITH the stop;
  // delayed, the warp would halt and nothing on screen would say why for
  // minutes.
  //
  // What keeps that from being a telemetry leak is the PAYLOAD, not the role:
  // ScetAlarmFired carries the alarm's own id and the instant it fired, and
  // nothing else. No measured value, no restatement of the condition. The
  // alarm going off must show truenow, even for SCET; why it triggered does
  // not have to.
  //
  // The third is alarm.scet.topics, the table of Topics an alarm can address.
  // It is a fact about the simulation host's mechanism and names no craft and
  // no reading, so holding it back a light-time would only delay the picker
  // and blank it during blackout. Raised from 2 to 3 with the operator's
  // approval.
  "mod/Gonogo.KSP/ScetAlarmUplink.cs": 3,

  // alarm.game.list: the game's own alarm clock, limited to alarms whose time
  // is not worked out from a craft (a time the player typed, a transfer window
  // from bodies on rails). The player's own plan, the same class as
  // alarm.activeList. Alarms timed from a craft go on the per-craft
  // alarm.game.craft.<guid>.list namespace, which is Delayed on that craft's node.
  "mod/Sitrep.Host/Alarms/GameAlarmBoard.cs": 1,

  // KSP version/build id and similar mod-host facts, not vessel state, plus
  // system.frame: what frame the player's own navigation view is in. That is a
  // fact about their screen rather than anything observed down a link, so no
  // delay could apply, and delaying it would make a widget following the
  // control frame lag a change the operator made themselves. Also
  // ksp.switchableVessels: the names, types and ids of the vessels in the save
  // that the game offers to switch to. Switching is a change of scene that any
  // command centre can make with no link to the vessel, so the list of what it
  // can switch to is a fact about the save, and carries no state of any vessel.
  // Also ksp.activeVessel: the id, name and type of the vessel the game is
  // flying. A change of active vessel is a scene change every command centre
  // sees whatever the link to the new craft, and the payload carries no
  // position, situation, distance or link state. It is true-now, so it goes
  // empty the moment the active craft is destroyed: a reader that shows
  // anything about the craft itself, its name included, must fall back to a
  // delayed Topic such as vessel.identity.
  // 6 explicit declarations.
  "mod/Gonogo.KSP/SystemUplink.cs": 6,

  /*
   * comms.occlusion: not an observation of the vessel at all, but the
   * universe's geometry plus the rule the elected comms backend applies to it,
   * and delaying the rule would have a predictor computing tomorrow's blackout
   * from yesterday's assumptions.
   *
   * Lowered from 8 to 4. comms.connectivity, comms.signal,
   * comms.control and comms.network were here as "what KSC can establish about
   * the link from its own end". Under reckoned vantages that does not hold: a
   * centre learns whether a radio answers only when its signal arrives, and
   * the shape of the network is far-away state. All four are Delayed on the
   * active craft's node now, the first three exempt from the freeze as
   * comms.link is, because they are how a blackout is reported.
   *
   * Lowered from 4 to 3. comms.commandCentre named the
   * centre the game's solved path ended at, which is the state of every hop
   * at this instant. Each centre is now sent the terminus of the path its own
   * contact plan has, addressed to it alone, with comms.path and comms.network
   * (ContactPlanSource).
   *
   * comms.delay was already Delayed: it describes the far end of the link, so
   * it waits for the light that carries it.
   *
   * Declared via the `TrueNow(topic)` helper: 1 explicit `Delay =` line inside
   * the helper body + 1 call site + the helper's own declaration line (also
   * matches the call-site regex) = 2 helper matches. 1 explicit + 2 helper = 3.
   *
   * Raised from 3 to 4 for comms.groundStations: the stations are fixed places
   * the universe holds, listed by the elected backend, so no light-time could
   * apply. One more call through the helper.
   */
  "mod/Gonogo.KSP/CommsCoreUplink.cs": 4,

  // system.uplinks (registered-uplink health/availability: a fact about
  // the MOD itself) + system.uplink.pending (what the centre dispatched
  // and when: ground-side bookkeeping, not vessel telemetry) + system.units
  // (the contract's own unit descriptor, reflected off assembly metadata: it
  // describes the WIRE FORMAT rather than anything happening in space, so
  // there is no light-time for it to travel and delaying it would leave a
  // consumer unable to read the very frames the delay applies to)
  // + system.uplink.gates (every gated command's standing verdict: what the
  // GROUND knows about the game right now, sampled on the main thread and
  // published so a control can be drawn dark before it is pressed). The last
  // one is worth spelling out because it describes commands that ARE delayed:
  // the DISPATCH still takes its light-time, but knowing in advance does not,
  // and holding the verdict behind the reveal horizon would tell an operator
  // the pad was clear minutes after a rocket rolled out onto it.
  // + system.channels (every declared channel's emission counters: a fact
  // about the ENGINE, how many times it considered each channel and how many
  // of those it emitted, which never travelled up a comms link because it
  // never left the mod. Holding a diagnostic behind the light-time horizon
  // would be perverse: the operator asking why a channel is silent is asking
  // about the mod in front of them, and the answer would arrive a light-time
  // after the question) + settings.gonogo (every declared setting and whether
  // the settings file holds it: configuration of the system the operator sits
  // at, not a reading about a craft, so there is no vantage from which it is
  // not yet known. The setting that configures the delay model is among them,
  // and one late by the delay it sets could not be used) + settings.<uplink>
  // (a host mod's own settings as its Uplink reads them, one channel per
  // Uplink through one declaration: configuration of the simulation on the KSP
  // machine, not a reading about a craft, and settings as a whole Domain is
  // TrueNow) + system.dataRates (what each rate tier is and which Topics the
  // mod sends above the base rate: a fact about the stream itself, set by the
  // screens that are open, so no craft ever held it). 8 explicit declarations.
  "mod/Sitrep.Host/ChannelEngine.cs": 8,

  /*
   * system.uplink.delays: the routed delay from each centre to each delayed
   * command's own target. Every row is already held back by that target's own
   * delay, published only once the figure has had time to reach the centre and
   * null until then, and each session is sent its own centre's rows alone.
   * Holding the table behind the active craft's delay as well would time other
   * targets by that craft and count an aged row's delay twice. 1 explicit
   * declaration.
   */
  "mod/Sitrep.Host/ChannelEngine.UplinkDelays.cs": 1,

  // host.record: which screen hosts the game, its join code and the approved
  // stations. It describes the screens in front of the operator, not a craft.
  "mod/Sitrep.Host/ChannelEngine.Hosting.cs": 1,

  // system.modes and mode.state: which modes the dashboard has and which one
  // it is in, with that mode's timeline. They describe what the screens in
  // front of the operator are showing, a recording or a prediction as much as
  // the live game, and no craft holds either.
  "mod/Sitrep.Host/ChannelEngine.Modes.cs": 2,
};

function findRepoRoot(start: string): string {
  let dir = start;
  while (dir !== "/") {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
    dir = dirname(dir);
  }
  throw new Error(`Could not locate workspace root from ${start}`);
}

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) {
      if (SKIP_DIR_PATTERN.test(name)) continue;
      yield* walk(path);
      continue;
    }
    if (SCAN_EXTENSION.test(name)) {
      yield path;
    }
  }
}

/** repo-relative path -> total TrueNow match count, for every .cs file under mod/ that scores > 0. */
function scanTrueNowCounts(root: string): Record<string, number> {
  const counts: Record<string, number> = {};
  const modDir = join(root, "mod");
  if (!existsSync(modDir)) return counts;
  for (const file of walk(modDir)) {
    const content = channelsOnly(readFileSync(file, "utf8"));
    const explicitCount = [...content.matchAll(EXPLICIT_TRUENOW)].length;
    const helperCount = [...content.matchAll(HELPER_TRUENOW)].length;
    const total = explicitCount + helperCount;
    if (total > 0) {
      counts[relative(root, file)] = total;
    }
  }
  return counts;
}

describe("TrueNow allowlist: delay-bypassing channels are a reviewed, ratcheted set", () => {
  /*
   * The scan can see a channel and cannot see a command, asserted against
   * planted strings rather than inferred from a clean run: both halves fail
   * silently as a PASS. A regex that stopped matching the declaration form
   * would report every file at 0 and read as a tree with no bypasses in it, and
   * one that started matching command tags would fold fifteen instant commands
   * into a channel allowlist.
   */
  it("counts a channel declaration and not a command tag", () => {
    const channel = "Delay = DelayRole.TrueNow,";
    const command = '[SitrepCommand("ksp.launch", Delay = DelayRole.TrueNow)]';

    expect([...channelsOnly(channel).matchAll(EXPLICIT_TRUENOW)]).toHaveLength(
      1,
    );
    expect([...channelsOnly(command).matchAll(EXPLICIT_TRUENOW)]).toHaveLength(
      0,
    );
    // The runtime comparison in ChannelEngine is not a declaration either.
    expect([
      ...channelsOnly("decl.Delay == DelayRole.TrueNow").matchAll(
        EXPLICIT_TRUENOW,
      ),
    ]).toHaveLength(0);
  });

  it("matches the seeded allowlist exactly", () => {
    const root = findRepoRoot(dirname(fileURLToPath(import.meta.url)));
    const found = scanTrueNowCounts(root);

    const newOrChangedFiles = Object.keys(found).filter(
      (file) => found[file] !== ALLOWED_TRUENOW[file],
    );
    const staleFiles = Object.keys(ALLOWED_TRUENOW).filter(
      (file) => !(file in found),
    );

    if (newOrChangedFiles.length > 0) {
      const lines = newOrChangedFiles.map((file) => {
        const expected = ALLOWED_TRUENOW[file];
        const actual = found[file];
        if (expected === undefined) {
          return `  ${file}: ${actual} TrueNow declaration(s), no allowlist entry`;
        }
        return `  ${file}: expected ${expected}, found ${actual}`;
      });
      throw new Error(
        `TrueNow declaration count changed or is new in the following file(s):\n` +
          `${lines.join("\n")}\n\n` +
          `Either this channel is a fact no place holds (same class as uplink ` +
          `health, DLC ownership, the body catalogue) and you add/bump its ` +
          `ALLOWED_TRUENOW line in packages/core/src/truenow-allowlist.test.ts ` +
          `WITH a one-line justification; or it is a record held at the home ` +
          `command (career funds, launch sites) and is Delayed with HeldAtHome; ` +
          `or it is vessel state and MUST NOT be TrueNow, route it through the ` +
          `normal signal-delay gate instead.`,
      );
    }

    if (staleFiles.length > 0) {
      const lines = staleFiles.map(
        (file) =>
          `  ${file}: allowlisted for ${ALLOWED_TRUENOW[file]}, found 0`,
      );
      throw new Error(
        `Stale ALLOWED_TRUENOW entries: these file(s) no longer contain a ` +
          `matching TrueNow declaration (removed, reclassified, or the file ` +
          `moved/was deleted). Delete the line(s) from ` +
          `packages/core/src/truenow-allowlist.test.ts to ratchet the gate down:\n` +
          `${lines.join("\n")}`,
      );
    }

    expect(newOrChangedFiles).toEqual([]);
    expect(staleFiles).toEqual([]);
    // Walks all of mod/; under concurrent core-suite load this can exceed vitest's 5s default (it runs alongside uplink-boundary's repo walk).
  }, 30_000);
});
