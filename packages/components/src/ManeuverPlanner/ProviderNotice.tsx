import {
  orbitsBySentence,
  useOrbitsBy,
  usePathSource,
} from "@ksp-gonogo/sitrep-sdk";
import { SectionTitle } from "@ksp-gonogo/ui-kit";
import { HyperbolicNotice, WaitingPanel } from "./styles";

/** What a plan is waiting on or refused by: the answer of whatever works out where the craft and bodies go. */
export type ProviderStanding =
  | { kind: "waiting" }
  | { kind: "refused"; refusal: string };

/**
 * What stands in for the preview of a plan while what works out orbits (an
 * Uplink, or the game) has not answered the craft's path or
 * the bodies' places, or has refused: the wait, or its own words. `what` names what is not planned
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
  const orbitsBy = useOrbitsBy();
  const source = usePathSource();
  return (
    <div role="status" aria-live="polite">
      <WaitingPanel>
        <SectionTitle as="h4">
          {refused
            ? `${orbitsBySentence()} could not plan this`
            : source === undefined
              ? "Nothing is set to work out where the craft goes"
              : `Waiting for ${orbitsBy}`}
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
