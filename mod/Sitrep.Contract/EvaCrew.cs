using System.Collections.Generic;
#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif

namespace Sitrep.Contract;

/// <summary>
/// One kerbal currently outside a craft, on that kerbal's own <c>eva.kerbal.&lt;vessel id&gt;.state</c> Topic.
///
/// <para>The Topic reaches a command centre by the link and signal delay of the craft
/// being reported, the same as the rest of that craft's readings. A kerbal that is
/// not loaded (beyond physics range) cannot be read, so its Topic goes on holding what
/// the command centre last heard of it, and has no reading when nothing was heard
/// before it unloaded.</para>
///
/// <para>A kerbal on EVA is a vessel in KSP's model, with its own id, so it
/// already appears on <c>trackingStation.catalog</c> and on its own per-craft Topics
/// (<c>trackingStation.vessel.&lt;guid&gt;.link</c> and <c>.resources</c>).
/// What is here and nowhere else is the suit: what it is carrying, what it can
/// do, and whether the place it is standing in would kill the wearer without
/// it.</para>
///
/// <para>Every field is <c>null</c> when the value could not be read. Absence is
/// never a zero: a kerbal whose propellant could not be read is not a kerbal
/// with an empty tank.</para>
/// <internal>
/// Read off the <c>KerbalEVA</c> PartModule on the kerbal vessel's root part,
/// not off <c>Vessel</c>, so a kerbal whose part has not finished spawning
/// yields nulls rather than throwing.
/// </internal>
/// </summary>
/// <category>Crew</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EvaKerbal
{
    /// <summary>The kerbal's own vessel id, the same guid <c>trackingStation.catalog</c>
    /// carries for it.</summary>
    [SitrepUnit(Units.Id)]
    public string? KerbalVesselId { get; set; }

    /// <summary>
    /// The vessel id of the craft this kerbal stepped out of, or <c>null</c>
    /// when that is not known (the step-out was not recorded, or the craft has
    /// since gone).
    ///
    /// <para>This is the vessel Gonogo goes on reporting as active while they
    /// are outside, so a client that follows the active vessel sees no
    /// discontinuity when a kerbal steps out.</para>
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string? ParentVesselId { get; set; }

    /// <summary>The kerbal's name, from the EVA vessel's <c>GetName()</c>.</summary>
    [SitrepUnit(Units.Text)]
    public string? Name { get; set; }

    /// <summary>KSP's own situation name for the kerbal (<c>FLYING</c>,
    /// <c>LANDED</c>, ...).</summary>
    [SitrepUnit(Units.Text)]
    public string? Situation { get; set; }

    /// <summary>EVA propellant remaining in the pack.</summary>
    [SitrepUnit(Units.ResourceUnits)]
    [SitrepSampleKind(SampleKind.Continuous)]
    public double? PropellantAmount { get; set; }

    /// <summary>What the pack holds when full, so a client can draw a fraction
    /// without knowing the model.</summary>
    [SitrepUnit(Units.ResourceUnits)]
    public double? PropellantCapacity { get; set; }

    /// <summary>Whether this kerbal has a jetpack at all: without one the
    /// propellant figures describe nothing.</summary>
    [SitrepUnit(Units.Flag)]
    public bool? HasJetpack { get; set; }

    /// <summary>Whether the jetpack is switched on (KSP's <c>KerbalEVA.JetpackDeployed</c>).</summary>
    [SitrepUnit(Units.Flag)]
    public bool? JetpackDeployed { get; set; }

    /// <summary>Whether the pack is firing right now, which is the only signal
    /// that a kerbal is under thrust.</summary>
    [SitrepUnit(Units.Flag)]
    public bool? JetpackIsThrusting { get; set; }

    /// <summary>Whether the kerbal is on a ladder (KSP's <c>KerbalEVA.OnALadder</c>).</summary>
    [SitrepUnit(Units.Flag)]
    public bool? OnALadder { get; set; }

    /// <summary>Whether the suit's helmet lamp is on (KSP's <c>KerbalEVA.lampOn</c>).</summary>
    [SitrepUnit(Units.Flag)]
    public bool? LampOn { get; set; }

    /// <summary>KSP's own visor state name, from <c>KerbalEVA.VisorState</c>.</summary>
    [SitrepUnit(Units.Text)]
    public string? VisorState { get; set; }

    /// <summary>
    /// Whether removing the helmet here would kill this kerbal, from
    /// <c>KerbalEVA.WillDieWithoutHelmet()</c>.
    ///
    /// <para>Nothing else on the wire says whether the place a kerbal is
    /// standing in is survivable without a helmet.</para>
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool? WillDieWithoutHelmet { get; set; }

    /// <summary>Whether the helmet can come off here and now, from
    /// <c>KerbalEVA.CanSafelyRemoveHelmet()</c>. A stricter test than
    /// <see cref="WillDieWithoutHelmet"/>.</summary>
    [SitrepUnit(Units.Flag)]
    public bool? CanSafelyRemoveHelmet { get; set; }

    /// <summary>
    /// KSP's own words for why the helmet cannot come off, passed through
    /// verbatim from <c>KerbalEVA.HelmetUnsafeReason</c>, or <c>null</c> when it
    /// can.
    /// </summary>
    [SitrepUnit(Units.Text)]
    public string? HelmetUnsafeReason { get; set; }

    /// <summary>
    /// The science results this kerbal is holding, such as a surface sample or an EVA
    /// report, which are on no other Topic: <c>science.experiments</c> lists the
    /// active vessel's results and a kerbal outside is not that vessel. Empty when the
    /// kerbal holds none, and <c>null</c> when it could not be read. For a kerbal that is
    /// not loaded these are the results the command centre last heard it held.
    /// </summary>
    public List<EvaHeldData>? HeldData { get; set; }

    /// <summary>
    /// Whether the kerbal has the helmet on, from the crew member's own record
    /// (<c>ProtoCrewMember.hasHelmetOn</c>). <c>null</c> when it could not be read.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool? HelmetOn { get; set; }

    /// <summary>
    /// What the kerbal is carrying, from the kerbal's own inventory. Empty when the
    /// kerbal carries nothing, and <c>null</c> when the inventory could not be read:
    /// a kerbal whose pack could not be read is not one with an empty pack.
    /// </summary>
    public List<InventoryItem>? Carrying { get; set; }

    /// <summary>How many slots the kerbal's inventory has, or <c>null</c> when it could not be read.</summary>
    [SitrepUnit(Units.Count)]
    public int? Slots { get; set; }

    /// <summary>How many of those slots hold something, or <c>null</c> when it could not be read.</summary>
    [SitrepUnit(Units.Count)]
    public int? SlotsUsed { get; set; }

    /// <summary>
    /// Whether this kerbal is the vessel the game is flying. KSP switches a kerbal's lamp
    /// only while it is, so a command centre offers the lamp only for the kerbal this is
    /// true for. <c>null</c> when it could not be read.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool? Focused { get; set; }
}

/// <summary>
/// One science result a kerbal on EVA is holding, in <see cref="EvaKerbal.HeldData"/>.
/// </summary>
/// <category>Crew</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EvaHeldData
{
    /// <summary>The research subject's id (<c>ScienceSubject.id</c>), the same key
    /// <c>science.archive</c> lists it under.</summary>
    [SitrepUnit(Units.Id)]
    public string? SubjectId { get; set; }

    /// <summary>The result's title, for example "Surface Sample from The Mun's
    /// Midlands".</summary>
    [SitrepUnit(Units.Text)]
    public string? Title { get; set; }

    /// <summary>The size of the result.</summary>
    [SitrepUnit(Units.Mits)]
    public double? DataAmount { get; set; }
}

/// <summary>
/// One kerbal listed on <c>eva.crew</c>: who is outside, loaded or not, and which craft they left,
/// enough to find the kerbal's own <c>eva.kerbal.&lt;vessel id&gt;.state</c> Topic.
/// </summary>
/// <category>Crew</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class EvaCrewMember
{
    /// <summary>The kerbal's own vessel id, the key of its <c>eva.kerbal.&lt;vessel id&gt;.state</c>
    /// Topic and the guid <c>trackingStation.catalog</c> carries for it.</summary>
    [SitrepUnit(Units.Id)]
    public string? KerbalVesselId { get; set; }

    /// <summary>The vessel id of the craft this kerbal stepped out of, or <c>null</c> when
    /// that is not known (the step-out was not recorded, or the craft has since gone).</summary>
    [SitrepUnit(Units.Id)]
    public string? ParentVesselId { get; set; }

    /// <summary>The kerbal's name, from the EVA vessel's <c>GetName()</c>.</summary>
    [SitrepUnit(Units.Text)]
    public string? Name { get; set; }

    /// <summary>Whether the game has this kerbal loaded, which is true within physics range of
    /// the vessel in focus. It follows the vessel in focus at once, for a kerbal the command centre
    /// already knows is outside. A kerbal that is not loaded is orbiting or standing elsewhere and has
    /// no suit state of its own to read.</summary>
    [SitrepUnit(Units.Flag)]
    public bool Loaded { get; set; }
}

/// <summary>
/// The roster of kerbals currently outside a craft, loaded or not, so a client can find each one's own
/// <c>eva.kerbal.&lt;vessel id&gt;.state</c> Topic. The suit state is on those Topics, not here.
///
/// <para>Each command centre is sent the kerbals it has heard are outside. A kerbal appears when
/// the news of the spacewalk arrives from the craft the kerbal left, one signal delay after it
/// began, and goes when the news that it is over arrives. With crew outside several craft, each
/// is as old as the delay to their own craft. A kerbal whose craft is not known is heard over the
/// kerbal's own link.</para>
///
/// <para>An empty list is a real reading: no craft this centre has heard from has anyone outside.
/// The Topic has no reading until the centre has heard from a craft.</para>
/// </summary>
/// <category>Crew</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepTopic("eva.crew", DisplayName = "Crew on EVA")]
public class EvaCrew
{
    /// <summary>How many kerbals are outside, so a client need not count to
    /// know whether to draw anything.</summary>
    [SitrepUnit(Units.Count)]
    public int Count { get; set; }

    /// <summary>One entry per kerbal on EVA. Never null; empty when nobody is outside.</summary>
    public List<EvaCrewMember> Kerbals { get; set; } = new();
}
