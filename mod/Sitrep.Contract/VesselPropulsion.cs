#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif
using System.Collections.Generic;

namespace Sitrep.Contract;

/// <summary>
/// The active vessel's mass and
/// thrust, the inputs to thrust-to-weight and burn-time figures. Mass is in
/// tonnes and thrust in kN, so <c>thrust / (mass · g)</c> is a
/// thrust-to-weight ratio directly.
/// <para>TWR, maximum TWR and a vessel-level burn-time estimate are derived by
/// the client from these fields, and are not streamed here.</para>
///
/// <para>The payload is <c>null</c> while there is no active vessel: at the
/// Space Center, in an editor, in the tracking station with nothing flying,
/// and after a revert, a destroy or a recovery. A vessel out of contact is
/// still the active vessel and keeps its last value.</para>
/// </summary>
/// <category>Vessel</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepTopic("vessel.propulsion", DisplayName = "Active vessel propulsion")]
public class VesselPropulsion
{
    /// <summary>The vessel's total mass including resources, in tonnes (KSP's <c>Vessel.totalMass</c>).</summary>
    [SitrepUnit(Units.Tonnes)]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.parts")]
    public double TotalMass { get; set; }

    /// <summary>The vessel's mass without resources, in tonnes: the sum of every part's <c>Part.mass</c>.</summary>
    [SitrepUnit(Units.Tonnes)]
    [SitrepSampleKind(SampleKind.Discrete)]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.parts", Stepped = true)]
    public double DryMass { get; set; }

    /// <summary>The thrust every engine on the vessel is producing now, in kN (the sum of <c>ModuleEngines.finalThrust</c>). Zero when nothing is firing.</summary>
    [SitrepUnit(Units.Kilonewtons)]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.parts")]
    public double CurrentThrust { get; set; }

    /// <summary>
    /// The thrust the vessel can produce right now, in kN: the maximum thrust
    /// (<c>ModuleEngines.GetMaxThrust</c>) of every engine that is ignited and
    /// not flamed out. A shut-down or flamed-out engine contributes nothing, so
    /// this is not the vessel's rated maximum. Zero is also sent where the figure
    /// is not known, so read it only while <see cref="AvailableThrustKnown"/> is
    /// true.
    /// </summary>
    [SitrepUnit(Units.Kilonewtons)]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.parts")]
    public double AvailableThrust { get; set; }

    /// <summary>
    /// Whether <see cref="AvailableThrust"/> is a figure for this vessel. False
    /// on a vessel the game has not loaded whose lit engines' thrust is not
    /// known, where <see cref="AvailableThrust"/> is sent as zero and says
    /// nothing of the engines. True on every other vessel, where a zero means no
    /// lit engine can give thrust.
    /// <internal>
    /// An unloaded craft's thrust is summed from its engines' prefabs, which is
    /// not that craft's own figure once a part upgrade or a module outside the
    /// game's own can change it. A flag beside the figure leaves the meaning and
    /// the non-null type of the figure as they were.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool AvailableThrustKnown { get; set; } = true;

    /// <summary>
    /// The propellant every running engine is drawing now, in kg/s, as far as
    /// its tanks meet the draw. Zero when nothing is firing, and on a vessel on
    /// rails, whose engines the game does not run.
    /// <internal>
    /// The sum of each ignited, unflamed engine's ModuleEngines.requestedMassFlow
    /// times propellantReqMet. An engine module with thrust code of its own never
    /// writes that request, so its draw is worked out from its thrust and its Isp.
    /// </internal>
    ///
    /// <para>With <see cref="CurrentThrust"/> and <see cref="TotalMass"/> this
    /// is the whole of a burn's mass budget: the vessel's mass at a later
    /// instant is the mass now less this rate over the interval, so a burn can
    /// be carried forward with its rising acceleration rather than a constant
    /// one.</para>
    ///
    /// <para>Null on a vessel that is loaded but packed, whose engines cannot be
    /// read, and while an engine another mod supplies gives thrust and states
    /// neither its draw nor an Isp to work it out from.</para>
    /// </summary>
    [SitrepUnit(Units.KilogramsPerSecond)]
    [SitrepReckonable(ReckoningBases.LiveRun, "@vessel.control", "@vessel.parts")]
    public double? MassFlow { get; set; }

    /// <summary>
    /// UT the craft's current continuous period of thrust began, or null when
    /// it is not under thrust as of the last measurable reading.
    ///
    /// <para><b>An observation instant.</b> It says when something was seen to
    /// be true, which is a different kind of UT from a plan's
    /// <c>ManeuverNode.Ut</c> or an orbit's <c>epoch</c>, although all three
    /// carry the same unit. Subtracting this from a planned instant compiles and
    /// means nothing; measure a duration from it only against the client's own
    /// view clock.</para>
    ///
    /// <para>It is repeated on every frame until it changes, not sent once when
    /// thrust starts, so a client that missed a frame still sees it.</para>
    /// <internal>
    /// Latched rather than sent as an edge because every vessel channel is
    /// <c>Delivery.LossyLatest</c>: a one-shot event could be dropped, and a
    /// consumer that missed it could not tell that from nothing having happened.
    /// </internal>
    ///
    /// <para>Held, not cleared, while thrust is unmeasurable (an on-rails or
    /// packed craft has no parts to read). Otherwise switching away from a
    /// burning craft would read as its engines quitting.</para>
    /// </summary>
    [SitrepUnit(Units.UniversalTime)]
    public double? ThrustStartedUt { get; set; }

    /// <summary>
    /// UT the craft's most recent period of thrust ended, or null when no
    /// period of thrust has been observed to end since this craft became the
    /// subject. Same observation-instant reading as
    /// <see cref="ThrustStartedUt"/>.
    ///
    /// <para>Set here with a null <see cref="ThrustStartedUt"/>, it says the
    /// engines ran and have stopped, which no other field can say.
    /// <see cref="CurrentThrust"/> at zero reads the same for a craft that never
    /// lit, and <c>vessel.control.throttle</c> is where the pilot left the
    /// lever, which stays at full through a flameout, a dry tank and an unlit
    /// stage.</para>
    ///
    /// <para>It does not say why the engines stopped, and no reading can. A
    /// burn paused to be re-planned and a burn abandoned produce the same
    /// instant, because the difference between them is whether the operator
    /// comes back, which has not happened yet. A consumer may report that
    /// thrust ceased with delta-v owed; it may not report a shortfall.</para>
    /// </summary>
    [SitrepUnit(Units.UniversalTime)]
    public double? LastThrustEndUt { get; set; }

    /// <summary>
    /// How the thrust of the engines counted in <see cref="AvailableThrust"/>
    /// builds after they light, one entry for each engine whose build-up is
    /// known. Shares are of <see cref="AvailableThrust"/>, so any thrust they do
    /// not add up to belongs to engines whose build-up is not known. Null when it
    /// is known for none of them, which does not say they reach full thrust at
    /// once.
    /// <internal>
    /// Filled from the elected <c>engineThrottleResponse</c> provider; the stock
    /// one answers nothing, so this is null on a stock install.
    /// </internal>
    /// </summary>
    public List<EngineThrustBuildUp>? ThrustBuildUp { get; set; }

    /// <summary>Payload provenance. <c>Source</c> is <c>"vessel:&lt;guid&gt;"</c> for the active vessel.</summary>
    public PayloadMeta Meta { get; set; } = new();
}
