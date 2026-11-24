import { SectionTitle } from "@ksp-gonogo/ui-kit";
import { HyperbolicNotice, WaitingPanel } from "./styles";

/** What a plan is waiting on or refused by: the propagation provider's answer. */
export type ProviderStanding =
  | { kind: "waiting" }
  | { kind: "refused"; refusal: string };

/**
 * What stands in for the preview of a plan while the propagation provider has
 * not answered the craft's path or the bodies' places, or has refused: the
 * wait, or the provider's own words. `what` names what is not planned
 * ("transfer" or "burn"). Used by the new maneuver section in place of the
 * preview.
 */
export function ProviderNotice({
  held,
  what,
}: {
  held: ProviderStanding;
  what: "transfer" | "burn";
}) {
  const refused = held.kind === "refused";
  return (
    <div role="status" aria-live="polite">
      <WaitingPanel>
        <SectionTitle as="h4">
          {refused
            ? "The propagation provider could not plan this"
            : "Waiting for the propagation provider"}
        </SectionTitle>
        <HyperbolicNotice>
          {refused
            ? held.refusal
            : what === "transfer"
              ? "Where the bodies and the craft go is not known yet, so no transfer is planned."
              : "Where the craft goes is not known yet, so no burn is projected."}
        </HyperbolicNotice>
      </WaitingPanel>
    </div>
  );
}
