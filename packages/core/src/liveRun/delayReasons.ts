/** The hover where a relay on the route has no orbit to place it by. */
const RELAY_UNTRACKED =
  "Not known: a relay on the route hasn't been tracked yet";

/**
 * Every reason the live run states no delay along the route home, and the one
 * gap it names. They stand apart from the run's other sentences so the pass
 * over the route home loads nothing a page draws with, and can be made in a
 * worker.
 */
export const delayReasons = {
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
};

/**
 * What an operator reads on hover where the run states no delay, from the
 * precise reason it has. A burn, the plan's end and an untracked relay have a
 * sentence; every other reason is a plain "Not known" with no hover, the
 * empty string here.
 */
export function delayHover(reason: string): string {
  if (reason === delayReasons.delayBurn) return "Not known during a burn";
  if (reason === delayReasons.delayPlanEnds) return "Not known this far ahead";
  if (reason === delayReasons.delayRelayUnplaced) return RELAY_UNTRACKED;
  return "";
}
