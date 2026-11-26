import type { ModeBand, ModeTimeline } from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { useEvents } from "@ksp-gonogo/sitrep-sdk/spine";
import {
  IconButton,
  INTERVAL_DASH,
  Select,
  Slider,
  SpokenAs,
  speakFullDuration,
  Tooltip,
  writeQuantity,
} from "@ksp-gonogo/ui-kit";
import {
  type CSSProperties,
  cloneElement,
  type ReactElement,
  type ReactNode,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import styled from "styled-components";
import { type MarkTone, placeMarks, TAG_WIDTH_PX } from "./markLayout";

type Placement = ReturnType<typeof placeMarks>;

/** The Timeline's height, which the pane's rule turns along and the dashboard keeps clear of. */
export const TIMELINE_HEIGHT_PX = 79;

/** The Timeline's height on a phone, where the slider and its marks take a row of their own above the times and controls. */
export const TIMELINE_COMPACT_PX = 113;

/** Seconds between two places the slider can stop. */
const SLIDER_STEP = 0.1;

const duration = (seconds: number) =>
  writeQuantity(value("s", Math.max(0, seconds)));

/** A written clock with its whole time as a tip and as what a screen reader reads, or the clock as it is when it has nothing more to say. */
function Whole({
  words,
  sign,
  children,
}: {
  words: string | undefined;
  sign: string;
  children: ReactElement<{ children?: ReactNode }>;
}) {
  return words === undefined ? (
    children
  ) : (
    <Tooltip text={words} announce={false}>
      {cloneElement(children, {
        children: (
          <SpokenAs words={`${sign}${words}`}>
            {children.props.children}
          </SpokenAs>
        ),
      })}
    </Tooltip>
  );
}

/**
 * The mode's Timeline: the moment every tile in the mode shows, moved by
 * dragging, by a mark, or by playing a recording back. It reads and moves the
 * mode's own clock through `timeline`, so every widget in the mode answers at
 * that moment. With no timeline it shows `empty` alone.
 */
export function Timeline({
  timeline,
  empty,
  compact = false,
  subject = "replay",
  leading,
  trailing,
  notice,
  bands,
}: {
  timeline: ModeTimeline | undefined;
  empty?: string;
  /** On a phone: the slider and its marks take a row of their own above the times and controls. */
  compact?: boolean;
  /** What plays, in the words its controls name it by, such as "burn preview". */
  subject?: string;
  /** A control ahead of the Timeline's own, such as the one that shows a minimised pane again. */
  leading?: ReactNode;
  /** A control after the Timeline's own, such as a station's sync switch. */
  trailing?: ReactNode;
  /** A word on the mode's state, drawn under the track at its right end, where it takes no width from the slider. */
  notice?: ReactNode;
  /** Stretches shaded along the track, such as the time the craft is out of contact. */
  bands?: readonly ModeBand[];
}) {
  if (!timeline) {
    return (
      <Timeline__Bar>
        {leading}
        <Timeline__Empty>{empty}</Timeline__Empty>
        {trailing}
      </Timeline__Bar>
    );
  }
  const { start, end, at, launchUt, playback } = timeline;
  const zero = launchUt ?? start;
  const sign = (ut: number) =>
    launchUt === undefined ? "" : ut < zero ? "T−" : "T+";
  const clock = (ut: number) =>
    `${sign(ut)}${duration(launchUt === undefined ? ut - zero : Math.abs(ut - zero))}`;
  /* A clock is written as its largest unit and the one below it, so the pointer's tip and what a screen reader reads carry it whole. */
  const whole = (ut: number) =>
    speakFullDuration(value("s", Math.abs(ut - zero)));
  const span = Math.max(end - start, 1);
  return (
    <Timeline__Bar data-compact={compact}>
      {leading}
      {playback ? (
        <IconButton
          type="button"
          aria-label={playback.playing ? `Pause ${subject}` : `Play ${subject}`}
          onClick={() =>
            playback.playing ? playback.pause() : playback.play()
          }
        >
          {playback.playing ? "❚❚" : "▶"}
        </IconButton>
      ) : null}
      <Whole words={whole(at)} sign={sign(at)}>
        <Timeline__Now aria-live="off">{clock(at)}</Timeline__Now>
      </Whole>
      <Timeline__Track data-track>
        <Events
          timeline={timeline}
          span={span}
          notice={notice}
          bands={bands}
          clock={clock}
        />
      </Timeline__Track>
      <Whole words={whole(end)} sign={sign(end)}>
        <Timeline__End>{clock(end)}</Timeline__End>
      </Whole>
      {playback ? (
        <>
          <Timeline__Rate
            aria-label="Playback rate"
            value={String(playback.rate)}
            onChange={(e) => playback.setRate(Number(e.currentTarget.value))}
          >
            {playback.rates.map((r) => (
              <option key={r} value={String(r)}>
                {`${r}×`}
              </option>
            ))}
          </Timeline__Rate>
          <Tooltip text={`Exit ${subject}`}>
            <IconButton
              type="button"
              aria-label={`Exit ${subject} and return to live data`}
              onClick={playback.exit}
            >
              ✕
            </IconButton>
          </Tooltip>
        </>
      ) : null}
      {trailing}
    </Timeline__Bar>
  );
}

/** The height of a row of labels above or below the bar. */
const ROW_PX = 18;
/** How far an event may fall from a mark of the same name and still be that mark's event, in seconds. */
const SAME_EVENT_SECONDS = 5;

/** The state a mark is in, which a mark from a mode carries and a stage the craft fired does not. */
function toneOf(event: object | undefined): MarkTone | undefined {
  return event &&
    "tone" in event &&
    (event.tone === "caution" || event.tone === "no-go")
    ? event.tone
    : undefined;
}

/** The latest moment a ranged mark can arrive, where its `ut` is the earliest; `undefined` for a mark that is one moment. */
function latestOf(event: { ut: number } | undefined): number | undefined {
  return event &&
    "latestUt" in event &&
    typeof event.latestUt === "number" &&
    event.latestUt > event.ut
    ? event.latestUt
    : undefined;
}

/** True for a mark that may never come. */
function possibleOf(event: object | undefined): boolean {
  return event !== undefined && "possible" in event && event.possible === true;
}

/** How readily a mark is labelled when the track cannot label them all. */
function priorityOf(event: object | undefined): number {
  return event && "priority" in event && typeof event.priority === "number"
    ? event.priority
    : 0;
}
/** The height of a mark's bar, which stands this far across the slider: taller than the thumb, so its ends show above and below it. */
const TICK_PX = 20;
/** The width of the slider's thumb, whose centre is the moment the slider shows: it travels the track less half of this at each end. */
const THUMB_PX = 16;

/**
 * The Timeline's slider with its events: the moments the mode marks and each
 * stage the craft fired in the Timeline's stretch, the same events Ground
 * Track ticks. Each is a short bar across the track that says what happened
 * on hover or focus and moves the Timeline to its moment when pressed. Each
 * is also labelled in a row above or below the track: failures first, then
 * conditions, then plan steps, each in the first row with room for its whole
 * label. A mark with room in neither row is counted in a tag beside the marks
 * near it, coloured by the worst of them, whose tip lists them; a mark alone
 * in a tag is labelled cut short to the room it has. The thumb draws over the
 * bar it is on, which shows as a shadow of itself. A mark that can arrive
 * over a range is shaded along the track to its latest moment, which carries a
 * shorter bar, and a mark that may never come is drawn with a dashed bar and
 * label edge.
 */
function Events({
  timeline,
  span,
  notice,
  bands,
  clock,
}: {
  timeline: ModeTimeline;
  span: number;
  notice?: ReactNode;
  bands?: readonly ModeBand[];
  clock: (ut: number) => string;
}) {
  const { start, end, at, marks } = timeline;
  const id = useId();
  const happened = useEvents(start, end);
  /*
   * The list is the same list for as long as it holds the same events: the
   * marks and the events arrive as new arrays with each render, and a list
   * that changed with them would have the labels measured again every time.
   */
  const seen = new Set<string>();
  const own = new Set(marks ?? []);
  const found = [...(marks ?? []), ...happened]
    .filter((e) => {
      // A mode's marks are among the events while the mod holds its timeline, so each is taken once.
      const key = `${e.ut}:${e.label}`;
      if (e.ut < start || e.ut > end || seen.has(key)) return false;
      // A stage this timeline marks itself is that mark's event, though the craft's sample of it comes a moment later.
      if (
        !own.has(e) &&
        [...own].some(
          (m) =>
            m.label === e.label && Math.abs(m.ut - e.ut) <= SAME_EVENT_SECONDS,
        )
      ) {
        return false;
      }
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.ut - b.ut);
  const same = [...seen].sort().join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `same` names every event in `found`
  const events = useMemo(() => found, [same]);
  const above = useRef<HTMLDivElement>(null);
  const below = useRef<HTMLDivElement>(null);
  /* Before the labels are measured, a mark that matters is drawn above the track and the rest below. */
  const firstRowAbove = (i: number) =>
    toneOf(events[i]) !== undefined || priorityOf(events[i]) > 0;
  const [placed, setPlaced] = useState<Placement | undefined>(undefined);
  const [trackPx, setTrackPx] = useState(0);
  useLayoutEffect(() => {
    const top = above.current;
    const bottom = below.current;
    if (!top || !bottom) return;
    const measure = () => {
      const total = top.clientWidth;
      const specs = events.map((e, i) => {
        const el =
          top.querySelector<HTMLElement>(`[data-mark="${i}"]`) ??
          bottom.querySelector<HTMLElement>(`[data-mark="${i}"]`);
        const tone = toneOf(events[i]);
        return {
          x: THUMB_PX / 2 + ((e.ut - start) / span) * (total - THUMB_PX),
          /* The label's whole width, whether or not it is cut short at the moment. */
          w: el ? el.scrollWidth + el.offsetWidth - el.clientWidth : 0,
          priority: priorityOf(events[i]),
          ...(tone ? { tone } : {}),
        };
      });
      const next = placeMarks(specs, total);
      setTrackPx(total);
      setPlaced((prev) =>
        prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next,
      );
    };
    measure();
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(measure);
    observer?.observe(top);
    return () => observer?.disconnect();
  }, [events, start, span]);
  /* The bar a thumb is over, which the thumb leaves to show only as a shadow of itself. */
  const covered = (ut: number) =>
    trackPx > 0 &&
    Math.abs(((ut - at) / span) * (trackPx - THUMB_PX)) <= THUMB_PX / 2 + 1;
  /* A range whose two ends the clock writes the same is one moment. */
  const rangeTo = (event: (typeof events)[number]) => {
    const latest = latestOf(event);
    return latest !== undefined && clock(latest) !== clock(event.ut)
      ? latest
      : undefined;
  };
  const along = (ut: number) =>
    `calc(${THUMB_PX / 2}px + (100% - ${THUMB_PX}px) * ${(ut - start) / span})`;
  /* What a mark's bar says it is: its label, with the range it can arrive over or that it may not come. */
  const spoken = (event: (typeof events)[number]) => {
    const latest = rangeTo(event);
    return [
      event.label,
      ...(latest !== undefined
        ? [`${clock(event.ut)} ${INTERVAL_DASH} ${clock(latest)}`]
        : []),
      ...(possibleOf(event) ? ["possible"] : []),
    ].join(", ");
  };
  const markRow = (aboveTrack: boolean) => (
    <Timeline__Marks ref={aboveTrack ? above : below}>
      {events.map((event, i) => {
        const spot = placed?.labels[i];
        const row = spot ? spot.above : firstRowAbove(i);
        if (row !== aboveTrack) return null;
        // Pressing a label presses its event's bar on the track, which is the control.
        return (
          <Timeline__Mark
            key={`${event.label}-${event.ut}`}
            data-mark={i}
            data-tone={toneOf(events[i])}
            data-possible={possibleOf(event) ? true : undefined}
            data-cut={spot?.width !== undefined ? true : undefined}
            htmlFor={`${id}-${i}`}
            style={{
              left: spot?.left ?? 0,
              ...(spot?.width !== undefined ? { width: spot.width } : {}),
              ...(spot ? {} : { visibility: "hidden" }),
            }}
          >
            {event.label}
          </Timeline__Mark>
        );
      })}
      {(placed?.tags ?? [])
        .filter((tag) => tag.above === aboveTrack)
        .map((tag) => {
          const worst = tag.members.some((m) => toneOf(events[m]) === "no-go")
            ? "no-go"
            : tag.members.some((m) => toneOf(events[m]) === "caution")
              ? "caution"
              : undefined;
          const names = tag.members.map((m) => events[m]?.label).join("\n");
          return (
            <Tooltip key={tag.members.join("-")} text={names} announce={false}>
              <Timeline__Tag
                type="button"
                data-tone={worst}
                data-tag={tag.members.length}
                aria-label={`${tag.members.length} events: ${names.replaceAll("\n", ", ")}`}
                style={{ left: tag.left, width: TAG_WIDTH_PX }}
                onClick={() =>
                  timeline.seek(events[tag.members[0] as number]?.ut ?? at)
                }
              >
                {tag.members.length}
              </Timeline__Tag>
            </Tooltip>
          );
        })}
    </Timeline__Marks>
  );
  return (
    <>
      {markRow(true)}
      <Timeline__Slider>
        {(bands ?? []).map((band) => {
          const from = Math.max(band.startUt, start);
          const to = Math.min(band.endUt, end);
          if (to <= from) return null;
          return (
            <Tooltip
              key={`${band.startUt}:${band.endUt}:${band.label}`}
              text={band.label}
              announce={false}
            >
              <Timeline__Band
                role="img"
                aria-label={band.label}
                data-tone={band.tone}
                style={{
                  left: `calc(${THUMB_PX / 2}px + (100% - ${THUMB_PX}px) * ${(from - start) / span})`,
                  width: `calc((100% - ${THUMB_PX}px) * ${(to - from) / span})`,
                }}
              />
            </Tooltip>
          );
        })}
        {events.map((event, i) => {
          const latest = rangeTo(event);
          if (latest === undefined) return null;
          const to = Math.min(latest, end);
          return (
            <Timeline__Span
              key={`span:${event.ut}:${event.label}`}
              aria-hidden="true"
              data-tone={toneOf(events[i])}
              data-possible={possibleOf(event) ? true : undefined}
              style={{
                left: along(event.ut),
                width: `calc((100% - ${THUMB_PX}px) * ${(to - event.ut) / span})`,
              }}
              data-ends={to === latest ? true : undefined}
            />
          );
        })}
        <Slider
          aria-label="Timeline"
          min={start}
          max={end}
          step={SLIDER_STEP}
          value={at}
          onChange={(e) => {
            const to = Number(e.currentTarget.value);
            // The slider stops on its steps, and the last of them can fall short of the end: dragged there, the moment is the end.
            timeline.seek(to + SLIDER_STEP > end + 1e-6 ? end : to);
          }}
        />
        {events.map((event, i) => (
          <Tooltip
            key={`${event.ut}:${event.label}`}
            text={spoken(event)}
            announce={false}
          >
            <Timeline__Event
              type="button"
              id={`${id}-${i}`}
              aria-label={spoken(event)}
              data-timeline-event={event.label}
              data-tone={toneOf(events[i])}
              data-possible={possibleOf(event) ? true : undefined}
              data-covered={covered(event.ut) ? true : undefined}
              style={
                {
                  left: along(event.ut),
                  /* How far the thumb's centre is from this bar's, which the bar's mask follows. */
                  "--dx": `${((at - event.ut) / span) * (trackPx - THUMB_PX)}px`,
                } as CSSProperties
              }
              onClick={() => timeline.seek(event.ut)}
            />
          </Tooltip>
        ))}
      </Timeline__Slider>
      <Timeline__Under>
        {markRow(false)}
        {notice ? <Timeline__Notice>{notice}</Timeline__Notice> : null}
      </Timeline__Under>
    </>
  );
}

const Timeline__Bar = styled.div`
  display: flex;
  align-items: center;
  gap: var(--gap-related-comfortable);
  height: 100%;
  padding: var(--inset-frame-panel);
  min-width: 0;
  &[data-compact="true"] {
    flex-wrap: wrap;
    align-content: center;
    justify-content: space-between;
    row-gap: var(--gap-related-compact);
  }
  &[data-compact="true"] > [data-track] {
    order: -1;
    flex-basis: 100%;
  }
`;

const Timeline__Empty = styled.span`
  color: var(--color-text-muted);
`;

const Timeline__Now = styled.span`
  flex: none;
  min-width: 11ch;
  color: var(--color-text-primary);
`;

const Timeline__End = styled.span`
  flex: none;
  color: var(--color-text-muted);
`;

/*
 * The slider alone takes the mode's colour. It is set here and not on the
 * whole row, because the row also holds controls with colours of their own:
 * a switch drawn in the mode's colour loses its knob when that colour is the
 * one the switch already uses for "on".
 */
const Timeline__Track = styled.div`
  --color-accent-fg: var(--mode-rule);
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--gap-related-dense);
`;

const Timeline__Slider = styled.div`
  position: relative;
  display: flex;
`;

/* A stretch of the track the mode shades, drawn along the foot of the slider. Never pressed, it says what it is on hover through a taller hit area than its own thin bar. */
const Timeline__Band = styled.span`
  position: absolute;
  bottom: 0;
  height: 4px;
  border-radius: var(--radius-regular);
  &::before {
    content: "";
    position: absolute;
    inset: -8px 0 -4px;
  }
  &[data-tone="no-go"] {
    background: var(--color-nogo-mark);
  }
  &[data-tone="caution"] {
    background: var(--color-caution-mark);
  }
`;

/*
 * The stretch a ranged mark can arrive over: a shade in the mark's tone
 * across the slider's track from its earliest moment, with a shorter bar at
 * its latest where that is inside the Timeline. Never pressed: the mark's own
 * bar is the control.
 */
const Timeline__Span = styled.span`
  --tick: var(--color-text-primary);
  position: absolute;
  top: 50%;
  height: 8px;
  transform: translateY(-50%);
  pointer-events: none;
  background: color-mix(in srgb, var(--tick) 35%, transparent);
  &[data-tone="caution"] {
    --tick: var(--color-caution-mark);
  }
  &[data-tone="no-go"] {
    --tick: var(--color-nogo-mark);
  }
  &[data-ends="true"]::after {
    content: "";
    position: absolute;
    right: -1px;
    top: -2px;
    width: 2px;
    height: 12px;
    background: var(--tick);
  }
  &[data-possible="true"] {
    background: repeating-linear-gradient(
      to right,
      color-mix(in srgb, var(--tick) 35%, transparent) 0 4px,
      transparent 4px 6px
    );
  }
`;

/* The bar is drawn inside a target wide enough to press, and stands across the slider's track. */
const Timeline__Event = styled.button`
  --tick: var(--color-text-primary);
  --shade: rgb(6 8 10 / 0.5);
  position: absolute;
  top: 50%;
  width: 12px;
  height: ${TICK_PX}px;
  transform: translate(-50%, -50%);
  padding: 0;
  border: 0;
  border-radius: var(--radius-regular);
  background: none;
  cursor: pointer;
  &[data-tone="caution"] {
    --tick: var(--color-caution-mark);
    --shade: color-mix(in srgb, var(--color-caution-mark) 55%, black);
  }
  &[data-tone="no-go"] {
    --tick: var(--color-nogo-mark);
    --shade: color-mix(in srgb, var(--color-nogo-mark) 55%, black);
  }
  /* The bar is taller than the thumb, so its ends show above and below it. */
  &::before {
    content: "";
    position: absolute;
    left: 5px;
    top: 0;
    width: 2px;
    height: ${TICK_PX}px;
    background: var(--tick);
  }
  /* The thumb is over this bar: the bar is hidden inside the thumb's circle and a dark impression of it, tinted by its tone, shows there instead. Outside the circle the bar is as it was. The thumb takes the press. */
  &::after {
    content: "";
    display: none;
    position: absolute;
    left: 5px;
    top: 0;
    width: 2px;
    height: ${TICK_PX}px;
    background: var(--shade);
  }
  /* A mark that may never come has its bar drawn in dashes. */
  &[data-possible="true"]::before {
    background: repeating-linear-gradient(
      to bottom,
      var(--tick) 0 3px,
      transparent 3px 5px
    );
  }
  &[data-possible="true"]::after {
    background: repeating-linear-gradient(
      to bottom,
      var(--shade) 0 3px,
      transparent 3px 5px
    );
  }
  &[data-covered="true"] {
    pointer-events: none;
  }
  &[data-covered="true"]::before {
    mask-image: radial-gradient(
      circle at calc(1px + var(--dx)) ${TICK_PX / 2}px,
      transparent ${THUMB_PX / 2 - 0.5}px,
      #000 ${THUMB_PX / 2}px
    );
  }
  &[data-covered="true"]::after {
    display: block;
    mask-image: radial-gradient(
      circle at calc(1px + var(--dx)) ${TICK_PX / 2}px,
      black ${THUMB_PX / 2 - 0.5}px,
      transparent ${THUMB_PX / 2}px
    );
  }
  &:focus-visible {
    outline: 2px solid var(--color-focus);
    outline-offset: 2px;
  }
`;

const Timeline__Marks = styled.div`
  position: relative;
  height: ${ROW_PX}px;
`;

const Timeline__Notice = styled.div`
  position: absolute;
  right: 0;
  bottom: 0;
  pointer-events: none;
`;

const Timeline__Mark = styled.label`
  position: absolute;
  top: 0;
  line-height: ${ROW_PX - 4}px;
  white-space: nowrap;
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius-regular);
  background: var(--color-surface-raised);
  color: var(--color-text-muted);
  font-size: var(--font-size-2xs);
  cursor: pointer;
  padding: 0 var(--gap-related-compact);
  &[data-cut="true"] {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  &[data-possible="true"] {
    border-style: dashed;
  }
  &[data-tone="caution"] {
    color: var(--color-caution-text);
    border-color: var(--color-caution-mark);
  }
  &[data-tone="no-go"] {
    color: var(--color-nogo-text);
    border-color: var(--color-nogo-mark);
  }
`;

const Timeline__Tag = styled.button`
  position: absolute;
  top: 0;
  height: ${ROW_PX}px;
  padding: 0;
  text-align: center;
  line-height: ${ROW_PX - 2}px;
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius-regular);
  background: var(--color-surface-raised);
  color: var(--color-text-primary);
  font-size: var(--font-size-2xs);
  cursor: pointer;
  &[data-tone="caution"] {
    color: var(--color-caution-text);
    border-color: var(--color-caution-mark);
  }
  &[data-tone="no-go"] {
    color: var(--color-nogo-text);
    border-color: var(--color-nogo-mark);
  }
  &:focus-visible {
    outline: 2px solid var(--color-focus);
    outline-offset: 2px;
  }
`;

const Timeline__Rate = styled(Select)`
  flex: none;
  width: auto;
`;

/** The row under the track: the marks of the rest, with a notice laid over its right end. */
const Timeline__Under = styled.div`
  position: relative;
  min-height: ${ROW_PX}px;
`;
