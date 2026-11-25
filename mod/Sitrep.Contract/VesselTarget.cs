#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif

namespace Sitrep.Contract;

/// <summary>
/// Coarse classification of what <c>vessel.target</c> points at: a vessel, a
/// celestial body, a part of a vessel (a docking port), or
/// <see cref="Other"/> for anything not classified more finely (a waypoint,
/// for instance). A more specific kind may be added later; treat an
/// unrecognised value as <see cref="Other"/>.
///
/// <internal>
/// Member order is wire-significant, so members are only ever appended.
/// </internal>
///
/// <para><see cref="Position"/> is used only as an input to
/// <c>vessel.target.set</c> (see <see cref="SetTargetArgs.Latitude"/> and
/// <see cref="SetTargetArgs.Longitude"/>): a map-picked latitude and longitude
/// that no live KSP target object backs, so it never appears as
/// <c>vessel.target</c>'s own reported <see cref="VesselTarget.Kind"/>.</para>
/// <internal>
/// The capture's raw <c>type</c> string is a VesselType name, the literal
/// <c>"CelestialBody"</c>, the literal <c>"Part"</c> for any targetable part
/// module, or an arbitrary CLR type name, which the view provider collapses
/// to these members.
/// </internal>
/// </summary>
/// <category>Orbits and trajectories</category>
#if SITREP_CODEGEN
[TsEnum]
#endif
[SitrepContract]
public enum TargetKind
{
    /// <summary>A vessel. <see cref="VesselTarget.VesselId"/> carries its guid.</summary>
    Vessel,
    /// <summary>A celestial body. <see cref="VesselTarget.BodyIndex"/> carries its <c>trackingStation.bodies</c> index.</summary>
    Body,
    /// <summary>Anything not classified more finely, such as a waypoint. Carries no id.</summary>
    Other,
    /// <summary>A surface latitude and longitude, used only as a <c>vessel.target.set</c> input and never reported.</summary>
    Position,

    /// <summary>
    /// A part of a vessel: in practice a docking port (<c>ModuleDockingNode</c>,
    /// which implements <c>ITargetable</c>). Identity is the owning vessel's
    /// <see cref="VesselTarget.VesselId"/> guid plus the part's
    /// <see cref="VesselTarget.PartId"/> (KSP <c>Part.flightID</c>): a part id
    /// alone is not globally unique, only within its vessel.
    /// </summary>
    Part,
}

/// <summary>
/// Next closest approach between the active vessel and its current target,
/// computed by the orbit model in use (stock two-body Kepler by default, an
/// n-body physics mod's when one is installed), so an n-body physics mod can supply the true encounter rather than a
/// Kepler approximation.
///
/// <para>Because it comes from the same provider as the trajectory, the
/// encounter and the trajectory it lies on are always the same physics. Null on <see cref="VesselTarget"/> when there is no target, no
/// frame the provider can reach both objects in, no encounter inside the
/// window it was asked about, or an encounter later than the orbit model
/// stands behind for either object. The next encounter is the one reported:
/// when the model cannot stand behind it, the field is null and no later
/// encounter is given in its place.</para>
/// <internal>
/// The search window is set in orbital cycles and reaches far past the horizon
/// of a model that integrates, so Gonogo.KSP passes every answer through
/// Sitrep.Propagation.VouchedClosestApproach, which checks
/// IPropagationProvider.CanPropagate for both targets up to the approach.
/// </internal>
/// </summary>
/// <category>Orbits and trajectories</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class ClosestApproach
{
    /// <summary>Universal Time (seconds) of the minimum separation at or after
    /// the sample's UT.</summary>
    [SitrepUnit(Units.UniversalTime)]
    public double Time { get; set; }

    /// <summary>Separation (metres) at <see cref="Time"/>.</summary>
    [SitrepUnit(Units.Metres)]
    public double Distance { get; set; }

    /// <summary>
    /// What computed this approach: <see cref="Sitrep.Contract.TrajectoryKind.Analytic"/>
    /// for a two-body solution of both objects' conics, or
    /// <see cref="Sitrep.Contract.TrajectoryKind.Integrated"/> for one taken from
    /// integrated trajectories. <see cref="Sitrep.Contract.TrajectoryKind.Unspecified"/>
    /// when the provider did not say. Read it beside the vessel orbit's own
    /// <see cref="PropagationHorizon.TrajectoryKind"/>: an analytic approach on an
    /// integrated trajectory is a two-body estimate the craft will drift from.
    /// </summary>
    [SitrepUnit(Units.Enumeration)]
    public TrajectoryKind TrajectoryKind { get; set; }
}

/// <summary>
/// The active vessel's current target, with nothing about any other vessel's
/// target. <see cref="RelativePosition"/>/<see cref="RelativeVelocity"/>
/// both use the one <see cref="Vec3"/> shape.
///
/// <para><see cref="Orbit"/> reuses <see cref="VesselOrbit"/> itself (not a
/// separate "target orbit" shape), so a client propagates a target the same
/// way as the active vessel, at the same time. Its nested <see cref="Meta"/> is stamped with the same subject (the
/// active vessel producing this sample), not the target's; <see cref="VesselId"/>
/// and <see cref="BodyIndex"/> carry the target's own identity.</para>
///
/// <para>A null payload means nothing is targeted, the common case, never a
/// zero-distance or zero-vector record.</para>
/// </summary>
/// <category>Orbits and trajectories</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepTopic("vessel.target", DisplayName = "Active vessel target")]
public class VesselTarget
{
    /// <summary>The target's name as KSP gives it (<c>ITargetable.GetName()</c>). Empty string when none was read.</summary>
    [SitrepUnit(Units.Text)]
    public string Name { get; set; } = "";

    /// <summary>What kind of thing is targeted. Never <see cref="TargetKind.Position"/>.</summary>
    [SitrepUnit(Units.Enumeration)]
    public TargetKind Kind { get; set; }

    /// <summary>
    /// The target's own stable id, populated when <see cref="Kind"/> is
    /// <see cref="TargetKind.Vessel"/> (KSP's <c>Vessel.id</c> guid) or
    /// <see cref="TargetKind.Part"/> (the owning vessel's guid). The same opaque
    /// id <c>trackingStation.catalog</c>' roster and <see cref="SetTargetArgs.VesselId"/>
    /// use, so a widget can hand it straight back into a re-target command
    /// with no extra lookup. Null for a body or other target; see
    /// <see cref="BodyIndex"/> for the body case.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string? VesselId { get; set; }

    /// <summary>
    /// The target's <c>trackingStation.bodies</c> index, populated only when
    /// <see cref="Kind"/> is <see cref="TargetKind.Body"/>, matching
    /// <see cref="SetTargetArgs.BodyIndex"/>. Null for any other target, or when
    /// the body name could not be resolved against <c>trackingStation.bodies</c> this
    /// tick.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public int? BodyIndex { get; set; }

    /// <summary>
    /// The target part's KSP <c>Part.flightID</c>: populated only when
    /// <see cref="Kind"/> is <see cref="TargetKind.Part"/> (a docking port),
    /// scoped by <see cref="VesselId"/> (which carries the owning vessel's guid
    /// in the Part case). Null for every other kind. A widget reads this pair
    /// straight off <c>vessel.target</c> and hands it back into
    /// <see cref="SetTargetArgs.PartId"/> to re-target the same port.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public uint? PartId { get; set; }

    /// <summary>The target's position relative to the active vessel, in metres. Null only when the transform data needed to compute it was not available this tick.</summary>
    [SitrepUnit(Units.Metres)]
    [SitrepFrame(Frames.SubjectRelative)]
    // Modelled by the live run from both craft's paths, turned into the scene axes by sceneTurn.
    [SitrepReckonable(ReckoningBases.LiveRun, "sceneTurn", "sceneTurnsBelow")]
    public Vec3? RelativePosition { get; set; }

    /// <summary>The target's velocity relative to the active vessel, in m/s. Null (never <c>(0,0,0)</c>) when the transform data needed to compute it was not available this tick.</summary>
    [SitrepUnit(Units.MetresPerSecond)]
    [SitrepFrame(Frames.SubjectRelative)]
    // The live run flies both craft, so it gives the velocity as well as the position.
    [SitrepReckonable(ReckoningBases.LiveRun, "sceneTurn", "sceneTurnsBelow")]
    public Vec3? RelativeVelocity { get; set; }

    /// <summary>
    /// The target's position relative to the active vessel, in metres, in the
    /// active vessel's orbit frame: <c>x</c> radial, <c>y</c> along-track,
    /// <c>z</c> normal (see <see cref="Frames.OrbitRelative"/>). A target above
    /// the vessel reads positive <c>x</c>, one ahead of it along its orbit
    /// positive <c>y</c>. Null when <see cref="RelativePosition"/> is null or the
    /// vessel's position and velocity define no orbit plane this tick.
    /// <internal>
    /// RelativePosition stays in scene axes, which turn with the body only below
    /// its inverse-rotation altitude, so its components change meaning across
    /// that line with nothing on the wire to say so. This pair is computed in the
    /// mod from the same instant's world vectors, which makes it independent of
    /// that switch.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.Metres)]
    [SitrepFrame(Frames.OrbitRelative)]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.orbit")]
    public Vec3? OrbitRelativePosition { get; set; }

    /// <summary>
    /// The rate of change of <see cref="OrbitRelativePosition"/> in m/s, in the
    /// same orbit frame: the target's velocity relative to the active vessel with
    /// the frame's own turn removed, so two craft in the same orbit holding a
    /// fixed range read about zero. Null exactly when
    /// <see cref="OrbitRelativePosition"/> is.
    /// <internal>
    /// RelativeVelocity is the raw difference of the two orbital velocities, which
    /// for co-orbiting craft is the orbit's angular rate times the range rather
    /// than any closing motion.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.MetresPerSecond)]
    [SitrepFrame(Frames.OrbitRelative)]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.orbit")]
    public Vec3? OrbitRelativeVelocity { get; set; }

    /// <summary>
    /// The turn about the reference body's pole, in radians, that carries a
    /// vector of the game's scene axes, with its components taken in the order
    /// (x, z, y) as <see cref="Sitrep.Contract.Frames.SubjectRelative"/> values
    /// are laid out, into the game's non-rotating axes the orbits are defined
    /// against. It is what turns <see cref="RelativePosition"/> and
    /// <see cref="RelativeVelocity"/> into the same axes as a vessel's orbit.
    /// Null when the game's frame is not a turn about the pole this tick, never 0.
    /// <internal>
    /// Read off Planetarium.Zup, which KSP refreshes only while a body is in its
    /// inverse-rotation regime, so the angle stands still above
    /// <see cref="SceneTurnsBelow"/> and moves with the body below it.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.Radians)]
    public double? SceneTurn { get; set; }

    /// <summary>
    /// The height above the reference body's datum, in metres, below which the
    /// scene axes turn with the body's spin and above which they stand still
    /// (the body's inverse-rotation altitude). Null when the game states none.
    /// </summary>
    [SitrepUnit(Units.Metres)]
    public double? SceneTurnsBelow { get; set; }

    /// <summary>The target's orbit. Null when the target has no orbit (it is landed, say, or its orbit could not be resolved this tick).</summary>
    public VesselOrbit? Orbit { get; set; }

    /// <summary>Next closest approach, from the orbit model in use. Null when there is no encounter to report; see <see cref="Sitrep.Contract.ClosestApproach"/>.</summary>
    public ClosestApproach? ClosestApproach { get; set; }

    /// <summary>The payload's provenance, stamped with the active vessel (<c>"vessel:&lt;guid&gt;"</c>).</summary>
    public PayloadMeta Meta { get; set; } = new();
}
