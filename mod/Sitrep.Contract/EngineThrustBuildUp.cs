#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif

namespace Sitrep.Contract;

/// <summary>
/// How part of a set of engines builds thrust after it lights: the share of the
/// set's thrust one engine gives, and how that engine's throttle opens. Useful
/// for timing a burn so it allows for the seconds before full thrust. Listed by
/// <c>vessel.propulsion</c> for the engines lit now and by <c>dv.stages</c> for
/// the engines each stage lights.
/// </summary>
/// <category>Vessel</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EngineThrustBuildUp
{
    /// <summary>The engine's share of the full thrust of the set it is listed in, 0 to 1.</summary>
    [SitrepUnit(Units.Ratio)]
    public double ThrustShare { get; set; }

    /// <summary>How the engine's throttle opens.</summary>
    public EngineThrottleResponse Response { get; set; } = new();
}

/// <summary>
/// How an engine's throttle opens after it lights: the figures that move it
/// from closed to open one physics frame at a time. Part of
/// <c>EngineThrustBuildUp</c>, and what an engine throttle response provider
/// answers with.
/// </summary>
/// <category>Vessel</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EngineThrottleResponse
{
    /// <summary>How fast the throttle moves toward open, as a fraction of full throttle per second, before the start-up and started factors scale it.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double ResponseRate { get; set; }

    /// <summary>The factor on the throttle fraction, in hundredths, below which the engine counts as just lit.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double IgniteLevelMultiplier { get; set; }

    /// <summary>The factor on the response rate while the engine is just lit.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double StartupMultiplier { get; set; }

    /// <summary>The factor on the response rate once the engine is past just lit.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double StartedMultiplier { get; set; }

    /// <summary>The gap to fully open, as a throttle fraction, below which the throttle snaps open.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double Clamp { get; set; }

    /// <summary>The extra factor on the start-up rate of a pressure-fed engine.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double PressureFedStartupMultiplier { get; set; }

    /// <summary>True for a pressure-fed engine.</summary>
    [SitrepUnit(Units.Flag)]
    public bool PressureFed { get; set; }

    /// <summary>True for an engine whose throttle opens at once.</summary>
    [SitrepUnit(Units.Flag)]
    public bool Instant { get; set; }
}
