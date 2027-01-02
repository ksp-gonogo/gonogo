/**
 * The delay-native layer of the landing widget: under signal delay a landing cannot be hand-flown, so the question becomes whether the burn was committed before the vessel went blind.
 *
 * - Regime pill and round trip
 * - Hero: live, the ignition countdown; delayed, the burn-GO clock (the last instant a `GO` can still reach the vessel, counted from the view instant: the countdown less 2N), then burn locked
 *
 * An instrument, not a command surface: gear and brakes are fired from the operator's own action-group widgets.
 */

import { type Tone, type Value, value } from "@ksp-gonogo/sitrep-sdk";
import {
  Cluster,
  Countdown,
  NULL_DISPLAY,
  Readout,
  ReadoutCaption,
  ReservedText,
  Section,
  Stack,
  Unit,
  writeQuantity,
} from "@ksp-gonogo/ui-kit";
import type { ReactNode } from "react";
import type { ContactLoss } from "../shared/useContactLoss";
import type { LandingRegime } from "./clocks";
import { When } from "./readouts";

export const REGIME_LABEL: Record<LandingRegime, string> = {
  live: "LIVE",
  staged: "STAGED",
  autonomous: "AUTONOMOUS",
  "no-path": "NO LINK",
};

export const REGIME_TONE: Record<LandingRegime, Tone> = {
  live: "go",
  staged: "warn",
  autonomous: "warn",
  "no-path": "neutral",
};

const IMPACT_CAPTION = "BEST-BURN IMPACT";

const IMPACT_ETA_CAPTION = "IMPACT ETA";

/** The caption once the moment has passed with nothing heard of it. */
const IMPACT_EXPECTED_CAPTION = "IMPACT EXPECTED";

/** The captions that take the width left beside the time to impact. */
const IMPACT_TIME_CAPTIONS = [IMPACT_ETA_CAPTION, IMPACT_EXPECTED_CAPTION];

/** Lets the caption take the width left beside its figure and wrap there, so the figure is not squeezed by the caption's full length. */
const FILL_BESIDE = { flex: "1 1 0" } as const;

/** Moves the caption under its headline where the two do not fit side by side: the altitude rail can leave too little width in a panel that is not itself narrow. */
const CAPTION_UNDER = { flexWrap: "wrap" } as const;

/** The craft's parachutes as `vessel.landing` reports them; each field null when unsent. */
export interface ParachuteStatus {
  deployment: string | null;
  safety: string | null;
  fullDeployAltitude: Value<"m"> | null;
}

const CHUTE_LINE: Record<string, { text: string; tone: Tone }> = {
  none: { text: "NO PARACHUTE", tone: "warn" },
  stowed: { text: "CHUTE STOWED", tone: "neutral" },
  armed: { text: "CHUTE ARMED", tone: "info" },
  "semi-deployed": { text: "CHUTE SEMI-DEPLOYED", tone: "info" },
  deployed: { text: "CHUTE DEPLOYED", tone: "go" },
  cut: { text: "CHUTE CUT", tone: "warn" },
};

const CHUTE_SAFETY: Record<string, { text: string; tone: Tone | null }> = {
  safe: { text: "SAFE TO OPEN", tone: null },
  risky: { text: "RISKY TO OPEN", tone: "caution" },
  unsafe: { text: "UNSAFE TO OPEN", tone: "nogo" },
};

/** The parachute line for a craft with no engine: its state, the game's rating of opening it now while it is not yet open, and the height it opens fully at while armed or opening. Null when nothing is known. */
function parachuteLine(parachute: ParachuteStatus | undefined): ReactNode {
  const line = parachute?.deployment
    ? CHUTE_LINE[parachute.deployment]
    : undefined;
  if (!parachute || !line) return null;
  const safety = parachute.safety ? CHUTE_SAFETY[parachute.safety] : undefined;
  const opening =
    (parachute.deployment === "armed" ||
      parachute.deployment === "semi-deployed") &&
    parachute.fullDeployAltitude?.isFinite()
      ? parachute.fullDeployAltitude
      : null;
  const height = opening ? writeQuantity(opening, { decimals: 0 }) : null;
  const words = [safety?.text, height ? "DEPLOYS AT" : undefined]
    .filter(Boolean)
    .join(" · ");
  return (
    <Readout tone={safety?.tone ?? line.tone} style={CAPTION_UNDER}>
      {line.text}{" "}
      {words && (
        <ReadoutCaption>
          {words}
          {/* A unit keeps its own case: a caption's capitals would turn km into KM. */}
          {height && <span style={{ textTransform: "none" }}> {height}</span>}
        </ReadoutCaption>
      )}
    </Readout>
  );
}

/** The parachute lines with the most words: an opening chute, and one that is armed and unsafe to open, each at a height as wide as any it is given. */
const WIDEST_CHUTE_LINES = [
  [CHUTE_LINE["semi-deployed"].text, "DEPLOYS AT 999\u00a0m"],
  [
    CHUTE_LINE.armed.text,
    `${CHUTE_SAFETY.unsafe.text} \u00b7 DEPLOYS AT 999\u00a0m`,
  ],
];

/** Lays what it holds over each other, as tall as the tallest. */
const OVERLAID = {
  display: "grid",
  gridTemplateColumns: "minmax(0, 1fr)",
  alignItems: "start",
} as const;
const SAME_PLACE = { gridArea: "1 / 1" } as const;

/** A headline that keeps the room of the parachute lines with the most words, so that where one of them takes two lines every state does, and the plots below stay where they are through a descent. */
function ChuteRoom({ children }: { children: ReactNode }) {
  return (
    <div style={OVERLAID}>
      <div style={SAME_PLACE}>{children}</div>
      {WIDEST_CHUTE_LINES.map(([line, caption]) => (
        <div key={line} style={SAME_PLACE} aria-hidden="true">
          <Readout style={CAPTION_UNDER}>
            <ReservedText shown="" reserve={[line]} />{" "}
            <ReadoutCaption>
              <ReservedText shown="" reserve={[caption]} />
            </ReadoutCaption>
          </Readout>
        </div>
      ))}
    </div>
  );
}

export interface CommitLayerProps {
  regime: LandingRegime;
  /**
   * True when the loop is real-time. A `no-path` regime is not live: an unknown
   * link takes its own hero arm below rather than borrowing this one.
   */
  live: boolean;
  /** Whether an instruction may be named: every input the burn solve rests on is current. A burn instant from a propagated position is wrong, not dated, so the hero refuses rather than describes. */
  mayInstruct: boolean;
  suicideBurnCountdown: number | null;
  commitInSeconds: number | null;
  committed: boolean;
  /** The height is the root part's: the burn solve is biased by the lowest point's offset, so no burn timing is named. */
  centreOfMass?: boolean;
  /** True once the vessel has touched down: the descent clocks are void and the hero shows landed. */
  landed?: boolean;
  /** True when the craft came down on water, so a touched-down block says splashed. Read only with `landed`. */
  splashed?: boolean;
  /** True while the craft waits to launch: it is on the surface and has touched nothing down. Read only with `landed`. */
  onPad?: boolean;
  /** False while the craft is not on its way down: the hero then says there is nothing to burn against. True when omitted. */
  descending?: boolean;
  /** Whether the game has sent a landing prediction. A craft not descending with none reads differently from one with one. */
  predicted?: boolean;
  /** Seconds until the craft reaches the surface on its predicted path. The hero reads it as a countdown while the craft is not yet falling toward the surface, and all the way down where `burnSolve` is false. Null when the path clears the surface or there is no prediction of it. */
  orbitImpactSeconds?: number | null;
  /** Seconds since the predicted touchdown, while the craft has not been heard from since: the headline then says how long ago it was, whatever the craft was last doing. Null or omitted otherwise. */
  sinceImpactSeconds?: number | null;
  /** False on a body with an atmosphere: the burn solve has no drag, so the block names no burn, no best-burn impact and no missing landing vector there, and heads with the time to impact. True when omitted. */
  burnSolve?: boolean;
  /** True while plots stand below the headline: where `burnSolve` is false it then keeps the height of its longest parachute line in every state, so the plots stay where they are. */
  keepsRoom?: boolean;
  /** True while the flight's crash is on record: whatever the wreck still reports, the hero says the vessel was destroyed, never landed. */
  crashed?: boolean;
  /** The centre has heard nothing from the craft for longer than it expected: the hero says so in place of the last held descent, and never says the craft crashed, which the centre cannot know. */
  contactLoss?: ContactLoss | null;
  /** True when even an optimal burn cannot arrest the vessel in the remaining altitude; distinct from a nominal committed burn. */
  noLandingVector?: boolean;
  /** The touchdown speed of the best burn started now (`bestSpeedAtImpact`, m/s); the row holds the absent-value token when there is none. */
  impactSpeed?: number | null;
  /** True while the engines are lit, from a reading of now: the headline reads burning in place of the countdown to a burn that has begun. */
  burning?: boolean;
  /** False for a craft with no engine to burn (none, no thrust, or none reported): the block says nothing of a burn. True when omitted. */
  engine?: boolean;
  /** Sets the two rows side by side, wrapping, for a tile too short to stack them. */
  inline?: boolean;
  /** The craft's parachutes, from `vessel.landing`, for a craft with no engine: how far they have opened, whether opening the rest is safe, and the height they open fully at. Omitted or all null, the row says nothing. */
  parachute?: ParachuteStatus;
}

/** How long the centre has been without the craft, as the date it last had a link, in capitals like the other captions. */
function lostContactCaption({ sinceUt }: ContactLoss): string {
  return sinceUt === null
    ? "NO CONTACT"
    : `NO CONTACT SINCE ${writeQuantity(sinceUt).toUpperCase()}`;
}

interface Hero {
  value: ReactNode;
  caption: string;
  tone: Tone;
  urgent: boolean;
}

function resolveHero({
  regime,
  live,
  mayInstruct,
  suicideBurnCountdown: countdown,
  commitInSeconds,
  committed,
  centreOfMass = false,
  landed = false,
  splashed = false,
  onPad = false,
  crashed = false,
  contactLoss = null,
  descending = true,
  predicted = false,
  orbitImpactSeconds = null,
  sinceImpactSeconds = null,
  burnSolve = true,
  noLandingVector = false,
  burning = false,
}: Readonly<CommitLayerProps>): Hero {
  const hero = (
    value: ReactNode,
    caption: string,
    tone: Tone,
    urgent = false,
  ): Hero => ({ value, caption, tone, urgent });

  if (crashed) return hero("CRASHED", "VESSEL DESTROYED", "nogo");
  if (landed) {
    if (onPad) return hero("PRE-LAUNCH", "", "neutral");
    return splashed
      ? hero("SPLASHED", "SPLASHDOWN CONFIRMED", "go")
      : hero("LANDED", "TOUCHDOWN CONFIRMED", "go");
  }
  // A descent the centre stopped hearing is not live, whatever the last frames said.
  if (contactLoss) {
    return hero(
      contactLoss.phase === "lost" ? "PRESUMED LOST" : "OVERDUE",
      lostContactCaption(contactLoss),
      contactLoss.phase === "lost" ? "nogo" : "warn",
    );
  }
  // What was left to do on the way down is over by the prediction, and whether the craft is down has not been heard.
  if (sinceImpactSeconds != null) {
    return hero(
      <When ahead={-sinceImpactSeconds} />,
      IMPACT_EXPECTED_CAPTION,
      "warn",
    );
  }
  // Nothing to burn against: no burn timing or link request, only what is so.
  if (!descending || !burnSolve) {
    if (orbitImpactSeconds != null) {
      return hero(
        <Countdown value={orbitImpactSeconds} precise />,
        IMPACT_ETA_CAPTION,
        "warn",
      );
    }
    if (descending) return hero(NULL_DISPLAY, IMPACT_ETA_CAPTION, "neutral");
    return hero(
      NULL_DISPLAY,
      predicted ? "NOT DESCENDING" : "NO LANDING PREDICTION",
      "neutral",
    );
  }
  // Committed to a hard impact whatever it does now.
  if (noLandingVector) return hero("NO LANDING VECTOR", "", "nogo");
  // A countdown to a burn that is already under way would be a falsehood, so the engines' own thrust takes its place.
  if (burning) return hero("BURNING", "", "warn");
  // Both heroes assume something about the link (a closed loop, a known delay) that nothing has told us.
  if (regime === "no-path") {
    return hero(NULL_DISPLAY, "BURN TIMING NEEDS A LINK", "neutral");
  }
  // The number an operator acts on is withheld while the board describes; after `no-path`, since "needs a link" is the more specific answer.
  if (!mayInstruct) {
    return hero(NULL_DISPLAY, "BURN TIMING NEEDS CURRENT TELEMETRY", "neutral");
  }
  if (centreOfMass) {
    return hero(NULL_DISPLAY, live ? "SUICIDE BURN" : "BURN GO IN", "neutral");
  }
  if (live) {
    if (countdown == null) return hero(NULL_DISPLAY, "SUICIDE BURN", "neutral");
    if (countdown <= 0) return hero("IGNITE", "SUICIDE BURN", "nogo", true);
    const urgent = countdown <= 5;
    return hero(
      <Countdown value={countdown} clock precise />,
      "SUICIDE BURN",
      urgent ? "nogo" : "warn",
      urgent,
    );
  }
  // Past the last instant a human GO can still reach the vessel (the countdown less 2N), the burn plan is locked.
  if (committed) return hero("BURN LOCKED", "", "nogo");
  if (commitInSeconds == null)
    return hero(NULL_DISPLAY, "BURN GO IN", "neutral");
  return hero(
    <Countdown value={commitInSeconds} clock precise />,
    "BURN GO IN",
    "warn",
  );
}

export function CommitLayer(props: Readonly<CommitLayerProps>) {
  const {
    noLandingVector = false,
    impactSpeed = null,
    engine = true,
    burnSolve = true,
    keepsRoom = false,
  } = props;
  // Nothing to burn means no countdown and no best burn to speak of; a touchdown is still a touchdown. The live region stays mounted either way, so the touchdown is announced.
  if (!engine) {
    // One row in every state: the parachutes on the way down, how long ago a touchdown nobody has heard of was due, LANDED once down, a dash over the impact caption while a fall through air has no time to impact, blank where there is no air, so no change of state moves what sits below the block.
    const line = (
      <>
        {props.crashed ? (
          <Readout tone="nogo">CRASHED</Readout>
        ) : props.landed && props.onPad ? (
          <Readout>PRE-LAUNCH</Readout>
        ) : props.landed ? (
          <Readout tone="go">{props.splashed ? "SPLASHED" : "LANDED"}</Readout>
        ) : props.contactLoss ? (
          <Readout
            tone={props.contactLoss.phase === "lost" ? "nogo" : "warn"}
            style={CAPTION_UNDER}
          >
            {props.contactLoss.phase === "lost" ? "PRESUMED LOST" : "OVERDUE"}
            <ReadoutCaption>
              {lostContactCaption(props.contactLoss)}
            </ReadoutCaption>
          </Readout>
        ) : props.sinceImpactSeconds != null ? (
          <Readout tone="warn">
            <When ahead={-props.sinceImpactSeconds} />
            <ReadoutCaption style={FILL_BESIDE}>
              {IMPACT_EXPECTED_CAPTION}
            </ReadoutCaption>
          </Readout>
        ) : (
          (parachuteLine(props.parachute) ??
          ((props.descending === false || !burnSolve) &&
          props.orbitImpactSeconds != null ? (
            <Readout tone="warn">
              <Countdown value={props.orbitImpactSeconds} precise />
              <ReadoutCaption style={FILL_BESIDE}>
                {IMPACT_ETA_CAPTION}
              </ReadoutCaption>
            </Readout>
          ) : props.descending === false ? (
            <Readout>
              {NULL_DISPLAY}
              <ReadoutCaption>
                {props.predicted ? "NOT DESCENDING" : "NO LANDING PREDICTION"}
              </ReadoutCaption>
            </Readout>
          ) : !burnSolve ? (
            <Readout>
              {NULL_DISPLAY}
              <ReadoutCaption style={FILL_BESIDE}>
                {IMPACT_ETA_CAPTION}
              </ReadoutCaption>
            </Readout>
          ) : (
            <Readout>
              <span aria-hidden="true">{"\u00a0"}</span>
            </Readout>
          )))
        )}
      </>
    );
    return (
      <Section role="status" aria-live="polite">
        {keepsRoom && !burnSolve ? <ChuteRoom>{line}</ChuteRoom> : line}
      </Section>
    );
  }
  const {
    value: heroValue,
    caption: heroCaption,
    tone: heroTone,
    urgent,
  } = resolveHero(props);

  // A figure from the burn solve is withheld like the hero's instruction while any input to it is dated.
  const showImpact =
    impactSpeed != null && !props.landed && !props.crashed && props.mayInstruct;

  // The ignition cue and a no-landing-vector are ABORT-class, so assertive; every other state is polite.
  const alarmed = urgent || noLandingVector;

  return (
    <Section
      role={alarmed ? "alert" : "status"}
      aria-live={alarmed ? "assertive" : "polite"}
    >
      {/* Two rows in every state, so a change of state never adds or takes away a row; in a tile too narrow for a row's words they wrap rather than being cut off. */}
      <RowsOrLine inline={props.inline}>
        <Readout
          tone={heroTone}
          style={props.contactLoss ? CAPTION_UNDER : undefined}
        >
          {heroValue}
          {heroCaption && (
            <ReadoutCaption
              style={
                IMPACT_TIME_CAPTIONS.includes(heroCaption)
                  ? FILL_BESIDE
                  : undefined
              }
            >
              {heroCaption}
            </ReadoutCaption>
          )}
        </Readout>
        {burnSolve ? (
          <Readout
            tone={noLandingVector ? "nogo" : showImpact ? "go" : "neutral"}
          >
            {showImpact ? (
              <Unit
                value={value("m/s", impactSpeed)}
                format="m/s"
                decimals={0}
              />
            ) : (
              NULL_DISPLAY
            )}
            <ReadoutCaption>{IMPACT_CAPTION}</ReadoutCaption>
          </Readout>
        ) : (
          <Readout>
            <span aria-hidden="true">{"\u00a0"}</span>
          </Readout>
        )}
      </RowsOrLine>
    </Section>
  );
}

function RowsOrLine({
  inline = false,
  children,
}: {
  inline?: boolean;
  children: ReactNode;
}) {
  return inline ? (
    <Cluster justify="start" align="baseline" gap="section" wrap>
      {children}
    </Cluster>
  ) : (
    <Stack>{children}</Stack>
  );
}
