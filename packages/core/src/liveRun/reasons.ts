import { logger } from "@ksp-gonogo/logger";
import { orbitsBy, value } from "@ksp-gonogo/sitrep-sdk";
import { writeQuantity } from "@ksp-gonogo/ui-kit";

/** What an operator calls the commands a run can end at, and the command's own id for any other. */
const COMMAND_NAMES: Readonly<Record<string, string>> = {
  "vessel.control.setActionGroup": "an action group",
  "vessel.control.stage": "staging",
  "vessel.control.setThrottle": "a throttle change",
  "vessel.control.setSas": "an SAS change",
  "vessel.control.setSasMode": "an SAS mode change",
};

function commandName(command: string): string {
  return COMMAND_NAMES[command] ?? command;
}

/** The hover where a relay on the route has no orbit to place it by. */
const RELAY_UNTRACKED =
  "Not known: a relay on the route hasn't been tracked yet";

/**
 * What an operator reads on hover where the run states no delay, from the
 * precise reason it has. A burn, the plan's end and an untracked relay have a
 * sentence; every other reason is a plain "Not known" with no hover, its
 * precise words going to the debug log instead.
 */
export function delayWords(reason: string): string {
  if (reason === reasons.delayBurn) return "Not known during a burn";
  if (reason === reasons.delayPlanEnds) return "Not known this far ahead";
  if (reason === reasons.delayRelayUnplaced) return RELAY_UNTRACKED;
  if (reason !== "") logger.debug(`[liveRun delay] not known: ${reason}`);
  return "";
}

/**
 * Every sentence the live run gives for a figure being not known: why no run
 * could be flown, and why a run ends where it does. They are the words an
 * operator reads on hover, so they live here once and the code that decides
 * each case names it from here.
 */
export const reasons = {
  throttleUnread: "the throttle setting is not read",
  flyByWire: "a fly-by-wire override is steering the craft",
  steeredByHand: "the craft is being steered by hand",
  sasUnread: "whether SAS is on is not read",
  pointingUnread: "the craft's pointing is not read",
  speedModeUnread: "the navball's speed mode is not read",
  speedModeTarget:
    "SAS prograde and retrograde follow the speed relative to the target, which is not modelled",
  sasModeUnmodelled: (mode: string) => `SAS ${mode} mode is not modelled`,
  burnTimeUnread: "how long the stages burn is not read",
  openOrbit:
    "the orbit does not close and neither the next body's orbit nor an end of the path is stated",
  bodyUnlisted:
    "the body the craft is about is not among those the game listed",
  partsUnlisted: "the craft's parts are not listed",
  aeroUnset: "no aero model is set up here for this craft's aerodynamics",
  noProvider: "nothing is set to work out where the craft goes",
  groundUnread: "the ground height under the craft is not read",
  terrainUnstated: (body: string) =>
    `the highest terrain of ${body} is not stated, so when the craft could meet the ground is not known`,
  noRun: "the simulation gave no run",
  sceneAxesChange: (metres: number) =>
    `the game's scene axes change meaning at ${writeQuantity(value("m", Math.round(metres)))} above the body, and how is not stated`,
  targetOrbitUnread: "the target's orbit is not read",
  get targetNoOrbit() {
    return `what is targeted has no orbit ${orbitsBy()} can place`;
  },
  targetBodyUnlisted: "the targeted body is not among those the game listed",
  targetNotPlaced:
    "the target could not be placed against the craft along the run",
  commandNoCraft: (command: string) =>
    `${commandName(command)} is on its way and the queue does not say which craft it is for`,
  commandArrivalUnknown: (command: string) =>
    `${commandName(command)} is on its way and when it arrives is not known`,
  commandUnmodelled: (command: string) =>
    `${commandName(command)} reaches the craft and what it does is not modelled`,
  commandValueUnknown: (command: string) =>
    `${commandName(command)} reaches the craft and the value it sets is not known`,

  delaySpeedUnread: "how fast signals travel is not read",
  delayNoPlan: "the contact plan is not read",
  delayStationsUnread: "the ground stations are not read",
  delayCraftNotInPlan: "the contact plan holds no link for this craft",
  delayBurn:
    "the craft burns, and the contact plan holds it on the orbit it was last heard in",
  delayPlanEnds: "the contact plan ends here",
  delayLinkUnknown: "the contact plan cannot say whether a link home is open",
  delayMinRelayUnread:
    "the lowest receiver tech level a relay is crossed at is not read",
  delayRelayUnplaced:
    "a relay's orbit is not read, so where it is cannot be placed",
  delayStationUnplaced: (station: string) =>
    `where ${station} stands is not read`,
  delayBodyNotTurned: (body: string) =>
    `the game gave no turning for ${body}, where a ground station stands`,
  delayRouteRule: "Assumes the shortest route home",

  oneOrbit: "one orbit ahead",
  oneTurn: "one turn of the body",
  burnThen: (after: string) =>
    `the stages burn out and the craft goes ${after}`,
  nextBody:
    "the craft leaves this body's influence and goes one orbit of the next",
  get providerEnd() {
    return `${orbitsBy()}'s stated end of the path`;
  },
  reachesGround: "the craft reaches the ground",
  groundBelow: (metres: number, body: string) =>
    `the ground ahead of the craft is not known below ${writeQuantity(value("m", Math.round(metres)))}, the highest terrain of ${body}`,
} as const;

/** One of each sentence, for a picture of what an operator reads. */
export const reasonSamples = {
  /** Why the run states no figures for the target, each after "the live run could not place the target: ". */
  targetNotPlaced: [
    reasons.targetOrbitUnread,
    reasons.targetNoOrbit,
    reasons.targetBodyUnlisted,
    reasons.targetNotPlaced,
  ],
  /** Why the run's scene-axes target figures end before the run does. Nothing prints it yet. */
  sceneEnds: [reasons.sceneAxesChange(120_000)],
  /** What an operator reads on hover where the run states no delay along the route home: a plain "Not known" has no sentence. */
  delayNotKnown: [
    delayWords(reasons.delayBurn),
    delayWords(reasons.delayPlanEnds),
    delayWords(reasons.delayRelayUnplaced),
    "",
  ],
  /** What the delay along the route home takes for granted, listed with the run's other gaps. */
  delayGaps: [reasons.delayRouteRule],
  couldNotBeFlown: [
    reasons.throttleUnread,
    reasons.flyByWire,
    reasons.steeredByHand,
    reasons.sasUnread,
    reasons.pointingUnread,
    reasons.speedModeUnread,
    reasons.speedModeTarget,
    reasons.sasModeUnmodelled("target"),
    reasons.burnTimeUnread,
    reasons.openOrbit,
    reasons.bodyUnlisted,
    reasons.partsUnlisted,
    reasons.aeroUnset,
    reasons.noProvider,
    reasons.groundUnread,
    reasons.terrainUnstated("Jool"),
    reasons.noRun,
  ],
  /** Each way a run ends, with whether more time asked of it would take it further. */
  endsHere: [
    { reason: reasons.reachesGround, forWantOfTime: false },
    { reason: reasons.groundBelow(6761, "Kerbin"), forWantOfTime: false },
    { reason: reasons.oneOrbit, forWantOfTime: true },
    { reason: reasons.oneTurn, forWantOfTime: true },
    { reason: reasons.burnThen(reasons.oneOrbit), forWantOfTime: true },
    { reason: reasons.nextBody, forWantOfTime: true },
    { reason: reasons.providerEnd, forWantOfTime: true },
    {
      reason: reasons.commandUnmodelled("vessel.control.setActionGroup"),
      forWantOfTime: true,
    },
    {
      reason: reasons.commandArrivalUnknown("vessel.control.stage"),
      forWantOfTime: true,
    },
    {
      reason: reasons.commandNoCraft("vessel.control.setThrottle"),
      forWantOfTime: true,
    },
    {
      reason: reasons.commandValueUnknown("vessel.control.setSasMode"),
      forWantOfTime: true,
    },
    { reason: reasons.sasModeUnmodelled("manoeuvre"), forWantOfTime: true },
  ],
} as const;
