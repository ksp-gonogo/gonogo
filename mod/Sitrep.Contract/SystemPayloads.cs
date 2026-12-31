using System.Collections.Generic;
#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif

namespace Sitrep.Contract;

/// <summary>
/// Every celestial body in the
/// game, as a tree, wrapped as <c>{ "bodies": [ ... ] }</c>. The whole payload
/// is <c>null</c>, not an empty list, when no sample has been taken yet, so
/// "no data yet" and "zero bodies" stay distinct.
///
/// <para>Carries no <c>Meta</c> field: unlike the <c>vessel.*</c> family, its
/// <see cref="Meta"/> rides the envelope (<c>StreamData.Meta</c>), never the
/// payload body.</para>
/// <internal>
/// Typing-only mirror of Sitrep.Host.SystemViewProvider.BuildSystemBodies'
/// hand-built shape; the provider emits the value tree JsonWriter walks.
/// </internal>
/// </summary>
/// <category>Solar system and fleet</category>
/// <categoryDescription>
/// The bodies of the solar system and every vessel in it: each body's figures,
/// atmosphere and orbit, the vessel catalog, and each vessel's own link home, contact
/// and silence.
/// </categoryDescription>
[SitrepContract]
[SitrepTopic("trackingStation.bodies")]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class SystemBodies
{
    /// <summary>Every body. The tree is expressed through <see cref="BodyEntry.ParentIndex"/>.</summary>
    public IReadOnlyList<BodyEntry> Bodies { get; set; } = new List<BodyEntry>();

    /// <summary>The star's total power output the game heats bodies and craft with (<c>PhysicsGlobals.SolarLuminosity</c>). Null when it could not be read.</summary>
    [SitrepUnit(Units.Watts)]
    public double? SolarLuminosity { get; set; }

    /// <summary>The temperature of empty space the game radiates against (<c>PhysicsGlobals.SpaceTemperature</c>). Null when it could not be read.</summary>
    [SitrepUnit(Units.Kelvin)]
    public double? SpaceTemperature { get; set; }
}

/// <summary>
/// One celestial body in the <see cref="SystemBodies"/> tree: an explicit
/// parent-index tree, with null rather than a numeric sentinel for any
/// missing value. There is no eccentric anomaly field; solve it from
/// <see cref="Orbit"/> at the time you need it.
/// <internal>
/// Mirrors the per-body dict SystemViewProvider.BuildBody emits. No
/// eccentricAnomaly field because an orbit-patch formatter that carries one
/// tends to fill it with the body's eccentricity instead.
/// </internal>
/// </summary>
/// <category>Solar system and fleet</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class BodyEntry
{
    /// <summary>Body name (e.g. "Kerbin"); null when the game has not populated it.</summary>
    [SitrepUnit(Units.Text)]
    public string? Name { get; set; }

    /// <summary>This body's position in the list, stable for the session and the key <see cref="ParentIndex"/> and <see cref="CatalogEntry.BodyIndex"/> refer to. Never null.</summary>
    [SitrepUnit(Units.Id)]
    public int Index { get; set; }

    /// <summary>Index of the body this one orbits; null only for the root star, never a sentinel like -1.</summary>
    [SitrepUnit(Units.Id)]
    public int? ParentIndex { get; set; }

    /// <summary>Mean radius, metres; null when the game does not have it yet (never 0 or -1 as a stand-in).</summary>
    [SitrepUnit(Units.Metres)]
    [SitrepStatic]
    public double? Radius { get; set; }

    /// <summary>
    /// Orbital elements about the parent body; null only for the root star, which has no parent to orbit.
    /// Exact at any instant while <see cref="Horizon"/> is Unbounded and Analytic, so a figure
    /// computed from them alone is not a guess.
    /// </summary>
    [SitrepDeterministicWhile(nameof(Horizon))]
    public OrbitEntry? Orbit { get; set; }

    /// <summary>
    /// How far <see cref="Orbit"/> may be carried forward, and what kind of
    /// prediction that is. Never null, and the same <see cref="PropagationHorizon"/>
    /// a craft's elements carry: <c>UntilUt</c> is an absolute UT here exactly as
    /// it is there.
    ///
    /// <para>Under stock it is always Unbounded and Analytic: a body rides a
    /// fixed conic about a fixed parent, so where it is at any UT can be
    /// computed from <see cref="Orbit"/>, with no drift to bound.</para>
    ///
    /// <para>Under an n-body physics mod a body's elements drift like a craft's:
    /// they are the conic osculating an integrated ephemeris at the sample
    /// instant, and extrapolating them past this horizon places the body where
    /// no model put it. The horizon then comes from that mod, through
    /// <see cref="IBodyEphemerisHorizon"/>, and differs from body to body.</para>
    /// <internal>
    /// Per body rather than once for the system because the bound is local: a
    /// moon deep in a giant's satellite system and a lone planet are perturbed
    /// by orders of magnitude differently.
    /// </internal>
    /// </summary>
    public PropagationHorizon Horizon { get; set; } = new();

    /// <summary>
    /// Standard gravitational parameter μ = G·M, m³/s² (KSP
    /// <c>CelestialBody.gravParameter</c>). Null when the game has not
    /// populated it.
    /// </summary>
    [SitrepUnit(Units.CubicMetresPerSecondSquared)]
    [SitrepStatic]
    public double? GravParameter { get; set; }

    /// <summary>
    /// Body mass, kilograms (<c>CelestialBody.Mass</c>). Null when the game has
    /// not populated it.
    /// </summary>
    [SitrepUnit(Units.Kilograms)]
    [SitrepStatic]
    public double? Mass { get; set; }

    /// <summary>
    /// Surface gravity in multiples of g₀ (<c>CelestialBody.GeeASL</c>),
    /// verbatim. Null when the game has not populated it.
    ///
    /// <para>This is the configured value, not a derived one: KSP computes mass
    /// and gravParameter from it (<c>Mass = Radius² · (GeeASL ·
    /// PhysicsGlobals.GravitationalAcceleration) / G</c>), so reconstructing it
    /// as μ/r²/g₀ runs the game's arithmetic backwards and can only lose
    /// precision.</para>
    /// </summary>
    [SitrepUnit(Units.GForce)]
    [SitrepStatic]
    public double? SurfaceGravity { get; set; }

    /// <summary>
    /// Hill-sphere radius, metres (<c>CelestialBody.hillSphere</c>).
    ///
    /// <para>Null for the root star, where KSP's own value is
    /// <c>double.PositiveInfinity</c> and there is no parent to be bound by.</para>
    ///
    /// <para>Use this rather than computing it: KSP's expression is
    /// <c>a·(1−e)·(m/M)^(1/3)</c>, while the textbook form carries a factor of
    /// three under the root, <c>a·(1−e)·∛(m/3M)</c>, which comes out about 31%
    /// smaller than the game's.</para>
    /// </summary>
    [SitrepUnit(Units.Metres)]
    public double? HillSphere { get; set; }

    /// <summary>Sphere-of-influence radius, metres (<c>CelestialBody.sphereOfInfluence</c>); null when absent.</summary>
    [SitrepUnit(Units.Metres)]
    public double? SphereOfInfluence { get; set; }

    /// <summary>Sidereal rotation period, seconds (<c>CelestialBody.rotationPeriod</c>); a negative value denotes retrograde rotation. Null when absent. A body rotates exactly when this is finite and non-zero; there is no separate flag.</summary>
    [SitrepUnit(Units.Seconds)]
    [SitrepStatic]
    public double? RotationPeriod { get; set; }

    /// <summary>
    /// The body's rotation angle at UT 0, degrees
    /// (<c>CelestialBody.initialRotation</c>); null when absent.
    ///
    /// <para>The phase that <see cref="RotationPeriod"/>'s rate is measured
    /// from, and the pair is what makes a body-fixed coordinate into a place:
    /// the angle at any UT is
    /// <c>initialRotation + 360 · ut / rotationPeriod</c>, and turning a
    /// latitude/longitude by it gives a position in the same frame this
    /// payload's orbital elements are measured in. The turn is about the
    /// reference +Z pole alone, so no separate spin axis is needed.</para>
    ///
    /// <para>Zero is a real value, not a stand-in: a body whose prime meridian
    /// happens to face the reference direction at UT 0 reports it.</para>
    /// <internal>
    /// Read by KspHost.BuildBodyEntry and mapped by SystemViewProvider.BuildBody.
    ///
    /// The turn is about +Z and nothing else, which is why a client needs no
    /// spin axis beside this. <c>CelestialBody.updateBody</c> builds every
    /// body's frame as <c>PlanetaryFrame(0, 90, directRotAngle)</c>, and that
    /// reduces to a rotation about the reference pole; the global
    /// <c>Planetarium.InverseRotAngle</c> in <c>directRotAngle</c> is the
    /// floating world frame's own offset and cancels for anything expressed
    /// against the elements rather than against Unity's world.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.Degrees)]
    [SitrepStatic]
    public double? InitialRotation { get; set; }

    /// <summary>Whether the body is tidally locked to its parent (<c>CelestialBody.tidallyLocked</c>); null when absent.</summary>
    [SitrepUnit(Units.Flag)]
    [SitrepStatic]
    public bool? TidallyLocked { get; set; }

    /// <summary>Atmosphere descriptor; null when the body has no atmosphere (<c>CelestialBody.atmosphere</c> is false), never an all-null placeholder.</summary>
    public AtmosphereEntry? Atmosphere { get; set; }

    /// <summary>Whether the body has a liquid ocean (<c>CelestialBody.ocean</c>); null when absent.</summary>
    [SitrepUnit(Units.Flag)]
    [SitrepStatic]
    public bool? HasOcean { get; set; }

    /// <summary>
    /// The most the body's terrain can stand above its datum, metres, as the
    /// game's own bound on it: the sum of what each of its terrain modifiers
    /// can add. Above it nothing of the body's ground can be met, so a craft
    /// that stays higher cannot be at the ground. Null where the game has not
    /// set the bound up for the body, never 0.
    /// </summary>
    [SitrepUnit(Units.Metres)]
    [SitrepStatic]
    public double? HighestTerrain { get; set; }

    /// <summary>KSP's per-body flavour text (<c>CelestialBody.bodyDescription</c>); null when absent. May be a raw, unresolved <c>#autoLOC...</c> localization tag, which is not text to show.</summary>
    [SitrepUnit(Units.Text)]
    public string? Description { get; set; }

    /// <summary>Whether KSC and the launch sites sit on this body (<c>CelestialBody.isHomeWorld</c>); true on exactly one body, null when absent. The authoritative home-body marker: a client locates home by this flag, never by index.</summary>
    [SitrepUnit(Units.Flag)]
    public bool? IsHome { get; set; }

    /// <summary>Whether the save has reached this body's sphere of influence (the stock progress record's flyby node for the body), so false means the career has never been there. True on the home body always; null in a save with no progress record (sandbox) or when it could not be read, which a client treats as visited rather than as never reached.</summary>
    [SitrepUnit(Units.Flag)]
    public bool? Visited { get; set; }

    /// <summary>The figures the game heats a craft near this body with: the heat the body gives off and the sunlight it reflects, as <c>CelestialBody.GetAtmoThermalStats</c> works them out. Null when the body's figures could not be read; the root star carries none.</summary>
    public BodyThermal? Thermal { get; set; }

    // Deliberately NO "eccentricAnomaly" field: see the class doc.
    //
    // Mass, SurfaceGravity and HillSphere are carried even though a client
    // could derive each from GravParameter, Radius and Orbit: a client-side
    // derivation can disagree with the game's own (see HillSphere).
    //
    // These stay deliberately absent, because the game genuinely has no
    // opinion:
    //   escapeVelocity  CelestialBody has no such member at all (member dump)
    //   trueAnomaly     Orbit.trueAnomaly is the LIVE value; a delayed console
    //                   needs it solved at a view time the game knows nothing
    //                   about, which is what the client's Kepler solve is for
    //   rotates         conveyed by RotationPeriod being finite and non-zero
}

/// <summary>
/// The figures the game heats a craft near a body with, as
/// <c>CelestialBody.GetAtmoThermalStats</c> reads them. A curve with any key the
/// game evaluates other than as a plain cubic Hermite, or any figure it could not
/// read, leaves the whole block null rather than part of it.
/// </summary>
/// <category>Solar system and fleet</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class BodyThermal
{
    /// <summary>How well the body radiates its heat (<c>CelestialBody.emissivity</c>), from 0 to 1.</summary>
    [SitrepUnit(Units.Ratio)]
    public double Emissivity { get; set; }

    /// <summary>The share of sunlight the body reflects (<c>CelestialBody.albedo</c>), from 0 to 1.</summary>
    [SitrepUnit(Units.Ratio)]
    public double Albedo { get; set; }

    /// <summary>The length of the body's day from one noon to the next (<c>CelestialBody.solarDayLength</c>).</summary>
    [SitrepUnit(Units.Seconds)]
    public double SolarDayLength { get; set; }

    /// <summary>The heat of the body's own interior, added to its surface temperature (<c>CelestialBody.coreTemperatureOffset</c>).</summary>
    [SitrepUnit(Units.Kelvin)]
    public double CoreTemperatureOffset { get; set; }

    /// <summary>The air's temperature at sea level (<c>CelestialBody.GetTemperature(0)</c>). Null on a body with no air.</summary>
    [SitrepUnit(Units.Kelvin)]
    public double? SeaLevelTemperature { get; set; }

    /// <summary>The temperature added at each latitude (<c>latitudeTemperatureBiasCurve</c>), by latitude in degrees. Empty on a body with no air.</summary>
    public IReadOnlyList<AngleTemperatureKey> LatitudeTemperatureBias { get; set; } = new List<AngleTemperatureKey>();

    /// <summary>The temperature added at each latitude in full sun, scaled by how much sun the place gets (<c>latitudeTemperatureSunMultCurve</c>). Empty on a body with no air.</summary>
    public IReadOnlyList<AngleTemperatureKey> LatitudeTemperatureSunMult { get; set; } = new List<AngleTemperatureKey>();

    /// <summary>The temperature added by season, by the body's true anomaly in degrees (<c>axialTemperatureSunBiasCurve</c>). Empty on a body with no air.</summary>
    public IReadOnlyList<AngleTemperatureKey> AxialTemperatureSunBias { get; set; } = new List<AngleTemperatureKey>();

    /// <summary>How strongly each latitude feels the season, by latitude in degrees (<c>axialTemperatureSunMultCurve</c>). The game also adds this curve's value to a temperature in kelvin when it works out the body's day and night extremes, so its value is read both ways. Empty on a body with no air.</summary>
    public IReadOnlyList<AngleRatioKey> AxialTemperatureSunMult { get; set; } = new List<AngleRatioKey>();

    /// <summary>The temperature added by where the body is along an eccentric orbit, by 0 at periapsis to 1 at apoapsis (<c>eccentricityTemperatureBiasCurve</c>). Empty on a body with no air.</summary>
    public IReadOnlyList<ShareTemperatureKey> EccentricityTemperatureBias { get; set; } = new List<ShareTemperatureKey>();
}

/// <summary>One key of a curve of temperature by angle, evaluated as a cubic Hermite between keys and held flat beyond the first and last.</summary>
/// <category>Solar system and fleet</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class AngleTemperatureKey
{
    /// <summary>Where the key sits on the curve.</summary>
    [SitrepUnit(Units.Degrees)]
    public double AngleDegrees { get; set; }

    /// <summary>The curve's temperature at the key.</summary>
    [SitrepUnit(Units.Kelvin)]
    public double Temperature { get; set; }

    /// <summary>The change the curve's slope arriving at the key makes over one degree.</summary>
    [SitrepUnit(Units.Kelvin)]
    public double InSlope { get; set; }

    /// <summary>The change the curve's slope leaving the key makes over one degree.</summary>
    [SitrepUnit(Units.Kelvin)]
    public double OutSlope { get; set; }
}

/// <summary>One key of a curve of a multiplier by angle, evaluated as a cubic Hermite between keys and held flat beyond the first and last.</summary>
/// <category>Solar system and fleet</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class AngleRatioKey
{
    /// <summary>Where the key sits on the curve.</summary>
    [SitrepUnit(Units.Degrees)]
    public double AngleDegrees { get; set; }

    /// <summary>The curve's ratio at the key.</summary>
    [SitrepUnit(Units.Ratio)]
    public double Ratio { get; set; }

    /// <summary>The change the curve's slope arriving at the key makes over one degree.</summary>
    [SitrepUnit(Units.Ratio)]
    public double InSlope { get; set; }

    /// <summary>The change the curve's slope leaving the key makes over one degree.</summary>
    [SitrepUnit(Units.Ratio)]
    public double OutSlope { get; set; }
}

/// <summary>One key of a curve of temperature by a share from 0 to 1, evaluated as a cubic Hermite between keys and held flat beyond the first and last.</summary>
/// <category>Solar system and fleet</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class ShareTemperatureKey
{
    /// <summary>Where the key sits on the curve.</summary>
    [SitrepUnit(Units.Ratio)]
    public double Share { get; set; }

    /// <summary>The curve's temperature at the key.</summary>
    [SitrepUnit(Units.Kelvin)]
    public double Temperature { get; set; }

    /// <summary>The change the curve's slope arriving at the key makes over the whole share, from 0 to 1.</summary>
    [SitrepUnit(Units.Kelvin)]
    public double InSlope { get; set; }

    /// <summary>The change the curve's slope leaving the key makes over the whole share, from 0 to 1.</summary>
    [SitrepUnit(Units.Kelvin)]
    public double OutSlope { get; set; }
}

/// <summary>
/// A body's atmosphere, present on a <see cref="BodyEntry"/> only when the body
/// actually has one (null otherwise, never an all-null placeholder).
/// <internal>
/// Mirrors the nested dict SystemViewProvider.BuildAtmosphere emits.
/// </internal>
/// </summary>
/// <category>Solar system and fleet</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class AtmosphereEntry
{
    /// <summary>Atmosphere height, metres (<c>CelestialBody.atmosphereDepth</c>); null when absent.</summary>
    [SitrepUnit(Units.Metres)]
    [SitrepStatic]
    public double? Depth { get; set; }

    /// <summary>Whether the atmosphere is breathable / oxygenated (<c>CelestialBody.atmosphereContainsOxygen</c>); null when absent.</summary>
    [SitrepUnit(Units.Flag)]
    [SitrepStatic]
    public bool? HasOxygen { get; set; }

    /// <summary>Sea-level pressure, kPa (<c>CelestialBody.atmospherePressureSeaLevel</c>); null when absent.</summary>
    [SitrepUnit(Units.Kilopascals)]
    [SitrepStatic]
    public double? SeaLevelPressure { get; set; }

    /// <summary>
    /// Altitudes of the <see cref="Pressures"/> samples, metres above sea
    /// level, ascending from 0; null when the stream does not report a
    /// profile. Same length as <see cref="Pressures"/>. Fixed for the session.
    /// <internal>
    /// It costs 16 to 48 points per atmospheric body, which on a real RO
    /// install (33 bodies, 11 with air) is 5.2 kB added to a 23.3 kB
    /// trackingStation.bodies emit, re-sent every second for a table that is fixed for
    /// the session. If the channel is given a change-gate that can see a
    /// payload has not moved, this is the field that gains most from it.
    /// Measured against the ten pressure curves the RSS install ships, the worst
    /// reconstruction error is 1.51%, and 1.12% on every body but Pluto, whose
    /// near-vacuum air runs the point cap out.
    /// </internal>
    /// </summary>
    /// <remarks>
    /// <para>Spacing is chosen per body rather than fixed, because the shape
    /// varies enormously: RSS Earth's table runs to 94 km and Saturn's to
    /// 1,270 km. Points are placed so that linear interpolation of log
    /// pressure between neighbouring samples stays within about 1% of the
    /// game's curve, up to 48 points per body. Interpolate in log pressure,
    /// not linearly.</para>
    ///
    /// <para>The table ends six decades below sea level, not at
    /// <see cref="Depth"/>. Above that the game's own curve is a cubic
    /// plunging into a hard zero at the ceiling, which no interpolation in log
    /// space can follow and which carries no pressure worth stating. A
    /// consumer draws to the last sample and takes <see cref="Depth"/> as
    /// where the air formally ends.</para>
    /// </remarks>
    [SitrepUnit(Units.Metres)]
    [SitrepStatic]
    public double[]? PressureAltitudes { get; set; }

    /// <summary>
    /// Pressure at each <see cref="PressureAltitudes"/> entry, kPa, as the
    /// game's own <c>CelestialBody.GetPressure</c> returns it; null when the
    /// stream does not report a profile.
    /// </summary>
    /// <remarks>
    /// <para>Sampled rather than modelled because the exponential
    /// <c>P0·exp(-h/H)</c> a client can build from sea-level pressure and a
    /// scale height is not what KSP evaluates, and <c>CelestialBody</c> has no
    /// scale-height field to build it from. A body with
    /// <c>atmosphereUsePressureCurve</c> set follows a tabulated curve, as
    /// stock's own atmospheres and RealAtmospheres-style packs do; against the
    /// RSS Earth curve the exponential is out by a factor of sixteen at
    /// altitude. The sampled values are correct for stock and for any planet
    /// pack.</para>
    ///
    /// <para>Rounded to six significant figures. The curve path evaluates in
    /// float32 inside Unity's own <c>AnimationCurve</c>, so more digits would
    /// be inventing precision, and six is far below the 1% spacing
    /// tolerance.</para>
    /// </remarks>
    [SitrepUnit(Units.Kilopascals)]
    [SitrepStatic]
    public double[]? Pressures { get; set; }
}

/// <summary>
/// A body's Keplerian orbital elements, present on every
/// <see cref="BodyEntry"/> except the root star. Each element is
/// independently <c>null</c> when its value is absent or non-finite, never a
/// NaN token on the wire. Every orbit has a defined node and periapsis, an
/// equatorial or circular one included, so a <c>null</c> <see cref="Lan"/> or
/// <see cref="ArgPe"/> is a genuine absence and never stands for either shape.
/// <internal>
/// Emitted by SystemViewProvider.BuildOrbit through the shared
/// non-finite-is-absent rule. KSP's Orbit takes Vector3d.right as an
/// equatorial orbit's node and sets argumentOfPeriapsis to 0 for a circular
/// one, so neither element is NaN for either shape.
/// </internal>
///
/// <para>Units follow KSP's own, which are mixed: <see cref="Sma"/> in
/// metres; <see cref="Inc"/>, <see cref="Lan"/> and <see cref="ArgPe"/> in
/// degrees; <see cref="MeanAnomalyAtEpoch"/> in radians; <see cref="Epoch"/>
/// in UT seconds. There is no eccentric anomaly field (see
/// <see cref="BodyEntry"/>).</para>
/// <internal>
/// Emitted by SystemViewProvider.BuildOrbit.
/// </internal>
/// </summary>
/// <category>Solar system and fleet</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class OrbitEntry
{
    /// <summary>Semi-major axis, metres.</summary>
    [SitrepUnit(Units.Metres)]
    public double? Sma { get; set; }

    /// <summary>Eccentricity.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double? Ecc { get; set; }

    /// <summary>Inclination, degrees.</summary>
    [SitrepUnit(Units.Degrees)]
    public double? Inc { get; set; }

    /// <summary>Longitude of ascending node, degrees.</summary>
    [SitrepUnit(Units.Degrees)]
    public double? Lan { get; set; }

    /// <summary>Argument of periapsis, degrees.</summary>
    [SitrepUnit(Units.Degrees)]
    public double? ArgPe { get; set; }

    /// <summary>Mean anomaly at epoch, radians.</summary>
    [SitrepUnit(Units.Radians)]
    public double? MeanAnomalyAtEpoch { get; set; }

    /// <summary>Epoch UT, seconds.</summary>
    [SitrepUnit(Units.UniversalTime)]
    public double? Epoch { get; set; }

    /// <summary>
    /// The gravitational parameter these elements are a conic about, in m³/s²,
    /// where it is not the parent body's alone: a body whose own mass is included
    /// states the parent's and its own together. Absent otherwise, and then the
    /// elements are read with the parent body's
    /// <see cref="BodyEntry.GravParameter"/>.
    /// </summary>
    [SitrepUnit(Units.CubicMetresPerSecondSquared)]
    public double? OrbitGravParameter { get; set; }

}

/// <summary>
/// Every object the
/// receiving command centre knows of, craft and tracked space objects alike,
/// one entry each, wrapped as <c>{ "entries": [ ... ] }</c>. Like
/// <see cref="SystemBodies"/>, it carries no per-payload <c>Meta</c>: that
/// rides the envelope.
///
/// <para>Each command centre is sent its own catalog and no other
/// centre's. A centre knows an object in two ways, and an entry is made of
/// both.</para>
///
/// <para><b>By sight: where it is.</b> An object's orbit, its situation and its
/// body are tracked by looking at it, whether or not it has a radio and
/// whether or not it is in contact. That reaches a centre in a straight line
/// at light speed, through no relay, so a burn far away shows here after the
/// distance between the craft and this centre and no sooner. An object with
/// no radio at all (debris, an asteroid, a flag, a crewed craft with no
/// antenna) is known this way only: it is listed, with its name and kind, once
/// light from it has had time to reach this centre, and removed the same delay
/// after it is gone.</para>
///
/// <para><b>By radio: everything else.</b> A craft's crew and its link are its
/// own to say, and arrive over its radio's route at that route's signal delay.
/// A craft that has been seen and not yet heard has no crew count and no
/// link state, which are absent and not zero. Where a craft has a radio its
/// location is as fresh as the newer of the two.</para>
///
/// <para><b>Contact.</b> Whether this centre is in contact with each craft is
/// what has reached this centre: in contact, silent, overdue, lost or gone.
/// Only the home centre declares a craft lost, and a centre shows the
/// declaration once it has reached it.</para>
///
/// <para>What can be tracked by sight is the game's own tracking station
/// rule at the station's current level. Where the game lets the station
/// place no object at all, nothing is known by sight and every entry is what
/// was heard.</para>
/// <internal>
/// Each entry is SystemViewProvider.BuildTrackingStationCatalog's shape, read with the
/// craft's CraftState and its CraftSighting (merged by CraftSighting.Known)
/// and published per centre by ContactPlanSource, which adds the contact
/// fields from CentreHearing. The tracking rule is
/// GameVariables.GetOrbitDisplayMode at the tracking station's level, read in
/// Gonogo.KSP's ContactPlanUplink; every stock level answers AllOrbits or
/// better, and an object with no state vectors is left out at capture.
/// </internal>
/// </summary>
/// <category>Solar system and fleet</category>
[SitrepContract]
[SitrepTopic("trackingStation.catalog")]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class TrackingStationCatalog
{
    /// <summary>Every object this centre knows of, loaded or not, in id order. Debris and asteroids are included.</summary>
    public IReadOnlyList<CatalogEntry> Entries { get; set; } = new List<CatalogEntry>();
}

/// <summary>
/// A roster vessel's control level, as stock CommNet reports it
/// (<c>Vessel.connection.GetControlLevel()</c>), for
/// <see cref="CatalogEntry.CommsControlSource"/>. Not the same type as
/// <see cref="Sitrep.Contract.CommsControlSource"/>, which belongs to the
/// active vessel's <c>comms.*</c> channels and whatever comms mod provides
/// them.
/// </summary>
/// <category>Solar system and fleet</category>
#if SITREP_CODEGEN
[TsEnum]
#endif
[SitrepContract]
public enum RosterCommsControlSource
{
    /// <summary>A measurement: the vessel has no control source.</summary>
    None,

    /// <summary>Partial control: KSP's <c>PARTIAL_MANNED</c> or <c>PARTIAL_UNMANNED</c> level, such as a probe core with no link home.</summary>
    Partial,

    /// <summary>Full control: KSP's <c>FULL</c> level.</summary>
    Full,

    /// <summary>
    /// The game reported a control level this build does not name. Not
    /// <see cref="None"/>: nothing was measured to be absent, the level simply
    /// has no tier here yet.
    /// </summary>
    Unknown,
}

/// <summary>
/// How a command centre last learned where an object in its
/// <see cref="TrackingStationCatalog"/> is.
/// </summary>
/// <category>Solar system and fleet</category>
#if SITREP_CODEGEN
[TsEnum]
#endif
[SitrepContract]
public enum RosterPlaceSource
{
    /// <summary>The vessel said where it is, over a link that reached the centre.</summary>
    Heard,

    /// <summary>The centre saw the vessel there, with nothing between them.</summary>
    Seen,
}

/// <summary>
/// Whether the command centre a catalog belongs to is in contact with a
/// craft, as that centre knows it, for <see cref="CatalogEntry.Contact"/>.
/// </summary>
/// <category>Solar system and fleet</category>
#if SITREP_CODEGEN
[TsEnum]
#endif
[SitrepContract]
public enum CatalogContact
{
    /// <summary>The newest word to reach the centre says a link reaches it from the craft.</summary>
    InContact,

    /// <summary>No link reaches the centre, and the ground's expected return, if it has one, has not yet passed by more than its allowance.</summary>
    Silent,

    /// <summary>No link reaches the centre, and the expected return, allowance included, has passed.</summary>
    Overdue,

    /// <summary>The home centre has declared the craft lost, and the declaration has reached this centre.</summary>
    Lost,

    /// <summary>The centre knows the craft is gone, from its last frame over a link or from seeing it go.</summary>
    Gone,
}

/// <summary>How a craft that has ended left the game, for <see cref="CatalogEntry.EndKind"/>.</summary>
/// <category>Solar system and fleet</category>
#if SITREP_CODEGEN
[TsEnum]
#endif
[SitrepContract]
public enum CatalogEnd
{
    /// <summary>The craft was destroyed.</summary>
    Destroyed,

    /// <summary>The player ended the craft from the Tracking Station. Its crew leave the roster as missing, back after the game's respawn period, and no reputation is charged: see <see cref="CatalogEntry.CrewDead"/> and <see cref="CatalogEntry.CrewMissing"/>.</summary>
    Terminated,
}

/// <summary>What a command centre knows of a craft's crew, which only a link can tell it.</summary>
/// <category>Solar system and fleet</category>
#if SITREP_CODEGEN
[TsEnum]
#endif
[SitrepContract]
public enum CatalogCrew
{
    /// <summary>The centre is in contact with the craft, so its crew is as the craft last reported it.</summary>
    Known,

    /// <summary>No link reaches the centre, so the crew it lists is the crew it last heard of, which may have changed since.</summary>
    Unknown,

    /// <summary>
    /// The home centre has declared the craft lost and the declaration has
    /// reached this centre, or the centre saw the craft destroyed with no link
    /// to say more, so its crew is presumed lost with it.
    /// </summary>
    PresumedLost,

    /// <summary>The craft's last report over a link says it was destroyed with its crew aboard.</summary>
    Lost,
}

/// <summary>
/// One object in a <see cref="TrackingStationCatalog"/>: a craft, or a space
/// object the tracking station follows. An object with no resolvable stable
/// id is left out rather than given a made-up one, so <see cref="VesselId"/>
/// is always present.
/// </summary>
/// <category>Solar system and fleet</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class CatalogEntry
{
    /// <summary>Stable subject id (KSP vessel GUID). Always present, entries without one are dropped.</summary>
    [SitrepUnit(Units.Id)]
    public string VesselId { get; set; } = "";

    /// <summary>Display name; defaults to the empty string, never null.</summary>
    [SitrepUnit(Units.Text)]
    public string Name { get; set; } = "";

    /// <summary>Vessel type, as the numeric value of <see cref="Sitrep.Contract.VesselType"/>.</summary>
    [SitrepUnit(Units.Enumeration)]
    public VesselType VesselType { get; set; }

    /// <summary>Flight situation, as the numeric value of <see cref="Sitrep.Contract.Situation"/>.</summary>
    [SitrepUnit(Units.Enumeration)]
    public Situation Situation { get; set; }

    /// <summary>Index of this vessel's main body among the bodies <c>trackingStation.bodies</c> lists; null when absent or unresolved.</summary>
    [SitrepUnit(Units.Id)]
    public int? BodyIndex { get; set; }

    /// <summary>
    /// The named launch or landing site the vessel is at, as a player would
    /// read it (for example "Runway" or "Woomerang Launch Site"). Null when it
    /// is on the ground somewhere with no named site, and null when it is not
    /// on the ground at all: an airborne or orbiting vessel has no site.
    /// </summary>
    [SitrepUnit(Units.Text)]
    public string? LandedAt { get; set; }

    /// <summary>
    /// Body-fixed surface latitude in degrees while the vessel is landed,
    /// splashed or pre-launch. Null for a vessel in flight or in orbit, since
    /// the point beneath it sweeps at orbital rate and is not where it is.
    /// Null together with <see cref="Longitude"/>.
    /// </summary>
    [SitrepUnit(Units.Degrees)]
    public double? Latitude { get; set; }

    /// <summary>Body-fixed surface longitude in degrees, wrapped to (-180, 180]. Null exactly when <see cref="Latitude"/> is.</summary>
    [SitrepUnit(Units.Degrees)]
    public double? Longitude { get; set; }

    /// <summary>
    /// Kerbals aboard right now, read from the loaded vessel when it is
    /// loaded and from its saved state otherwise, so an unloaded background
    /// vessel still reports a real count. 0 is an uncrewed vessel; null means
    /// only that the read failed.
    /// <internal>
    /// KspHost.BuildVesselRosterEntry reads Vessel crew or ProtoVessel, and
    /// omits the raw key rather than fabricate a zero.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.Count)]
    public int? CrewCount { get; set; }

    /// <summary>Seat capacity, read the same way as <see cref="CrewCount"/>. Null only if the read failed.</summary>
    [SitrepUnit(Units.Count)]
    public int? CrewCapacity { get; set; }

    /// <summary>
    /// Whether this vessel has a live control link home, as the receiving
    /// centre has heard it: an outage shows one of the centre's signal delays
    /// after the vessel's last light, and its return when its light arrives
    /// again. Read for every roster vessel, loaded or not. For the loaded vessel
    /// it is the game's own live connection; for any other vessel it is whether
    /// the active comms backend finds a route from the vessel to a ground
    /// station on the network as it stands now.
    ///
    /// <para>Null means unknown, not "no link". Three causes: the vessel's own
    /// link report has not reached this centre yet; rarely, a scene
    /// transition; and always, for the <c>Debris</c>, <c>SpaceObject</c>
    /// (asteroids and comets) and <c>Unknown</c> vessel types, which CommNet
    /// never gives a connection (<c>CommNet.CommNetVessel.OnStart</c>). A
    /// debris or asteroid entry carries null here on every sample. A vessel
    /// that is not loaded also reads null when no comms backend is active yet
    /// or its route could not be asked for.</para>
    /// <internal>
    /// The game recomputes a vessel's own connected flag and control path for a
    /// vessel that is not loaded only when it starts and when it is focused on a
    /// map, so that flag reads false for a vessel the network reaches. A fresh
    /// route solve per vessel, kept a few seconds, replaces it; the delivery ledger
    /// reads the same answer so the roster and the ledger cannot disagree.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool? CommsConnected { get; set; }

    /// <summary>
    /// The same connection's control level. Null under the same condition as
    /// <see cref="CommsConnected"/>, including the permanent Debris,
    /// SpaceObject and Unknown vessel-type case described there, and for every
    /// vessel that is not loaded, since the game recomputes the level only while
    /// the vessel is loaded.
    /// </summary>
    [SitrepUnit(Units.Enumeration)]
    public RosterCommsControlSource? CommsControlSource { get; set; }

    /// <summary>
    /// The number of hops in this vessel's route to a ground station: 1 is a
    /// direct link, 2 or more is relayed. It is a count of the path the
    /// vessel's signal delay is measured over, as the receiving centre has
    /// heard it. Null means no route is known, not "no link": the link is
    /// <see cref="CommsConnected"/>. It is null while the centre knows of no
    /// link, in a save with no comms model, and where the game holds no path to
    /// a ground station for the vessel.
    /// <internal>
    /// Counted by Comms.CraftRoute over FleetCommsReader.ReadVesselRoute, the
    /// hop list the fleet delay prices. Added beside CommsControlSource, which
    /// is a control level and says nothing of the route.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.Count)]
    public int? CommsRouteHops { get; set; }

    /// <summary>
    /// This vessel's own orbital elements, the same shape as
    /// <see cref="BodyEntry.Orbit"/>, about the body at
    /// <see cref="BodyIndex"/>. This is what positions a roster vessel: there
    /// is no separate position field, so derive its position from this orbit,
    /// joined by <see cref="VesselId"/>. Null when the vessel has no orbit yet
    /// (during a scene transition), never a sentinel.
    /// <internal>
    /// Filled by the same SystemViewProvider.BuildOrbit routine as BodyEntry.Orbit.
    /// </internal>
    /// </summary>
    public OrbitEntry? Orbit { get; set; }

    /// <summary>
    /// How the centre this list belongs to last learned where the vessel is:
    /// heard over a link, or seen. The place is whichever of the two is newer.
    /// A vessel can be seen while no link reaches it, so a seen place says
    /// nothing about its crew or its link. Null where the producer does not say.
    /// </summary>
    [SitrepUnit(Units.Enumeration)]
    public RosterPlaceSource? PlaceSource { get; set; }

    /// <summary>
    /// The universal time the place this entry gives was true at: when the
    /// vessel said it, or when the light the centre saw it by left it. Null
    /// exactly when <see cref="PlaceSource"/> is.
    /// </summary>
    [SitrepUnit(Units.UniversalTime)]
    public double? PlaceAsOfUt { get; set; }

    /// <summary>
    /// Whether this centre is in contact with the craft, as this centre knows
    /// it. Null where no word of any route to the craft has ever reached this
    /// centre, which is always the case for an object with no radio.
    ///
    /// <para>This is the field that answers "is this centre in contact":
    /// <c>InContact</c> means the craft's signal reaches this centre now.
    /// <see cref="CommsConnected"/> answers a different question, whether the
    /// craft has a control link home at all, which it can have while this
    /// centre is out of its reach.</para>
    /// </summary>
    [SitrepUnit(Units.Enumeration)]
    public CatalogContact? Contact { get; set; }

    /// <summary>
    /// The universal time this centre last knows it had a link to the craft:
    /// now, while in contact. Null when it knows of none.
    /// </summary>
    [SitrepUnit(Units.UniversalTime)]
    public double? LastContactUt { get; set; }

    /// <summary>
    /// The universal time this centre expects to hear the silent craft again:
    /// when the ground predicts a link will reopen, plus the light-time from
    /// the craft to this centre. Null while in contact, when the ground has no
    /// prediction, and at a crewed centre, whose own line to the craft the
    /// ground's geometry does not predict.
    /// </summary>
    [SitrepUnit(Units.UniversalTime)]
    public double? ExpectedReturnUt { get; set; }

    /// <summary>
    /// The universal time past which the craft is overdue at this centre:
    /// <see cref="ExpectedReturnUt"/> and the allowance the ground gives a
    /// late return. Null exactly when <see cref="ExpectedReturnUt"/> is.
    /// </summary>
    [SitrepUnit(Units.UniversalTime)]
    public double? OverdueAfterUt { get; set; }

    /// <summary>
    /// The universal time the home centre declared the craft lost, once that
    /// declaration has reached this centre. Kept after a declaration is
    /// withdrawn, beside a <see cref="Contact"/> that is no longer
    /// <see cref="CatalogContact.Lost"/>. Null when no declaration has reached
    /// this centre.
    /// </summary>
    [SitrepUnit(Units.UniversalTime)]
    public double? DeclaredLostUt { get; set; }

    /// <summary>
    /// What this centre knows of the craft's crew: <see cref="CrewCount"/> is
    /// as of <see cref="LastContactUt"/>, and is known only while the centre is
    /// in contact. For a destroyed craft it is lost when the centre heard the
    /// end over a link and presumed lost when it only saw it. Null when the
    /// crew this centre last heard of is none or unread, and when no word of
    /// any route to the craft has reached it.
    /// </summary>
    [SitrepUnit(Units.Enumeration)]
    public CatalogCrew? Crew { get; set; }

    /// <summary>
    /// How this centre learned the craft was destroyed: heard, from its last
    /// report over a link, or seen. A destroyed craft stays listed, with
    /// <see cref="Contact"/> <see cref="CatalogContact.Gone"/>, until the
    /// player dismisses it with <c>trackingStation.catalog.dismiss</c>. A
    /// recovered craft, one docked into another, and debris, flags and other
    /// objects nobody flew leave the catalog when they go. Null while this
    /// centre knows of no end.
    /// </summary>
    [SitrepUnit(Units.Enumeration)]
    public RosterPlaceSource? EndSource { get; set; }

    /// <summary>
    /// The universal time of the report or sighting that told this centre the
    /// craft was destroyed. A centre that had no line to the craft when it went
    /// sees it gone only when its place next comes into view, so this can be
    /// later than the destruction itself. Null exactly when
    /// <see cref="EndSource"/> is.
    /// </summary>
    [SitrepUnit(Units.UniversalTime)]
    public double? EndedUt { get; set; }

    /// <summary>
    /// Whether the craft this centre knows has ended was destroyed or ended by
    /// the player from the Tracking Station. Null exactly when
    /// <see cref="EndSource"/> is.
    /// </summary>
    [SitrepUnit(Units.Enumeration)]
    public CatalogEnd? EndKind { get; set; }

    /// <summary>
    /// For a craft the player ended from the Tracking Station, how many of its
    /// crew the game's roster marks dead after the end. Null for any other end
    /// and when the roster was not read.
    /// </summary>
    [SitrepUnit(Units.Count)]
    public int? CrewDead { get; set; }

    /// <summary>
    /// For a craft the player ended from the Tracking Station, how many of its
    /// crew the game's roster marks missing after the end: they return to the
    /// roster when the game's respawn period for them ends. Null for any other
    /// end and when the roster was not read.
    /// </summary>
    [SitrepUnit(Units.Count)]
    public int? CrewMissing { get; set; }

    /// <summary>
    /// The parts of this craft that carry a camera, as the craft last reported
    /// them to this centre: each part's flight id in the form of
    /// <see cref="VesselPart.Id"/>, in ascending numeric order. A part that
    /// leaves the craft, by a split or by being destroyed, leaves this list
    /// when the craft's report of it reaches this centre, and the craft a split
    /// makes lists its own parts from its first report. Useful for listing and
    /// labelling a craft's cameras as this centre knows the craft.
    ///
    /// <para>Null when no report of the craft's cameras has reached this
    /// centre, which is always the case with no camera Uplink installed and
    /// for an object this centre has only seen. An empty list is a craft that
    /// reported carrying no camera. Seeing the craft never changes it.</para>
    /// <internal>
    /// Filled at capture from the ICraftCameraParts providers, carried in the
    /// craft's CraftState roster and kept by CentreHearing where a later
    /// report says nothing.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.Id)]
    public IReadOnlyList<string>? CameraPartIds { get; set; }
}

/// <summary>
/// Take a craft that was destroyed or declared lost off
/// the catalog of the command centre the command is sent from. Every other
/// centre keeps listing it until it is dismissed there. A craft that centre
/// knows of no end or loss for stays listed, so a dismissal sent before the
/// news has arrived changes nothing.
///
/// <para>A lost craft is listed again once the centre hears it is back in
/// contact, and the craft being flown stays listed until another is
/// flown.</para>
///
/// <para>Never delayed: the catalog is the ground's own record.</para>
/// </summary>
/// <category>Command arguments</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepCommand("trackingStation.catalog.dismiss", Delay = DelayRole.TrueNow)]
public class TrackingStationDismissArgs
{
    /// <summary>The craft, by <see cref="CatalogEntry.VesselId"/>.</summary>
    [SitrepUnit(Units.Id)]
    public string VesselId { get; set; } = "";
}
