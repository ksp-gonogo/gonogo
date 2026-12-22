#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif
using System.Collections.Generic;

namespace Sitrep.Contract;

/// <summary>
/// One ΔV-producing stage of the active vessel, from the game's own stage
/// simulation: the same numbers the in-game ΔV app shows, with atmosphere,
/// ISP, crossfeed and staging all handled by the game.
/// Only the stages that actually produce ΔV appear, the same set the in-game app
/// lists rather than the raw stage list, so stage numbers can be sparse.
///
/// <para>The <c>dv.stages</c> payload is a plain array of these, or <c>null</c>,
/// never a wrapper object. The whole array is <c>null</c> when the stock
/// simulation is not ready or there is no active vessel.</para>
///
/// <para>Every field is nullable, and <c>null</c> is never a sentinel: a
/// field is <c>null</c> whenever the raw value is absent or non-finite, so a
/// stage the simulation reports as <c>NaN</c> or <c>Infinity</c> reaches you as
/// <c>null</c> rather than as a number you would have to test.</para>
///
/// <para>Carries no <c>meta</c> of its own: provenance rides the envelope
/// (<c>StreamData.Meta</c>), never the payload body.</para>
///
/// <internal>
/// <para><b>Typing-only mirror.</b> This type reproduces, field-for-field, the
/// exact serialized shape <c>Sitrep.Host.StageDeltaVViewProvider.BuildStages</c>
/// already emits (same names, same camelCase wire keys via
/// <c>RtConfig.CamelCaseForProperties</c>, same units). It is not serialized
/// itself: the wire is written by <c>JsonWriter</c> walking the provider's
/// dictionary. The nullability rule above is <c>SnapshotDict.Get*</c>'s, not a
/// choice made per field. Source is <c>VesselDeltaV.OperatingStageInfo</c>.</para>
/// </internal>
/// </summary>
/// <category>Vessel</category>
[SitrepContract]
[SitrepTopic("dv.stages", isArray: true, DisplayName = "Delta-v by stage")]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class StageDeltaVEntry
{
    /// <summary><c>DeltaVStageInfo.stage</c>: the stage number this entry describes.</summary>
    [SitrepUnit(Units.Id)]
    [SitrepEntryKey]
    public int? Stage { get; set; }

    /// <summary><c>DeltaVStageInfo.deltaVinVac</c>: stage ΔV in vacuum (m/s).</summary>
    [SitrepUnit(Units.MetresPerSecond)]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.parts")]
    public double? DvVac { get; set; }

    /// <summary><c>DeltaVStageInfo.deltaVatASL</c>: stage ΔV at sea level (m/s).</summary>
    [SitrepUnit(Units.MetresPerSecond)]
    public double? DvAsl { get; set; }

    /// <summary><c>DeltaVStageInfo.deltaVActual</c>: stage ΔV at the current situation (m/s).</summary>
    [SitrepUnit(Units.MetresPerSecond)]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.parts")]
    public double? DvActual { get; set; }

    /// <summary><c>DeltaVStageInfo.stageBurnTime</c>: full-throttle burn time for the stage (s).</summary>
    [SitrepUnit(Units.Seconds)]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.parts")]
    public double? BurnTime { get; set; }

    /// <summary><c>DeltaVStageInfo.TWRVac</c>: thrust-to-weight ratio in vacuum.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double? TwrVac { get; set; }

    /// <summary><c>DeltaVStageInfo.TWRASL</c>: thrust-to-weight ratio at sea level.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double? TwrAsl { get; set; }

    /// <summary><c>DeltaVStageInfo.TWRActual</c>: thrust-to-weight ratio at the current situation.</summary>
    [SitrepUnit(Units.Dimensionless)]
    public double? TwrActual { get; set; }

    /// <summary><c>DeltaVStageInfo.thrustVac</c>: stage thrust in vacuum (kN).</summary>
    [SitrepUnit(Units.Kilonewtons)]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.parts")]
    public double? ThrustVac { get; set; }

    /// <summary><c>DeltaVStageInfo.thrustASL</c>: stage thrust at sea level (kN).</summary>
    [SitrepUnit(Units.Kilonewtons)]
    public double? ThrustAsl { get; set; }

    /// <summary><c>DeltaVStageInfo.thrustActual</c>: stage thrust at the current situation (kN).</summary>
    [SitrepUnit(Units.Kilonewtons)]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.parts")]
    public double? ThrustActual { get; set; }

    /// <summary><c>DeltaVStageInfo.startMass</c>: stage start mass (tonnes).</summary>
    [SitrepUnit(Units.Tonnes)]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.parts")]
    public double? StartMass { get; set; }

    /// <summary><c>DeltaVStageInfo.endMass</c>: stage end (burnout) mass (tonnes).</summary>
    [SitrepUnit(Units.Tonnes)]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.parts")]
    public double? EndMass { get; set; }

    /// <summary><c>DeltaVStageInfo.dryMass</c>: stage dry mass (tonnes).</summary>
    [SitrepUnit(Units.Tonnes)]
    public double? DryMass { get; set; }

    /// <summary><c>DeltaVStageInfo.fuelMass</c>: stage fuel mass (tonnes).</summary>
    [SitrepUnit(Units.Tonnes)]
    public double? FuelMass { get; set; }

    /// <summary>
    /// Per-resource current and maximum amounts for the parts active in this
    /// stage, keyed by resource name, as opposed to <c>vessel.resources</c>'s
    /// vessel-wide totals. Summed from each part's
    /// <c>DeltaVPartInfo.stageFuelMass</c> for this stage number, since
    /// <c>DeltaVStageInfo</c> itself has only aggregate masses. Sent as an
    /// empty map, never null, when no tracked resource is active in this
    /// stage.
    /// <internal>
    /// Built by Gonogo.KSP.KspHost.BuildStageResources; StageDeltaVViewProvider
    /// maps a missing key to an empty dict. The property is nullable in C#
    /// although the wire never carries null.
    /// </internal>
    /// </summary>
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.parts")]
    public Dictionary<string, ResourceAmount>? Resources { get; set; }

    /// <summary>
    /// How the thrust of the engines this stage lights builds, one entry for each
    /// engine whose build-up is known. An engine still burning from the stage
    /// listed before is not in it, since it is already at thrust. Shares are of
    /// the whole stage's thrust. Null when the build-up is known for none of
    /// them, which does not say they reach full thrust at once.
    /// <internal>
    /// Filled from the elected <c>engineThrottleResponse</c> provider; the stock
    /// one answers nothing, so this is null on a stock install.
    /// </internal>
    /// </summary>
    public List<EngineThrustBuildUp>? ThrustBuildUp { get; set; }
}

/// <summary>
/// The whole-vessel ΔV rollup the
/// game's own ΔV simulation exposes alongside the per-stage
/// <see cref="StageDeltaVEntry"/> list: the ΔV-producing stage count plus the
/// vacuum, sea-level and current totals and total burn time. A single object,
/// or <c>null</c> when the stock simulation is not ready or there is no active
/// vessel. Every field is <c>null</c> when its raw value is absent or
/// non-finite. Carries no <c>meta</c> of its own: provenance rides the
/// envelope.
/// <internal>
/// Typing-only mirror of StageDeltaVViewProvider.BuildSummary, same convention
/// as StageDeltaVEntry.
/// </internal>
/// </summary>
/// <category>Vessel</category>
[SitrepContract]
[SitrepTopic("dv.summary", DisplayName = "Delta-v")]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class StageDeltaVSummary
{
    /// <summary><c>VesselDeltaV.OperatingStageInfo.Count</c>: the number of ΔV-producing stages.</summary>
    [SitrepUnit(Units.Count)]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.parts", Stepped = true)]
    public int? StageCount { get; set; }

    /// <summary><c>VesselDeltaV.TotalDeltaVVac</c>: total vessel ΔV in vacuum (m/s).</summary>
    [SitrepUnit(Units.MetresPerSecond)]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.parts")]
    public double? TotalDvVac { get; set; }

    /// <summary><c>VesselDeltaV.TotalDeltaVASL</c>: total vessel ΔV at sea level (m/s).</summary>
    [SitrepUnit(Units.MetresPerSecond)]
    public double? TotalDvAsl { get; set; }

    /// <summary><c>VesselDeltaV.TotalDeltaVActual</c>: total vessel ΔV at the current situation (m/s).</summary>
    [SitrepUnit(Units.MetresPerSecond)]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.parts")]
    public double? TotalDvActual { get; set; }

    /// <summary><c>VesselDeltaV.TotalBurnTime</c>: total full-throttle burn time across all stages (s).</summary>
    [SitrepUnit(Units.Seconds)]
    public double? TotalBurnTime { get; set; }
}
