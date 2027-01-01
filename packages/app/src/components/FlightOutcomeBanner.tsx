import { useContactLoss } from "@ksp-gonogo/components";
import { useTelemetry } from "@ksp-gonogo/core";
import { useCommand } from "@ksp-gonogo/sitrep-client";
import {
  type CrashReport,
  isValue,
  type RecoveryReport,
  type Value,
} from "@ksp-gonogo/sitrep-sdk";
import { BannerRow, useModal } from "@ksp-gonogo/ui";
import {
  magnitudeOf,
  SectionTitle,
  Unit,
  VisuallyHidden,
  writeQuantity,
} from "@ksp-gonogo/ui-kit";
import { type ReactNode, useEffect, useRef, useState } from "react";
import styled from "styled-components";
import { type Outcome, useOutcomeNews } from "./useOutcomeNews";

/**
 * Ephemeral top-of-viewport banner that fires when a fresh flight-end
 * snapshot lands: either a recovery (`recovery.lastSummary`) or a
 * crash (`crash.lastCrash`). Both outcome kinds flow through this
 * single component so flight endings share the same UI slot.
 *
 * Auto-dismisses after VISIBLE_MS; tap to pin the detail modal. Which reports
 * are news and which are old ones handed over again is `useOutcomeNews`'s.
 */

const VISIBLE_MS = 10_000;

// ── Reading the two payloads ─────────────────────────────────────────────

/**
 * `recovery.lastSummary` and `crash.lastCrash` are typed by the generated
 * contract (`RecoveryReport`, `CrashReport`), and `useOutcomeNews` hands each
 * one over under its own type. This file therefore names no field shapes of
 * its own, and reads the reports directly: every quantity on both payloads is
 * a `Value` by the time the banner reads it, because the wire carries a bare
 * number and the decoder wraps it from the generated unit maps.
 *
 * A hand-maintained mirror of a contract type is a second authority for the
 * wire's shape. Do not reintroduce one.
 */

/**
 * A declared quantity as the operator should see it: the `Value` itself when
 * it arrived, and `null` when it did not.
 *
 * Never a zero. "Recovered, 0 funds" and "recovered, funds unknown" are
 * different news, and `Unit` renders the second as the null token rather than
 * as a measurement nobody took.
 *
 * `magnitudeOf` is the same rule for the few reads that compare or count
 * rather than display.
 */
function q(v: unknown): Value | null {
  return isValue(v) ? v : null;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** A producer that omitted a list sent nothing, not an empty list, and the
 * two read the same to everything downstream. */
function list<Item>(v: readonly Item[] | undefined): readonly Item[] {
  return Array.isArray(v) ? v : [];
}

function stringList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((entry): entry is string => typeof entry === "string");
}

/** A gain, signed only when there is one to sign. An absent reading reaches
 * `Unit` as the null token, which a leading "+" would misdescribe. */
function Gain({ value }: { value: Value | null }): ReactNode {
  return (
    <>
      {value ? "+" : null}
      <Unit value={value} />
    </>
  );
}

/**
 * A save with no funds and no science (Sandbox) sends both as absent. That is
 * not a payout of nothing to be tallied, so the surfaces say so in words
 * instead of printing two empty figures.
 */
const AWARDS_NOTHING = "This save awards no funds or science";

function awardsNothing(report: RecoveryReport): boolean {
  return q(report.fundsEarned) === null && q(report.scienceEarned) === null;
}

// ── Component ────────────────────────────────────────────────────────────

export function FlightOutcomeBanner() {
  const [shown, setShown] = useState<Outcome | null>(null);
  const [bannerExpiresAt, setBannerExpiresAt] = useState<number | null>(null);
  useOutcomeNews({
    onNews: (outcome) => {
      setShown(outcome);
      setBannerExpiresAt(Date.now() + VISIBLE_MS);
    },
    onUpdate: (outcome) =>
      setShown((current) => (current?.key === outcome.key ? outcome : current)),
    onUndone: () => setBannerExpiresAt(null),
  });
  const modal = useModal();
  const closeResultsCmd = useCommand("ksp.closeFlightResults");
  const closeResults = useRef(closeResultsCmd);
  closeResults.current = closeResultsCmd;
  const tornDown = useRef(false);
  useEffect(() => {
    tornDown.current = false;
    return () => {
      tornDown.current = true;
    };
  }, []);

  useEffect(() => {
    if (bannerExpiresAt === null) return;
    const remaining = bannerExpiresAt - Date.now();
    if (remaining <= 0) {
      setBannerExpiresAt(null);
      return;
    }
    const id = setTimeout(() => setBannerExpiresAt(null), remaining);
    return () => clearTimeout(id);
  }, [bannerExpiresAt]);

  /*
   * The live region stays mounted while the banner comes and goes: a region
   * inserted together with its text is not reliably announced.
   */
  const visible = bannerExpiresAt === null ? null : shown;
  const openDetail = () => {
    if (!visible) return;
    setBannerExpiresAt(null);
    if (visible.kind === "recovered") {
      modal.open(<RecoveryDetail summary={visible.report} />, {
        title: `${str(visible.report.vesselName) || "Vessel"} recovered`,
        width: "640px",
      });
      return;
    }
    /*
     * The game opens its own Flight Results dialog over a crash and holds the
     * game paused behind it, so closing Gonogo's crash report closes that too.
     * The modal reports no close of its own, so its content reports its own
     * unmount. The content reports after a microtask because a screen coming down
     * unmounts the modal as well, and by then every cleanup has run, so
     * `tornDown` says which of the two it was.
     */
    const closed = () => {
      if (tornDown.current) return;
      closeResults.current
        .dangerouslySendWithoutInput(undefined, {
          label: "Close Flight Results",
        })
        .catch(() => {});
    };
    modal.open(<CrashDetail summary={visible.report} onClosed={closed} />, {
      title: `${str(visible.report.vesselName) || "Vessel"} destroyed`,
      width: "560px",
    });
  };
  return (
    <>
      <VisuallyHidden role="status" aria-live="polite">
        {visible ? announcement(visible) : ""}
      </VisuallyHidden>
      {visible && <OutcomeBanner outcome={visible} onOpen={openDetail} />}
    </>
  );
}

/**
 * Announces the active vessel as overdue or presumed lost when the catalog says the centre has stopped hearing it. A craft that crashed out of contact is dropped on purpose under the delay model, so the centre cannot know it was destroyed and this banner never says so.
 */
export function ContactLossBanner() {
  const loss = useContactLoss();
  const identityReading = useTelemetry("vessel.identity");
  const identity =
    identityReading.state === "observed" || identityReading.state === "held"
      ? identityReading.value
      : undefined;
  const name = str(identity?.name) || "Untitled";
  const phase = loss?.phase ?? null;
  const [announced, setAnnounced] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const key = phase === null ? null : `${identity?.vesselId}:${phase}`;

  useEffect(() => {
    if (key === null) {
      setAnnounced(null);
      setExpiresAt(null);
      return;
    }
    if (key === announced) return;
    setAnnounced(key);
    setExpiresAt(Date.now() + VISIBLE_MS);
  }, [key, announced]);

  useEffect(() => {
    if (expiresAt === null) return;
    const id = setTimeout(
      () => setExpiresAt(null),
      Math.max(0, expiresAt - Date.now()),
    );
    return () => clearTimeout(id);
  }, [expiresAt]);

  const shown = loss !== null && expiresAt !== null ? loss : null;
  const since =
    shown?.sinceUt != null
      ? `no contact since ${writeQuantity(shown.sinceUt)}`
      : "no contact";
  const label = shown?.phase === "lost" ? "PRESUMED LOST" : "OVERDUE";
  return (
    <>
      <VisuallyHidden role="status" aria-live="polite">
        {shown ? `${label}: ${name}, ${since}` : ""}
      </VisuallyHidden>
      {shown && (
        <ContactLossBox $lost={shown.phase === "lost"}>
          <BannerRow>
            <BannerLabel
              $variant={shown.phase === "lost" ? "crashed" : "overdue"}
            >
              {label}
            </BannerLabel>
            <BannerVessel>{name}</BannerVessel>
            <BannerStat>{since}</BannerStat>
          </BannerRow>
        </ContactLossBox>
      )}
    </>
  );
}

function announcement(outcome: Outcome): string {
  const name = str(outcome.report.vesselName) || "Untitled";
  return outcome.kind === "recovered"
    ? `Vessel recovered: ${name}`
    : `Vessel destroyed: ${name}`;
}

function OutcomeBanner({
  outcome,
  onOpen,
}: {
  outcome: Outcome;
  onOpen: () => void;
}) {
  const name = str(outcome.report.vesselName) || "Untitled";
  if (outcome.kind === "recovered") {
    const summary = outcome.report;
    return (
      <RecoveryBanner
        type="button"
        aria-label={`${announcement(outcome)}. Open breakdown`}
        onClick={onOpen}
      >
        <BannerRow>
          <BannerLabel $variant="recovered">VESSEL RECOVERED</BannerLabel>
          <BannerVessel>{name}</BannerVessel>
          <BannerStats>
            {awardsNothing(summary) ? (
              <BannerStat>{AWARDS_NOTHING}</BannerStat>
            ) : (
              <>
                <BannerStat>
                  <Gain value={q(summary.fundsEarned)} />
                </BannerStat>
                <BannerStat>
                  <Gain value={q(summary.scienceEarned)} />
                </BannerStat>
              </>
            )}
            {summary.displayReputation === true && (
              <BannerStat>
                <Gain value={q(summary.reputationEarned)} />
              </BannerStat>
            )}
          </BannerStats>
          <BannerHint>Tap for breakdown</BannerHint>
        </BannerRow>
      </RecoveryBanner>
    );
  }

  const summary = outcome.report;
  const partsLostCount = list(summary.partsLost).length;
  const kerbalsKilled = stringList(summary.kerbalsKilled);
  return (
    <CrashBanner
      type="button"
      aria-label={`${announcement(outcome)}. Open breakdown`}
      onClick={onOpen}
    >
      <BannerRow>
        <BannerLabel $variant="crashed">VESSEL DESTROYED</BannerLabel>
        <BannerVessel>{name}</BannerVessel>
        <BannerStats>
          {partsLostCount > 0 && (
            <BannerStat>
              {partsLostCount} {partsLostCount === 1 ? "part" : "parts"} lost
            </BannerStat>
          )}
          {kerbalsKilled.length > 0 && (
            <BannerStat>{kerbalsKilled.length} KIA</BannerStat>
          )}
        </BannerStats>
        <BannerHint>Tap for breakdown</BannerHint>
      </BannerRow>
    </CrashBanner>
  );
}

// ── Recovery detail modal ─────────────────────────────────────────────────

function RecoveryDetail({ summary }: { summary: RecoveryReport }) {
  const scienceBreakdown = list(summary.scienceBreakdown);
  const crewBreakdown = list(summary.crewBreakdown);
  const awards = list(summary.awards);
  const partBreakdown = list(summary.partBreakdown);
  const resourceBreakdown = list(summary.resourceBreakdown);
  return (
    <DetailWrap>
      <DetailHeader>
        <DetailTitle>
          {str(summary.vesselName) || "Untitled Vessel"}
        </DetailTitle>
        <DetailMeta>
          {str(summary.recoveryLocation)} · {str(summary.recoveryFactor)}
        </DetailMeta>
      </DetailHeader>

      {awardsNothing(summary) && <DetailMeta>{AWARDS_NOTHING}.</DetailMeta>}

      <Totals>
        <TotalsTable>
          <TotalsHeader>
            <span />
            <TotalsHeadCell>Gained</TotalsHeadCell>
            <TotalsHeadCell>Total</TotalsHeadCell>
          </TotalsHeader>
          <TotalsRow>
            <TotalLabel>Funds</TotalLabel>
            <TotalGained>
              <Gain value={q(summary.fundsEarned)} />
            </TotalGained>
            <TotalAbsolute>
              <Unit value={q(summary.totalFunds)} />
            </TotalAbsolute>
          </TotalsRow>
          <TotalsRow>
            <TotalLabel>Science</TotalLabel>
            <TotalGained>
              <Gain value={q(summary.scienceEarned)} />
            </TotalGained>
            <TotalAbsolute>
              <Unit value={q(summary.totalScience)} />
            </TotalAbsolute>
          </TotalsRow>
          {summary.displayReputation === true && (
            <TotalsRow>
              <TotalLabel>Reputation</TotalLabel>
              <TotalGained>
                <Gain value={q(summary.reputationEarned)} />
              </TotalGained>
              <TotalAbsolute>
                <Unit value={q(summary.totalReputation)} />
              </TotalAbsolute>
            </TotalsRow>
          )}
        </TotalsTable>
      </Totals>

      {scienceBreakdown.length > 0 && (
        <DetailSection>
          <SectionTitle as="h3" $rule>
            Science gathered
          </SectionTitle>
          {scienceBreakdown.map((s) => (
            <DetailRow key={s.subjectId}>
              <DetailRowTitle>
                {str(s.subjectTitle) || str(s.subjectId)}
              </DetailRowTitle>
              <DetailRowValue>
                {/* A save with no science earns nothing, so the data that came home is the figure. */}
                {q(s.scienceAmount) ? (
                  <Gain value={q(s.scienceAmount)} />
                ) : (
                  <Unit value={q(s.dataGathered)} />
                )}
              </DetailRowValue>
            </DetailRow>
          ))}
        </DetailSection>
      )}

      {awards.length > 0 && (
        <DetailSection>
          <SectionTitle as="h3" $rule>
            Also paid
          </SectionTitle>
          {awards.map((a) => (
            <DetailRow key={str(a.title)}>
              <DetailRowTitle>{str(a.title)}</DetailRowTitle>
              <DetailRowValue>
                {q(a.fundsEarned) && <Gain value={q(a.fundsEarned)} />}
                {q(a.reputationEarned) && (
                  <>
                    {" "}
                    <Gain value={q(a.reputationEarned)} />
                  </>
                )}
                {q(a.scienceEarned) && (
                  <>
                    {" "}
                    <Gain value={q(a.scienceEarned)} />
                  </>
                )}
              </DetailRowValue>
            </DetailRow>
          ))}
        </DetailSection>
      )}

      {crewBreakdown.length > 0 && (
        <DetailSection>
          <SectionTitle as="h3" $rule>
            Crew
          </SectionTitle>
          {crewBreakdown.map((c) => {
            const levelsGained = magnitudeOf(c.levelsGained);
            const newLevel = magnitudeOf(c.newLevel);
            return (
              <DetailRow key={str(c.name)}>
                <DetailRowTitle>
                  {str(c.name)}
                  {c.isTourist === true ? " (tourist)" : ` · ${str(c.trait)}`}
                </DetailRowTitle>
                <DetailRowValue>
                  <Gain value={q(c.xpGained)} /> XP
                  {levelsGained !== null &&
                    levelsGained > 0 &&
                    newLevel !== null &&
                    ` · L${newLevel}`}
                </DetailRowValue>
              </DetailRow>
            );
          })}
        </DetailSection>
      )}

      {partBreakdown.length > 0 && (
        <DetailSection>
          <SectionTitle as="h3" $rule>
            Parts ({partBreakdown.length})
          </SectionTitle>
          {partBreakdown.map((p) => {
            const count = magnitudeOf(p.count);
            return (
              <DetailRow key={str(p.partName)}>
                <DetailRowTitle>
                  {str(p.partTitle) || str(p.partName)}
                  {count !== null && count > 1 && ` ×${count}`}
                </DetailRowTitle>
                <DetailRowValue>
                  <Unit value={q(p.totalValue)} />
                </DetailRowValue>
              </DetailRow>
            );
          })}
        </DetailSection>
      )}

      {resourceBreakdown.length > 0 && (
        <DetailSection>
          <SectionTitle as="h3" $rule>
            Resources
          </SectionTitle>
          {resourceBreakdown.map((r) => (
            <DetailRow key={str(r.resourceName)}>
              <DetailRowTitle>
                {str(r.resourceName)} · <Unit value={q(r.amount)} />
              </DetailRowTitle>
              <DetailRowValue>
                <Unit value={q(r.totalValue)} />
              </DetailRowValue>
            </DetailRow>
          ))}
        </DetailSection>
      )}
    </DetailWrap>
  );
}

// ── Crash detail modal ────────────────────────────────────────────────────

function CrashDetail({
  summary,
  onClosed,
}: {
  summary: CrashReport;
  onClosed?: () => void;
}) {
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;
  /* Development's double mount runs the cleanup and the effect again at once, so a cleanup only counts as a close when no mount follows it. */
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      queueMicrotask(() => {
        if (!live.current) onClosedRef.current?.();
      });
    };
  }, []);
  const stats = summary.flightStats;
  const crewAboard = stringList(summary.crewAboard);
  const kerbalsKilled = stringList(summary.kerbalsKilled);
  const events = stringList(summary.events);
  const detectorMessage = str(summary.msg);
  return (
    <DetailWrap>
      <DetailHeader>
        <DetailTitle>
          {str(summary.vesselName) || "Untitled Vessel"}
        </DetailTitle>
        <DetailMeta>
          {str(summary.what) || str(stats?.flightEndMode) || "destroyed"}
          {summary.eventKind && ` · ${str(summary.eventKind)}`}
          {summary.vesselType && ` · ${str(summary.vesselType)}`}
          {summary.body && ` · ${str(summary.body)}`}
          {summary.situation && ` · ${str(summary.situation)}`}
        </DetailMeta>
        {detectorMessage && <DetailMeta>{detectorMessage}</DetailMeta>}
      </DetailHeader>

      <Totals>
        <TotalRow>
          <TotalLabel>Parts lost</TotalLabel>
          <TotalValue>{list(summary.partsLost).length}</TotalValue>
        </TotalRow>
        <TotalRow>
          <TotalLabel>Highest altitude</TotalLabel>
          <TotalValue>
            <Unit value={q(stats?.highestAltitude)} />
          </TotalValue>
        </TotalRow>
        <TotalRow>
          <TotalLabel>Highest speed</TotalLabel>
          <TotalValue>
            <Unit value={q(stats?.highestSpeed)} />
          </TotalValue>
        </TotalRow>
        <TotalRow>
          <TotalLabel>Highest G</TotalLabel>
          <TotalValue>
            <Unit value={q(stats?.highestGee)} />
          </TotalValue>
        </TotalRow>
        {/* Rendered whether or not the vessel travelled: a ground distance of
            zero is a reading (it came down where it went up), and it is the
            absent case, not the zero, that this row now hides nothing about. */}
        <TotalRow>
          <TotalLabel>Ground distance</TotalLabel>
          <TotalValue>
            <Unit value={q(stats?.groundDistance)} />
          </TotalValue>
        </TotalRow>
        <TotalRow>
          <TotalLabel>Total distance</TotalLabel>
          <TotalValue>
            <Unit value={q(stats?.totalDistance)} />
          </TotalValue>
        </TotalRow>
        <TotalRow>
          <TotalLabel>Highest speed over land</TotalLabel>
          <TotalValue>
            <Unit value={q(stats?.highestSpeedOverLand)} />
          </TotalValue>
        </TotalRow>
        {typeof stats?.liftOff === "boolean" && (
          <TotalRow>
            <TotalLabel>Lift-off</TotalLabel>
            <TotalValue>
              {stats.liftOff ? "Left the pad" : "On the pad"}
            </TotalValue>
          </TotalRow>
        )}
        {typeof stats?.missionEnd === "boolean" && (
          <TotalRow>
            <TotalLabel>Mission</TotalLabel>
            <TotalValue>
              {stats.missionEnd ? "Ended" : "In progress"}
            </TotalValue>
          </TotalRow>
        )}
      </Totals>

      {crewAboard.length > 0 && (
        <DetailSection>
          <SectionTitle as="h3" $rule>
            Crew aboard ({crewAboard.length})
          </SectionTitle>
          {crewAboard.map((name) => (
            <DetailRow key={name}>
              <DetailRowTitle>{name}</DetailRowTitle>
              <DetailRowValue
                style={{
                  color: kerbalsKilled.includes(name)
                    ? "var(--color-nogo-text)"
                    : "var(--color-text-muted)",
                }}
              >
                {kerbalsKilled.includes(name) ? "KIA" : "survived"}
              </DetailRowValue>
            </DetailRow>
          ))}
        </DetailSection>
      )}
      {events.length > 0 && (
        <DetailSection>
          <SectionTitle as="h3" $rule>
            Flight log ({events.length})
          </SectionTitle>
          {events.map((line, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: log lines repeat verbatim and never reorder
            <DetailMeta key={`${index}:${line}`}>{line}</DetailMeta>
          ))}
        </DetailSection>
      )}
    </DetailWrap>
  );
}

// ── Styles ───────────────────────────────────────────────────────────────

const bannerBase = `
  display: inline-flex;
  align-items: center;
  gap: var(--gap-section);
  padding: var(--inset-banner);
  background: color-mix(in srgb, var(--color-scrim) 88%, transparent);
  border-radius: var(--radius-pill);
  font-family: inherit;
  font-size: var(--font-size-compact);
  color: var(--color-text-primary);
  cursor: pointer;
  animation: flightOutcomeBannerIn var(--duration-entrance) var(--ease-entrance)
    forwards;
  transform-origin: right center;
  will-change: transform, opacity;
  max-width: 100%;
  text-align: start;

  &:hover {
    background: color-mix(in srgb, var(--color-alarm-overlay) 95%, transparent);
  }

  @media (prefers-reduced-motion: reduce) {
    animation: none;
  }

  @keyframes flightOutcomeBannerIn {
    from {
      opacity: 0;
      transform: translateX(40px) scaleX(0.6);
    }
    60% {
      opacity: 1;
    }
    to {
      opacity: 1;
      transform: translateX(0) scaleX(1);
    }
  }
`;

const RecoveryBanner = styled.button`
  ${bannerBase}
  border: var(--border-width-hairline) solid var(--color-go-text);

  &:focus-visible {
    outline: 2px solid var(--color-go-text);
    outline-offset: 2px;
  }
`;

const CrashBanner = styled.button`
  ${bannerBase}
  border: var(--border-width-hairline) solid var(--color-nogo-text);

  &:focus-visible {
    outline: 2px solid var(--color-nogo-text);
    outline-offset: 2px;
  }
`;

const ContactLossBox = styled.div<{ $lost: boolean }>`
  ${bannerBase}
  cursor: default;
  border: var(--border-width-hairline) solid
    ${({ $lost }) =>
      $lost ? "var(--color-nogo-text)" : "var(--color-warn-text)"};
`;

const BannerLabel = styled.span<{
  $variant: "recovered" | "crashed" | "overdue";
}>`
  font-size: var(--font-size-caption);
  letter-spacing: calc(0.12em * var(--tracking-scale));
  color: ${({ $variant }) =>
    $variant === "crashed"
      ? "var(--color-nogo-text)"
      : $variant === "overdue"
        ? "var(--color-warn-text)"
        : "var(--color-go-text)"};
  font-weight: var(--font-weight-bold);
`;

const BannerVessel = styled.span`
  color: var(--color-text-primary);
  font-weight: var(--font-weight-semibold);
`;

const BannerStats = styled.span`
  display: inline-flex;
  gap: var(--gap-related);
`;

const BannerStat = styled.span`
  color: var(--color-accent-fg);
  font-variant-numeric: tabular-nums;
`;

const BannerHint = styled.span`
  color: var(--color-text-faint);
  font-size: var(--font-size-caption);
  letter-spacing: calc(0.06em * var(--tracking-scale));
`;

// ── Modal detail styles ───────────────────────────────────────────────────

const DetailWrap = styled.div`
  display: flex;
  flex-direction: column;
  gap: var(--gap-section);
  min-width: min(480px, 100%);
  max-width: 640px;
  max-height: 70vh;
  max-height: 70dvh;
  overflow-y: auto;
`;

const DetailHeader = styled.div`
  display: flex;
  flex-direction: column;
  gap: var(--gap-related);
`;

const DetailTitle = styled.h2`
  margin: 0;
  font-size: var(--font-size-value);
  color: var(--color-text-primary);
`;

const DetailMeta = styled.span`
  font-size: var(--font-size-compact);
  color: var(--color-text-muted);
`;

const Totals = styled.div`
  display: flex;
  flex-direction: column;
  gap: var(--gap-related);
  padding: var(--inset-surface);
  background: var(--color-surface-raised);
  border-radius: var(--radius-regular);
`;

const TotalRow = styled.div`
  display: flex;
  justify-content: space-between;
  align-items: baseline;
`;

const TotalsTable = styled.div`
  display: grid;
  grid-template-columns: minmax(80px, auto) 1fr 1fr;
  column-gap: var(--gap-section);
  row-gap: var(--gap-related);
  align-items: baseline;
`;

const TotalsHeader = styled.div`
  display: contents;
`;

const TotalsHeadCell = styled.span`
  font-size: var(--font-size-caption);
  letter-spacing: calc(0.08em * var(--tracking-scale));
  text-transform: uppercase;
  color: var(--color-text-faint);
  text-align: right;
`;

const TotalsRow = styled.div`
  display: contents;
`;

const TotalLabel = styled.span`
  font-size: var(--font-size-caption);
  letter-spacing: calc(0.1em * var(--tracking-scale));
  text-transform: uppercase;
  color: var(--color-text-muted);
`;

const TotalGained = styled.span`
  font-size: var(--font-size-figure);
  color: var(--color-go-text);
  font-variant-numeric: tabular-nums;
  text-align: right;
`;

const TotalAbsolute = styled.span`
  font-size: var(--font-size-figure);
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
  text-align: right;
`;

const TotalValue = styled.span`
  font-size: var(--font-size-figure);
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
`;

const DetailSection = styled.section`
  display: flex;
  flex-direction: column;
  gap: var(--gap-related);
`;

const DetailRow = styled.div`
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: var(--gap-related);
  padding: var(--inset-detail-row);
  font-size: var(--font-size-compact);
`;

const DetailRowTitle = styled.span`
  color: var(--color-text-primary);
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`;

const DetailRowValue = styled.span`
  color: var(--color-accent-fg);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
`;
