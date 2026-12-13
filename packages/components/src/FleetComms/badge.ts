import {
  CORE_UPLINK_CLIENT,
  isAwaitingFirstSignal,
  readNoRoute,
} from "@ksp-gonogo/core";
import type { CommsLink, TopicCurrency } from "@ksp-gonogo/sitrep-sdk";
import type { BadgeEntry } from "@ksp-gonogo/ui-kit";
import { AWAITING_FIRST_SIGNAL, NULL_DISPLAY } from "@ksp-gonogo/ui-kit";

/**
 * `true` connected, `false` a positive report of no link, `null` unknown, and
 * `"awaiting"` while the link's first word is still on its way: the first
 * signal delay of a session, which says nothing about the link either way.
 */
export type CommsLinkState = boolean | "awaiting" | null;

/**
 * What `comms.link`'s reading says about the link; a held reading's last word, which the badge then marks held.
 * A link not heard from at a centre that has no route to the craft is a link that is down.
 */
export function commsLinkState(
  link: TopicCurrency<CommsLink>,
  noRoute = false,
): CommsLinkState {
  if (link.state === "observed" || link.state === "held")
    return link.value.connected ?? null;
  // A topic that arrived saying it has nothing is an answer, so only one not yet heard from is awaited.
  if (!isAwaitingFirstSignal(link)) return null;
  return noRoute ? false : "awaiting";
}

/** An unknown link still draws a badge, so it stays distinguishable from no comms at all. */
export function commsLinkBadge(link: CommsLinkState | undefined): BadgeEntry[] {
  if (link === true)
    return [{ id: "fleet-comms-link", label: "COMMS LINKED", tone: "go" }];
  if (link === false)
    return [{ id: "fleet-comms-link", label: "NO COMMS LINK", tone: "nogo" }];
  if (link === "awaiting")
    return [
      { id: "fleet-comms-link", label: AWAITING_FIRST_SIGNAL, tone: "neutral" },
    ];
  return [
    { id: "fleet-comms-link", label: `COMMS ${NULL_DISPLAY}`, tone: "neutral" },
  ];
}

CORE_UPLINK_CLIENT.registerContribution({
  id: "fleet-comms-badge",
  contributes: "tracking-station.badges",
  deps: ["comms.link", "commandCentre.activeVesselDelay", "spaceCenter.scene"],
  compute: (topics) => {
    const scene = topics["spaceCenter.scene"];
    // Outside a flight there is no craft, so no link to judge. A scene not yet heard from says nothing either way.
    if (
      (scene.state === "observed" || scene.state === "held") &&
      scene.value.scene !== "Flight"
    ) {
      return [];
    }
    return commsLinkBadge(
      commsLinkState(
        topics["comms.link"],
        readNoRoute(topics["commandCentre.activeVesselDelay"]),
      ),
    ).map((badge) => ({
      ...badge,
      held: topics["comms.link"],
    }));
  },
});
