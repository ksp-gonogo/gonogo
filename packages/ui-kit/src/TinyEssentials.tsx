import type {
  ComponentDefinition,
  TinyControl,
  TinyEssential,
  TinyGauge,
  TinyPaddle,
  Tone,
  Value,
} from "@ksp-gonogo/sitrep-sdk";
import { Fragment, useLayoutEffect, useRef, useState } from "react";
import styled, { css } from "styled-components";
import { Button } from "./Button";
import { CommandedPaddle } from "./CommandButton/CommandedPaddle";
import { useCommandControl } from "./CommandButton/commandControl";
import { Dial } from "./Dial";
import { fillFraction } from "./fillQuantity";
import { HeldFigure } from "./HeldMark";
import { LevelBars } from "./LevelBars";
import { LiveRegion } from "./LiveRegion";
import { Panel } from "./Panel";
import { resolveCurrency } from "./readingCurrency";
import { Section } from "./Section";
import { Sparkline } from "./Sparkline";
import { ToggleButton } from "./ToggleButton";
import { Tooltip } from "./Tooltip";
import { TONE_MARK, TONE_TEXT } from "./tone";
import { Unit } from "./Unit";
import { writeQuantity } from "./units";
import { VisuallyHidden } from "./VisuallyHidden";
import { TINY_BELOW, TINY_SIZE } from "./widgetSize";

/**
 * Props for {@link TinyEssentials}: a widget's tiny heading and its essentials.
 * Useful for keeping the operator's most important figures in view when a tile
 * is tiny. Taken by {@link TinyEssentials}.
 *
 * @category TinyEssentials
 */
export interface TinyEssentialsProps {
  /** A short name for the widget, drawn with its figures. */
  title: string;
  /** The figures the widget cannot do without, in the order drawn. */
  essentials: readonly TinyEssential[];
  /** Draws every figure as a row of equal weight, in shared columns, with no large first figure. */
  equalRows?: boolean;
}

/**
 * The form every widget with a tiny mode takes at the tiny size, drawn in a
 * {@link Panel} with `hoverTitle` and `fitToSize`: its short heading over its
 * essential values, the first drawn large and the rest as label and figure
 * rows under it. Useful for keeping the operator's most important figures
 * readable in the smallest tile. Used by the dashboard grid in place of a
 * widget's own body when the tile is tiny. A state word stands in a figure's
 * place and is announced through the tile's one polite live region, or, while
 * its essential declares it urgent, through an assertive one that interrupts.
 *
 * Rows are drawn in order while they fit the tile and the ones that do not
 * are dropped from the end, so every figure the tile shows is whole. A dropped
 * row stays in the accessibility tree, in a screen-reader-only block after the
 * drawn ones.
 *
 * @category TinyEssentials
 * @categoryDescription TinyEssentials
 * A widget's tiny form: the essential values it keeps at the smallest tile
 * size, drawn the same way for every widget.
 */
export function TinyEssentials({
  title,
  essentials,
  equalRows = false,
}: TinyEssentialsProps) {
  const hero = equalRows ? undefined : essentials[0];
  const rest = equalRows ? essentials : essentials.slice(1);
  const { rowsRef, drawn } = useRowsThatFit(rest);
  const mayInterrupt = essentials.some((e) => e.urgent !== undefined);
  // A lone figure named like the tile already has its caption in the heading.
  const heroNamedByTitle =
    hero !== undefined &&
    rest.length === 0 &&
    hero.label.toUpperCase() === title.toUpperCase();
  const arcGauge =
    hero?.value != null && hero.gauge?.style === "arc" ? hero.gauge : undefined;
  const arcHero = arcGauge !== undefined;
  return (
    <Panel
      panelTitle={title}
      fitToSize
      hoverTitle
      panelTrend={
        hero?.trend === undefined
          ? undefined
          : ({ w, h }) => (
              <Sparkline
                values={hero.trend ?? []}
                width={w}
                height={h}
                aria-label={`${hero.label} trend`}
              />
            )
      }
      sections={
        <Section full>
          <LiveRegion visuallyHidden>
            {spokenWords(essentials.filter((e) => e.urgent !== true))}
          </LiveRegion>
          {mayInterrupt && (
            <LiveRegion visuallyHidden assertive additionsOnly>
              {urgentWords(essentials).map((said) => (
                <Fragment key={said}>{`${said}. `}</Fragment>
              ))}
            </LiveRegion>
          )}
          {hero !== undefined && (
            <TinyEssentials__Hero data-tiny-essential="">
              {heroNamedByTitle || arcHero ? (
                <VisuallyHidden as="dt">{hero.label}</VisuallyHidden>
              ) : (
                <TinyEssentials__Label>{hero.label}</TinyEssentials__Label>
              )}
              {hero.value != null && arcGauge !== undefined ? (
                <ArcGauge essential={hero} gauge={arcGauge} />
              ) : hero.gauge === undefined ? (
                <TinyEssentials__HeroFigure $tone={hero.tone ?? "neutral"}>
                  <EssentialFigure essential={hero} />
                </TinyEssentials__HeroFigure>
              ) : (
                <TinyEssentials__GaugedFigure $tone={hero.tone ?? "neutral"}>
                  <TinyEssentials__FigureLine>
                    <EssentialFigure essential={hero} />
                  </TinyEssentials__FigureLine>
                  <CompactGauge essential={hero} gauge={hero.gauge} />
                </TinyEssentials__GaugedFigure>
              )}
            </TinyEssentials__Hero>
          )}
          {rest.length > 0 && (
            <TinyEssentials__Rows ref={rowsRef} $equal={equalRows}>
              {rest.slice(0, drawn).map((essential) => (
                <TinyEssentials__Row
                  key={essential.label}
                  data-tiny-essential=""
                  $equal={equalRows}
                >
                  <TinyEssentials__Label>
                    {essential.label}
                  </TinyEssentials__Label>
                  <TinyEssentials__RowFigure
                    $tone={essential.tone ?? "neutral"}
                  >
                    <EssentialFigure essential={essential} />
                  </TinyEssentials__RowFigure>
                </TinyEssentials__Row>
              ))}
              {rest.slice(drawn).map((essential) => (
                <VisuallyHidden as="div" key={essential.label}>
                  <dt>{essential.label}</dt>
                  <dd>
                    {essential.control === undefined ? (
                      <EssentialFigure essential={essential} />
                    ) : (
                      essential.control.label
                    )}
                  </dd>
                </VisuallyHidden>
              ))}
            </TinyEssentials__Rows>
          )}
        </Section>
      }
    />
  );
}

/**
 * How many of the rows are drawn: every one that fits the fit body's box under
 * the hero, in order. Starts from all of them whenever the box resizes or a
 * figure changes, and drops one per layout pass until the content fits, so a
 * tile that grows gets its rows back.
 */
function useRowsThatFit(rows: readonly TinyEssential[]) {
  const rowsRef = useRef<HTMLDListElement | null>(null);
  const [drawn, setDrawn] = useState(rows.length);
  const [pass, setPass] = useState(0);
  const figures = rows
    .map((row) => `${row.label}\u0000${row.word ?? figureKey(row.value)}`)
    .join("\u0001");

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new figure or a resized box starts the count again.
  useLayoutEffect(() => {
    setDrawn(rows.length);
  }, [figures, pass, rows.length]);

  useLayoutEffect(() => {
    const box = rowsRef.current?.closest("[data-panel-fit-body]");
    const content = box?.firstElementChild;
    if (!box || !content || drawn === 0) return;
    if (extentOf(content) > box.clientHeight) setDrawn(drawn - 1);
  });

  useLayoutEffect(() => {
    const box = rowsRef.current?.closest("[data-panel-fit-body]");
    if (!box || typeof ResizeObserver === "undefined") return;
    let seen = box.clientHeight;
    const observer = new ResizeObserver(() => {
      if (box.clientHeight === seen) return;
      seen = box.clientHeight;
      setPass((n) => n + 1);
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  return { rowsRef, drawn };
}

/** Enough of a figure to tell when it changed, whatever shape it came in. */
function figureKey(value: TinyEssential["value"]): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return String(value);
  }
}

/** From the top of the content's first drawn child to the bottom of its last, descending into the section it is wrapped in. */
function extentOf(content: Element): number {
  const tops: number[] = [];
  const bottoms: number[] = [];
  for (const el of Array.from(
    content.querySelectorAll("[data-tiny-essential]"),
  )) {
    const r = el.getBoundingClientRect();
    tops.push(r.top);
    bottoms.push(r.bottom);
  }
  if (tops.length === 0) return 0;
  return Math.max(...bottoms) - Math.min(...tops);
}

function EssentialFigure({ essential }: { essential: TinyEssential }) {
  const { control } = essential;
  if (control?.paddle !== undefined) {
    return <EssentialPaddle control={control} paddle={control.paddle} />;
  }
  if (control?.command !== undefined) {
    const { command } = control;
    if (!("kind" in command && command.kind === "value")) {
      return (
        <Button
          size="sm"
          command={command}
          pressed={control.active}
          unavailable={
            control.disabled ? (control.hint ?? control.title) : null
          }
          tip={control.hint ?? control.title}
          aria-label={control.title}
          blockedAriaLabel={control.title}
        >
          {control.label}
        </Button>
      );
    }
    return (
      <ToggleButton
        size="sm"
        command={command}
        state={control.active}
        name={control.title}
        unavailable={control.disabled ? (control.hint ?? control.title) : null}
        tip={control.hint ?? control.title}
        aria-label={control.title}
      >
        {() => control.label}
      </ToggleButton>
    );
  }
  if (control !== undefined) {
    return (
      <Tooltip text={control.hint ?? control.title}>
        <ToggleButton
          size="sm"
          pressed={control.active}
          disabled={control.disabled}
          onClick={control.onPress}
          marked={
            control.held === undefined
              ? null
              : { kind: "held", caption: control.held }
          }
          aria-label={control.title}
        >
          {control.label}
        </ToggleButton>
      </Tooltip>
    );
  }
  return (
    <>
      {essential.level !== undefined && (
        <LevelBars
          lit={essential.level.lit}
          of={essential.level.of}
          tone={essential.tone}
          label={essential.label}
        />
      )}
      {essential.word !== undefined ? (
        essential.word
      ) : (
        <EssentialReading essential={essential} />
      )}
    </>
  );
}

/** A figure that rounds to zero drawn as zero, without its sign. A held or modelled reading keeps its own kind and words: only its figure is replaced. */
function asZero(
  value: TinyEssential["value"],
  shown: NonNullable<ReturnType<typeof resolveCurrency>["shown"]>,
): TinyEssential["value"] {
  if (typeof value === "object" && value !== null && "state" in value) {
    return { ...value, value: shown.abs() };
  }
  return shown.abs();
}

/**
 * The figure, with the mark the widget states for it. The Reading goes to
 * `<Unit>` whole, so a held or modelled one keeps its own kind and words, and
 * `elsewhere` empties whichever mark that gives. A kind the widget states for
 * a reading of now is drawn around the figure.
 */
function EssentialReading({ essential }: { essential: TinyEssential }) {
  const { mark, value, decimals } = essential;
  const { held, shown } = resolveCurrency(value);
  // Only a signed figure is read for its sign, so a figure handed over bare is drawn as it came.
  const finite = essential.signed === true && shown?.isFinite() === true;
  // A figure that rounds to zero draws as zero, so "-0" never sits beside "+0".
  const roundsToZero =
    finite &&
    decimals !== undefined &&
    Math.abs(shown.valueOf()) < 0.5 * 10 ** -decimals;
  const plus = finite && (roundsToZero || !shown.isNegative()) ? "+" : "";
  const drawn = roundsToZero ? asZero(value, shown) : value;
  const figure = (
    <>
      {plus}
      <Unit
        value={drawn}
        decimals={decimals}
        scale="compact"
        elsewhere={
          mark?.elsewhere === true && (held || mark.kind === undefined)
            ? mark.caption
            : undefined
        }
      />
    </>
  );
  if (mark === undefined || held || mark.kind === undefined) return figure;
  return (
    <HeldFigure
      kind={mark.kind}
      elsewhere={mark.elsewhere}
      caption={mark.caption}
    >
      {figure}
    </HeldFigure>
  );
}

/**
 * A thin bar under the hero figure: the scale's bands as a dim track, and a
 * fill over it from the foot of the scale to the value. The figure carries the
 * number, so the drawing is hidden from the accessibility tree. A held
 * reading dims the fill, as a held meter does; no value draws the bands
 * alone.
 */
function CompactGauge({
  essential,
  gauge,
}: {
  essential: TinyEssential;
  gauge: TinyGauge;
}) {
  const { shown, held } = resolveCurrency(essential.value);
  // Clamped in the algebra, so a bound on another rung of the same kind converts before it compares.
  const at = (q: Value): number =>
    fillFraction({
      amount: q.max(gauge.min).min(gauge.max).minus(gauge.min),
      capacity: gauge.max.minus(gauge.min),
    }) ?? 0;
  const share = shown == null ? null : at(shown);
  return (
    <TinyEssentials__Gauge
      aria-hidden="true"
      data-tiny-gauge=""
      data-held={held ? "" : undefined}
      viewBox="0 0 100 1"
      preserveAspectRatio="none"
    >
      {(gauge.bands ?? []).map((band) => (
        <rect
          key={`${at(band.from)}-${at(band.to)}`}
          x={at(band.from) * 100}
          y={0}
          width={(at(band.to) - at(band.from)) * 100}
          height={1}
          fill={TONE_MARK[band.tone]}
          opacity={0.35}
        />
      ))}
      {share !== null && (
        <rect
          data-tiny-gauge-fill=""
          x={0}
          y={0}
          width={share * 100}
          height={1}
          fill={TONE_MARK[essential.tone ?? "neutral"]}
          opacity={held ? 0.55 : 1}
        />
      )}
    </TinyEssentials__Gauge>
  );
}

/**
 * The scale as a half-circle dial with the figure under its hub, drawn in the
 * largest arc the tile's room allows. The dial carries the figure and its held
 * mark itself, so no separate figure is drawn.
 */
function ArcGauge({
  essential,
  gauge,
}: {
  essential: TinyEssential;
  gauge: TinyGauge;
}) {
  const { ref, room } = useFitRoom();
  const width = Math.min(room.w, ARC_MAX_W);
  const height = Math.min(
    room.h - ARC_EDGE_CLEARANCE,
    Math.round(width / 2) + ARC_FIGURE_H,
  );
  const shown = essential.value;
  if (shown == null) return null;
  const spoken = resolveCurrency(shown).shown;
  return (
    <TinyEssentials__ArcBox ref={ref}>
      <Dial
        startAngle={-90}
        sweep={180}
        value={shown}
        min={gauge.min}
        max={gauge.max}
        zones={(gauge.bands ?? []).map((band) => ({
          from: band.from,
          to: band.to,
          color: TONE_MARK[band.tone],
        }))}
        width={width}
        height={height}
        readout="large"
        aria-label={
          spoken == null
            ? essential.label
            : `${essential.label} ${writeQuantity(spoken)}`
        }
      />
    </TinyEssentials__ArcBox>
  );
}

/**
 * The room the tile's fit body gives its content, worked out from the panel
 * body around it: the fit body's own box is as tall as what it holds, so it
 * cannot be asked. The fit body takes back the body's gap above and its bottom
 * inset, and those are added to the body's content box. Starts at a default
 * size where there is no panel body or no ResizeObserver.
 */
function useFitRoom() {
  const ref = useRef<HTMLElement | null>(null);
  const [room, setRoom] = useState({ w: 200, h: 110 });
  useLayoutEffect(() => {
    const fit = ref.current?.closest("[data-panel-fit-body]");
    const body = fit?.closest("[data-panel-body]");
    if (!fit || !body || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const box = getComputedStyle(body);
      const taken = getComputedStyle(fit);
      const w =
        body.clientWidth -
        Number.parseFloat(box.paddingLeft) -
        Number.parseFloat(box.paddingRight);
      const h =
        body.clientHeight -
        Number.parseFloat(box.paddingTop) -
        Number.parseFloat(box.paddingBottom) -
        Number.parseFloat(taken.marginTop) -
        Number.parseFloat(taken.marginBottom);
      if (w > 0 && h > 0) setRoom({ w: Math.floor(w), h: Math.floor(h) });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    return () => observer.disconnect();
  }, []);
  return { ref, room };
}

/** The widest arc drawn, past which a roomy tile gains blank margin rather than a larger dial. */
const ARC_MAX_W = 280;

/** Left under the dial, because the fit box reaches the panel's border and the figure's descenders would touch it. */
const ARC_EDGE_CLEARANCE = 16;

/** What the dial needs under its arc's base line: half the track, the drop to its large figure, and the figure's descent. */
const ARC_FIGURE_H = 40;

/** Every state word on the tile with its label, the only thing the tile says aloud. */
function spokenWords(essentials: readonly TinyEssential[]): string {
  return essentials
    .filter((e) => e.word !== undefined)
    .map((e) => `${e.label} ${e.word}`)
    .join(", ");
}

/**
 * Each urgent word with its label, one text node apiece and no element, so the
 * region is as hidden as the polite one. The assertive region reads only what
 * is added to it, so a word is said when it turns urgent or changes while
 * urgent, and an unchanged one is not said again on the next render.
 */
function urgentWords(essentials: readonly TinyEssential[]): string[] {
  return essentials
    .filter((e) => e.urgent === true && e.word !== undefined)
    .map((e) => `${e.label} ${e.word}`);
}

/**
 * Whether a widget shows its tiny form in a `w` by `h` tile (in grid units):
 * true for a widget with a tiny mode when the tile is narrower or shorter than
 * its `minSize`, where its own body stops fitting, or than {@link TINY_BELOW}
 * when it sets none. False for a widget without a tiny mode, and while either
 * dimension is unmeasured, so the widget's own body shows. Useful for deciding
 * whether the operator sees a widget's tiny form or its full body. Used by the
 * dashboard grid.
 *
 * @category TinyEssentials
 */
export function showsTiny(
  def: Pick<ComponentDefinition, "tiny" | "minSize">,
  w: number | undefined,
  h: number | undefined,
): boolean {
  if (def.tiny === undefined || w === undefined || h === undefined) {
    return false;
  }
  const floor = def.minSize ?? TINY_BELOW;
  return w < floor.w || h < floor.h;
}

/**
 * The smallest tile, in grid units, the dashboard lets a widget be resized to:
 * the kit-wide {@link TINY_SIZE} for a widget with a tiny mode, its `minSize`
 * for one without, and `undefined` when that sets none. Useful for stopping
 * the operator from resizing a widget below the size at which it is readable.
 * Used by the dashboard's layout normalisation.
 *
 * @category TinyEssentials
 */
export function gridFloor(
  def: Pick<ComponentDefinition, "tiny" | "minSize">,
): { w: number; h: number } | undefined {
  return def.tiny !== undefined ? TINY_SIZE : def.minSize;
}

/* The label comes first for the reader and sits under the figure for the eye. */
const TinyEssentials__Hero = styled.dl`
  display: flex;
  flex-direction: column-reverse;
  align-items: center;
  gap: var(--gap-tiny-content);
  margin: 0;
  min-width: 0;
`;

const TinyEssentials__HeroFigure = styled.dd<{ $tone: Tone }>`
  display: inline-flex;
  align-items: baseline;
  gap: var(--gap-figure-parts);
  margin: 0;
  /* Sized against the tile, which the fit body makes a query container. */
  font-size: clamp(
    var(--font-size-lg),
    20cqw,
    calc(var(--font-size-lg) * 2)
  );
  font-weight: var(--font-weight-bold);
  line-height: var(--line-height-tight);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  color: ${({ $tone }) => TONE_TEXT[$tone]};
`;

/* Flush, so the figure and the bar under it fit the tile's content box, which is shorter than one tight figure line plus a gap. */
const TinyEssentials__GaugedFigure = styled(TinyEssentials__HeroFigure)`
  flex-direction: column;
  align-items: stretch;
  gap: var(--gap-caption);
  line-height: var(--line-height-flush);
`;

const TinyEssentials__FigureLine = styled.span`
  display: inline-flex;
  align-items: baseline;
  justify-content: center;
  gap: var(--gap-figure-parts);
`;

/* The box is out of flow, so the dial drawn in it can never grow the slot it is measured from. */
const TinyEssentials__ArcBox = styled.dd`
  display: flex;
  align-items: center;
  justify-content: center;
  margin: 0;
`;

const TinyEssentials__Gauge = styled.svg`
  display: block;
  width: 100%;
  height: var(--size-tiny-gauge);
`;

const TinyEssentials__Label = styled.dt`
  font-size: var(--font-size-caption);
  letter-spacing: calc(0.1em * var(--tracking-scale));
  text-transform: uppercase;
  color: var(--color-text-muted);
  white-space: nowrap;
`;

/* Equal rows share two columns spread across the tile, labels left and figures right, so a changing figure never moves a label. */
const TinyEssentials__Rows = styled.dl<{ $equal: boolean }>`
  ${({ $equal }) =>
    $equal
      ? css`
          display: grid;
          grid-template-columns: auto auto;
          justify-content: space-between;
          /* The section around the rows shrinks to its content, so the rows take the tile's width from the fit body, which is the query container. */
          min-width: 100cqw;
          align-items: baseline;
          column-gap: var(--gap-label-value-tight);
          row-gap: var(--gap-related-packed);
        `
      : css`
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: var(--gap-row-wrap);
        `}
  margin: 0;
  max-width: 100%;
`;

/* A row too wide for the tile drops its figure under its label rather than spilling past the edges. */
const TinyEssentials__Row = styled.div<{ $equal: boolean }>`
  ${({ $equal }) =>
    $equal
      ? css`
          display: grid;
          grid-template-columns: subgrid;
          grid-column: 1 / -1;
          align-items: baseline;
          white-space: nowrap;
        `
      : css`
          display: flex;
          flex-wrap: wrap;
          justify-content: center;
          align-items: baseline;
          column-gap: var(--gap-label-value-tight);
        `}
  max-width: 100%;
`;

const TinyEssentials__RowFigure = styled.dd<{ $tone: Tone }>`
  display: inline-flex;
  justify-content: flex-end;
  align-items: baseline;
  gap: var(--gap-figure-parts);
  margin: 0;
  font-size: var(--font-size-value);
  font-weight: var(--font-weight-bold);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  color: ${({ $tone }) => TONE_TEXT[$tone]};
`;

const PADDLE_WORDS = ["ON", "OFF"] as const;

/** A tiny control's paddle, with its own control over the paddle's commands, reading as its own the rows sent under the same `label`. */
function EssentialPaddle({
  control,
  paddle,
}: {
  control: TinyControl;
  paddle: TinyPaddle;
}) {
  const { label } = paddle.on.options;
  const commandControl = useCommandControl({
    command: paddle.on,
    toggle: {
      state: paddle.state,
      name: control.title,
      word: (shown) => (shown === true ? "ON" : "OFF"),
      words: PADDLE_WORDS,
      rows: (row) => label === undefined || row.label === label,
      args: () => undefined,
      unavailable: control.disabled ? (control.hint ?? control.title) : null,
      marking:
        control.held === undefined
          ? null
          : { kind: "held", caption: control.held },
    },
  });
  return (
    <TinyEssentials__Paddle>
      <CommandedPaddle
        control={commandControl}
        on={paddle.on}
        off={paddle.off}
        tip={control.hint ?? control.title}
        aria-label={control.title}
      />
    </TinyEssentials__Paddle>
  );
}

/*
 * A tile of TINY_SIZE is narrower than the paddle at its usual side padding,
 * so only the sides' inline padding narrows and the words and touch height
 * stay. The paddle spans the tile under the header's status dot, so it keeps
 * clear of the dot's band whether or not a dot is showing.
 */
const TinyEssentials__Paddle = styled.span`
  display: inline-flex;
  margin-top: var(--gap-tiny-control-above);
  --inset-paddle-side-inline: var(--inset-paddle-side-inline-tiny);
`;
