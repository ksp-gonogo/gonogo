// ---------------------------------------------------------------------------
// Contribution-registry mirror: the `ContributionRegistry` declaration-merge
// for every first-party (packages/components-owned) contribution slot,
// carried by the sdk leaf itself. Same reasoning, same file-identity caveat,
// same "components-owned only, Uplink-owned slots stay in the Uplink's own
// file" scope split as `slots.ts` (see that file's header for the long
// form).
//
// Merges into the `ContributionRegistry {}` base declared in `./types.ts`,
// exactly like `slots.ts` merges into that file's `SlotRegistry {}` base: TS
// module augmentation with a relative specifier only attaches to an EXISTING
// export of the target module (an augmentation of a name types.ts hasn't
// declared is instead treated as a brand new ambient module declaration,
// which TS rejects outright for a relative path), so the base interface has
// to live in types.ts itself even while it stays empty.
//
// The `export {}` below is load-bearing, not decorative: it is what makes
// this FILE a module in TS's eyes. `slots.ts` gets that status for free from
// its own top-level `export interface` declarations (its real slot context
// types); this scaffold has no such content yet, so without an explicit
// export TS would treat it as a global script and reject the relative
// `declare module` specifier below with "Ambient module declaration cannot
// specify relative module name". Drop this line once the first real
// contribution slot's context type gives the file a natural export.
//
// The first two first-party contribution slots landed here (the
// framework's self-contribution flagship): VesselSchematic's `vessel-schematic.part-meters`
// and `vessel-schematic.part-meta`, both owned by `packages/components/src/VesselSchematic`.
// Every OTHER first-party contribution to date rides the automatic
// `${componentId}.badges` slot, which is a runtime string, never a member of
// this declaration-merged registry (see `useWidgetBadges`'s own doc
// comment); these two are the first GENUINELY typed, declared slots.
//
// `VesselSchematicPartMeterEntry` deliberately carries no `tone`: the meter's fill is
// the resource's IDENTITY colour, derived by the renderer from `resource` via
// ui-kit's `resourceColor`, never chosen by a contributor. `status` is the
// SEPARATE, level-driven signal (a border tint or badge), and a single `tone`
// would conflate it with the fill hue. `VesselSchematicPartMetaEntry` does carry a
// `tone`: that is a different kind of row (process running/broken, habitat
// pressure, ...) whose tone genuinely is a state rather than an identity.
// ---------------------------------------------------------------------------

import type { CommandId } from "../commands";
import type { HeldGrade, Reading } from "../reading";
import type { ReadFrameChoice } from "../spine/reference-frame";
import type { Value } from "../unit-system/value";
import type { AlertTone, Tone } from "./tone";
import type { BadgeEntry, MeterEntry, StatEntry } from "./types";

/**
 * One resource meter on a part of the Vessel Schematic, contributed to
 * `vessel-schematic.part-meters`.
 *
 * The Vessel Schematic draws each entry as a fill bar on the part and as a meter in the
 * part's tooltip. The fill colour is the resource's own colour, chosen by the
 * widget from `resource`; `status` is the only signal a contributor adds to it.
 * The first entry for a given `partId` and `resource` is drawn and any later one
 * is ignored.
 * Useful for showing the operator a supply a part holds that the stock resource
 * list does not carry.
 *
 * @category Widget slots
 */
export interface VesselSchematicPartMeterEntry {
  /** The part's `flightId`, as a decimal string. */
  partId: string;
  /** The resource name as KSP spells it, such as `"LiquidFuel"`. Picks the fill colour. */
  resource: string;
  /** The meter's label in the tooltip. */
  displayName: string;
  /**
   * The amount stored, as a quantity or as the whole {@link Reading} of one.
   * Passing the reading lets the meter show when the figure is held rather than
   * current, and mark the reading's band on the bar.
   */
  amount: Value<"units"> | Reading<Value<"units">>;
  /**
   * The part's capacity for this resource, in the same terms as `amount`. An
   * entry whose capacity is not positive is not drawn.
   */
  capacity: Value<"units"> | Reading<Value<"units">>;
  /**
   * A level warning drawn as a tint on the bar's outline: `"low"` or
   * `"critical"`. Null or absent means the level is fine. The contributor picks
   * its own thresholds.
   */
  status?: "low" | "critical" | null;
}

/**
 * The two sides of a contributed part action that sets a state rather than
 * doing one thing, set as a {@link VesselSchematicPartActionEntry}'s `switch`.
 * The entry's own `command` and `args` are the side that turns it on. Useful
 * for showing the operator which state an experiment or a device on the part is
 * in beside the control that changes it. Used by the Vessel Schematic.
 *
 * @category Widget slots
 */
export interface VesselSchematicPartActionSwitch {
  /** The state as the vessel last reported it, true for on. Null until it is read, which lights neither side and lets neither be pressed. */
  state: boolean | null;
  /** The command that turns it off, and the arguments it is sent with. */
  off: { command: CommandId; args: Readonly<Record<string, unknown>> };
  /** The word on the on side, such as `"Running"`. Defaults to "ON". */
  onWord?: string;
  /** The word on the off side, such as `"Stopped"`. Defaults to "OFF". */
  offWord?: string;
}

/**
 * One button or switch in a part's menu on the Vessel Schematic, contributed to
 * `vessel-schematic.part-actions`.
 *
 * The Vessel Schematic lists each entry after the buttons the game's own part window
 * supplies, counts it in the part's tooltip, and sends `command` with `args`
 * when the operator picks it. The command goes out through the delay-aware
 * command path, so the operator sees it wait on the signal delay like any
 * other. The first entry for a given `partId` and `name` is drawn and any later
 * one is ignored.
 * Useful for a mod whose controls the game builds only while the in-game part
 * window is open, so the part's own button list never carries them. Used by the
 * Vessel Schematic.
 *
 * @category Widget slots
 */
export interface VesselSchematicPartActionEntry {
  /** The part's `flightId`, as a decimal string. */
  partId: string;
  /** Identifies the button on its part, unique among this part's contributed buttons. */
  name: string;
  /** The button's text, in the mod's own words for the control, such as `"Start Mystery Goo Observation"`. */
  label: string;
  /** The heading the button sits under in the menu, as the game's part window groups its own. Absent for an ungrouped button. */
  group?: string;
  /** False draws the button disabled rather than dropping it, as the game greys an inactive one. */
  active: boolean;
  /** The command the button sends. */
  command: CommandId;
  /** The arguments `command` is sent with. */
  args: Readonly<Record<string, unknown>>;
  /** Draws the entry as a two-sided switch in place of a button, for a control that sets a lasting state. `label` then names what is switched, such as `"Mystery Goo Observation"`, and `command` turns it on. */
  switch?: VesselSchematicPartActionSwitch;
}

/**
 * One status row on a part of the Vessel Schematic that is not a stored resource, such
 * as a converter's efficiency or a habitat's pressure, contributed to
 * `vessel-schematic.part-meta`.
 *
 * Drawn in the part's tooltip, after its resource meters. The first entry for a
 * given `partId` and `label` is drawn and any later one is ignored.
 * Useful for showing the operator how a part's process is doing, such as a
 * converter running or broken. Used by the Vessel Schematic.
 *
 * @category Widget slots
 */
export type VesselSchematicPartMetaEntry = {
  /** The part's `flightId`, as a decimal string. */
  partId: string;
  /** The row's label, such as `"Water Recycler"`. */
  label: string;
  /**
   * The reading the row was drawn from, or just its grade. Only a held reading
   * changes anything, so it can be passed unconditionally; while it is held the
   * meter or text is drawn with the held mark.
   *
   * It only marks the entry: a figure to draw belongs in a field of its own.
   */
  held?: HeldGrade | Reading<unknown>;
} & (
  | {
      /** `"ratio"` draws `value` as a meter; `"text"` draws `text` beside the label. */
      kind: "ratio";
      /** The status colour of the row's meter. */
      tone: Tone;
      /** A fraction from 0 to 1. Absent draws an empty meter. */
      value?: number;
    }
  | {
      /** A text row. */
      kind: "text";
      /** A text row never draws a tone, so it may be left out. */
      tone?: Tone;
      /** Free text, drawn beside the label. */
      text?: string;
    }
);

/**
 * The bitrate of one hop on the comms route, contributed to
 * `comm-signal.hop-rates`. A hop is one connection between two neighbouring nodes of
 * the route, such as a vessel and the relay it talks to.
 *
 * CommNet Signal joins each entry onto the hop of the `comms.path` route with the
 * same `fromNodeId` and `toNodeId`, shows the rate beside it, and marks the
 * slowest hop once at least two hops carry a rate. An entry naming a hop that
 * is not on the route is not drawn.
 * Useful for showing the operator how fast each hop of the comms route carries
 * data.
 *
 * @category Widget slots
 */
export interface CommSignalHopRateEntry {
  /** The hop's sending node id, exactly as `comms.path` names it. */
  fromNodeId: string;
  /** The hop's receiving node id, exactly as `comms.path` names it. */
  toNodeId: string;
  /** The hop's data rate from its sending node to its receiving node, in bits per second. */
  bitsPerSec: number;
  /**
   * The reading the rate was read from, or just its grade: the reading of the
   * Topic your own mod publishes the rate on, as the contribution's `compute`
   * received it. Only a held reading changes anything, so it can be passed
   * unconditionally; while it is held the rate is drawn with the held mark.
   *
   * It only marks the entry: a figure to draw belongs in a field of its own.
   */
  held?: HeldGrade | Reading<unknown>;
}

/**
 * The rate the craft sends data to the command centre at, and where the first
 * hop of the route ends, contributed to `comm-signal.link-rate`.
 *
 * CommNet Signal draws one "Data rate" row from the first entry and, when
 * `target` is given, a "Target" row beneath it. The rate is drawn through the
 * unit system as bits per second, so a contributor passes the number and never
 * formats it. When several Uplinks contribute, only the highest `priority` band
 * runs, so the comms mod that models the rate in most detail wins over one that
 * reads a simpler figure.
 * Useful for showing the operator how fast the craft can send science and
 * telemetry home, and who it is talking to.
 *
 * @category Widget slots
 */
export interface CommSignalLinkRateEntry {
  /** The data rate from the craft to the command centre, in bits per second. */
  bitsPerSec: number;
  /**
   * What the first hop of the route ends at, as the contributing mod names it,
   * such as `"DSN: KSC"` or a relay's name. Leave it out when the mod does not
   * say; the row is then not drawn.
   */
  target?: string;
  /**
   * The reading the rate was read from, or just its grade: the reading of the
   * Topic your own mod publishes the rate on, as the contribution's `compute`
   * received it. Only a held reading changes anything, so it can be passed
   * unconditionally; while it is held the rate is drawn with the held mark.
   *
   * It only marks the entry: a figure to draw belongs in a field of its own.
   */
  held?: HeldGrade | Reading<unknown>;
}

/**
 * How strongly a Tracking Station entity is drawn when its style names no tone
 * or colour: `"faint"` is dim, `"normal"` is the default, `"bright"` stands out.
 * Useful for dimming or highlighting an entity without choosing a colour. Used
 * by the Tracking Station.
 *
 * @category Widget slots
 */
export type SystemEntityEmphasis = "faint" | "normal" | "bright";

/**
 * How a Tracking Station entity is drawn. Every field is optional.
 * Useful for making an entity read as quiet, important or alarming. Used by the
 * Tracking Station.
 *
 * @category Widget slots
 */
export interface SystemEntityStyle {
  /** Brightness and opacity; `"normal"` when absent. Sets the colour too when `tone` is absent. */
  emphasis?: SystemEntityEmphasis;
  /** Colours the entity by meaning, so the theme reaches it. Takes precedence over `emphasis` for colour. */
  tone?: AlertTone;
  /**
   * A CSS colour that overrides both of the above. Set by the widget itself,
   * for instance to show a selection; a contribution names `tone` instead.
   */
  colour?: string;
}

/**
 * Label and value rows for a Tracking Station entity, keyed by label. They are the
 * entity's accessible name, joined as `label: value`, and fall back to its `id`
 * when empty.
 * Useful for telling the operator what a selected entity is. Used by the System
 * View's info panel.
 *
 * @category Widget slots
 */
export type SystemEntityMeta = Readonly<
  Record<string, string | number | boolean>
>;

/**
 * A place on a Keplerian orbit around a named body. `epoch` and
 * `meanAnomalyAtEpoch` say where on it the entity was at one instant; the
 * widget carries it forward to the instant on screen, so a contribution never
 * advances an orbit and a stale one cannot freeze a marker.
 *
 * A shape that draws only the whole orbit may leave both out, and then marks no
 * place on the ring. A point needs both, and is not drawn without them.
 * Useful for placing a vessel or a relay on its orbit in the Tracking Station.
 *
 * @category Widget slots
 */
export interface SystemEntityOrbitPosition {
  /** Marks this position as an orbit around a body. */
  kind: "orbit";
  /** The body orbited. Matched without regard to case or surrounding space; the entity is not drawn unless this is the body the diagram is centred on. */
  parentName: string;
  /** Semi-major axis, in metres: positive on a closed orbit, negative on an open one, as the game reports it. Not drawn unless finite, and positive where the orbit is closed. */
  sma: number;
  /** Eccentricity. Above 1 is an open orbit, as on a flyby or an escape, drawn as the arc inside the parent's sphere of influence. Exactly 1 is not drawn. */
  ecc: number;
  /** Longitude of the ascending node, in degrees. */
  lan: number;
  /** Argument of periapsis, in degrees. */
  argPe: number;
  /** Inclination to the parent's reference plane, in degrees. Required: an equatorial orbit says `0`. */
  inclination: number;
  /** The UT the mean anomaly is for, in seconds. */
  epoch?: number;
  /** Mean anomaly at `epoch`, in radians. On an open orbit it is zero at periapsis and negative before it. */
  meanAnomalyAtEpoch?: number;
}

/**
 * A place given as an offset from a named body's centre, for anything that is
 * not on an orbit.
 * Useful for placing something that does not orbit in the Tracking Station.
 *
 * @category Widget slots
 */
export interface SystemEntityFixedPosition {
  /** Marks this position as a fixed offset from a body. */
  kind: "fixed";
  /** The body the offset is measured from. Matched as for {@link SystemEntityOrbitPosition.parentName}. */
  parentName: string;
  /** Offset along the parent's reference plane, in metres. */
  xMetres: number;
  /** Offset along the parent's reference plane, at right angles to `xMetres`, in metres. */
  yMetres: number;
  /** Offset out of the parent's reference plane, in metres. Required: a point in the plane says `0`. */
  zMetres: number;
}

/**
 * A place given by the body it is: the widget puts the entity where that body
 * is at the instant on screen, in whatever frame the diagram draws in, and
 * marks it held when the body's place is. The body need not orbit the body the
 * diagram is centred on.
 * Useful for putting a marker on a body without working out where it is. Used by
 * the Tracking Station.
 *
 * @category Widget slots
 */
export interface SystemEntitySubjectPosition {
  /** Marks this position as that of a subject the widget places itself. */
  kind: "subject";
  /** What is placed. */
  subject: {
    /** Marks this position as that of a subject the widget places itself. */
    kind: "body";
    /** The body's index in `trackingStation.bodies`. */
    bodyIndex: number;
  };
}

/**
 * Where a Tracking Station entity is: on an orbit, at a fixed offset from a body, or
 * where a named body is. An entity whose position holds a non-finite number is
 * not drawn.
 * Useful for saying where in the Tracking Station an entity goes.
 *
 * @category Widget slots
 */
export type SystemEntityPosition =
  | SystemEntityOrbitPosition
  | SystemEntityFixedPosition
  | SystemEntitySubjectPosition;

/**
 * What a Tracking Station entity looks like, by `kind`:
 *
 * - `"point"`: a marker of `radiusPx` screen pixels, 4 when absent
 * - `"orbit-path"`: the whole ellipse of the entity's `position`, which must be an orbit
 * - `"connection-line"`: a line from the entity's `position` to `to`
 * - `"blob"`: a disc of `radiusMetres`, which grows and shrinks with zoom
 * - `"travelling-pulse"`: a segment `segmentLengthMetres` long moving once from `position` toward `to`, its leading edge reaching `to` at UT `arriveUt` and its trailing edge clearing it at UT `clearUt`, in seconds
 *
 * Drawn back to front as orbit paths, then blobs and pulses, then lines, then
 * points, unless the entity sets `zHint`.
 * Useful for choosing whether an entity shows as a marker, an orbit, a line, a
 * disc or a moving front. Used by the Tracking Station.
 *
 * @category Widget slots
 */
export type SystemEntityShape =
  | {
      /** A dot at the position. */
      kind: "point";
      /** The dot's radius, in screen pixels. */
      radiusPx?: number;
    }
  | {
      /** The orbit's path. */
      kind: "orbit-path";
    }
  | {
      /** A line from the position to another. */
      kind: "connection-line";
      /** Where the line ends. */
      to: SystemEntityPosition;
    }
  | {
      /** A filled disc around the position. */
      kind: "blob";
      /** The disc's radius, in metres. */
      radiusMetres: number;
    }
  | {
      /** A front travelling from the position to another. */
      kind: "travelling-pulse";
      /** Where the front is heading. */
      to: SystemEntityPosition;
      /** How long the front is, in metres. */
      segmentLengthMetres: number;
      /** UT the leading edge reaches `to`, in seconds. */
      arriveUt: number;
      /** UT the trailing edge fully clears `to`, in seconds. */
      clearUt: number;
    };

/**
 * One thing drawn on the Tracking Station diagram, contributed to
 * `tracking-station.entities`: a vessel's orbit, a connection line, a marker, a
 * travelling front.
 *
 * A contribution returns plain positions and shapes; the widget projects them
 * into the frame it is drawing, at its own pan and zoom. An entity whose parent
 * is not the body the diagram is centred on is not drawn.
 * Useful for showing the operator something the stock bodies and vessels do not,
 * such as a relay link or a signal front. Used by the Tracking Station.
 *
 * @category Widget slots
 */
export interface SystemEntity {
  /** Stable id, unique across every contributor. Selection and the info panel key off it. */
  id: string;
  /** Where the entity is. */
  position: SystemEntityPosition;
  /** What is drawn there. */
  shape: SystemEntityShape;
  /** How it is drawn; `"normal"` emphasis when absent. */
  style?: SystemEntityStyle;
  /** Rows describing the entity, shown when it is selected. */
  meta?: SystemEntityMeta;
  /** The `vesselId` from `trackingStation.catalog` when the entity is a vessel, so the widget matches it to the vessel by identity. */
  vesselId?: string;
  /** Stacking order that overrides the shape's default layer; higher is in front. Ties keep contribution order. */
  zHint?: number;
  /**
   * How well the entity's place is known, when the contribution knows it is not
   * current: `"held"` draws it dimmed and dashed and says so in its name. Absent
   * is as current as a position the widget computed itself.
   */
  currency?: "held";
}

/**
 * A contact status for one vessel on the Tracking Station diagram, contributed to
 * `tracking-station.vessel-status`.
 *
 * The widget reads the entry whose `target` is the vessel it is plotting. It
 * restyles that vessel's marker and captions the diagram with the vessel's name
 * followed by `label`, lower-cased. A `"nogo"` caption is announced to
 * screen readers at once, a `"warn"` one politely, and an `"info"` one not
 * at all.
 * Useful for showing the operator that contact with a vessel is predicted,
 * overdue or lost.
 *
 * @category Widget slots
 */
export interface TrackingStationVesselStatusEntry {
  /** The vessel this entry is about: its `vesselId` from `vessel.identity`. */
  target: string;
  /** `"info"` draws the marker as predicted, `"warn"` as overdue, `"nogo"` as lost. */
  tone: AlertTone;
  /** `"observed"` for a status seen directly, which keeps the plain marker; `"reckoned"` for one inferred by a model, which applies `tone`. */
  emphasis: "observed" | "reckoned";
  /** The caption text after the vessel's name, such as `"Officially lost"`. */
  label: string;
  /** Longer detail about the status. The widget does not draw it. */
  tooltip?: string;
}

/**
 * How big a Tracking Station projection draws, by `kind`: `"auto-fit-metres"` fits
 * the drawn orbits about the frame body, for coordinates in metres centred on
 * it; `"fixed-units"` holds a half-extent of `units` in the projection's own
 * coordinates.
 * Useful for fitting the Tracking Station's picture to its frame.
 *
 * @category Widget slots
 */
export type SystemProjectionExtent =
  | {
      /** Fits the drawn orbits about the frame body, in metres. */
      kind: "auto-fit-metres";
    }
  | {
      /** Holds a fixed half-extent in the projection's own coordinates. */
      kind: "fixed-units";
      /** The half-extent. */
      units: number;
    };

/**
 * One reference frame the Tracking Station can draw its whole picture in,
 * contributed to `tracking-station.projection`. The operator picks among the entries
 * offered for the body the diagram is centred on.
 * Useful for letting the operator view the system in a frame a mod adds. Used by
 * the Tracking Station's frame picker.
 *
 * @category Widget slots
 */
export interface TrackingStationProjection {
  /** Stable id. The operator's pinned choice is saved as this. */
  id: string;
  /** What the operator reads in the frame picker. */
  label: string;
  /** The frame, resolved by the widget at the instant it draws. */
  choice: ReadFrameChoice;
  /** How big the picture is in this frame. */
  extent: SystemProjectionExtent;
  /** The `trackingStation.bodies` index of the body the diagram must be centred on for this projection to be offered. */
  frameBodyIndex: number;
}

/**
 * How alarming one kerbal's situation is, contributed to `crew-status.row-tone`.
 * Crew Status tints that kerbal's whole row by `tone`, and the first entry
 * for a name is the one drawn. Contribute nothing for a kerbal with nothing to
 * report, rather than an `"info"` entry.
 * Useful for drawing the operator's eye to a kerbal who needs attention. Used by
 * Crew Status.
 *
 * @category Widget slots
 */
export interface CrewRowToneEntry {
  /** The kerbal's name, matched to a roster row. Two kerbals aboard with the same name both take the entry, since the name is all it is matched on. */
  crewName: string;
  /** How alarming the situation is. The widget picks the colour. */
  tone: AlertTone;
  /**
   * The reading the tone was judged from, or just its grade. Only a held
   * reading changes anything, so it can be passed unconditionally. While it is
   * held the row is tinted by the grade's own severity in place of `tone`, as a
   * held badge is, so a judgement made on data that stopped arriving is never
   * shown as current.
   *
   * It only marks the entry: a figure to draw belongs in a field of its own.
   */
  held?: HeldGrade | Reading<unknown>;
}

/**
 * One screen of the Administration Building, contributed to
 * `administration-building.screens`: a tab that lists some strategy departments.
 *
 * With no entries, the widget draws every strategy in one list. With entries,
 * it draws one tab per screen, sorted by `order`, and adds an "Other" tab for
 * any strategy whose department no screen lists. The first entry for an `id` is
 * the one drawn. What a screen contains beyond its strategy cards is drawn by
 * augments on `administration-building.screen-body`, which receive the screen's `id`.
 * Useful for sorting the Administration Building's strategies into tabs by
 * department. Used by the Administration Building widget.
 *
 * @category Widget slots
 */
export interface AdministrationBuildingScreenEntry {
  /** Stable id, passed to `administration-building.screen-body` augments as `screenId`. */
  id: string;
  /** The tab's label, such as `"Programs"`. */
  label: string;
  /** Sort position, ascending; ties keep contribution order. A screen without one sorts after every screen that has one. */
  order?: number;
  /**
   * The department names whose strategies this screen lists, matched exactly
   * against each strategy's department in `career.status`. Stock KSP's
   * departments are `"Finances"`, `"Operations"`, `"Public Relations"` and
   * `"Research & Development"`; a career mod can name others. None lists
   * nothing, leaving the screen to its augments.
   */
  departments?: readonly string[];
  /**
   * `false` for a screen that exists but cannot be used yet. Its tab is still
   * drawn and can still be opened, and shows `disabledReason` instead of its
   * contents. Absent or `true` means the screen is usable.
   */
  enabled?: boolean;
  /** Why the screen cannot be used, in the operator's terms. `"Not available yet"` when absent. */
  disabledReason?: string;
  /**
   * True when the screen's `administration-building.screen-body` augment draws its own
   * controls for activating and deactivating its strategies, such as a
   * Programs tab a career mod's Uplink contributes, offering Accept and
   * Complete in place of Activate and Deactivate. The widget then draws that
   * screen's cards with no Activate or Deactivate button, and with no price or
   * commitment factor: the augment shows what its own controls cost.
   */
  drawsOwnActions?: boolean;
}

/**
 * A figure a mission log row moved, as a magnitude and its contract unit.
 * Useful for showing the operator what an event cost or paid. Carried as the
 * `amount` of a mission log event entry.
 */
export interface MissionLogAmount {
  readonly magnitude: number;
  /** The contract unit, e.g. `"funds"`, `"rep"`. */
  readonly unit: string;
}

/**
 * Whether a mission log source is recording events, is not, or cannot be read.
 * Useful for telling the operator whether an empty log means nothing happened.
 */
export type MissionLogSourceState =
  | "recording"
  | "not-recording"
  | "unreadable";

/**
 * One row of the mission log: an event at a universal time, with a label, an
 * optional detail and an optional figure it moved. Useful for showing the
 * operator what happened on a flight and when.
 */
export interface MissionLogEventEntry {
  id: string;
  /** An instant, so a UT, in seconds. */
  ut: number;
  label: string;
  detail?: string;
  /** Short chip text, e.g. "FAILURE"; upper-cased by the host, "LOG" when absent. */
  kindLabel?: string;
  /** How alarming the entry is. */
  tone?: AlertTone;
  /**
   * A figure the row moved: what a leader cost, what a contract paid in
   * reputation.
   *
   * Typed rather than formatted into `detail`, so the host renders it through
   * `Unit` and a contributor never hand-formats a quantity. A magnitude and its
   * unit rather than a `Value`, because the two sides of this mirror must
   * declare structurally identical types to merge, and a `Value` resolved
   * through two different module paths is not identical to itself. A contributor can pass a contract
   * `Value` straight in, since it already has both members.
   *
   * Singular, because no career-log row carries two figures.
   */
  amount?: MissionLogAmount;
  /**
   * The occurrence several rows belong to. Rows sharing one are marked, so a
   * failure and the launch it happened on can be seen to be the same flight.
   */
  groupId?: string;
}

/**
 * One science instrument aboard the active vessel that the Experiments widget
 * cannot see on the stock `science.instruments` list, contributed to
 * `experiments.instruments`. This is how a mod whose parts run their own
 * science module, rather than the stock one, gets its instruments listed.
 *
 * The widget groups contributed instruments under a heading naming the
 * contributing Uplink, then by `expId`, and counts them in the vessel's totals.
 * It draws a badge per flag: data, deployed, ONE-SHOT when not `rerunnable`,
 * and inoperable. Contributed rows are read-only, with no Deploy or Transmit
 * control, because those commands reach only stock science parts, and they
 * get no `experiments.instrument` augment. An entry whose `partId` is already on
 * the stock list, or already contributed, is dropped.
 *
 * All four flags are required. An instrument with no such lifecycle states it
 * plainly: a scanner that can be neither deployed nor made inoperable says
 * `false` to both and `true` to `rerunnable`.
 *
 * `reading` is required too. A contribution receives each Topic's last value
 * even after samples stop, so the flags alone cannot say whether they are
 * current; the widget marks the row held from `reading`.
 * Useful for letting the operator see and count science instruments that run on
 * a mod's own module. Used by the Experiments widget.
 *
 * @category Widget slots
 */
export interface ExperimentsInstrumentEntry {
  /** The part's flight id as a string, the same form the stock list uses. Unique across the vessel's instruments. */
  partId: string;
  /** The row's label, such as `"2HOT Thermometer"`. */
  partTitle: string;
  /** KSP experiment id, such as `"temperatureScan"`. Rows with the same id are grouped. */
  expId: string;
  /** The instrument has been deployed. */
  deployed: boolean;
  /** The instrument holds data that can be collected. */
  hasData: boolean;
  /** The instrument can be run again after it has run once. */
  rerunnable: boolean;
  /** The instrument cannot be used. */
  inoperable: boolean;
  /** The instrument runs over time once started. Omit for a one-shot instrument. */
  continuous?: boolean;
  /** A continuous instrument is switched on. */
  running?: boolean;
  /** A continuous instrument is generating science now. */
  producing?: boolean;
  /** Why a switched-on instrument is not producing, for display only. */
  runIssue?: string;
  /**
   * The reading the flags were read from, such as a processor's reading of the
   * contributor's own topic. The widget marks the row held while it is held and
   * draws it as current while it is observed.
   */
  reading: Reading<unknown>;
}

/**
 * One building of the space centre and its upgrade tiers, contributed to
 * `space-center-status.facilities`.
 *
 * Tiers are KSP's own zero-based facility levels, the same index
 * `career.status.facilities` carries. The widget adds one for display, so a
 * contributor passes the index through unchanged. Both tiers are required: a
 * building whose tier could not be read is left out, never sent at tier 0. The
 * first entry for a `facility` is the one drawn.
 * Useful for showing the operator each building's tier and upgrade price. Used
 * by Space Center Status.
 *
 * @category Widget slots
 */
export interface SpaceCenterFacilityEntry {
  /**
   * KSP's `SpaceCenterFacility` name: `"LaunchPad"`, `"Runway"`,
   * `"VehicleAssemblyBuilding"`, `"SpaceplaneHangar"`, `"MissionControl"`,
   * `"TrackingStation"`, `"Administration"`, `"ResearchAndDevelopment"` or
   * `"AstronautComplex"`. Any other name is not drawn.
   */
  facility: string;
  /** The tier the building is at, zero-based. */
  currentTier: number;
  /** The top tier's own index, so a three-tier building says 2. */
  maxTier: number;
  /**
   * The next tier's price, in funds. Absent at the top tier and when the price
   * cannot be read; either way the widget shows no price and no upgrade control.
   */
  upgradeCost?: number;
  /**
   * KSP's description of the current tier as its upgrade dialog writes it:
   * newline-separated `* Property: setting` lines. The widget lists each
   * property; a line it cannot read as one is shown as written.
   */
  currentTierText?: string;
  /** The same, for the tier an upgrade would buy. */
  nextTierText?: string;
  /**
   * The reading the tier was read from, or just its grade. Only a held reading
   * changes anything, so a contribution can pass its reading unconditionally.
   * While it is held the widget draws the tier as held, dated by the reading's
   * `asOfUt` where it has one.
   *
   * It only marks the entry: a figure to draw belongs in a field of its own.
   */
  held?: HeldGrade | Reading<unknown>;
}

// The plot SUBJECTS `packages/components` draws, declared so a contributor
// enriching one gets it as a completion and a typo fails to compile rather than
// quietly making a second plot. Same reasoning as the slot ids below, one
// registry per declaration-merge seam.
declare module "./plots" {
  interface PlotSubjectRegistry {
    /** LandingStatus's velocity-height descent corridor: speed across, height
     *  above ground up. A contribution that adds the band of the last burn that
     *  can stop the vessel, or a better terminal-velocity model, names this
     *  subject to draw onto the same plot. */
    "descent-profile": true;
    /** The terrain slice along the ground track through the predicted site. */
    "landing-cross-section": true;
    /** The top-down view around the predicted touchdown point. */
    "touchdown-site": true;
  }
}

declare module "./types" {
  interface ContributionRegistry {
    /*
     * A slot declares the entry its contributors produce, and nothing about the
     * data they read. A contribution asks for Topics through its own `deps`, any
     * Topic is valid there, and `deps` is the only thing that feeds `compute`.
     */
    /**
     * Resource meters on the Vessel Schematic's parts, such as a life-support supply
     * the stock resource list does not carry. Each entry draws as a fill bar
     * on the part and as a meter in the part's tooltip. Returns
     * {@link VesselSchematicPartMeterEntry} entries.
     */
    "vessel-schematic.part-meters": {
      entry: VesselSchematicPartMeterEntry;
    };
    /**
     * Status rows in a Vessel Schematic part's tooltip, after its resource meters, for
     * something that is not a stored resource, such as a converter's
     * efficiency. Returns {@link VesselSchematicPartMetaEntry} entries.
     */
    "vessel-schematic.part-meta": {
      entry: VesselSchematicPartMetaEntry;
    };
    /**
     * Buttons in a Vessel Schematic part's menu, after the ones the game's own part
     * window supplies, for controls the game builds only while that window is
     * open. Each entry is counted in the part's tooltip and sends its own
     * command when picked. Returns {@link VesselSchematicPartActionEntry} entries.
     */
    "vessel-schematic.part-actions": {
      entry: VesselSchematicPartActionEntry;
    };
    /**
     * Things drawn on the Tracking Station diagram, such as a relay's orbit, a
     * line between two vessels or a front crossing the system. The widget
     * places each entry at its own pan and zoom, and draws only those around
     * the body the diagram is centred on. Returns {@link SystemEntity}
     * entries.
     */
    "tracking-station.entities": {
      entry: SystemEntity;
    };
    /**
     * A contact status for the vessel the Tracking Station plots, such as that it
     * has gone silent for too long. The widget restyles the vessel's marker
     * and captions the diagram from the first entry whose `target` is that
     * vessel. Returns {@link TrackingStationVesselStatusEntry} entries.
     */
    "tracking-station.vessel-status": {
      entry: TrackingStationVesselStatusEntry;
    };
    /**
     * Reference frames the Tracking Station can draw its whole picture in, offered
     * to the operator in the frame picker for the body the diagram is centred
     * on, such as a frame that rotates with a moon. Returns
     * {@link TrackingStationProjection} entries.
     */
    "tracking-station.projection": {
      entry: TrackingStationProjection;
    };
    /**
     * Tints a whole crew row by tone; the widget picks the colour. The
     * first entry for a name wins.
     */
    "crew-status.row-tone": {
      entry: CrewRowToneEntry;
    };
    /**
     * Meters under each crew row, such as life-support levels. Set `row` to the
     * kerbal's name; an entry with no `row` is not drawn.
     */
    "crew-status.meters": {
      entry: MeterEntry;
    };
    /**
     * The data rate of each hop on the comms route CommNet Signal draws, for a
     * comms mod that models bitrate. No Topic in the core contract carries a hop's
     * rate, so the contribution reads it from a Topic of its own Uplink's. Each rate is shown
     * beside its hop, and the slowest hop is marked. The route, and so the rates, appear only
     * when the widget is large enough to draw the full path. Returns
     * {@link CommSignalHopRateEntry} entries.
     */
    "comm-signal.hop-rates": {
      entry: CommSignalHopRateEntry;
    };
    /**
     * The data rate from the craft to the command centre, and the target of the
     * first hop, as one "Data rate" and one "Target" row in CommNet Signal's
     * detail grid, for a mod that models either. Only the highest `priority`
     * band draws and the first entry of that band is used, so a comms mod that
     * models the link in detail takes the slot from one that reads a simpler
     * figure. A contribution whose `requires` Domain is absent still holds its
     * band, as for every slot. Returns {@link CommSignalLinkRateEntry} entries.
     */
    "comm-signal.link-rate": {
      entry: CommSignalLinkRateEntry;
    };
    /**
     * Figures in the stat strip above the Science Data widget's Archive table,
     * such as the science a mod has transmitted from the craft, drawn in the same
     * style as the Astronaut Complex's readouts. Returns {@link StatEntry}
     * entries.
     */
    "science-data.archive-readouts": {
      entry: StatEntry;
    };
    /**
     * Screens of the Administration Building widget, each
     * drawn as a tab listing some strategy departments. With no entries the
     * widget draws every strategy in one list. What a screen holds beyond its
     * strategy cards comes from the `administration-building.screen-body` augment slot.
     * Returns {@link AdministrationBuildingScreenEntry} entries.
     */
    "administration-building.screens": {
      entry: AdministrationBuildingScreenEntry;
    };
    /**
     * Science instruments the Experiments widget cannot find on the stock
     * list, for a mod whose parts run their own science module. The widget
     * lists them, read-only, under a heading naming your Uplink and counts
     * them in the vessel's totals. Returns {@link ExperimentsInstrumentEntry}
     * entries.
     */
    "experiments.instruments": {
      entry: ExperimentsInstrumentEntry;
    };
    /**
     * Cells in the Astronaut Complex's stat strip, after funds, hire price and
     * roster occupancy, such as how many kerbals are in training. Drawn in the
     * same row and the same style as the widget's own cells.
     */
    "astronaut-complex.readouts": {
      entry: StatEntry;
    };
    /**
     * The facility tiers the Space Center Status widget draws in its grid.
     *
     * The widget fills this slot itself, at priority 0, from `career.status`,
     * which KSP can report only in the Space Center scene. A contribution at
     * the default priority, `1`, replaces the widget's own entries, so a career
     * mod that keeps its own tier table can report tiers in every scene. The
     * buildings are KSP's nine; a contribution reports tiers for those and
     * cannot add a building of its own.
     */
    "space-center-status.facilities": {
      entry: SpaceCenterFacilityEntry;
    };
    /**
     * Badges in the screen header's status strip, drawn on the main screen and
     * on every station alike: a fact about the whole board rather than about
     * any one widget, such as the flight on screen being a simulation.
     *
     * The host draws each entry with its own `Badge`, in registration order,
     * inside a polite live region, so a badge appearing is announced. A
     * contribution that declares `requires` shows only while its Domain is
     * present, so a client whose mod is not running adds nothing.
     */
    "app.header-badges": {
      entry: BadgeEntry;
    };
  }
}
