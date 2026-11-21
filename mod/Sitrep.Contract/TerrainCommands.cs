#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif
using System.Collections.Generic;

namespace Sitrep.Contract;

/// <summary>
/// Ask for the height of the ground at a list of places on one body. Args for
/// <c>system.terrain.heights</c>. Refused with
/// <see cref="CommandErrorCode.NotFound"/> for a body the game does not have
/// or one with no ground to stand on, and with
/// <see cref="CommandErrorCode.Range"/> for more than 256 places in one call.
/// </summary>
/// <category>Command arguments</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepCommand("system.terrain.heights", Payload = typeof(TerrainHeights), Delay = DelayRole.TrueNow, Summary = "The height of the ground at each of a list of places on a body.")]
public class TerrainHeightsArgs
{
    /// <summary>The body's name, as <c>trackingStation.bodies</c> gives it.</summary>
    [SitrepUnit(Units.Text)]
    public string Body { get; set; } = "";

    /// <summary>The places to give a height for.</summary>
    public List<TerrainPoint> Points { get; set; } = new();
}

/// <summary>One place on a body in a <see cref="TerrainHeightsArgs"/>.</summary>
/// <category>Command arguments</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class TerrainPoint
{
    /// <summary>Latitude, north positive.</summary>
    [SitrepUnit(Units.Degrees)]
    public double Latitude { get; set; }

    /// <summary>Longitude, east positive.</summary>
    [SitrepUnit(Units.Degrees)]
    public double Longitude { get; set; }
}

/// <summary>
/// The height of the ground at each place asked for, as
/// <c>system.terrain.heights</c> returns them.
/// </summary>
/// <category>System</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class TerrainHeights
{
    /// <summary>
    /// One height for each place, in the order asked, above the body's sea
    /// level. On a body with an ocean a place under the sea reads 0, the
    /// water's surface. On a body without one a place below the datum reads
    /// negative.
    /// </summary>
    [SitrepUnit(Units.Metres)]
    public List<double> Heights { get; set; } = new();
}
