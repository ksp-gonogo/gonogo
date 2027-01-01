#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif

namespace Sitrep.Contract;

/// <summary>
/// Quantities the game measures,
/// either because they cannot be derived from orbital elements (terrain
/// height, aerodynamic state) or because they are the measured value to check
/// a prediction against (speeds). One field per quantity.
///
/// <para>The channel is absent when there is no active vessel or any of its
/// fields could not be read; there is never a <c>(0,0)</c> lat/long
/// placeholder. There is no mission time field: see
/// <see cref="VesselIdentity.LaunchUt"/>.</para>
/// </summary>
/// <category>Vessel</category>
/// <categoryDescription>
/// The active vessel as a whole: its identity, flight state and attitude, control
/// and SAS, propulsion and ΔV by stage, resources, heat, landing, structure and
/// inventory. Most flight widgets read from here.
/// </categoryDescription>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepTopic("vessel.flight", DisplayName = "Active vessel")]
public class VesselFlight
{
    /// <summary>Latitude of the vessel's position on its reference body, degrees (KSP's <c>Vessel.latitude</c>). Present means valid: there is no <c>(0,0)</c> no-data placeholder, and absence is the whole channel being unavailable.</summary>
    [SitrepUnit(Units.Degrees)]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.propulsion")]
    public double Latitude { get; set; }

    /// <summary>Longitude of the vessel's position on its reference body, degrees (KSP's <c>Vessel.longitude</c>, passed through without normalising its range). Same presence rule as <see cref="Latitude"/>.</summary>
    [SitrepUnit(Units.Degrees)]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.propulsion")]
    public double Longitude { get; set; }

    /// <summary>Altitude above sea level, metres (KSP's <c>Vessel.altitude</c>).</summary>
    [SitrepUnit(Units.Metres)]
    // TWO models, one per regime, because the conic stops describing what happens at the
    // atmosphere interface and that is exactly where a descent is watched.
    //
    // Above it: the conic gives the orbital radius; trackingStation.bodies is what turns that into an
    // altitude, because the reference body's radius is the only place sea level is published.
    [SitrepReckonable(ReckoningBases.KeplerPropagation, "@vessel.orbit", "@trackingStation.bodies")]
    // Below it: the altitude advanced by the observed descent rate. verticalSpeed IS that rate,
    // measured, so it already carries whatever the installed aerodynamics did and no drag model
    // is needed or wanted. gForce bounds how far the rate may be carried, being the sensed
    // non-gravitational magnitude and so a direct read on how fast the regime is changing.
    // trackingStation.bodies again, for the atmosphere depth: that depth is the boundary between the two
    // models, and without it neither knows which regime it is in.
    [SitrepReckonable(ReckoningBases.RateIntegration, "verticalSpeed", "gForce", "@trackingStation.bodies")]
    [SitrepDisplayName("Altitude (sea level)")]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.propulsion")]
    public double AltitudeAsl { get; set; }

    /// <summary>
    /// Altitude of the vessel's centre of mass above sea level, metres. The centre
    /// of mass is the point <c>vessel.orbit</c> describes, so this is the altitude
    /// to set beside an orbit. <see cref="AltitudeAsl"/> is the altitude the game's
    /// altimeter shows, read at the vessel's root part, and the two differ by up
    /// to the distance between those points. <c>null</c> when the game gives no
    /// finite centre of mass.
    /// <internal>
    /// Vessel.altitude comes from the root part's transform and OrbitDriver tracks
    /// Vessel.CoMD, so a model flown from the orbit and measured against
    /// AltitudeAsl misses by the root part's offset as it turns through the
    /// vertical. Read here with CelestialBody.GetAltitude(Vessel.CoMD).
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.Metres)]
    [SitrepDisplayName("Altitude of the centre of mass (sea level)")]
    public double? AltitudeAslCentreOfMass { get; set; }

    /// <summary>
    /// Height above the surface the vessel would land on, metres: the ground, or
    /// the sea's surface where it is over water. Negative when the vessel is
    /// under water, where it is the same as <see cref="AltitudeAsl"/>. Not
    /// derivable from orbital elements, so it is streamed as measured.
    /// <internal>
    /// KSP's Vessel.radarAltitude, which turns to the height above the sea floor
    /// as soon as the vessel is below sea level; LandingModel.HeightAboveSurface
    /// holds it to the sea's surface.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.Metres)]
    [SitrepDisplayName("Altitude (above terrain)")]
    public double AltitudeTerrain { get; set; }

    /// <summary>Metres per second (KSP's <c>Vessel.verticalSpeed</c>), signed: negative is descending.</summary>
    [SitrepUnit(Units.MetresPerSecond)]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.propulsion")]
    public double VerticalSpeed { get; set; }

    /// <summary>
    /// Speed relative to the ground beneath the vessel, which turns with the
    /// body, metres per second (KSP's <c>Vessel.srfSpeed</c>). It can be higher
    /// than <see cref="OrbitalSpeed"/>: far above the synchronous altitude a
    /// craft in a prograde orbit moves more slowly than the ground below it turns.
    /// </summary>
    [SitrepUnit(Units.MetresPerSecond)]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.propulsion")]
    public double SurfaceSpeed { get; set; }

    /// <summary>
    /// Speed relative to the parent body's centre, ignoring its rotation, metres
    /// per second (KSP's <c>Vessel.obt_speed</c>). This is the speed of the orbit.
    /// </summary>
    [SitrepUnit(Units.MetresPerSecond)]
    // The vis-viva speed falls out of the elements and mu alone. No body radius, so trackingStation.bodies
    // is NOT declared: an input a model does not use is a false promise the gate cannot catch.
    [SitrepReckonable(ReckoningBases.KeplerPropagation, "@vessel.orbit")]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.propulsion")]
    public double OrbitalSpeed { get; set; }

    /// <summary>Multiples of standard gravity (KSP's <c>Vessel.geeForce</c>).</summary>
    [SitrepUnit(Units.GForce)]
    [SitrepDisplayName("G-force")]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.propulsion")]
    public double GForce { get; set; }

    /// <summary>Dynamic pressure on the vessel, kilopascals (KSP's <c>Vessel.dynamicPressurekPa</c>). <c>0</c> outside an atmosphere.</summary>
    [SitrepUnit(Units.Kilopascals)]
    [SitrepDisplayName("Dynamic pressure")]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.propulsion")]
    public double DynamicPressureKPa { get; set; }

    /// <summary>Mach number (KSP's <c>Vessel.mach</c>), dimensionless.</summary>
    [SitrepUnit(Units.Dimensionless)]
    [SitrepDisplayName("Mach number")]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.propulsion")]
    public double Mach { get; set; }

    /// <summary>Atmospheric density at the vessel's position, kg/m³ (KSP's <c>Vessel.atmDensity</c>).</summary>
    [SitrepUnit(Units.KilogramsPerCubicMetre)]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.propulsion")]
    public double AtmDensity { get; set; }

    /// <summary>Skin/ambient external temperature the vessel is exposed to, Kelvin (Vessel.externalTemperature).</summary>
    [SitrepUnit(Units.Kelvin)]
    public double ExternalTemperature { get; set; }

    /// <summary>Ambient atmospheric temperature at the vessel's position, Kelvin (Vessel.atmosphericTemperature).</summary>
    [SitrepUnit(Units.Kelvin)]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.propulsion")]
    public double AtmosphericTemperature { get; set; }

    /// <summary>The payload's provenance (<c>"vessel:&lt;guid&gt;"</c>).</summary>
    public PayloadMeta Meta { get; set; } = new();
}
