#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif

namespace Sitrep.Contract;

/// <summary>
/// What a docking port is doing, in KSP's own stages of a dock, as
/// <see cref="DockAlignment.OwnPortState"/> and <see cref="DockAlignment.TargetPortState"/>
/// report it. The variants a docked port reports for which side it is, and the
/// one for a port docked to its own vessel, all read as <see cref="Docked"/>.
///
/// <internal>
/// Member order is wire-significant, so members are only ever appended.
/// </internal>
/// </summary>
/// <category>Vessel</category>
#if SITREP_CODEGEN
[TsEnum]
#endif
[SitrepContract]
public enum DockingPortState
{
    /// <summary>Free and not yet drawn to another port.</summary>
    Ready,
    /// <summary>The port's capture field has taken hold of another port and is pulling the two together.</summary>
    Acquire,
    /// <summary>The ports are joined and the two craft are about to become one.</summary>
    PreAttached,
    /// <summary>The ports are docked.</summary>
    Docked,
    /// <summary>The ports are letting go of each other after an undock.</summary>
    Disengage,
    /// <summary>The port is shut off and will not dock.</summary>
    Disabled,
}

/// <summary>
/// The relative position, velocity and
/// coarse orientation between the active vessel's nearest docking port
/// (one that is not shut off) and the targeted docking port, for docking-alignment widgets, with each port's
/// <see cref="DockingPortState"/> so a widget can tell a free approach from a capture and a dock.
/// The whole payload is absent when docking is not relevant right now: nothing
/// is targeted, the target is not a docking port, or the active vessel has no
/// port that is not disabled. It stays through the capture, the join and the release of the pair
/// last targeted, after the game clears the target, and is absent again once the own port is back at
/// rest. It is never an old or zero-distance placeholder record, the same
/// convention as <see cref="VesselTarget"/>.
///
/// <para><see cref="ForwardDot"/> is the dot product of the two ports' forward
/// (docking-axis) vectors: -1 means the ports face each other head-on (the
/// alignment a dock needs), +1 means they point the same way. It is the raw
/// dot product, so how to show it (for example as a percentage) is up to the
/// widget.</para>
/// </summary>
/// <category>Vessel</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepTopic("vessel.dock", DisplayName = "Active vessel docking")]
public class DockAlignment
{
    /// <summary>The target port's position relative to the own port (target minus own), metres, in the own
    /// port's axes: <c>z</c> is along the docking axis, <c>x</c> and <c>y</c> are
    /// the sideways and vertical offsets, so the line-of-sight angles off the port's boresight are
    /// <c>atan(x / z)</c> and <c>atan(y / z)</c>.</summary>
    [SitrepUnit(Units.Metres)]
    [SitrepFrame(Frames.PortRelative)]
    // Modelled by the live run from both craft's paths, the own port going on turning at the rate it was read turning, or holding its axes where no turn is stated.
    [SitrepReckonable(ReckoningBases.LiveRun, "ownPortRight", "ownPortUp", "ownPortForward")]
    public Vec3 RelativePosition { get; set; } = new();

    /// <summary>The target port's velocity relative to the own port, m/s, in the own port's axes like
    /// <see cref="RelativePosition"/>.</summary>
    [SitrepUnit(Units.MetresPerSecond)]
    [SitrepFrame(Frames.PortRelative)]
    [SitrepReckonable(ReckoningBases.LiveRun, "ownPortRight", "ownPortUp", "ownPortForward")]
    public Vec3 RelativeVelocity { get; set; } = new();

    /// <summary>Metres: <see cref="RelativePosition"/>'s magnitude, provided
    /// directly so a widget does not have to derive it every frame.</summary>
    [SitrepUnit(Units.Metres)]
    // The magnitude of the modelled separation, so it needs the same inputs as the vector.
    [SitrepReckonable(ReckoningBases.LiveRun, "ownPortRight", "ownPortUp", "ownPortForward")]
    public double Distance { get; set; }

    /// <summary>Dot product of the own port's and target port's forward
    /// vectors, -1..1: -1 facing head-on, +1 pointing the same way. Null only
    /// when either port's transform was unavailable this tick.</summary>
    [SitrepUnit(Units.Dimensionless)]
    // Each port's docking axis turned on at the rate its craft was read turning, or held where no turn is stated.
    [SitrepReckonable(ReckoningBases.LiveRun, "ownPortForward", "targetPortForward")]
    public double? ForwardDot { get; set; }

    /// <summary>The active vessel's own docking port the alignment is measured from: the one nearest the
    /// target that is not <see cref="DockingPortState.Disabled"/>. Null only when the game did not report its state this tick.</summary>
    [SitrepUnit(Units.Enumeration)]
    public DockingPortState? OwnPortState { get; set; }

    /// <summary>The targeted port's state. Null only when the game did not report it this tick.</summary>
    [SitrepUnit(Units.Enumeration)]
    public DockingPortState? TargetPortState { get; set; }

    /// <summary>The targeted port's owning vessel's KSP <c>Vessel.persistentId</c>, the id a camera
    /// marker names the vessel by. Null only when the game did not report it this tick.</summary>
    [SitrepUnit(Units.Id)]
    public uint? TargetVesselPersistentId { get; set; }

    /// <summary>The targeted port's KSP <c>Part.persistentId</c>, the id a camera marker names the
    /// part by. Not <c>Part.flightID</c>, the id <c>vessel.target</c> carries. Null only when the game did not
    /// report it this tick.</summary>
    [SitrepUnit(Units.Id)]
    public uint? TargetPortPersistentId { get; set; }

    /// <summary>The own port's local right axis (the port frame's <c>x</c>) as a unit vector in the game's scene axes, the same axes
    /// <see cref="VesselTarget.RelativePosition"/> is given in. With <see cref="OwnPortUp"/> and
    /// <see cref="OwnPortForward"/> it turns a vector of those axes into the own port's axes. Null only when the port's
    /// transform was unavailable this tick.</summary>
    [SitrepUnit(Units.Dimensionless)]
    [SitrepFrame(Frames.SubjectRelative)]
    public Vec3? OwnPortRight { get; set; }

    /// <summary>The own port's local up axis (the port frame's <c>y</c>) in the game's scene axes, as <see cref="OwnPortRight"/>.</summary>
    [SitrepUnit(Units.Dimensionless)]
    [SitrepFrame(Frames.SubjectRelative)]
    public Vec3? OwnPortUp { get; set; }

    /// <summary>The own port's docking axis (the port frame's <c>z</c>) in the game's scene axes, as <see cref="OwnPortRight"/>.</summary>
    [SitrepUnit(Units.Dimensionless)]
    [SitrepFrame(Frames.SubjectRelative)]
    public Vec3? OwnPortForward { get; set; }

    /// <summary>Whether the targeted port's vessel is loaded into the game's physics, so its attitude and turn are simulated.
    /// A vessel that is not loaded has neither this tick. Null only when the game did not report it.</summary>
    [SitrepUnit(Units.Flag)]
    public bool? TargetLoaded { get; set; }

    /// <summary>Whether SAS is on in the targeted port's vessel. Null when that vessel is not loaded or the game did not report it.</summary>
    [SitrepUnit(Units.Flag)]
    public bool? TargetSasOn { get; set; }

    /// <summary>The SAS hold mode of the targeted port's vessel. Null when that vessel is not loaded or the game did not report it.</summary>
    [SitrepUnit(Units.Enumeration)]
    public SasMode? TargetSasMode { get; set; }

    /// <summary>Whether the targeted port's vessel has any translation input applied (RCS right, up or forward and their opposites).
    /// Null when that vessel is not loaded or the game did not report it.</summary>
    [SitrepUnit(Units.Flag)]
    public bool? TargetTranslating { get; set; }

    /// <summary>The targeted port's docking axis (its forward) as a unit vector in the game's scene axes, as
    /// <see cref="OwnPortForward"/> gives the own port's. With it and <see cref="ForwardDot"/> the angle between the two ports
    /// can be followed as the craft turn. Null only when the targeted port's transform was unavailable this tick.</summary>
    [SitrepUnit(Units.Dimensionless)]
    [SitrepFrame(Frames.SubjectRelative)]
    public Vec3? TargetPortForward { get; set; }

    /// <summary>How the own craft turns, as a rotation vector in the game's scene axes (the axes
    /// <see cref="OwnPortRight"/> is given in): its direction is the axis of the turn by the right-hand rule and its
    /// length the turn rate, in revolutions per minute. With the own port's axes it gives how the port's facing is
    /// changing. Null when the craft is on rails, since the game does not turn a craft on rails, or when the game did not report its turn this tick.</summary>
    [SitrepUnit(Units.Rpm)]
    [SitrepFrame(Frames.SubjectRelative)]
    public Vec3? OwnAngularVelocity { get; set; }

    /// <summary>How the targeted port's vessel turns, as <see cref="OwnAngularVelocity"/> gives it for the own craft.
    /// Null when that vessel is not loaded, since an unloaded vessel does not turn in the game's physics, or when the game did not
    /// report it.</summary>
    [SitrepUnit(Units.Rpm)]
    [SitrepFrame(Frames.SubjectRelative)]
    public Vec3? TargetAngularVelocity { get; set; }

    /// <summary>The payload's provenance (<c>"vessel:&lt;guid&gt;"</c>).</summary>
    public PayloadMeta Meta { get; set; } = new();
}
