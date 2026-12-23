#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif

namespace Sitrep.Contract;

/// <summary>
/// Pitch, heading and roll of the
/// vessel's control reference, the orientation the pilot steers by, against the
/// local surface up and north, in two named frames.
///
/// <para><see cref="Pitch"/>, <see cref="Heading"/> and <see cref="Roll"/> are
/// the primary frame, with up and north measured at the vessel's centre of
/// mass. <see cref="PitchRootFrame"/>, <see cref="HeadingRootFrame"/>
/// and <see cref="RollRootFrame"/> measure up and north at the root part's
/// position instead. The orientation is the same in both; the two differ only
/// when the root part sits away from the centre of mass. Without a root part
/// the root frame repeats the primary one.</para>
///
/// <para>Absent when the vessel has no reference body. Attitude is not
/// derivable from orbital elements, so it is streamed raw.</para>
/// <internal>
/// The control reference is KSP's <c>Vessel.GetTransform()</c>. Built by
/// <c>Gonogo.KSP.KspHost.BuildAttitude</c>.
/// </internal>
/// </summary>
/// <category>Vessel</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepTopic("vessel.attitude", DisplayName = "Active vessel attitude")]
public class VesselAttitude
{
    /// <summary>Pitch above the horizon, measured at the centre of mass. Degrees, -90 (nose down) to 90 (nose up).</summary>
    [SitrepUnit(Units.Degrees)]
    public double Pitch { get; set; }

    /// <summary>Compass heading, measured at the centre of mass. Degrees, 0 to 360, clockwise from north.</summary>
    [SitrepUnit(Units.Degrees)]
    public double Heading { get; set; }

    /// <summary>Roll, measured at the centre of mass. Degrees, -180 to 180, positive when the vessel banks to the left (counter-clockwise seen from behind), as the game measures it, so a vessel banked to the right reads negative.</summary>
    [SitrepUnit(Units.Degrees)]
    public double Roll { get; set; }

    /// <summary>As <see cref="Pitch"/>, measured at the root part. Degrees, -90 to 90.</summary>
    [SitrepUnit(Units.Degrees)]
    public double PitchRootFrame { get; set; }

    /// <summary>As <see cref="Heading"/>, measured at the root part. Degrees, 0 to 360.</summary>
    [SitrepUnit(Units.Degrees)]
    public double HeadingRootFrame { get; set; }

    /// <summary>As <see cref="Roll"/>, measured at the root part. Degrees, -180 to 180.</summary>
    [SitrepUnit(Units.Degrees)]
    public double RollRootFrame { get; set; }

    /// <summary>How fast the vessel pitches against the stars, about its own axes, positive with the nose rising toward its top. Radians per second. Zero is a vessel that holds still against the stars, so one held against the ground below it still turns with the body. Absent when the game did not say how the vessel turns, and absence is not zero.</summary>
    [SitrepUnit(Units.RadPerSecond)]
    public double? PitchRate { get; set; }

    /// <summary>As <see cref="PitchRate"/>, how fast the vessel yaws, positive with the nose going to its right. Radians per second.</summary>
    [SitrepUnit(Units.RadPerSecond)]
    public double? YawRate { get; set; }

    /// <summary>As <see cref="PitchRate"/>, how fast the vessel rolls, positive when it banks to the left as <see cref="Roll"/> is. Radians per second.</summary>
    [SitrepUnit(Units.RadPerSecond)]
    public double? RollRate { get; set; }

    /// <summary>The height above the body's datum below which the game turns its scene with the body, so that a vessel SAS holds steady there turns with the body against the stars. Above it such a vessel stands still against them. Absent when the game states none.</summary>
    [SitrepUnit(Units.Metres)]
    public double? SceneTurnsBelow { get; set; }

    /// <summary>
    /// The angle between where the vessel's nose points and the way it moves
    /// through the air, in the plane of its nose and its up, in degrees, -180 to
    /// 180: positive when the nose is above the airflow, negative below it, 0
    /// flying nose-first along it. Absent while the vessel is not moving through
    /// the air, and absence is not zero.
    /// </summary>
    [SitrepUnit(Units.Degrees)]
    public double? AngleOfAttack { get; set; }

    /// <summary>The payload's provenance (<c>"vessel:&lt;guid&gt;"</c>).</summary>
    public PayloadMeta Meta { get; set; } = new();
}
