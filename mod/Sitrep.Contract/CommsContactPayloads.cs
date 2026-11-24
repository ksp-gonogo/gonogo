using System.Collections.Generic;
#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif

namespace Sitrep.Contract;

/// <summary>
/// One command centre's contact plan: for each pair of nodes that could hold a
/// link (a ground station and a craft, or two craft), the windows over the
/// coming hours when that centre predicts nothing blocks it and it is within
/// reach.
///
/// <para>A prediction, and the receiving centre's own. Every craft is reckoned
/// forward from the last orbit that centre has heard it report, so the plan
/// holds nothing the centre could not know: a distant craft's burn moves the
/// plan one signal delay after it happened, and a craft the centre has never
/// heard of is not in it. Two centres can hold different plans at the same
/// moment, and each session is sent only the plan of the centre it sits
/// at.</para>
///
/// <para>The live link the game reports always decides what actually gets
/// through; this says when that link is expected to exist. A pair absent from
/// <see cref="Pairs"/> was not predicted at all, which is different from a pair
/// listed with no windows: that one is predicted never to be in contact before
/// its <see cref="CommsContactPair.HorizonUt"/>.</para>
/// <internal>
/// Made by Sitrep.Host.Comms.ReckonedPlan from the craft states
/// CentreHearing has received at that centre, and delivered through
/// Courier.RecordAddressed to that centre alone, zero seconds after it was
/// made: the signal delay was spent by the craft states on their way in.
/// </internal>
/// </summary>
/// <category>Comms</category>
[SitrepContract]
[SitrepTopic("comms.contacts", DisplayName = "Comms contacts")]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class CommsContacts
{
    /// <summary>The universal time the plan reaches to; nothing is predicted past it.</summary>
    [SitrepUnit(Units.UniversalTime)]
    public double HorizonUt { get; set; }

    /// <summary>Every pair predicted, each with its windows.</summary>
    public List<CommsContactPair> Pairs { get; set; } = new List<CommsContactPair>();
}

/// <summary>Two nodes and the windows the plan predicts contact between them.</summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class CommsContactPair
{
    /// <summary>One end, in the <c>commandCentre.roster</c> vocabulary: <c>"ground:&lt;name&gt;"</c> or <c>"vessel:&lt;guid&gt;"</c>.</summary>
    [SitrepUnit(Units.Id)]
    public string A { get; set; } = "";

    /// <summary>The other end, in the same vocabulary.</summary>
    [SitrepUnit(Units.Id)]
    public string B { get; set; } = "";

    /// <summary>
    /// The last instant predicted for this pair: the plan's horizon, or sooner
    /// where either end's motion cannot be trusted that far ahead.
    /// </summary>
    [SitrepUnit(Units.UniversalTime)]
    public double HorizonUt { get; set; }

    /// <summary>Every window of contact up to <see cref="HorizonUt"/>, in time order. Empty when none is predicted.</summary>
    public List<CommsContactWindow> Windows { get; set; } = new List<CommsContactWindow>();

    /// <summary>
    /// The stretches in which either end could turn an idle dish to the other and
    /// carry a message, in time order: the dish has no contact on its own aim then,
    /// the turned dish would close the link, and the other end could already
    /// receive. A message held at the turning node may use one; nothing else does.
    /// Empty when no dish would be turned or the backend turns none.
    /// </summary>
    public List<CommsRetargetWindow> RetargetWindows { get; set; } = new List<CommsRetargetWindow>();

    /// <summary>
    /// Why this pair has no reach and so no windows, from
    /// <see cref="CommsNoReachReasons"/>: <c>"unpowered"</c> when either craft has no
    /// electric charge aboard. Absent when the pair has reach or no reason is known.
    /// Useful for telling the operator a missing window is the craft's power, not
    /// its orbit.
    /// </summary>
    [SitrepUnit(Units.Id)]
    [SitrepOmittedWhenNull]
    public string? NoReachReason { get; set; }

    /// <summary>
    /// The stretches, in time order, in which the pair's link model cannot say
    /// whether the two are in contact, such as while a dish is aimed at a craft
    /// the plan does not carry. Such a stretch is neither contact nor no
    /// contact, and no window covers any of it. Absent when every moment is
    /// known. Useful for showing the operator where the prediction does not
    /// know, rather than a gap that reads as out of contact.
    /// </summary>
    [SitrepOmittedWhenNull]
    public List<CommsNotKnownSpan>? NotKnown { get; set; }

    /// <summary>
    /// True while either end was last heard of with its orbit still changing.
    /// It is reckoned on the orbit it reported mid-burn, which it has since
    /// left, so these windows are a rough guide until its next report.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool LowConfidence { get; set; }
}

/// <summary>
/// One stretch of a pair's plan in which its link model cannot say whether the
/// pair is in contact. Part of <c>CommsContactPair</c>.
/// </summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class CommsNotKnownSpan
{
    /// <summary>When the stretch begins, or <c>null</c> when it is already under way at the plan's start.</summary>
    [SitrepUnit(Units.UniversalTime)]
    public double? FromUt { get; set; }

    /// <summary>When the stretch ends, or <c>null</c> when it lasts to the pair's horizon.</summary>
    [SitrepUnit(Units.UniversalTime)]
    public double? ToUt { get; set; }
}

/// <summary>One predicted stretch of contact.</summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class CommsContactWindow
{
    /// <summary>When contact begins, or <c>null</c> when it is already open at the plan's start.</summary>
    [SitrepUnit(Units.UniversalTime)]
    public double? OpenUt { get; set; }

    /// <summary>When contact ends, or <c>null</c> when it is still open at the pair's horizon.</summary>
    [SitrepUnit(Units.UniversalTime)]
    public double? CloseUt { get; set; }

    /// <summary>
    /// The dish on the pair's <see cref="CommsContactPair.A"/> end that carries
    /// this stretch of contact, as <c>"&lt;nodeId&gt;#&lt;partPersistentId&gt;/&lt;ordinal&gt;"</c>,
    /// or absent when that end has no steered dish on it.
    /// </summary>
    [SitrepUnit(Units.Id)]
    [SitrepOmittedWhenNull]
    public string? FromDish { get; set; }

    /// <summary>The dish on the pair's <see cref="CommsContactPair.B"/> end that carries this stretch, or absent.</summary>
    [SitrepUnit(Units.Id)]
    [SitrepOmittedWhenNull]
    public string? ToDish { get; set; }
}

/// <summary>A stretch in which a node could turn an idle dish to a peer to carry a message.</summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class CommsRetargetWindow
{
    /// <summary>The node that would turn, in the <c>commandCentre.roster</c> vocabulary.</summary>
    [SitrepUnit(Units.Id)]
    public string Node { get; set; } = "";

    /// <summary>The dish it would turn, as <c>"&lt;nodeId&gt;#&lt;partPersistentId&gt;/&lt;ordinal&gt;"</c>.</summary>
    [SitrepUnit(Units.Id)]
    public string Dish { get; set; } = "";

    /// <summary>The node it would turn the dish to.</summary>
    [SitrepUnit(Units.Id)]
    public string Peer { get; set; } = "";

    /// <summary>When the turn may start.</summary>
    [SitrepUnit(Units.UniversalTime)]
    public double OpenUt { get; set; }

    /// <summary>When the turned dish must be back on its own aim.</summary>
    [SitrepUnit(Units.UniversalTime)]
    public double CloseUt { get; set; }
}
