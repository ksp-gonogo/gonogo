#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif

namespace Sitrep.Contract;

/// <summary>
/// Ask for the ground at one place on a body: its height, slope, roughness and
/// biome, a square of heights about it and a strip of heights leading to it.
/// Args for <c>system.terrain.site</c>. The reply's <c>ready</c> is false while
/// the ground is still being read, and the same call made again gets the
/// answer. Refused with <see cref="CommandErrorCode.NotFound"/> for a body the
/// game does not have or one with no ground to stand on.
/// </summary>
/// <category>Command arguments</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepCommand("system.terrain.site", Payload = typeof(TerrainSite), Delay = DelayRole.TrueNow, Summary = "The ground at and around one place on a body.")]
public class TerrainSiteRequest
{
    /// <summary>A name the caller keeps between calls. A later call under the same name replaces a place it is still waiting for.</summary>
    [SitrepUnit(Units.Text)]
    public string Asker { get; set; } = "";

    /// <summary>The body's name, as <c>trackingStation.bodies</c> gives it.</summary>
    [SitrepUnit(Units.Text)]
    public string Body { get; set; } = "";

    /// <summary>The place's latitude, north positive.</summary>
    [SitrepUnit(Units.Degrees)]
    public double Latitude { get; set; }

    /// <summary>The place's longitude, east positive.</summary>
    [SitrepUnit(Units.Degrees)]
    public double Longitude { get; set; }

    /// <summary>Latitude beneath the craft, where the strip is measured from.</summary>
    [SitrepUnit(Units.Degrees)]
    public double FromLatitude { get; set; }

    /// <summary>Longitude beneath the craft, where the strip is measured from.</summary>
    [SitrepUnit(Units.Degrees)]
    public double FromLongitude { get; set; }

    /// <summary>The craft's height above the ground, which sets how much ground is read.</summary>
    [SitrepUnit(Units.Metres)]
    public double HeightAboveTerrain { get; set; }

    /// <summary>The craft's vertical speed, up positive.</summary>
    [SitrepUnit(Units.MetresPerSecond)]
    public double VerticalSpeed { get; set; }

    /// <summary>The craft's speed over the ground.</summary>
    [SitrepUnit(Units.MetresPerSecond)]
    public double SurfaceSpeed { get; set; }
}

/// <summary>
/// The ground at one place, as <c>system.terrain.site</c> returns it. Heights
/// are above the body's sea level, and under an ocean are the sea bed's. While
/// <c>ready</c> is false every other field is absent.
/// </summary>
/// <category>System</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class TerrainSite
{
    /// <summary>Whether the ground has been read.</summary>
    [SitrepUnit(Units.Flag)]
    public bool Ready { get; set; }

    /// <summary>The latitude the reading was taken at, north positive.</summary>
    [SitrepUnit(Units.Degrees)]
    public double? Latitude { get; set; }

    /// <summary>The longitude the reading was taken at, east positive.</summary>
    [SitrepUnit(Units.Degrees)]
    public double? Longitude { get; set; }

    /// <summary>The ground's height at the place.</summary>
    [SitrepUnit(Units.Metres)]
    public double? TerrainElevation { get; set; }

    /// <summary>The ground's slope about the place. Absent where it cannot be fitted.</summary>
    [SitrepUnit(Units.Degrees)]
    public double? SlopeAngle { get; set; }

    /// <summary>The way the ground falls, clockwise from north. Absent on level ground.</summary>
    [SitrepUnit(Units.Degrees)]
    public double? SlopeHeading { get; set; }

    /// <summary>How far the ground departs from the fitted slope.</summary>
    [SitrepUnit(Units.Metres)]
    public double? Roughness { get; set; }

    /// <summary>The distance from the place to each point the slope and roughness were read at.</summary>
    [SitrepUnit(Units.Metres)]
    public double? RoughnessFootprintMeters { get; set; }

    /// <summary>The biome at the place. Absent on a body with no biomes.</summary>
    [SitrepUnit(Units.Text)]
    public string? Biome { get; set; }

    /// <summary>A square of heights centred on the place, row by row from the north, each row from the west.</summary>
    [SitrepUnit(Units.Metres)]
    public double[]? SiteHeights { get; set; }

    /// <summary>How many heights each side of the square holds.</summary>
    [SitrepUnit(Units.Count)]
    public int? SiteHeightsSize { get; set; }

    /// <summary>The width of the square.</summary>
    [SitrepUnit(Units.Metres)]
    public double? SiteHeightsExtentMeters { get; set; }

    /// <summary>A second square of terrain elevations in metres, over the ground
    /// inside the circle the vessel looks through: <see cref="ViewHeightsSize"/> by
    /// <see cref="ViewHeightsSize"/> values, in the same row order as
    /// <see cref="SiteHeights"/> and to a tenth of a metre, read from the body's
    /// terrain model (ocean floor reads negative). It is centred on
    /// <see cref="ViewHeightsLatitude"/> and <see cref="ViewHeightsLongitude"/>, and
    /// the circle is the one seen from the vessel's position in the request, aimed at
    /// this place. Null when <see cref="SiteHeights"/> holds all of that ground finely
    /// enough. Either square may have its values closer together, so where the two
    /// overlap the one with the smaller spacing shows the ground better.
    /// <internal>
    /// The site's own grid is centred on the site, so on a shallow approach the far
    /// side of the circle lies past its edge, and near the horizon its points are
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

    /// <summary>Distances along the great circle from beneath the craft through the place, negative behind the craft.</summary>
    [SitrepUnit(Units.Metres)]
    public double[]? GroundTrackDistances { get; set; }

    /// <summary>The ground's height at each of those distances.</summary>
    [SitrepUnit(Units.Metres)]
    public double[]? GroundTrackElevations { get; set; }
}
