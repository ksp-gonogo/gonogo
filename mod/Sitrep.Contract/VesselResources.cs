#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif
using System.Collections.Generic;

namespace Sitrep.Contract;

/// <summary>
/// One resource's amounts aboard the vessel. See <see cref="VesselResources"/>
/// for what an absent key and an absent channel mean.
/// </summary>
/// <category>Vessel</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class ResourceAmount
{
    /// <summary>
    /// How much of the resource the vessel holds now, the amount
    /// the game reports for the parts connected to each other, plus every part's
    /// own amount of a resource that never flows between parts. <c>0</c> with a
    /// positive <see cref="Max"/> is a real reading: carried and empty.
    /// </summary>
    [SitrepUnit(Units.ResourceUnits)]
    public double Current { get; set; }
    /// <summary>
    /// The vessel's capacity for the resource, the capacity
    /// of the connected parts, plus every part's own capacity for a resource that
    /// never flows between parts. Always greater than
    /// zero: a resource with no capacity is left out of the map.
    /// </summary>
    [SitrepUnit(Units.ResourceUnits)]
    public double Max { get; set; }

    /// <summary>
    /// Presence flag: <c>true</c> for every resource reported this tick, so a
    /// present-but-zero resource (<c>{current: 0, max: &gt; 0, active: true}</c>)
    /// is distinguishable from one that is not reported. Treat a missing or
    /// <c>false</c> entry as "not reported", never as a zero reading. This is
    /// presence only: it says nothing about flow or rate.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool Active { get; set; } = true;

    /// <summary>The resource's name as the game shows it, in the game's language, such as "Electric Charge" for <c>ElectricCharge</c>. <c>null</c> where the game gives none.</summary>
    [SitrepUnit(Units.Text)]
    public string? DisplayName { get; set; }
}

/// <summary>
/// What the active vessel carries, keyed by resource name, each with its
/// current amount and capacity. Every message holds the whole map. No value is
/// ever a sentinel such as <c>-1</c>.
///
/// <para>Every resource the game defines is reported when the vessel has
/// capacity for it: the stock fuels (<c>LiquidFuel</c>, <c>Oxidizer</c>,
/// <c>SolidFuel</c>, <c>MonoPropellant</c>, <c>ElectricCharge</c>,
/// <c>XenonGas</c>, <c>Ore</c>, <c>Ablator</c>) and any a mod adds, such as
/// life support supplies.</para>
///
/// <para><b>Absence.</b></para>
/// <list type="bullet">
/// <item><description><b>Key absent</b> from <see cref="Resources"/>:
/// structural: this vessel does not carry the resource at all (its capacity is
/// zero). Changes only on staging/docking.</description></item>
/// <item><description><b>Key present, <c>{current: 0, max: &gt; 0}</c></b>,
/// carried but currently empty (a real, meaningful reading, not an
/// error).</description></item>
/// <item><description><b>Whole channel absent</b>: no vessel at all, the
/// same convention as every other <c>vessel.*</c>
/// channel.</description></item>
/// </list>
/// Because every emission is the full map (the channel carries the whole map,
/// never a delta), a key disappearing between two emissions is itself a real
/// structural statement (the vessel stopped carrying that resource, e.g. a
/// tank was staged away), never an ambiguous "did it change or did the
/// stream just drop it".
///
/// <para>Carries amounts only, no flow or rate: a vessel-total flow would be a
/// number that is not the game's own.</para>
/// <internal>
/// Filled by <c>Gonogo.KSP.KspHost.BuildResources</c> through
/// <c>VesselResourceTotals</c>, mapped by
/// <c>Sitrep.Host.VesselViewProvider.BuildResources</c>. Rates belong to a
/// parts/power channel family with per-module provenance.
/// </internal>
/// </summary>
/// <category>Vessel</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepTopic("vessel.resources", DisplayName = "Active vessel resources")]
public class VesselResources
{
    /// <summary>
    /// A map keyed by KSP resource name (e.g.
    /// <c>"LiquidFuel"</c>): enumerate the keys rather than reaching for one
    /// you expect. Empty, never null, for a vessel carrying none of the
    /// reported resources.
    /// </summary>
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.parts")]
    public Dictionary<string, ResourceAmount> Resources { get; set; } = new();

    /// <summary>
    /// Provenance: <c>"vessel:&lt;guid&gt;"</c> for the vessel the amounts
    /// belong to.
    /// </summary>
    public PayloadMeta Meta { get; set; } = new();
}
