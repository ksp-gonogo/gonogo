import { tourTarget, useGameContext } from "@ksp-gonogo/core";
import { LiveRegion, VisuallyHidden } from "@ksp-gonogo/ui-kit";
import styled from "styled-components";
import { PHONE_BANNER } from "../components/MissionBanner";
import {
  CountdownAnnouncer,
  CountdownLine,
  CountdownTone,
  useSecondsLeft,
} from "./countdownCues";
import { useGoNoGoSnapshot } from "./GoNoGoHostContext";
import type { GoNoGoSnapshot, StationSnapshot } from "./GoNoGoHostService";
import { noticeLabel } from "./notice";

type BoxState = "go" | "no-go" | "abort" | "none";

function boxState(s: StationSnapshot, snapshot: GoNoGoSnapshot): BoxState {
  const { launched, reopened, abort } = snapshot;
  if (launched && abort?.peerId === s.peerId) return "abort";
  if (launched && !reopened) return "none";
  if (s.status === "go") return "go";
  if (s.status === "no-go") return "no-go";
  return "none";
}

const BOX_TEXT: Record<BoxState, string> = {
  go: "GO",
  "no-go": "NO-GO",
  abort: "ABORT",
  none: "",
};

/**
 * The middle of the host's header in the flight scene: the poll at the
 * command centre the host stands at, with every station voting in it by name,
 * coloured by its vote, and in their place the countdown once every station in
 * the poll is "GO". A host that stands at no centre, a pilot's, shows none.
 */
export function MainPollHeader() {
  const { inFlight } = useGameContext();
  const snapshot = useGoNoGoSnapshot();
  const secondsLeft = useSecondsLeft(snapshot?.countdown?.t0Ms ?? null);
  if (!snapshot || snapshot.centre === null) return null;
  const notice =
    snapshot.notice && secondsLeft === null ? noticeLabel(snapshot.notice) : "";
  if (!inFlight) {
    // A refused abort can arrive after the flight it was for has ended.
    const refusedAbort =
      snapshot.notice?.kind === "outcome" &&
      snapshot.notice.action === "Abort" &&
      !snapshot.notice.sent;
    return refusedAbort ? (
      <Centre>
        <PollNotice>{notice}</PollNotice>
      </Centre>
    ) : null;
  }
  // A station's box already shows its "NO-GO", so that hold is announced and not drawn.
  const repeatsBox =
    notice !== "" &&
    snapshot.notice?.kind === "held" &&
    snapshot.notice.cause === "no-go";
  return (
    <Centre
      role="group"
      aria-label="GO/NO-GO"
      {...(snapshot.stations.length > 0 ? tourTarget("poll") : {})}
    >
      {secondsLeft !== null ? (
        <>
          <CountdownLine
            secondsLeft={secondsLeft}
            action={snapshot.config.onGoLabel}
          />
          <CountdownAnnouncer secondsLeft={secondsLeft} />
          <CountdownTone secondsLeft={secondsLeft} />
        </>
      ) : (
        <Boxes>
          {snapshot.stations.map((s) => {
            const state = boxState(s, snapshot);
            const text = BOX_TEXT[state];
            return (
              <StationBox
                key={s.peerId}
                $state={state}
                role="status"
                aria-live={state === "abort" ? "assertive" : "polite"}
                aria-label={text ? `${s.name}: ${text}` : s.name}
              >
                <BoxName>{s.name}</BoxName>
                {/* A box with no vote keeps the vote line's height, so every box in a row is one size. */}
                <BoxVote aria-hidden={text === "" ? true : undefined}>
                  {text || "\u00a0"}
                </BoxVote>
              </StationBox>
            );
          })}
        </Boxes>
      )}
      <PollNotice>
        {repeatsBox ? <VisuallyHidden>{notice}</VisuallyHidden> : notice}
      </PollNotice>
    </Centre>
  );
}

/* A column, so the notice sits under the stations and the stations stay centred. */
const Centre = styled.div`
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: var(--gap-related-dense);
  min-width: 0;

  @media (max-width: ${PHONE_BANNER}) {
    width: 100%;
  }
`;

/* On a phone the boxes fill the row in equal columns, so a second row lines up under the first. */
const Boxes = styled.div`
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--gap-related);
  min-width: 0;

  @media (max-width: ${PHONE_BANNER}) {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(8rem, 1fr));
    width: 100%;
  }
`;

const BOX_BORDER: Record<BoxState, string> = {
  go: "var(--color-go-status)",
  "no-go": "var(--color-nogo-mark)",
  abort: "var(--color-nogo-mark)",
  none: "var(--color-border-strong)",
};
const BOX_BG: Record<BoxState, string> = {
  go: "color-mix(in srgb, var(--color-poll-go) 20%, transparent)",
  "no-go": "color-mix(in srgb, var(--color-poll-no-go) 20%, transparent)",
  abort: "color-mix(in srgb, var(--color-poll-abort) 40%, transparent)",
  none: "color-mix(in srgb, var(--color-poll-none) 25%, transparent)",
};
const BOX_COLOR: Record<BoxState, string> = {
  go: "var(--color-go-text)",
  "no-go": "var(--color-nogo-text)",
  abort: "var(--color-nogo-text)",
  none: "var(--color-text-muted)",
};

/*
 * A box with no vote has one row the height of a name and a vote line together,
 * so the name sits in the middle of a box the same size as one with a vote.
 */
const StationBox = styled.div<{ $state: BoxState }>`
  display: inline-grid;
  grid-template-rows: ${({ $state }) =>
    $state === "none"
      ? "calc(var(--font-size-caption) + var(--font-size-value))"
      : "auto auto"};
  justify-items: center;
  align-items: center;
  align-content: center;
  min-width: 6rem;
  max-width: 14rem;
  padding: var(--inset-control-compact);
  border-radius: var(--radius-regular);
  border: var(--border-width-hairline) solid ${({ $state }) => BOX_BORDER[$state]};
  background: ${({ $state }) => BOX_BG[$state]};
  color: ${({ $state }) => BOX_COLOR[$state]};
  line-height: var(--line-height-flush);
`;

const BoxName = styled.span`
  grid-column: 1;
  grid-row: 1;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--font-size-caption);
  letter-spacing: calc(0.08em * var(--tracking-scale));
`;

const BoxVote = styled.span`
  &[aria-hidden="true"] {
    grid-area: 1 / 1;
    visibility: hidden;
  }
  font-size: var(--font-size-value);
  font-weight: var(--font-weight-bold);
  letter-spacing: calc(0.12em * var(--tracking-scale));
`;

/** What the poll last did: why a countdown was held, or whether the T-0 action was sent. */
const PollNotice = styled(LiveRegion)`
  font-size: var(--font-size-caption);
  letter-spacing: calc(0.1em * var(--tracking-scale));
  color: var(--color-warn-text);

  &:empty {
    display: none;
  }

  /* Holding only hidden words, it takes no row and no gap in the column. */
  &:has(> *) {
    position: absolute;
  }
`;
