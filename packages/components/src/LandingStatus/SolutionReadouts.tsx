import { datedFrom, value } from "@ksp-gonogo/sitrep-sdk";
import { Sparkline } from "@ksp-gonogo/ui";
import {
  Badge,
  Countdown,
  FAINT_TEXT_STYLE,
  Grid,
  NULL_DISPLAY,
  Text,
  Tooltip,
} from "@ksp-gonogo/ui-kit";
import { Dv, impactRow, Metres, Mps, StackedField } from "./readouts";
import type { LandingModel } from "./useLandingModel";

function Affordable({
  noLandingVector,
  affordable,
  affordableFromObserved,
}: Readonly<
  Pick<
    LandingModel,
    "noLandingVector" | "affordable" | "affordableFromObserved"
  >
>) {
  // A green "yes" would contradict the ABORT above, since fuel is not the wall.
  if (noLandingVector) return <Text level="muted">n/a · no path</Text>;
  if (affordable == null) return <Text level="muted">{NULL_DISPLAY}</Text>;
  // Neutral, not go or nogo: a verdict drawn from held or reckoned inputs must not read as an observed one.
  if (!affordableFromObserved) {
    return (
      <Tooltip
        text="Held or reckoned inputs; not an observed verdict"
        focusable
      >
        <Badge size="sm">possible</Badge>
      </Tooltip>
    );
  }
  return (
    <Badge tone={affordable ? "go" : "nogo"} size="sm">
      {affordable ? "yes" : "insufficient dV"}
    </Badge>
  );
}

/**
 * The burn and touchdown readouts: once landed, how soft and how much fuel is left; on a vacuum solve, the burn it needs.
 * `minColWidth` makes this one column in the narrow stack and a row full-width under the plots.
 */
export function SolutionReadouts({
  model,
  showTrend,
}: Readonly<{ model: LandingModel; showTrend: boolean }>) {
  const {
    landed,
    board,
    flight,
    solution,
    availableDv,
    availableDvBasis,
    requiredDv,
    noLandingVector,
    affordable,
    affordableFromObserved,
    targetRange,
    sinceImpactSeconds,
    descentHistory,
    descentDomain,
    solveCurrency,
  } = model;

  if (landed) {
    return (
      <Grid minColWidth="130px" gap="related-dense">
        <StackedField label="Touchdown speed">
          {
            // Held from before it touched down: every speed reads zero on the ground.
            <Mps v={model.touchdownSpeed ?? undefined} from={solveCurrency} />
          }
        </StackedField>
        <StackedField label={dvLabel("Remaining dV", availableDvBasis)}>
          {<Dv v={availableDv} from={solveCurrency} />}
        </StackedField>
      </Grid>
    );
  }

  if (board !== "vacuum-solved") return null;

  return (
    // Under NO LANDING VECTOR every number here is moot, so the grid recedes rather than reading as reassurance against the ABORT.
    <div style={noLandingVector ? FAINT_TEXT_STYLE : undefined}>
      <Grid minColWidth="130px" gap="related-dense">
        <StackedField label="Burn dV">
          {<Dv v={requiredDv} from={solveCurrency} />}
        </StackedField>
        <StackedField label="Burn duration">
          {solution.burnDuration == null ? (
            NULL_DISPLAY
          ) : (
            <Countdown
              value={datedFrom(
                solveCurrency,
                value("s", solution.burnDuration),
              )}
              precise
            />
          )}
        </StackedField>
        <StackedField label={dvLabel("Available dV", availableDvBasis)}>
          {<Dv v={availableDv} from={solveCurrency} />}
        </StackedField>
        <StackedField label="Affordable">
          <Affordable
            noLandingVector={noLandingVector}
            affordable={affordable}
            affordableFromObserved={affordableFromObserved}
          />
        </StackedField>
        <StackedField label="Touchdown (coast)">
          {<Mps v={solution.speedAtImpact} from={solveCurrency} />}
        </StackedField>
        <StackedField label="Touchdown (burn now)">
          {solution.bestSpeedAtImpact == null ? (
            NULL_DISPLAY
          ) : (
            <Mps v={solution.bestSpeedAtImpact} from={solveCurrency} />
          )}
        </StackedField>
        <StackedField
          {...impactRow(
            sinceImpactSeconds,
            solveCurrency,
            solution.timeToImpact == null ? (
              NULL_DISPLAY
            ) : (
              <Countdown
                value={datedFrom(
                  solveCurrency,
                  value("s", solution.timeToImpact),
                )}
                precise
              />
            ),
          )}
        />
        {targetRange !== undefined && (
          <StackedField label="Target range">
            {<Metres m={targetRange} from={solveCurrency} />}
          </StackedField>
        )}
        {showTrend && descentHistory.length >= 2 && (
          // The trend carries no words of its own, so the caption names it; it is the one mark a moot grid may dim by opacity.
          <div style={noLandingVector ? { opacity: 0.5 } : undefined}>
            <StackedField label="Descent rate">
              <Sparkline
                values={descentHistory}
                yDomain={descentDomain ?? undefined}
                width={120}
                height={24}
                aria-label="Descent-rate trend"
              />
            </StackedField>
          </div>
        )}
      </Grid>
    </div>
  );
}

/** A delta-v label with its basis in brackets, or the bare label when there is no figure to name a basis for. */
function dvLabel(label: string, basis: "ACT" | "VAC" | undefined): string {
  return basis === undefined ? label : `${label} (${basis})`;
}
