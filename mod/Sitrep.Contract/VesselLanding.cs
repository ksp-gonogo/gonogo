#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif

namespace Sitrep.Contract;

/// <summary>
/// Landing data for the active
/// vessel that needs the terrain map of the body below (slope, roughness and
/// elevation at the touchdown site), plus an atmosphere-aware descent estimate
/// built from the vessel's measured drag. The vacuum ballistic figures (which
/// need no terrain) are not here; a client solves those itself.
///
/// <para>The whole payload is absent unless the vessel is descending toward a
/// solid surface: the body must have a solid surface and terrain, and the
/// vessel must be descending towards it within the prediction horizon. It is
/// absent too once the vessel has landed or splashed down, and while it waits to
/// launch. So it never carries a leftover reading from orbit, or a 0 from a
/// body with no terrain.</para>
///
/// <para>Every field is nullable, and null means that input is unavailable
/// this tick (no terrain fit, not in an atmosphere, and so on), never an
/// unverified 0.</para>
/// <internal>
/// The terrain map is KSP's PQS heightmap; a body with PQS terrain is one that
/// has a map to fit.
/// </internal>
/// </summary>
/// <category>Vessel</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepTopic("vessel.landing", DisplayName = "Active vessel landing")]
public class VesselLanding
{
    /// <summary>
    /// Which class of landing readout is valid this tick, so a client can render
    /// the state rather than infer it from which fields are null. One of
    /// <c>"atmospheric-aware"</c> (the atmospheric descent fields are solved),
    /// <c>"terrain-assessed"</c> (no atmospheric solution, but a terrain slope
    /// fit exists) or <c>"vacuum-solved"</c> (neither). <c>"no-solution"</c> is
    /// part of the vocabulary but not currently produced.
    /// </summary>
    [SitrepUnit(Units.Text)]
    public string? Outcome { get; set; }

    /// <summary>
    /// Where the terrain fields were sampled this tick: <c>"predicted"</c> (at
    /// the mod's predicted touchdown point, the site the vessel is heading for)
    /// or <c>"sub-vessel"</c> (directly under the vessel, when there is no
    /// touchdown prediction). Show it, so the operator knows whether they are
    /// seeing downrange or under-ship terrain. Null when no terrain was
    /// sampled.
    /// </summary>
    [SitrepUnit(Units.Text)]
    public string? SampleSource { get; set; }

    /// <summary>Latitude in degrees of the point the terrain fields were
    /// sampled at: the predicted touchdown point, or the vessel's own latitude
    /// when <see cref="SampleSource"/> is <c>"sub-vessel"</c>.</summary>
    [SitrepUnit(Units.Degrees)]
    public double? PredictedLatitude { get; set; }

    /// <summary>Longitude in degrees of the sampled point, on the same terms as
    /// <see cref="PredictedLatitude"/> and always present together with it.</summary>
    [SitrepUnit(Units.Degrees)]
    public double? PredictedLongitude { get; set; }

    /// <summary>Terrain elevation in metres at the sampled point, KSP's
    /// <c>CelestialBody.TerrainAltitude(lat, lon, allowNegative: true)</c>, so
    /// ocean floor reads as negative rather than clamping to 0.</summary>
    [SitrepUnit(Units.Metres)]
    public double? PredictedTerrainElevation { get; set; }

    /// <summary>Terrain slope in degrees at the sampled point, from a plane fit
    /// over sampled heights (so a bowl is not mistaken for an incline). The
    /// tip-over risk readout, available while still descending. Null when the
    /// plane fit fails.</summary>
    [SitrepUnit(Units.Degrees)]
    public double? PredictedSlopeAngle { get; set; }

    /// <summary>The downhill direction at the sampled point in degrees, 0 north,
    /// clockwise: which way the lander falls if it tips. Null when the slope is
    /// too slight to give a direction.</summary>
    [SitrepUnit(Units.Degrees)]
    public double? PredictedSlopeHeading { get; set; }

    /// <summary>The residual standard deviation, in metres, of sampled terrain
    /// height at the sampled point after the fitted slope plane is removed (so
    /// tilt is not counted as roughness), over
    /// <see cref="RoughnessFootprintMeters"/>. The boulder-risk proxy.</summary>
    [SitrepUnit(Units.Metres)]
    public double? PredictedRoughness { get; set; }

    /// <summary>The footprint radius in metres that
    /// <see cref="PredictedRoughness"/> was sampled over, so a client can label
    /// and grade it.</summary>
    [SitrepUnit(Units.Metres)]
    public double? RoughnessFootprintMeters { get; set; }

    /// <summary>The radius in metres the slope plane-fit samples span.</summary>
    [SitrepUnit(Units.Metres)]
    public double? SlopeSampleRadiusMeters { get; set; }

    /// <summary>KSP's biome name at the sampled point (for the vessel's current
    /// position, read <c>vessel.surface.biome</c>), from
    /// <c>ScienceUtil.GetExperimentBiome</c>. Null when the body has no biome
    /// map.</summary>
    [SitrepUnit(Units.Text)]
    public string? PredictedBiome { get; set; }

    /// <summary>The distance in metres of each <see cref="GroundTrackElevations"/>
    /// sample along the predicted ground track, signed: 0 is the point on the
    /// ground beneath the vessel, positive is toward the predicted site and on past
    /// it, negative is behind the vessel. Ascending, the same length as
    /// <see cref="GroundTrackElevations"/>. The strip always holds the ground
    /// directly beneath the vessel, with at least one vessel height (and never less
    /// than 120 m) of ground behind it, and runs on to the far edge of the footprint
    /// of a cone of 60 degrees either side of the vessel's travel vector: where the
    /// cone's two edges, in the plane of the vessel's motion, meet the ground. A
    /// flat or climbing approach has an edge that never meets it, and that edge is
    /// cut at the horizon. The strip also reaches the predicted site and a tenth of
    /// its distance past it. The number of samples is fixed, so they are closer
    /// together the narrower the strip, which narrows as the vessel descends. Null when no track could be sampled.</summary>
    [SitrepUnit(Units.Metres)]
    public double[]? GroundTrackDistances { get; set; }

    /// <summary>Terrain elevation in metres at each
    /// <see cref="GroundTrackDistances"/> entry, from the body's terrain model
    /// (ocean floor reads negative). Null when no track could be sampled.</summary>
    [SitrepUnit(Units.Metres)]
    public double[]? GroundTrackElevations { get; set; }

    /// <summary>A square of terrain elevations in metres around the predicted
    /// site, for a top-down view of it: <see cref="SiteHeightsSize"/> by
    /// <see cref="SiteHeightsSize"/> values row by row, the northern row first and
    /// the western column first in each row, so laying them out in that order puts
    /// north at the top. The grid is centred on
    /// <see cref="SiteHeightsLatitude"/> and <see cref="SiteHeightsLongitude"/>, where
    /// the site was predicted when the grid was read, or on the predicted site when
    /// those are null. Its width is <see cref="SiteHeightsExtentMeters"/>: wide
    /// enough to hold the ground between the vessel and the site, and about the
    /// vessel's height of it either side, so it narrows as the vessel descends and
    /// closes on the site, and it may be a second old. Null when no site could be sampled.</summary>
    [SitrepUnit(Units.Metres)]
    public double[]? SiteHeights { get; set; }

    /// <summary>The skyline the vessel sees, for a view from the vessel: 72 values,
    /// entry <c>i</c> looking along bearing <c>i * 5</c> degrees clockwise from north,
    /// each the highest angle above the level, in degrees, at which terrain is seen
    /// along that bearing out to about 30 km (or the horizon, if nearer). The ground
    /// curves away below the level by <c>range / (2 * radius)</c>, which is included.
    /// It carries the relief beyond <see cref="SiteHeights"/>, which holds only the
    /// ground around the vessel and the site: a view uses it to draw distant hills
    /// and to tell far ground from sky. It says nothing of what hides a nearer
    /// point, since the grid already holds all the ground between the vessel and the
    /// site. Taken from where the vessel was up to a couple of seconds ago. Null when
    /// no site could be sampled.</summary>
    [SitrepUnit(Units.Degrees)]
    public double[]? HorizonAngles { get; set; }

    /// <summary>The number of values along each side of <see cref="SiteHeights"/>.
    /// Null when there is no grid.</summary>
    [SitrepUnit(Units.Count)]
    public int? SiteHeightsSize { get; set; }

    /// <summary>The full width in metres that <see cref="SiteHeights"/> spans.
    /// Null when there is no grid.</summary>
    [SitrepUnit(Units.Metres)]
    public double? SiteHeightsExtentMeters { get; set; }

    /// <summary>The latitude of the middle of <see cref="SiteHeights"/>, north
    /// positive. Null when there is no grid, or when a grid came without its own
    /// place and is centred on the predicted site.
    /// <internal>
    /// A grid is read over several frames while the site moves, so the predicted
    /// site of the same sample is not where it lies. A mod older than this field
    /// sends the grid without it.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.Degrees)]
    public double? SiteHeightsLatitude { get; set; }

    /// <summary>The longitude of the middle of <see cref="SiteHeights"/>, east
    /// positive. Null whenever <see cref="SiteHeightsLatitude"/> is.</summary>
    [SitrepUnit(Units.Degrees)]
    public double? SiteHeightsLongitude { get; set; }

    /// <summary>A second square of terrain elevations in metres, over the ground
    /// inside the circle the vessel looks through: <see cref="ViewHeightsSize"/> by
    /// <see cref="ViewHeightsSize"/> values, in the same row order as
    /// <see cref="SiteHeights"/> and to a tenth of a metre, read from the body's
    /// terrain model (ocean floor reads negative). It is centred on
    /// <see cref="ViewHeightsLatitude"/> and <see cref="ViewHeightsLongitude"/>, and
    /// it may be a second old. Null when <see cref="SiteHeights"/> holds all of that ground finely
    /// enough. Either square may have its values closer together, so where the two
    /// overlap the one with the smaller spacing shows the ground better.
    /// <internal>
    /// The site's own grid is centred on or near the site, so on a shallow approach
    /// the far side of the circle lies past its edge, and near the horizon its points are
    /// several times further apart than those of one fitted to the circle.
    /// LandingViewGrid says when this one is wanted.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.Metres)]
    public double[]? ViewHeights { get; set; }

    /// <summary>The number of values along each side of <see cref="ViewHeights"/>.
    /// Null when there is no such square.</summary>
    [SitrepUnit(Units.Count)]
    public int? ViewHeightsSize { get; set; }

    /// <summary>The full width in metres that <see cref="ViewHeights"/> spans.
    /// Null when there is no such square.</summary>
    [SitrepUnit(Units.Metres)]
    public double? ViewHeightsExtentMeters { get; set; }

    /// <summary>The latitude of the middle of <see cref="ViewHeights"/>, north
    /// positive. Null when there is no such square.</summary>
    [SitrepUnit(Units.Degrees)]
    public double? ViewHeightsLatitude { get; set; }

    /// <summary>The longitude of the middle of <see cref="ViewHeights"/>, east
    /// positive. Null when there is no such square.</summary>
    [SitrepUnit(Units.Degrees)]
    public double? ViewHeightsLongitude { get; set; }

    // The atmospheric fields below come from one instantaneous terminal-velocity model over the same measured drag, so they are present or absent together.

    /// <summary>Terminal velocity in m/s at the current altitude and
    /// configuration, from the measured aggregate drag force against local
    /// gravity. An estimate that assumes the current configuration holds (same
    /// attitude, no parachute yet to open). A craft making more lift than drag is
    /// gliding, and lift counts with the drag, so this is the speed its glide
    /// settles at. Null outside an atmosphere, or when the vessel's parts could
    /// not be read.</summary>
    [SitrepUnit(Units.MetresPerSecond)]
    public double? TerminalVelocity { get; set; }

    /// <summary>Projected touchdown speed in m/s under a terminal descent to the
    /// ground (terminal velocity scaled to ground-level density), on the drag
    /// measured now, or on the lift and drag together for a craft that is gliding.
    /// It is the speed along the craft's path, so a glide's is mostly over the
    /// ground. It leaves out any parachute still to open fully;
    /// <see cref="FullDeployTouchdownSpeed"/> counts them. In an atmosphere, use
    /// one of the two rather than a vacuum impact speed. Null outside an
    /// atmosphere.</summary>
    [SitrepUnit(Units.MetresPerSecond)]
    public double? ProjectedTouchdownSpeed { get; set; }

    /// <summary>Atmosphere-aware time to impact in seconds, integrating the
    /// terminal-velocity profile down the density column on the drag measured
    /// now. A craft that is gliding is taken to go on down at its present angle.
    /// <see cref="FullDeployTimeToImpact"/> is the same with the parachutes
    /// still to open counted. Null outside an atmosphere.</summary>
    [SitrepUnit(Units.Seconds)]
    public double? AtmosphericTimeToImpact { get; set; }

    /// <summary>The instantaneous descent regime: <c>"at-terminal"</c>,
    /// <c>"decelerating"</c> or <c>"accelerating"</c>. Null outside an
    /// atmosphere.</summary>
    [SitrepUnit(Units.Text)]
    public string? DescentRegime { get; set; }

    /// <summary>The aggregate aerodynamic drag force divided by the vessel's
    /// weight (local gravity): the numeric form of <see cref="DescentRegime"/>.
    /// For a craft making more lift than drag it is the lift and drag together
    /// that are divided by the weight.
    /// &gt;1 decelerating (drag beats gravity), 1 at terminal, &lt;1 still
    /// accelerating. A dimensionless ratio from 0 upward like TWR, not a 0..1
    /// fraction. Null outside an atmosphere, and for a weightless vessel.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double? DragToWeightRatio { get; set; }

    /// <summary>Parachute state affecting the estimate: <c>"none"</c> (no
    /// parachute is staged or open), <c>"armed"</c> (a parachute is staged and
    /// waiting to open: a future jump in drag the estimate cannot see, so flag
    /// it) or <c>"deployed"</c> (a parachute is open or semi-deployed). A
    /// semi-deployed parachute's streamer is in the measured drag, and the far
    /// greater drag it gives once fully open is not:
    /// <see cref="ParachuteDeployment"/> tells the two apart, and
    /// <see cref="FullDeployTouchdownSpeed"/> counts the opening. Null outside
    /// an atmosphere.</summary>
    [SitrepUnit(Units.Text)]
    public string? ParachuteState { get; set; }

    /// <summary>How far the craft's parachutes have opened, taken from the one
    /// furthest along: <c>"none"</c> (the craft carries no parachute),
    /// <c>"stowed"</c> (packed, not yet staged), <c>"armed"</c> (staged and
    /// waiting for air thick enough to open in), <c>"semi-deployed"</c> (open
    /// as a streamer, slowing the craft a little), <c>"deployed"</c> (fully
    /// open) or <c>"cut"</c> (every one cut away). Unlike
    /// <see cref="ParachuteState"/> it tells semi-deployed from fully deployed,
    /// and a packed parachute from none. Null outside an atmosphere, and when a
    /// parachute whose arming could not be read might be the furthest
    /// along.</summary>
    [SitrepUnit(Units.Text)]
    public string? ParachuteDeployment { get; set; }

    /// <summary>Whether opening the parachutes not yet open would survive the
    /// current speed and air, as the game rates it from the heating a canopy
    /// would take: <c>"safe"</c>, <c>"risky"</c> (the canopy would heat but
    /// hold for a few seconds) or <c>"unsafe"</c> (it would burn through). The
    /// worst rating among the stowed and armed parachutes. Null outside an
    /// atmosphere, when every parachute is already open or cut, and for a
    /// parachute the game does not rate.</summary>
    [SitrepUnit(Units.Text)]
    public string? ParachuteDeploySafety { get; set; }

    /// <summary>The height above the ground or the sea at which an armed or
    /// semi-deployed parachute opens fully, the greatest when there are
    /// several, since that one opens first. Null when none is armed or
    /// semi-deployed, outside an atmosphere, and for a parachute the game does
    /// not report one for.</summary>
    [SitrepUnit(Units.Metres)]
    public double? ParachuteFullDeployAltitude { get; set; }

    /// <summary>Projected touchdown speed in m/s once the parachutes that are
    /// armed, semi-deployed or part way through opening have opened as far as
    /// they can before the ground. A parachute that opens too low to finish
    /// slowing the craft gives the speed it still has when it lands. Null when
    /// no parachute has still to open fully, when none of them opens above the
    /// ground, for a parachute whose drag the game does not report, and outside
    /// an atmosphere.
    /// <internal>
    /// Beside ProjectedTouchdownSpeed rather than in place of it, so a client
    /// reading that field keeps the meaning it was written against.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.MetresPerSecond)]
    public double? FullDeployTouchdownSpeed { get; set; }

    /// <summary>Time to impact in seconds for the same fall as
    /// <see cref="FullDeployTouchdownSpeed"/>: on the drag measured now down to
    /// the height the first parachute opens fully at, then slowing under it.
    /// Null whenever that speed is null.</summary>
    [SitrepUnit(Units.Seconds)]
    public double? FullDeployTimeToImpact { get; set; }

    /// <summary>The speed over the ground, in m/s, that the craft survives
    /// touching down at if it arrives pointing as it does now: the smallest
    /// crash tolerance among the parts that would meet the ground first. A part
    /// that meets the ground faster than its own tolerance is destroyed. It
    /// follows the craft as it turns, extends its landing legs or drops a stage.
    /// Null when the craft's geometry could not be read.
    /// <internal>
    /// Read off the same walk of the craft's colliders as the height of its
    /// lowest point, so both name the same parts.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.MetresPerSecond)]
    public double? TouchdownLimit { get; set; }

    /// <summary>The speed over the ground, in m/s, that the craft survives
    /// touching down at hanging under its parachutes, whichever way it points
    /// now: <see cref="TouchdownLimit"/> worked out for the attitude its
    /// canopies will hold it in. Judge a touchdown under parachutes by it, since
    /// a craft swings while its canopies open. Null with no parachute armed or
    /// out, with no atmosphere, for a craft arriving on its wheels and when the
    /// craft's geometry could not be read.
    /// <internal>
    /// Up is taken from the centre of mass to the parts carrying the canopies,
    /// so a craft whose canopies sit at its centre of mass gives null.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.MetresPerSecond)]
    public double? TouchdownLimitUnderParachutes { get; set; }

    /// <summary>The speed into the ground, in m/s, at the touchdown the other
    /// fields describe: the downward part of <see cref="PoweredTouchdownSpeed"/>
    /// while the engines burn, else of <see cref="FullDeployTouchdownSpeed"/> where
    /// a parachute has still to open, else of
    /// <see cref="ProjectedTouchdownSpeed"/>. Null whenever that speed is null, and
    /// outside an atmosphere.</summary>
    [SitrepUnit(Units.MetresPerSecond)]
    public double? TouchdownSinkSpeed { get; set; }

    /// <summary>The speed into the ground, in m/s, that a craft about to touch
    /// down on its wheels survives. Wheels roll at any speed over the ground, so
    /// while this is present a landing is judged by comparing
    /// <see cref="TouchdownSinkSpeed"/> with it, rather than the whole speed with
    /// <see cref="TouchdownLimit"/>. It is an estimate on the safe side: the
    /// smallest crash tolerance of the parts the wheels hold off the ground, or
    /// the speed that damages the wheels where that is less. Null when anything
    /// other than a wheel would meet the ground first, landing legs included, and
    /// when the craft's geometry could not be read.
    /// <internal>
    /// KSP tests Part.crashTolerance against the whole relative speed, but only
    /// for solid colliders; a tyre is a WheelCollider, which raises no collision.
    /// ModuleWheelDamage tests the speed along the contact normal, and only for
    /// wheels with an impactDamageVelocity, which stock landing gear has not.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.MetresPerSecond)]
    public double? TouchdownSinkLimit { get; set; }

    /// <summary>The upward part of the thrust the engines are giving now,
    /// divided by the vessel's weight: above 1 the engines slow the descent, at 1
    /// they hold its speed, below 1 it still gains speed until drag makes up the
    /// rest. Negative when the thrust pushes the vessel down. While it is present
    /// the descent is a powered one, and <see cref="PoweredTouchdownSpeed"/> and
    /// <see cref="PoweredTimeToImpact"/> are the figures to show for it. Null with
    /// no engine burning, for a vessel carried more by its wings than its engines,
    /// outside an atmosphere, and when the vessel's parts could not be
    /// read.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double? UpwardThrustToWeight { get; set; }

    /// <summary>The speed in m/s the vessel reaches the ground at if it keeps the
    /// thrust it has now and goes on pointing the same way, from the speed it has
    /// now, with drag and any parachute that opens on the way counted. Null when
    /// <see cref="UpwardThrustToWeight"/> is null, and when that thrust would stop
    /// the vessel before the ground.
    /// <internal>
    /// Beside ProjectedTouchdownSpeed rather than in place of it, so a client
    /// reading that field keeps the meaning it was written against.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.MetresPerSecond)]
    public double? PoweredTouchdownSpeed { get; set; }

    /// <summary>Time to impact in seconds for the same descent as
    /// <see cref="PoweredTouchdownSpeed"/>. Null whenever that speed is
    /// null.</summary>
    [SitrepUnit(Units.Seconds)]
    public double? PoweredTimeToImpact { get; set; }

    /// <summary>The payload's provenance (<c>"vessel:&lt;guid&gt;"</c>).</summary>
    public PayloadMeta Meta { get; set; } = new();
}
