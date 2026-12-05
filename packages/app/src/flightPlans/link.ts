import {
  applyPlan,
  applyPlanUnsent,
  carryLaunchPlan,
  planLaunch,
  readFlightPlanSet,
  removePlan,
  savePlan,
  sendPlan,
  setFlightPlanWriter,
  setRemoteFlightPlans,
  subscribeFlightPlanSet,
} from "@ksp-gonogo/components";
import type { PeerClientService } from "../peer/PeerClientService";
import type { PeerHostService } from "../peer/PeerHostService";

/**
 * Tells every approved peer the host's flight plans and which is applied
 * to which craft, now and whenever either changes. Returns the function that
 * stops it.
 */
export function publishFlightPlans(
  host: Pick<PeerHostService, "setFlightPlans">,
): () => void {
  const send = () => host.setFlightPlans(readFlightPlanSet());
  send();
  return subscribeFlightPlanSet(send);
}

/**
 * Stores what an approved mission control screen asks of the flight plans, on the host,
 * which then tells every screen the new set through `publishFlightPlans`.
 */
export function acceptFlightPlanWrites(
  host: Pick<PeerHostService, "onFlightPlanWrite">,
): () => void {
  return host.onFlightPlanWrite((_peer, msg) => {
    switch (msg.type) {
      case "flight-plan-save":
        savePlan(msg.plan);
        break;
      case "flight-plan-remove":
        removePlan(msg.id);
        break;
      case "flight-plan-apply":
        if (msg.unsent && msg.planId !== undefined)
          applyPlanUnsent({ save: msg.save, craft: msg.craft }, msg.planId);
        else applyPlan({ save: msg.save, craft: msg.craft }, msg.planId);
        break;
      case "flight-plan-launch":
        planLaunch({
          save: msg.save,
          craft: msg.craft,
          ...(msg.planId === undefined ? {} : { planId: msg.planId }),
          ...(msg.ut === undefined ? {} : { ut: msg.ut }),
        });
        break;
      case "flight-plan-send":
        sendPlan({ save: msg.save, craft: msg.craft });
        break;
      case "flight-plan-carry":
        carryLaunchPlan({ ...msg.craft, launchUt: msg.craft.launchUt });
        break;
    }
  });
}

/** What a station is told when its link to the host is down. */
export const NOT_LINKED = "Not connected to the host";

/** What a station is told while the host has not approved it, which refuses its changes. */
export const NOT_APPROVED = "Waiting for the host to approve this screen";

function linkBlock(
  client: Pick<PeerClientService, "getConnStatus" | "getApproval">,
): string | undefined {
  if (client.getConnStatus() !== "connected") return NOT_LINKED;
  const approval = client.getApproval();
  return approval === "pending" || approval === "refused"
    ? NOT_APPROVED
    : undefined;
}

/**
 * Shows the host's flight plans on a screen joined to it, in place of this
 * screen's own, sending its changes to the host where it is `writable`.
 * Returns the function that stops it and goes back to the screen's own.
 */
export function followFlightPlans(
  client: Pick<
    PeerClientService,
    | "onFlightPlansChange"
    | "sendFlightPlanSave"
    | "sendFlightPlanRemove"
    | "sendFlightPlanApply"
    | "sendFlightPlanSend"
    | "sendFlightPlanCarry"
    | "sendFlightPlanLaunch"
    | "getConnStatus"
    | "onConnectionStatus"
    | "getApproval"
    | "onApprovalChange"
  >,
  options: { writable: boolean },
): () => void {
  setFlightPlanWriter(
    options.writable
      ? {
          save: (plan) => client.sendFlightPlanSave(plan),
          remove: (id) => client.sendFlightPlanRemove(id),
          apply: (target, planId, unsent) =>
            unsent
              ? client.sendFlightPlanApply(target, planId, true)
              : client.sendFlightPlanApply(target, planId),
          launch: (launch) => client.sendFlightPlanLaunch(launch),
          send: (target) => client.sendFlightPlanSend(target),
          carry: (craft) => client.sendFlightPlanCarry(craft),
          blocked: () => linkBlock(client),
          onBlockedChange: (cb) => {
            const stops = [
              client.onConnectionStatus(cb),
              client.onApprovalChange(cb),
            ];
            return () => {
              for (const stop of stops) stop();
            };
          },
        }
      : undefined,
  );
  const stop = client.onFlightPlansChange((set) => setRemoteFlightPlans(set));
  return () => {
    stop();
    setFlightPlanWriter(undefined);
    setRemoteFlightPlans(undefined);
  };
}
