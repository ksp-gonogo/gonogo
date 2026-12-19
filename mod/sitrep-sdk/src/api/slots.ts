// ---------------------------------------------------------------------------
// Slot-registry mirror: the `SlotRegistry` declaration-merge for every
// first-party (packages/components-owned) augment slot, carried by the sdk
// leaf itself.
//
// Why this lives HERE and not beside the widgets that own the slots: an earlier
// revision had each slot-owning
// widget carry a SECOND `declare module "@ksp-gonogo/sitrep-sdk"` block
// alongside its existing `declare module "@ksp-gonogo/core"` one (see e.g.
// GroundTrack/index.tsx). That doesn't work: TypeScript only applies ambient
// module augmentation from files that are actually part of the compiled
// PROGRAM, and a facade-sealed client (which must not import
// `@ksp-gonogo/components`) never pulls those files in: so
// `SlotProps<"ground-track.overlay">` etc. resolve to `never` for a sealed
// client, exactly the failure mode this seam exists to prevent.
//
// The fix is NOT `import type` from `@ksp-gonogo/components`, same leaf
// constraint documented at length in `./types.ts`'s header: sitrep-sdk is
// the dependency-graph LEAF (core, components, data, and sitrep-client all
// depend on the sdk already), so naming `@ksp-gonogo/components` here, even
// as a type-only import, would form a turbo `^build` cycle. Every slot
// context type below is therefore MIRRORED (duplicated), same as every
// other author-facing type in `./types.ts`: self-contained, kept honest by
// eyeball + the widget's own doc comments, not a live import.
//
// `index.ts` imports this module for its ambient side effect only (no named
// exports added to the barrel) so every consumer of the facade, sealed or
// not: gets the full merge automatically, without a per-file side-effect
// import.
//
// Scope: every slot OWNED by a `packages/components` widget. Slots owned by
// an UPLINK's own client package (SCANsat's `Scanning`, "scanning.sections"
// /".badges"; kerbcast's `CameraFeed`: "camera-feed.overlay"/".badges") are
// deliberately NOT mirrored here: mirroring them would require the sdk to
// import type shapes from an Uplink client package, which, since every
// Uplink client already depends on the sdk, would be the exact same cycle.
// Those slots stay owned/declared entirely inside the Uplink's own file
// (once sealed, its `declare module "@ksp-gonogo/sitrep-sdk"` block lives
// right there, which works fine: the owning file is always part of its OWN
// package's compiled program, so no cross-package reachability problem
// exists for a slot's OWNER, only for a FOREIGN filler, which is exactly
// the packages/components case this file solves).
// ---------------------------------------------------------------------------

import type { HeldGrade, Reading } from "../reading";

// "space-center-status.sections" / ".badges" carry no props today.

// "maneuver-planner.sections" / ".badges" carry no props today
// (ManeuverPlannerSectionsSlotProps / ManeuverPlannerBadgesSlotProps are
// both `Record<string, never>` aliases in the real widget).

// "target-picker.sections" / ".badges" carry no props today.

// "warp-control.stepper" carries no props today.

/**
 * The picture a `rendezvous.camera` augment paints behind the docking reticle:
 * the video's own size and the camera's vertical field of view.
 * Useful for placing the reticle where the camera draws the target. Passed to
 * {@link RendezvousHudContext.reportPicture} by the camera augment.
 *
 * @category Widget slots
 */
export interface RendezvousPicture {
  /** The video's own width in pixels. */
  frameWidth: number;
  /** The video's own height in pixels. */
  frameHeight: number;
  /** The camera's vertical field of view in degrees. */
  vfovDeg: number;
}

/**
 * Props passed to every `rendezvous.overlay` and `rendezvous.camera` augment.
 *
 * Both slots are drawn only at the Docking level, which the Rendezvous widget
 * moves to while docking alignment is reported and the target is close. The
 * overlay sits over the reticle box and the camera slot behind it, as the video
 * backdrop. Positions are measured in pixels from the centre of the HUD's
 * frame.
 * Useful for adding a camera feed or marks to the docking view. Used by the
 * Rendezvous widget.
 *
 * @category Widget slots
 */
export interface RendezvousHudContext {
  /** Alignment angle in degrees that reaches the edge of the reticle box. The reticle stops at the edge past it. Read it from here and never write the number in, since it can change between releases. */
  maxDeg: number;
  /**
   * The reticle's offset from the box centre, each axis from -1 to 1 unless a
   * camera reported its picture with `reportPicture`: the alignment angle
   * limited to {@link RendezvousHudContext.maxDeg} and divided by it. Positive `x` is
   * right and positive `y` is down, so a nose-up error reads as negative `y`.
   */
  reticleOffset: { x: number; y: number };
  /**
   * Pixels the reticle travels per unit of {@link RendezvousHudContext.reticleOffset}, the same on both
   * axes and measured from the centre of the HUD's frame. An overlay places a
   * marker the offset's `x` times this many pixels right of centre and its
   * `y` times this many pixels below it, as CSS
   * `calc(50% + <that many>px)` on each axis, to sit in the same space, so a
   * degree is as far across as it is down.
   */
  reticleTravelPx: number;
  /**
   * For the `rendezvous.camera` slot: report the picture the augment paints
   * with `object-fit: cover`, or `null` once it paints none. The picture holds
   * the video's own size in pixels and the camera's vertical field of view in
   * degrees. The reticle is then projected
   * through that field onto the picture as the cover crop shows it, so a target
   * at an angle lands where the camera draws it, and {@link RendezvousHudContext.reticleOffset} goes past 1
   * on an axis where the picture shows the target beyond {@link RendezvousHudContext.maxDeg}. With no
   * picture the reticle keeps a square scale and stops at {@link RendezvousHudContext.maxDeg}. An overlay
   * has no picture and never calls it.
   */
  reportPicture: (picture: RendezvousPicture | null) => void;
  /** True while the two ports face each other head-on to within about 1 degree. */
  aligned: boolean;
  /** Horizontal docking alignment angle in degrees (plain degrees, like `ay`), before any limit is applied. `undefined` while the angle is not reported. */
  ax: number | undefined;
  /** Vertical docking alignment angle in degrees, before any limit is applied. Positive is nose up. `undefined` while the angle is not reported. */
  ay: number | undefined;
  /** Distance to the target port in metres, as a plain number so a drawing needs no unit conversion. `undefined` until the position is reported. */
  distance: number | undefined;
  /** True once the active vessel's docking port is joined to the target port, from the port's state reaching pre-attached or docked. `false` while approaching or capturing, and `false` while the port state is not reported. */
  docked: boolean;
  /**
   * The ids of the targeted docking port and of the vessel it belongs to, as KSP's persistent ids, the ones
   * a camera marker names a port by. `undefined` while the port is not reported.
   * Useful for marking the target port on a camera picture.
   */
  targetPort:
    | { vesselPersistentId: number; portPersistentId: number }
    | undefined;
  /**
   * The reading `aligned`, `ax`, `ay`, {@link RendezvousHudContext.reticleOffset} and `distance` were drawn from, or just its grade. Only a held reading
   * changes anything; while it is held, draw them as held rather than as
   * current. `heldMarking` from `@ksp-gonogo/ui-kit` gives the mark and its
   * words, and says modelled where a model carried them.
   */
  held: HeldGrade | Reading<unknown> | undefined;
  /**
   * The camera the operator chose for the video backdrop in the widget's
   * settings, as the flight id KSP gives that part of the craft. `null` or `undefined` when none is chosen,
   * so the augment picks its own. The widget passes it through unread.
   */
  cameraFlightId: number | null | undefined;
  /**
   * The circle the camera picture is cut to, in pixels within the camera slot's own box, which the picture fills with `object-fit: cover`: its centre, its radius to the border's inner edge and the border's width. `undefined` while the frame is the rectangle, so an augment draws against the whole box. The widget clips the picture and everything the slot draws to the circle, so a mark drawn outside it is not seen.
   */
  pictureCircle?:
    | { cx: number; cy: number; radius: number; borderWidth: number }
    | undefined;
}

// "comm-signal.sections" / ".badges" carry no props today.

/**
 * The deploy or activation state of one part module, as the vessel schematic carries it
 * on {@link VesselSchematicPart.partState}.
 * Useful for showing whether a part's module is deployed or active. Used by the
 * Vessel Schematic.
 *
 * @category Widget slots
 */
export interface VesselSchematicPartStateModule {
  /** Which kind of module this is. */
  type:
    | "solarPanel"
    | "radiator"
    | "antenna"
    | "parachute"
    | "engine"
    | "drill"
    | "cargoBay"
    | "landingGear";
  /**
   * The module's state. Parts that deploy report `"extended"`, `"retracted"`,
   * `"deploying"` or `"retracting"`. Parachutes report `"stowed"`, `"armed"`,
   * `"extended"` or `"broken"`. Engines and drills report `"active"` or
   * `"inactive"`. `"unknown"` when KSP's own state does not map to one of these.
   */
  state: string;
  /** Solar panels only: true while the panel is turning to follow the sun. */
  tracking?: boolean;
  /** Engines only: present and true while the engine has flamed out. */
  flameout?: boolean;
}

/**
 * The shape the vessel schematic draws a part as. Every part that is none of the named
 * kinds is `"other"`.
 * Useful for telling the operator what kind of part each shape stands for. Used
 * by the Vessel Schematic.
 *
 * @category Widget slots
 */
export type VesselSchematicPartType =
  | "engine"
  | "booster"
  | "tank"
  | "decoupler"
  | "nose-cone"
  | "fin"
  | "rcs"
  | "capsule"
  | "solar"
  | "parachute"
  | "wheel"
  | "gear"
  | "fairing"
  | "clamp"
  | "fuel-line"
  | "docking-port"
  | "strut"
  | "other";

/**
 * One part of the active vessel as the vessel schematic lays it out: the vessel's
 * structure plus whatever live readings have arrived for the part.
 *
 * The diagram is a side view. `lat` runs across the screen and `axial` runs up
 * it along the vessel's long axis, both in metres from the vessel's own origin.
 * The optional fields are live readings and are absent until they arrive.
 * Useful for telling the operator what each part of the vessel is and how it is
 * doing. Used by the Vessel Schematic.
 *
 * @category Widget slots
 */
export interface VesselSchematicPart {
  /** KSP's flight id for the part, unique within the vessel. */
  flightId: number;
  /** The flight id of the part this one is attached to. `null` for the root part. */
  parentFlightId: number | null;
  /** KSP's internal part name, such as `"liquidEngine"`. */
  name: string;
  /** The part's display title, such as `"LV-T45 \"Swivel\" Liquid Fuel Engine"`. */
  title: string;
  /** The shape the diagram draws this part as. */
  type: VesselSchematicPartType;
  /** Position across the diagram, in metres. */
  lat: number;
  /** Position along the vessel's long axis, in metres. Positive is up the screen. */
  axial: number;
  /** Position on the axis the side view flattens, in metres. Not drawn; parts are painted back to front by it. */
  depth: number;
  /** The part's rotation on screen, in radians counter-clockwise. 0 when KSP reports no orientation. */
  rotationRad: number;
  /** The part's bounding box size in metres, on the part's own three axes. */
  size: { x: number; y: number; z: number };
  /** Half the part's extent across the diagram, in metres. */
  latHalfExtent: number;
  /** Half the part's extent along the long axis, in metres. */
  axialHalfExtent: number;
  /** The part's dry mass in tonnes, without resources. Null when it could not be read. */
  dryMass: number | null;
  /** The stage the part activates in, as KSP numbers stages (`Part.inverseStage`). Null when it could not be read. */
  stage: number | null;
  /** The part's maximum internal temperature in kelvin, from its configuration. Null when it could not be read. */
  maxTemp: number | null;
  /** Current internal temperature in kelvin. Absent until thermal readings arrive. */
  temperatureK?: number;
  /** Current maximum internal temperature in kelvin. Absent until thermal readings arrive, null when the limit could not be read. */
  maxTemperatureK?: number | null;
  /** Resources the part holds, one entry each: the resource name, then the amount held, then the capacity, in the resource's own units. */
  resources?: { n: string; a: number; c: number }[];
  /** Whether the part produces or consumes electric charge. `null` when it has no electric charge flow. */
  ecFlowSign?: "producer" | "consumer" | null;
  /** For a fuel line, the flight id of the part it feeds. */
  fuelLineTarget?: number | null;
  /**
   * The state of each module that deploys or activates. Empty when the part has
   * none. Absent before part states arrive, which means unknown rather than all
   * retracted.
   */
  partState?: VesselSchematicPartStateModule[];
}

/**
 * The area the vessel covers in the vessel schematic's metre space, which the diagram
 * fits to its canvas.
 * Useful for placing an overlay on the Vessel Schematic's diagram.
 *
 * @category Widget slots
 */
export interface VesselSchematicBounds {
  /** Centre across the diagram, in metres, on the same axis as {@link VesselSchematicPart.lat}. */
  cx: number;
  /** Centre along the long axis, in metres, on the same axis as {@link VesselSchematicPart.axial}. */
  cy: number;
  /** Width across the diagram, in metres. */
  w: number;
  /** Height along the long axis, in metres. */
  h: number;
}

/**
 * Props passed to every `vessel-schematic.overlay` augment: a layer over the ship
 * map's part diagram, with the parts and the projection the diagram fits them
 * with.
 *
 * Project a part at metre position `(lat, axial)` to overlay pixels with
 * `x = width / 2 + (lat - bounds.cx) * baseScale` and
 * `y = height / 2 - (axial - bounds.cy) * baseScale`. This is the diagram before
 * the operator zooms or pans it. To keep a mark on its part while the operator
 * moves the diagram, apply `camera` to the result:
 * `x * camera.zoom + camera.panX` and `y * camera.zoom + camera.panY`. Use the
 * `vessel-schematic.part-meters` contribution for something tied to one part. The slot
 * is not drawn until the vessel has parts.
 * Useful for marking something that belongs to the whole diagram rather than to
 * one part. Used by the Vessel Schematic.
 *
 * @category Widget slots
 */
export interface VesselSchematicOverlayContext {
  /** Every part of the active vessel, laid out in metres. */
  parts: readonly VesselSchematicPart[];
  /** Overlay width in pixels, the same as the diagram canvas. */
  width: number;
  /** Overlay height in pixels, the same as the diagram canvas. */
  height: number;
  /** The area the vessel covers, in metres. */
  bounds: VesselSchematicBounds;
  /** Pixels per metre at which the whole vessel fits the canvas. */
  baseScale: number;
  /** Margin in pixels the diagram leaves around the fitted vessel. */
  padding: number;
  /**
   * The zoom and pan the operator has given the diagram, applied to a fitted
   * pixel position as `position * zoom + pan`. Absent where the diagram cannot
   * be zoomed or panned.
   */
  camera?: { zoom: number; panX: number; panY: number };
  /**
   * Places a point given in the vessel's own frame, in metres, on the diagram:
   * the position across the diagram (`lat`) and along the long axis
   * (`axial`) a part at that point would have, in the same metres as `parts`.
   * Useful for marking a place that is not a part, such as the centre of
   * mass. Present whenever the diagram has parts to place it among.
   */
  project?: (point: { x: number; y: number; z: number }) => {
    lat: number;
    axial: number;
  };
  /**
   * The reading each part's live fields (temperatures, resources, electric charge flow and part states) were drawn from, or just its grade. Only a held reading
   * changes anything; while it is held, draw them as held rather than as
   * current. `heldMarking` from `@ksp-gonogo/ui-kit` gives the mark and its
   * words, and says modelled where a model carried them.
   */
  held: HeldGrade | Reading<unknown> | undefined;
}

/**
 * Props passed to every `crew-status.row-badges` augment, once for each kerbal
 * aboard the active vessel. The augment draws inline badges at the end of that
 * kerbal's row.
 * Useful for marking a kerbal's row with a short status. Used by Crew Status.
 *
 * @category Widget slots
 */
export interface CrewBadgeContext {
  /** The kerbal's name, as KSP's crew roster writes it. */
  crewName: string;
  /** The kerbal's position in the vessel's crew list, from 0. Tells two kerbals with the same name apart. */
  crewIndex: number;
}

/**
 * Props passed to every `crew-status.avatar` augment, once for each kerbal
 * aboard the active vessel. The augment fills a square cell at the start of
 * that kerbal's row. The cell is reserved only while an augment is bound, and
 * stays blank when the augment draws nothing.
 * Useful for showing the operator a picture of each kerbal aboard. Used by Crew
 * Status.
 *
 * @category Widget slots
 */
export interface CrewAvatarContext {
  /** The kerbal's name, as KSP's crew roster writes it. */
  crewName: string;
  /** The kerbal's position in the vessel's crew list, from 0. Tells two kerbals with the same name apart. */
  crewIndex: number;
}

/**
 * Props passed to every `astronaut-complex.crew` and
 * `astronaut-complex.crew-badge` augment, once for each kerbal card in the
 * Astronaut Complex's Applicants and Active lists.
 *
 * `astronaut-complex.crew` draws at the foot of the card, for detail your
 * Uplink holds about that kerbal, such as a date. `astronaut-complex.crew-badge`
 * draws in the card's top-right corner, for a short mark read with the name,
 * such as a state of your own that KSP's roster does not know.
 * Useful for showing the operator what an Uplink knows about a kerbal, on the
 * card the Astronaut Complex draws for them.
 *
 * @category Widget slots
 */
export interface AstronautComplexCrewContext {
  /** The kerbal's name, as KSP's crew roster writes it. Join your own crew data on it. */
  kerbalName: string;
  /** The kerbal's standing, as the number of a `CrewStanding` member: compare it with `CrewStanding.Available` and the rest. `CrewStanding.Applicant` for an applicant. `null` when the roster did not report one. */
  standing: number | null;
  /** True for a candidate in the Applicants list, false for a kerbal already on the roster. */
  isApplicant: boolean;
}

/**
 * Props passed to every `launch-director.preflight` augment: the launch the
 * operator is setting up in the Launch & Recovery widget. The slot draws once, below
 * the list of pads, which the widget shows only outside a flight.
 * Useful for showing the operator a check on the launch they are setting up.
 * Used by the Launch & Recovery widget.
 *
 * @category Widget slots
 */
export interface LaunchDirectorSlotContext {
  /** The current KSP scene, such as `"SpaceCenter"`. `undefined` until the scene is reported. */
  scene: string | undefined;
  /** The name of the saved craft the operator has picked. `null` when none is picked. */
  selectedShip: string | null;
  /** The internal name of the launch site the operator has open, such as `"LaunchPad"`. An empty string when no sites are reported. */
  selectedSite: string;
  /** The names of the kerbals the operator has picked to fly. */
  selectedCrew: string[];
  /** The career's funds. `undefined` when the save has no funds or they are not yet reported. */
  funds: number | undefined;
}

/**
 * Props passed to every `launch-director.pad` augment, once for each launch
 * site in the Launch & Recovery widget's pad list. Use it to say something about one
 * pad from its own row, such as that a launch complex your Uplink tracks is
 * busy.
 * Useful for telling the operator the state of a launch site before they choose
 * it. Used by the Launch & Recovery widget.
 *
 * @category Widget slots
 */
export interface LaunchDirectorPadContext {
  /** KSP's internal name for the site, such as `"LaunchPad"`. Stable; join your own pad data on it. */
  siteName: string;
  /** The site's display name, as the row shows it. */
  displayName: string;
  /** The editor that builds for this site, as a {@link KspEditorFacility} member's name: `"VAB"` for a launch pad, `"SPH"` for a runway, `"None"` where the game records neither. */
  editorFacility: string;
  /** Whether a vessel is standing on the site. `null` when the site does not report it. */
  occupied: boolean | null;
  /** The name of the vessel standing on the site. `null` when none is reported. */
  occupantName: string | null;
  /** True for the site the operator has open, so an augment can draw more for it. */
  expanded: boolean;
  /** The career's funds. `undefined` when the save has no funds or they are not yet reported. */
  funds: number | undefined;
}

/**
 * Where an objective stands. The Objectives widget draws each with its own
 * mark: `"pending"` is not yet met, `"active"` is under way, `"reached"` is met
 * and `"failed"` can no longer be met.
 * Useful for showing the operator whether an objective is met. Used by the
 * Objectives widget.
 *
 * @category Widget slots
 */
export type ObjectiveSlotState = "pending" | "active" | "reached" | "failed";

/**
 * One objective, as an `objectives.source` augment passes it to the
 * Objectives widget's `Section`.
 * Useful for showing the operator one objective and where it stands. Used by the
 * Objectives widget.
 *
 * @category Widget slots
 */
export interface ObjectiveSlotItem {
  /** Unique across every source; the row's key. */
  id: string;
  /** What the objective asks for, drawn as the row's title. */
  title: string;
  /** Further detail, drawn under the title when present. */
  description?: string;
  /** Where the objective stands. */
  state: ObjectiveSlotState;
  /** The mission or contract the objective belongs to, drawn beside the title. */
  source: string;
  /** True for an objective that is not required. The widget marks it "(optional)". */
  optional?: boolean;
  /** The id of the contract this objective is part of, when it is one. The widget draws nothing from it; your own `renderAlarm` can read it. */
  contractId?: string;
  /** How many objectives it is nested under, so a sub-objective draws indented beneath its parent. Absent for a top-level objective. */
  depth?: number;
  /**
   * Set on one objective of a contract a vessel has completed and the home
   * command has not yet heard of: the widget adds "complete" and when home
   * hears to that objective's contract line. Absent otherwise, and always
   * absent at the home command.
   */
  awaitingHome?: ObjectiveSlotAwaitingHome;
}

/**
 * A contract whose objectives a vessel has all met while the home command has
 * not yet heard, and how long until it does. Useful for showing an operator
 * nearer a vessel than home that a contract is done there. Used by the
 * Objectives widget.
 *
 * @category Widget slots
 */
export interface ObjectiveSlotAwaitingHome {
  /** Seconds until word of the last change reaches home, or null while a vessel it waits on has no route home. */
  homeHearsInSeconds: number | null;
}

/**
 * The props of the `Section` an `objectives.source` augment renders: one
 * source's objectives. The widget draws nothing for a section with no items.
 * Useful for grouping one source's objectives under a heading. Used by the
 * Objectives widget.
 *
 * @category Widget slots
 */
export interface ObjectiveSlotSection {
  /** The source's objectives, in the order they are drawn. */
  items: ObjectiveSlotItem[];
  /** Draws a control at the end of an item's row, such as a button that sets an alarm for it. Return `null` for an item that has none. */
  renderAlarm?: (item: ObjectiveSlotItem) => import("react").ReactNode;
  /** The reading the items come from, or its held grade. While it is held, each item's state is drawn with the held square. */
  held?: HeldGrade | Reading<unknown>;
}

/**
 * Props passed to every `objectives.source` augment. The Objectives widget has
 * no objectives of its own: every source, the built-in contract parameters
 * included, is an augment that renders `<Section items={...} />` with its
 * objectives, and the widget draws them all the same way.
 * Useful for adding a source of objectives to the Objectives widget.
 *
 * @category Widget slots
 */
export interface ObjectiveSourceContext {
  /** The component to render your objectives through. It takes an {@link ObjectiveSlotSection}: the `items` to draw and an optional `renderAlarm`. */
  Section: import("react").ComponentType<ObjectiveSlotSection>;
}

/**
 * Props passed to every `administration-building.screen-body` augment: the body of one
 * Administration Building screen, drawn below the strategy cards the screen
 * lists. Screens come from the `administration-building.screens` contribution slot, and the
 * slot is drawn only on a screen that is open for use.
 * Useful for drawing a screen's own controls, such as accepting a program. Used
 * by the Administration Building widget.
 *
 * @category Widget slots
 */
export interface AdministrationBuildingScreenBodyContext {
  /** The `id` of the screen being drawn, as its `administration-building.screens` entry gave it. An augment bound to more than one screen branches on it. */
  screenId: string;
}

/**
 * The name of an action group: one of the eight stock names, or any other
 * string for a custom group.
 * Useful for telling an augment which group its widget controls. Carried by
 * {@link ActionGroupSlotContext}.
 *
 * @category Widget slots
 */
export type ActionGroupSlotId =
  | "SAS"
  | "RCS"
  | "Light"
  | "Gear"
  | "Brake"
  | "Abort"
  | "Precision Control"
  | "Stage"
  | (string & {});

/**
 * Props passed to every `action-group.subsystem` augment: the one action group
 * an Action Group widget controls, and its current state. The slot draws below
 * the group's toggle.
 * Useful for showing the operator how a subsystem relates to the group that
 * controls it. Used by the Action Group widget.
 *
 * @category Widget slots
 */
export interface ActionGroupSlotContext {
  /**
   * The group's name: one of the stock names such as `"SAS"` or `"Gear"`, or
   * for a custom group the name the mod reports for it, `"AG1"` to `"AG10"`
   * when it reports none. Two custom groups can share a name, and a name the
   * mod reports is the operator's to change, so match a stock name or key a
   * custom group on something you know about the craft.
   */
  groupId: ActionGroupSlotId;
  /** The label the widget shows: the operator's own label when set, otherwise the group's name. */
  label: string;
  /**
   * The group's state: `true` or `false` for a group that toggles, a number for
   * a group that reports one, such as Stage. `null` when the state is reported
   * but cannot be read, `undefined` before it arrives.
   */
  value: unknown;
  /** The state as the widget writes it: `"ON"`, `"OFF"`, the number as text, or the null placeholder while `value` is `null` or `undefined`. */
  stateLabel: string;
  /**
   * The reading `value` and `stateLabel` were drawn from, or just its grade. Only a held reading
   * changes anything; while it is held, draw them as held rather than as
   * current. `heldMarking` from `@ksp-gonogo/ui-kit` gives the mark and its
   * words, and says modelled where a model carried them.
   */
  held: HeldGrade | Reading<unknown> | undefined;
}

/**
 * Props passed to every `tracking-station.overlay` augment: a layer over the System
 * View diagram, with the scale the diagram draws at.
 *
 * Draw in a `width` by `height` origin-centred viewBox, and put every point
 * through {@link SystemOverlayContext.place}: it lands where the bodies do in whatever frame the diagram
 * is drawn in, and follows the diagram's pan and zoom, so an overlay drawn this
 * way moves with it. Only in the plain inertial frame is `d` metres from the
 * body the diagram is centred on simply `d * plotScale` SVG units from
 * `center`; in a frame that turns or pulsates it is not. The layer passes pointer events through to the diagram, so an
 * element that needs clicks turns them back on itself.
 * Useful for marking the system diagram with something that moves with the
 * bodies. Used by the Tracking Station.
 *
 * @category Widget slots
 */
export interface SystemOverlayContext {
  /** The name of the body the diagram is centred on. */
  parentName: string;
  /** Diagram width in pixels. The SVG runs from `-width / 2` to `width / 2`. */
  width: number;
  /** Diagram height in pixels. The SVG runs from `-height / 2` to `height / 2`. */
  height: number;
  /** SVG units per metre, at the diagram's current zoom. */
  plotScale: number;
  /** Where the centre body is drawn, in SVG units, after the diagram's pan: the origin until it is panned. */
  center: { x: number; y: number };
  /**
   * Where a point lands in the frame the diagram is drawn in, in SVG units, at
   * the diagram's pan and zoom. Pass metres from the centre body in the
   * catalogue's axes: it turns with a rotating frame and drops the depth a flat
   * picture has no place for, so an overlay lands where the bodies do.
   */
  place: (
    metres: readonly [number, number, number],
  ) => readonly [number, number];
  /** The name of the frame the diagram is drawn in, such as `"Kerbin-Centred Inertial"`. */
  frame: string;
}

// "tracking-station.actions" carries no props today.

/**
 * Props passed to every `ground-track.overlay` augment: a layer over the Ground Track widget's
 * canvases, with the projection the map draws with.
 *
 * The map is an equirectangular world image, `worldW` by `worldH` pixels, seen
 * through a camera the operator can pan and zoom. The project function applies
 * the whole chain; the camera and world size are there for an augment building
 * its own transform. A world point `(wx, wy)` lands at
 * `x = (wx - camera.panX) * camera.zoom + width / 2` and
 * `y = (wy - camera.panY) * camera.zoom + height / 2`.
 * Useful for marking positions on the map, such as a waypoint. Used by the Ground Track
 * widget.
 *
 * @category Widget slots
 * @categoryDescription Widget slots
 * The slots each core widget opens to Uplinks, and what each one passes in or
 * expects back: the context an augment is drawn with, and the entry a
 * contribution supplies. Find the widget you want to extend here.
 */
export interface MapOverlayContext {
  /** Overlay width in pixels, the same as the map area. */
  width: number;
  /** Overlay height in pixels, the same as the map area. */
  height: number;
  /** The live camera: `zoom` is screen pixels per world pixel, and `panX` and `panY` are the world point at the centre of the map area. */
  camera: { zoom: number; panX: number; panY: number };
  /**
   * Width of the world image in world pixels, spanning 360 degrees of
   * longitude. The map repeats east and west, one world every
   * `worldW * camera.zoom` overlay pixels, so panning never reaches an edge.
   */
  worldW: number;
  /** Height of the world image in world pixels, spanning 180 degrees of latitude. */
  worldH: number;
  /** The name of the body the map shows, such as `"Kerbin"`: the same string a `ground-track.base` augment is given as `bodyId`. It can differ from the active vessel's body when the operator picks another. `undefined` while none is known. */
  bodyName: string | undefined;
  /** The mapped body's radius in metres. `undefined` while it is not known. */
  bodyRadius: number | undefined;
  /**
   * Returns the overlay pixel for a latitude and longitude in degrees, through
   * the same projection the map is drawn with. Latitude runs from -90 at the
   * south pole to 90 at the north, and is held to that range. Longitude is
   * degrees east and may be given as -180 to 180 or 0 to 360: it is wrapped.
   *
   * The point is placed in the repeat of the world nearest the centre of the
   * view, so a single mark is always where the operator is looking. To draw a
   * mark in every repeat in view, or a line that crosses the antimeridian,
   * use `repeatsInView` and `wrapPathInView` from `@ksp-gonogo/ui-kit` with the
   * repeat width above.
   */
  project: (lat: number, lon: number) => { x: number; y: number };
  /** The active vessel's latitude in degrees. `undefined` without a position, or when the map shows another body. */
  vesselLat: number | undefined;
  /** The active vessel's longitude in degrees. `undefined` without a position, or when the map shows another body. */
  vesselLon: number | undefined;
  /**
   * The reading `vesselLat` and `vesselLon` were drawn from, or just its grade. Only a held reading
   * changes anything; while it is held, draw them as held rather than as
   * current. `heldMarking` from `@ksp-gonogo/ui-kit` gives the mark and its
   * words, and says modelled where a model carried them.
   */
  held: HeldGrade | Reading<unknown> | undefined;
}

/**
 * What the Ground Track widget is showing, read with `useWidgetScope("ground-track")` from
 * `@ksp-gonogo/ui-kit`.
 * Useful for letting an augment follow the body the operator is looking at. Used
 * by the Ground Track widget.
 *
 * @category Widget slots
 */
export interface GroundTrackScope {
  /** The name of the body the map shows, such as `"Kerbin"`: the same string a `ground-track.base` augment is given as `bodyId`. It can differ from the active vessel's body when the operator picks another. `undefined` while none is known. */
  bodyName: string | undefined;
}

/**
 * How much of the mapped body's surface is revealed, combined from every
 * registered coverage source, such as scanner coverage. A `ground-track.base`
 * augment reads it to paint only what has been revealed.
 * Useful for painting only the ground the operator has revealed.
 *
 * @category Widget slots
 */
export interface MapCoverageGate {
  /** One byte per cell, row by row, `width` by `height`: 0 is hidden and 255 fully revealed. `null` until coverage has been read. */
  data: Uint8Array | null;
  /** Goes up by one each time `data` changes. */
  version: number;
  /** Cells across `data`, spanning 360 degrees of longitude. */
  width: number;
  /** Cells down `data`, spanning 180 degrees of latitude. */
  height: number;
  /** True when a coverage source is registered and its coverage can be read. False means paint everything, not nothing. */
  hasAnySource: boolean;
}

/**
 * Props passed to every `ground-track.base` augment: the base surface of the Ground Track
 * widget, under every other layer.
 *
 * Any number of augments can fill this slot at once. Each hands back a canvas
 * through `onLayer`, and the map stretches it over the whole world image, so
 * the canvas is an equirectangular picture of the whole body: its left edge
 * is longitude -180 and its right edge 180, its top edge the north pole and
 * its bottom edge the south. Canvases are drawn in order over the stock
 * texture, and transparent pixels show what is beneath. An augment that declares `suppressesVanillaBase` removes the stock
 * texture.
 * Useful for painting the body's surface with data such as coverage or terrain.
 * Used by the Ground Track widget.
 *
 * @category Widget slots
 */
export interface MapBaseLayerContext {
  /** The name of the body the map shows, such as `"Kerbin"`: the same string a `ground-track.overlay` augment is given as `bodyName`. It can differ from the active vessel's body when the operator picks another. `undefined` while none is known. */
  bodyId: string | undefined;
  /** Width of the map area in pixels. */
  width: number;
  /** Height of the map area in pixels. */
  height: number;
  /** Each augment's settings on this widget, keyed by augment id. Read your own with `augmentSettings[yourId]`; its `show` is `false` when the operator hid your layer. */
  augmentSettings: Record<string, Record<string, unknown>> | undefined;
  /** How much of the body is revealed. */
  coverageGate: MapCoverageGate;
  /**
   * Hands the map a new canvas, or `null` to withdraw yours. Pass your
   * augment's own id first, since several augments can each hold a canvas.
   * Call it again with a higher `version` whenever the canvas changes.
   */
  onLayer: (
    id: string,
    canvas: HTMLCanvasElement | null,
    version: number,
  ) => void;
}

/** Whether a node of the technology tree can be researched yet, for showing the operator its standing. */
export type TechNodeSlotState = "Available" | "Researchable" | "Unavailable";

/** One part a technology tree node unlocks, for showing the operator what research buys. */
export interface TechSlotPart {
  name: string;
  title: string;
  manufacturer: string;
  category: string;
  entryCost: number;
  purchased: boolean;
}

/** One node of the technology tree with its science cost and parts, for showing the operator what it would take to research. */
export interface TechSlotNode {
  id: string;
  title: string;
  description: string;
  scienceCost: number;
  state: TechNodeSlotState;
  parents: string[];
  parts: TechSlotPart[];
}

/**
 * Props passed to every `science-data.aboard-row` augment, once for each
 * science subject on the Science Data widget's Aboard tab. The augment draws
 * under that subject's row, and reads its own data for it. A subject can have a
 * data file and a sample aboard at once; the augment is still rendered once
 * for the subject, not once for each.
 * Useful for adding detail under a subject's row. Used by the Science Data
 * widget.
 *
 * @category Widget slots
 */
export interface ScienceDataAboardRowContext {
  /** KSP's science subject id, such as `"crewReport@KerbinSrfLandedLaunchPad"`. Join your own science data on it. */
  subjectId: string;
}

//
// `landing-status.envelope` is GONE, and it is worth saying why rather than
// leaving a hole. It was an overlay slot handing a guest a projection function,
// a coordinate space and the host's own descent integrator, and the host drew
// its curve, its wash and its marks through geometry that slot could not reach.
// The descent profile is a whole contributed PLOT now, on the app-wide `plots`
// slot (see `./plots.ts`), and this widget's own is one of them: it arranges
// what it is handed and owns no projection a contributor cannot reach. What the
// guest lost was pixels; what it gained is that there is no host privilege left
// to out-draw it with.

/**
 * Props passed to every `orbit-view.overlay` augment: a layer over the Orbit
 * View diagram, with the active vessel's orbit.
 *
 * The diagram is centred on the body the vessel orbits. Every field is a plain
 * number in the unit its line names, not a `Value`. Distances are metres from
 * the body's centre. Before rotating by `argPe`, positive x runs along the
 * line of apsides towards periapsis and positive y is up. The slot is drawn only
 * while there is an orbit.
 * Useful for marking points on the vessel's orbit. Used by the Orbit View.
 *
 * @category Widget slots
 */
export interface OrbitOverlayContext {
  /** Semi-major axis in metres. */
  sma: number;
  /** Eccentricity. 1 or more on an escape trajectory. */
  ecc: number;
  /** Apoapsis distance from the body's centre, in metres. `undefined` on an escape trajectory, which has none. */
  apoapsis?: number;
  /** Periapsis distance from the body's centre, in metres. */
  periapsis: number;
  /** Argument of periapsis in degrees, which turns the orbit in its plane. Always present, since an orbit with no argument of periapsis draws no overlay. */
  argPe: number;
  /** The vessel's true anomaly in degrees. */
  trueAnomaly: number;
  /** The body's radius in metres. Absent while it is not known. */
  bodyRadius?: number;
  /** Where the body is drawn: always `{ x: 0, y: 0 }`, the point every distance here is measured from. */
  center: { x: number; y: number };
  /** The distance from the centre to the edge of the visible diagram, in metres: the apoapsis, or a multiple of the periapsis on an escape trajectory. */
  scale: number;
  /**
   * The reading the orbit's elements, apsides and `trueAnomaly` were drawn from, or just its grade. Only a held reading
   * changes anything; while it is held, draw them as held rather than as
   * current. `heldMarking` from `@ksp-gonogo/ui-kit` gives the mark and its
   * words, and says modelled where a model carried them.
   */
  held: HeldGrade | Reading<unknown> | undefined;
}

// "navball.badges" carries no props today.

/**
 * One stock science instrument aboard the active vessel, as the Experiments
 * widget draws its row. Useful for showing the operator which instruments can
 * run and hold data. Passed to augments in
 * {@link ExperimentsInstrumentSlotContext}.
 *
 * @category Widget slots
 */
export interface ExperimentsInstrument {
  /** The part's flight id as a string. The Deploy and Transmit commands take it. */
  partId: string;
  /** The part's display title, such as `"2HOT Thermometer"`. */
  partTitle: string;
  /** KSP's experiment id, such as `"temperatureScan"`. The widget lists it under its part. */
  expId: string;
  /** True once the experiment has been run. */
  deployed: boolean;
  /** True while the instrument holds data that can be collected. */
  hasData: boolean;
  /** True when the experiment can be run again without being reset. */
  rerunnable: boolean;
  /** True when the instrument cannot run again until it is reset. */
  inoperable: boolean;
  /** True when the instrument runs over time once started, and has Start and Stop instead of Deploy and Transmit. Absent where the mod did not say. */
  continuous?: boolean;
  /** True while a continuous instrument is switched on. Absent where the mod did not say. */
  running?: boolean;
  /** True while a continuous instrument is generating science, which a running instrument may not be. Absent where the mod did not say. */
  producing?: boolean;
  /** Why a switched-on instrument is not producing, as the mod wrote it. For display only, never to branch on. */
  runIssue?: string;
}

/**
 * Props passed to every `experiments.instrument` augment, once for each stock
 * instrument row in the Experiments widget. The augment draws inside the
 * instrument's card, after its facts line, so render inline content such as a
 * line of text or a small cluster, never a list item. Instruments that come
 * from the `experiments.instruments` contribution slot get no augment.
 * Useful for adding a line of detail to an instrument's card. Used by the
 * Experiments widget.
 *
 * @category Widget slots
 */
export interface ExperimentsInstrumentSlotContext {
  /** The instrument whose card this sits in. */
  instrument: ExperimentsInstrument;
}

/**
 * One deployed science experiment, as the Deployed Science widget draws its
 * card. Useful for showing the operator how much science an experiment has
 * collected and sent, and how much data it is holding that has not got home.
 *
 * Each science figure is `null` when the mod does not report it, rather than
 * 0, because 0 is a real reading: a newly placed experiment reports 0%. Branch
 * on the `null` rather than drawing it.
 *
 * @category Widget slots
 */
export interface DeployedScienceExperiment {
  /** The experiment's position in its station's list. Only for use as a key. */
  partId: number;
  /** KSP's experiment id, or a made-up id unique within the station when the mod reports none. */
  id: string;
  /** The part's name, or the experiment id when there is none. */
  name: string;
  /** The science the experiment is worth in total. `null` when not reported. */
  total: number | null;
  /** The most science the experiment can collect. `null` when not reported. */
  limit: number | null;
  /** How far collection has got, from 0 to 1. `null` when not reported. */
  progress: number | null;
  /** Data the experiment holds that has not been sent home, in Mits. `null` when not reported, and 0 is a real empty store. */
  backlog: number | null;
  /** True when the experiment has finished with data still stored, which stays until a kerbal retrieves it. `null` when not reported. */
  stranded: boolean | null;
  /** Science already transmitted. `null` when either figure it comes from is not reported. */
  transmitted: number | null;
  /** True while collection is under 100%. `null` when progress is not reported. */
  collecting: boolean | null;
  /** Whether the experiment is switched on. `null` when not reported, which is not the same as off. */
  enabled: boolean | null;
  /** Why an experiment that is off is off, where the game's own state says: it finished, or its situation is not one it can run in. `unknown` is off with neither cause, and does not say who switched it. `null` while on or when not reported. */
  offReason: "completed" | "invalid-situation" | "unknown" | null;
}

/**
 * Props passed to every `deployed-science.experiment` augment, once for each
 * experiment card in the Deployed Science widget.
 * Useful for adding detail to a deployed experiment's card. Used by the Deployed
 * Science widget.
 *
 * @category Widget slots
 */
export interface DeployedExperimentContext {
  /** The experiment this card shows. */
  experiment: DeployedScienceExperiment;
  /** The name of the body the experiment's station stands on. An empty string when not reported. */
  body: string;
  /**
   * The reading the experiment's figures were drawn from, or just its grade. Only a held reading
   * changes anything; while it is held, draw them as held rather than as
   * current. `heldMarking` from `@ksp-gonogo/ui-kit` gives the mark and its
   * words, and says modelled where a model carried them.
   */
  held: HeldGrade | Reading<unknown> | undefined;
}

// "deployed-science.badges" carries no props today.

// "fuel-status.sections" / ".badges" carry no props today.

/**
 * What the Power Systems widget is showing, read with
 * `useWidgetScope("power-systems")` from `@ksp-gonogo/ui-kit`.
 * Useful for showing figures for the resource the operator picked. Used by the
 * Power Systems widget.
 *
 * @category Widget slots
 */
export interface PowerSystemsScope {
  /**
   * The resource the operator has picked, such as `"ElectricCharge"`. Read it
   * to show an augment's figures for the same resource.
   */
  resource: string;
}

/**
 * Props passed to every `vessel-catalog.updates` augment, once for each craft in
 * the Vessel Catalog. The augment draws a line under the craft's name, for
 * something such as a health or alarm note, and the line takes no room when it
 * draws nothing.
 * Useful for noting something about a craft in the roster. Used by the Fleet
 * Roster.
 *
 * @category Widget slots
 */
export interface VesselCatalogUpdatesContext {
  /** The craft's vessel id, as `trackingStation.catalog` carries it. */
  vesselId: string;
  /** The craft's name. */
  vesselName: string;
  /** The name of the body the craft is at. An empty string when not known. */
  body: string;
  /** True when the roster is too narrow for a detail line, so the augment should draw a badge and nothing more. */
  compact: boolean;
}

// The merge itself: every first-party (packages/components-owned) slot id, enumerated by grepping every `declare module "@ksp-gonogo/core"` / `"@ksp-gonogo/sitrep-sdk"` SlotRegistry block across packages/components.

// Targets `./types` (relative), NOT the package specifier
// "@ksp-gonogo/sitrep-sdk": both resolve to the exact same file (this
// package's own `SlotRegistry` is declared in `./types.ts`, and TS module
// augmentation merges by resolved FILE IDENTITY, not by specifier string),
// but the relative form sidesteps a real self-referencing-package
// resolution flake: augmenting your own package by ITS OWN NAME from
// inside itself resolves inconsistently depending on which files happen to
// be program ROOTS (verified: succeeds under this package's own
// `tsconfig.json` full-`src` compile, fails under `tsconfig.test-d.json`'s
// narrower root set with "module cannot be found", even though `slots.ts`
// is transitively reachable in both). The relative specifier has no such
// ambiguity.
declare module "./types" {
  interface SlotRegistry {
    /** Content of your own at the end of the Space Center Status widget's body, after everything the widget itself draws. Passes no props. */
    "space-center-status.sections": Record<string, never>;

    /** Content of your own at the end of the Maneuver Planner widget's body, after everything the widget itself draws. Passes no props. */
    "maneuver-planner.sections": Record<string, never>;

    /** Content of your own at the end of the Target Picker widget's body, after everything the widget itself draws. Passes no props. */
    "target-picker.sections": Record<string, never>;

    /**
     * A space in Warp Control's controls column, below the warp buttons, for a
     * control of your own such as a warp-to button for an event your Uplink
     * knows about. Drawn at every size. Passes no props; read the warp state
     * with `useTelemetry`.
     *
     * The widget's rule that warping up past a long signal delay needs an
     * alarm set first applies to its own buttons only. A button here sends the
     * command directly, so apply the rule yourself if the control should
     * follow it.
     */
    "warp-control.stepper": Record<string, never>;

    /**
     * The video backdrop behind the reticle box in the Rendezvous widget's
     * docking view. Fill the frame with a camera picture, such as a docking
     * port camera, and pass its size and the
     * camera's field of view to {@link RendezvousHudContext.reportPicture} so the
     * reticle sits where the camera draws the target. Drawn only while the docking view
     * is shown at a size with room for the frame, and not when the operator
     * picks the view without a camera. Passes a {@link RendezvousHudContext}.
     */
    "rendezvous.camera": RendezvousHudContext;
    /**
     * A layer over the reticle box in the Rendezvous widget's docking view, for
     * marks of your own placed in the reticle's space with
     * {@link RendezvousHudContext.reticleOffset} and
     * {@link RendezvousHudContext.reticleTravelPx}. Drawn only while the docking view is shown at a size
     * with room for the frame. Passes a {@link RendezvousHudContext}.
     */
    "rendezvous.overlay": RendezvousHudContext;

    /** Content of your own at the end of the CommNet Signal widget's body, after everything the widget itself draws. Passes no props. */
    "comm-signal.sections": Record<string, never>;

    /**
     * A layer over the Vessel Schematic's part diagram, the same size as it, for marks
     * placed on parts. The layer passes pointer events through to the
     * diagram, so an element that needs clicks turns them back on itself.
     * Drawn once the vessel has parts. Passes a {@link VesselSchematicOverlayContext}.
     */
    "vessel-schematic.overlay": VesselSchematicOverlayContext;

    /**
     * Inline badges at the end of each crew row. Passes a
     * {@link CrewBadgeContext}: the kerbal's name and position in the crew
     * list. Distinct from the `crew-status.badges` slot, whose badges sit in
     * the panel header.
     */
    "crew-status.row-badges": CrewBadgeContext;
    /**
     * A leading avatar cell on each crew row. The cell is reserved only while
     * an augment is bound, and stays blank for a kerbal the augment has nothing
     * for.
     */
    "crew-status.avatar": CrewAvatarContext;
    /**
     * One whole-widget section above the roster, for crew-wide status. Passes no
     * props.
     */
    "crew-status.summary": Record<string, never>;

    /**
     * A block at the foot of each kerbal's card in the Astronaut Complex,
     * under its stats, in both the Applicants and the Active lists. Use it for
     * detail your Uplink holds about that kerbal, such as a retirement date or
     * a training course. Passes an {@link AstronautComplexCrewContext}.
     */
    "astronaut-complex.crew": AstronautComplexCrewContext;
    /**
     * The top-right corner of each kerbal's card in the Astronaut Complex,
     * beside the name, for a short mark read while scanning the list, such as
     * a `Badge` for a state KSP's roster does not know. Passes an
     * {@link AstronautComplexCrewContext}.
     */
    "astronaut-complex.crew-badge": AstronautComplexCrewContext;
    /**
     * A whole tab beside Applicants and Active in the Astronaut Complex. The
     * tab appears only while an augment fills the slot; the augment's `label`
     * is the tab's name and what it renders is the tab's content. Passes no
     * props.
     */
    "astronaut-complex.tab": Record<string, never>;

    /**
     * A block below the Launch & Recovery widget's list of pads, for checks to make
     * before a launch, such as whether the picked crew is rested. Drawn while
     * the pad list is shown, which is neither in flight nor in the Tracking
     * Station, so the context's `scene` is never `"Flight"` here.
     * Passes a {@link LaunchDirectorSlotContext}.
     */
    "launch-director.preflight": LaunchDirectorSlotContext;
    /**
     * A line under each pad in the Launch & Recovery widget's pad list, for something
     * your Uplink knows about that pad, such as that its launch complex is
     * still being built. It takes no room when the augment draws nothing.
     * Passes a {@link LaunchDirectorPadContext}.
     */
    "launch-director.pad": LaunchDirectorPadContext;

    /**
     * A source of objectives for the Objectives widget, such as a mission
     * planner's goals. Render the `Section` it passes with your objectives as
     * `items`; the widget draws every source's rows the same way, and shows
     * its empty state while no source has any. Passes an
     * {@link ObjectiveSourceContext}.
     */
    "objectives.source": ObjectiveSourceContext;

    /**
     * A section below the Action Group widget's toggle, for the state of what
     * the group drives, such as how many of the lights it switches are on. Passes an
     * {@link ActionGroupSlotContext}.
     */
    "action-group.subsystem": ActionGroupSlotContext;

    /** Controls of your own in the Tracking Station widget's panel header. Passes no props. */
    "tracking-station.actions": Record<string, never>;
    /**
     * A layer over the Tracking Station diagram, the same size as it, for marks
     * drawn in the diagram's own space that a `tracking-station.entities` entry
     * cannot express. The layer passes pointer events through to the
     * diagram. Drawn while the diagram is shown, not in the compact view.
     * Passes a {@link SystemOverlayContext}.
     */
    "tracking-station.overlay": SystemOverlayContext;

    /**
     * A layer over every canvas of the Ground Track widget, the same size as the map
     * area, for marks placed by latitude and longitude with
     * {@link MapOverlayContext.project}. The
     * layer passes pointer events through to the map, so an element that
     * needs clicks turns them back on itself. Passes a
     * {@link MapOverlayContext}.
     */
    "ground-track.overlay": MapOverlayContext;
    /**
     * A layer of coverage the plan predicts, under the predicted path and the
     * predicted landing zone and drawn faintly (at the kit's `PREDICTED_LAYER_OPACITY`),
     * so the path and the zone stay readable over it. Draw it like a
     * `ground-track.overlay` layer, over the whole map area. A key for it in the
     * legend is drawn at the same opacity. Passes a {@link MapOverlayContext}.
     */
    "ground-track.predicted": MapOverlayContext;
    /**
     * The Ground Track's base surface, under every other layer, for a picture of
     * the whole body such as a scanned terrain map. The augment draws nothing
     * itself: it paints a canvas and hands it to the map with
     * {@link MapBaseLayerContext.onLayer}, and
     * returns `null`. Set `AugmentDefinition.suppressesVanillaBase` on the augment to remove the
     * stock texture. Passes a {@link MapBaseLayerContext}.
     */
    "ground-track.base": MapBaseLayerContext;
    /**
     * Keys of your own in the legend under the Ground Track map, beside the
     * widget's own landing spread and predicted spread keys, for a layer you
     * draw over the map. Draw each with the kit's `MapLegendKey`. Passes no
     * props.
     */
    "ground-track.legend": Record<string, never>;
    /** Content of your own at the end of the Ground Track widget's body, after everything the widget itself draws. Passes no props. */
    "ground-track.sections": Record<string, never>;
    /** Controls of your own in the Ground Track widget's panel header. Passes no props. */
    "ground-track.actions": Record<string, never>;

    /** Content of your own at the end of the Research and Development widget's body, after everything the widget itself draws. Passes no props. */
    "research-and-development.sections": Record<string, never>;

    /**
     * A line under each science subject on the Science Data widget's Aboard
     * tab, for controls or detail of your own about that subject, such as
     * transmitting it or moving it to a lab. The line exists only while an
     * augment fills the slot. Passes a {@link ScienceDataAboardRowContext}.
     */
    "science-data.aboard-row": ScienceDataAboardRowContext;

    /**
     * A layer over the Orbit View diagram, the same size as it, for marks
     * drawn against the vessel's orbit. The layer passes pointer events
     * through to the diagram. Drawn while there is an orbit. Passes an
     * {@link OrbitOverlayContext}.
     */
    "orbit-view.overlay": OrbitOverlayContext;

    /** Content of your own at the end of the Landing Status widget's body, after everything the widget itself draws. Passes no props. */
    "landing-status.sections": Record<string, never>;
    /** Controls of your own in the Landing Status widget's panel header. Passes no props. */
    "landing-status.actions": Record<string, never>;

    /**
     * A line inside each stock instrument's card in the Experiments widget,
     * after the card's facts line, for detail of your own about that
     * instrument. Render inline content, not a list item. Instruments from the
     * `experiments.instruments` contribution slot get none. Passes an
     * {@link ExperimentsInstrumentSlotContext}.
     */
    "experiments.instrument": ExperimentsInstrumentSlotContext;
    /** Controls of your own in the Experiments widget's panel header. Passes no props. */
    "experiments.actions": Record<string, never>;

    /**
     * A block at the foot of each experiment card in the Deployed Science
     * widget, under its progress meter, for detail of your own about that
     * experiment. Passes a {@link DeployedExperimentContext}.
     */
    "deployed-science.experiment": DeployedExperimentContext;

    /** Content of your own at the end of the Fuel & ΔV widget's body, after everything the widget itself draws. Passes no props. */
    "fuel-status.sections": Record<string, never>;

    /** Content of your own at the end of the Power Systems widget's body, after everything the widget itself draws. Passes no props; read the resource in focus with `useWidgetScope`, passing the widget id `"power-systems"`. */
    "power-systems.sections": Record<string, never>;

    /**
     * A line under each craft's name in the Vessel Catalog, for a note about
     * that craft such as a health warning or an alarm. The line takes no room
     * when the augment draws nothing; draw only a `Badge` while
     * {@link VesselCatalogUpdatesContext.compact} is true. Passes a {@link VesselCatalogUpdatesContext}.
     */
    "vessel-catalog.updates": VesselCatalogUpdatesContext;

    /**
     * The body of one screen of the Administration Building widget,
     * below the strategy cards the screen lists, for content of your own such
     * as a Programs screen with its own controls. Screens come from the
     * `administration-building.screens` contribution slot; the body is drawn only on a
     * screen that is open for use. Passes a {@link AdministrationBuildingScreenBodyContext}.
     */
    "administration-building.screen-body": AdministrationBuildingScreenBodyContext;
  }

  // What each widget publishes about its own current focus, for an augment to
  // read with `useWidgetScope`. Mirrored here for the same reachability reason
  // the slot props above are: a widget in `packages/components` declaring its
  // scope is invisible to a sealed client that cannot see that package.
  interface WidgetScopeRegistry {
    /** What the Ground Track widget is showing: the body it maps. Read with `useWidgetScope("ground-track")`. */
    "ground-track": GroundTrackScope;
    /** The resource Power Systems is showing, as the operator picked it. Read with `useWidgetScope("power-systems")`. */
    "power-systems": PowerSystemsScope;
  }
}
