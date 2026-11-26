#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif
using System.Collections.Generic;

namespace Sitrep.Contract;

/*
 * The comms.* wire contract. Two axes govern every channel here: a PROVIDER
 * axis (the elected backend, stock CommNet or a replacement an Uplink
 * provides, sources the shared channels; a replacement's own detail rides its
 * own channels) and a PRESENCE axis (always-present vs provider-dependent).
 *
 * The DELAY classification splits this family rather than covering it: what
 * KSC can establish about the link from its own end (connectivity, signal
 * strength, control state, the network graph, the occluding geometry) is
 * TRUE-NOW, and what describes the far end of the link (comms.delay,
 * comms.path, comms.degrade) is DELAYED, because a fact about where the craft
 * was travels home at the same speed the telemetry does. Delaying comms.delay
 * is not circular: the reveal gate and the command scheduler read the delay
 * the host keeps per vantage (INetwork.DelayTo), which ChannelEngine's capture
 * pass writes directly, never this channel.
 *
 * Every payload carries PayloadMeta; absence is a nullable, never a NaN/0/-1
 * sentinel.
 */

/// <summary>
/// The degree of control a vessel currently has, the <c>controlSource</c> axis
/// of <see cref="CommsConnectivity"/>. The game's control level collapsed to
/// three tiers: partial covers both crewed and uncrewed partial control, and
/// whether a crew is aboard shows on
/// <see cref="CommsConnectivity.HasLocalControl"/> instead.
/// </summary>
/// <category>Comms</category>
#if SITREP_CODEGEN
[TsEnum]
#endif
[SitrepContract]
public enum CommsControlSource
{
    /// <summary>The craft has no control source. A reading, unlike <see cref="Unknown"/>.</summary>
    None,
    /// <summary>Partial control, crewed or uncrewed: stock's <c>PARTIAL_MANNED</c> or <c>PARTIAL_UNMANNED</c> level.</summary>
    Partial,
    /// <summary>Full control.</summary>
    Full,
    /// <summary>
    /// The game reported a control level this build does not name. Not
    /// <see cref="None"/>: the craft may well have control, but its level has
    /// no tier here. <see cref="CommsConnectivity.HasLocalControl"/> is
    /// false alongside it and says nothing.
    /// </summary>
    Unknown,
}

/// <summary>
/// Whether the active vessel has a control link home right now, and the degree
/// of control it has. Read from the comms mod in force: ground-side truth, with
/// all three fields describing the same tick. While no craft is on screen (an
/// editor, the space centre, the tracking station), and for the moment the game
/// takes to solve a craft's link after it comes on screen, nothing is reported:
/// <see cref="Connected"/> is <c>null</c>, <see cref="ControlSource"/> is
/// <see cref="CommsControlSource.Unknown"/> and <see cref="HasLocalControl"/> is
/// false and says nothing.
/// </summary>
/// <category>Comms</category>
/// <categoryDescription>
/// The link between a craft and the ground, as the comms backend in force reports
/// it: whether there is control, how strong and how degraded the signal is, the
/// routed network and its contact windows, the command centres and their delays,
/// and the commands still on their way. Read here for anything that shows signal or
/// delay, or says whether a command can get through.
/// </categoryDescription>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepTopic("comms.connectivity", DisplayName = "Comms connectivity")]
public class CommsConnectivity
{
    /// <summary>
    /// True when the backend resolved a control path home for the active
    /// vessel. False when it has none, and also when no link state could be
    /// read (then <see cref="ControlSource"/> is
    /// <see cref="CommsControlSource.None"/>). <c>null</c> when nothing is
    /// reported yet, which is not a lost link: no craft is on screen, or the
    /// game has not yet solved the link of one that just came on screen.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool? Connected { get; set; }
    /// <summary>The degree of control the vessel has.</summary>
    [SitrepUnit(Units.Enumeration)]
    public CommsControlSource ControlSource { get; set; }
    /// <summary>
    /// True when the vessel's control level is crewed partial control or full
    /// control. Independent of <see cref="Connected"/>: a crewed craft can be
    /// flown with no link home. Full control sets it too, including full control
    /// an uncrewed probe has over its link. False alongside
    /// <see cref="CommsControlSource.Unknown"/>.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool HasLocalControl { get; set; }
}

/// <summary>
/// The <c>comms.signal</c> payload: the active vessel's own reading of its
/// link, from the comms backend in use (stock CommNet, or a replacement an
/// Uplink provides). A strength from 0 to 1 whose meaning
/// depends on the backend: stock CommNet reports KSP's own signal strength
/// for the path, which falls off smoothly towards the range edge of each link
/// and is multiplied across relays, RealAntennas how far up its data-rate
/// ladder the path's links close. <see cref="Quantity"/> says which, so a
/// client names the figure correctly and does not compare two that are
/// different quantities.
///
/// <para>Each command centre is sent its own, the newest reading to have
/// reached it. A reading is of the vessel's whole path at one instant, so
/// it reaches a centre no sooner than light leaving the farthest node on that
/// path at that instant could: it never tells a centre what a relay's link is
/// doing before the relay's own light has. Absent until the first reading
/// arrives. The path it was measured over is the game's, which is not always
/// the active route on <c>comms.path</c>.</para>
///
/// <para>A save with the stock CommNet difficulty option off models no link
/// budget at all, so <see cref="Strength"/> is null there and
/// <see cref="Quantity"/> is <see cref="SignalQuantity.NoModel"/>.</para>
/// <internal>
/// <para>RealAntennas' value is a position on its data-rate ladder
/// (<c>CommsLinkState.PathStrength</c>), so the two backends put different
/// curves behind one field, and <see cref="Quantity"/> is what says which curve a
/// value is on.</para>
/// </internal>
/// </summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepTopic("comms.signal", DisplayName = "Signal")]
public class CommsSignal
{
    /// <summary>
    /// Link strength from 0 to 1, in the backend's own terms (see this type's
    /// summary), so compare values only within one install. Null when no link
    /// state could be read, and where no link budget is modelled.
    /// </summary>
    [SitrepUnit(Units.Ratio)]
    public double? Strength { get; set; }

    /// <summary>
    /// Which quantity <see cref="Strength"/> is: KSP's signal strength for the
    /// path, a position on the data-rate ladder, or a stand-in where no link is
    /// modelled. A strength worked out for a path carries the quantity its hops
    /// were stated in, and <see cref="SignalQuantity.Unknown"/> where they disagree.
    /// </summary>
    [SitrepUnit(Units.Enumeration)]
    public SignalQuantity Quantity { get; set; }

    /// <summary>
    /// Whether <see cref="Strength"/> is worked out and not measured. A
    /// command centre is sent the strength of the active route. Where the
    /// active vessel's radio last reported on the active route itself, the
    /// reported strength is sent and this is false. Where it reported on
    /// another route, or has not reported, the strength is what the backend
    /// works out for the active route from what the centre has heard, and this
    /// is true. Where nothing can be worked out either, see
    /// <see cref="OtherPath"/>.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool Modelled { get; set; }

    /// <summary>
    /// Whether <see cref="Strength"/> was measured on a route other than the
    /// active route. The active vessel's radio reports the strength of
    /// whatever route the game has it on. Where that is not the active route
    /// and the comms backend can work nothing out for the active route, the
    /// reported strength is still sent, with this set, so it is never read as
    /// the active route's own. False whenever <see cref="Modelled"/> is true,
    /// and false for a centre that has no active route yet, which is sent the
    /// reported strength as it is.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool OtherPath { get; set; }

    /// <summary>
    /// The route <see cref="Strength"/> was measured on, where that is not the
    /// active route. Set whenever
    /// <see cref="OtherPath"/> is true and null otherwise, so a client can
    /// name the route the figure belongs to beside the mark that says it is
    /// of another path. It is as old as the strength beside it, and names
    /// each vessel as the receiving centre last heard it named.
    /// <internal>
    /// Read off the same heard ContactRadio as the strength, never off the
    /// game or a newer reading, so it is delivered under that reading's
    /// whole-path delay and cannot name a route the centre has not heard of.
    /// </internal>
    /// </summary>
    public CommsMeasuredPath? MeasuredPath { get; set; }
}

/// <summary>
/// Which quantity a signal strength from 0 to 1 is. Two backends that both
/// report "0 to 1" are not saying the same thing, and a figure is only
/// comparable with another of the same quantity.
/// <internal>
/// Declared by the comms backend on every strength it states
/// (<c>CommsLinkState.Quantity</c> for a whole path, <c>ContactHopFacts.Quantity</c>
/// for one hop) and carried from there: the heard radio, <c>comms.signal</c>,
/// each hop of <c>comms.path</c> and <c>vessel.comms</c>.
/// </internal>
/// </summary>
/// <category>Comms</category>
#if SITREP_CODEGEN
[TsEnum]
#endif
[SitrepContract]
public enum SignalQuantity
{
    /// <summary>Nothing says which: the hops of a worked-out path disagree, or a read failed.</summary>
    Unknown,

    /// <summary>
    /// KSP's signal strength for the path, the figure the game's own signal
    /// readout shows: each link's strength falls off smoothly towards the edge
    /// of its range, and a path's is the product of its links', so relays
    /// compound. Stock CommNet's. Not the share of range left: a link with
    /// 59% of its range left reads about 63%.
    /// </summary>
    RangeFraction,

    /// <summary>
    /// How far up its data-rate ladder the path's links close: 1 at the top
    /// rate, one rung less for each halving of the data rate, 0 where a link
    /// does not close, multiplied across the path's links. RealAntennas'.
    /// </summary>
    DataRateHeadroom,

    /// <summary>The save models no comms network, so there is no link to grade and the strength is null.</summary>
    NoModel,
}

/// <summary>
/// A path a vessel's radio reported a strength on, as the nodes it runs
/// through. It is the path the game had the vessel on when the radio was read,
/// which may not be the active route.
/// </summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class CommsMeasuredPath
{
    /// <summary>
    /// The vessel first, then the far end of each hop in order. A ground
    /// station is named by its own name, and a vessel as the receiving command
    /// centre last heard it named. One node, the vessel alone, means the radio
    /// reported a strength and named no route.
    /// </summary>
    public IReadOnlyList<CommsNetworkNode> Nodes { get; set; } = new List<CommsNetworkNode>();
}

/// <summary>
/// What the active vessel can be commanded to do, for
/// <see cref="CommsControl"/>. The game's control level collapsed to three
/// tiers, crewed and uncrewed partial control sharing one.
/// </summary>
/// <category>Comms</category>
#if SITREP_CODEGEN
[TsEnum]
#endif
[SitrepContract]
public enum CommsControlStateKind
{
    /// <summary>The craft cannot be commanded. A reading, unlike <see cref="Unknown"/>.</summary>
    None,
    /// <summary>Partial control, crewed or uncrewed: stock's <c>PARTIAL_MANNED</c> or <c>PARTIAL_UNMANNED</c> level.</summary>
    PartialManoeuvre,
    /// <summary>Full control.</summary>
    Full,
    /// <summary>
    /// The game reported a control level this build does not name, so whether
    /// the craft can be commanded is not known. Not <see cref="None"/>.
    /// </summary>
    Unknown,
}

/// <summary>
/// What the active vessel can be commanded to do right now, which is a
/// different question from whether it is connected. Always present, and read
/// from the comms mod in force.
/// </summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepTopic("comms.control", DisplayName = "Comms control")]
public class CommsControl
{
    /// <summary>
    /// The vessel's control level. <see cref="CommsControlStateKind.None"/> when no link state could be read,
    /// and <see cref="CommsControlStateKind.Unknown"/> while the active craft has not been read yet, such as
    /// just after a switch to another craft or with none on screen.
    /// </summary>
    [SitrepUnit(Units.Enumeration)]
    public CommsControlStateKind Level { get; set; }
    /// <summary>
    /// A human-readable annotation on the control state, or null for none
    /// (never an empty string). The shipped backends set
    /// <c>"no connection to a command source"</c> when the vessel has no link
    /// home, and null when it is connected.
    /// </summary>
    [SitrepUnit(Units.Text)]
    public string? Reason { get; set; }
}

/// <summary>
/// Whether a comms node is a ground station, or whether a hop touches one.
/// Carried by <see cref="CommsHop.Kind"/> and
/// <see cref="CommsNetworkNode.Kind"/>.
/// </summary>
/// <category>Comms</category>
#if SITREP_CODEGEN
[TsEnum]
#endif
[SitrepContract]
public enum CommsHopKind
{
    /// <summary>A ground station, or a hop with a ground station at either end.</summary>
    Home,
    /// <summary>A vessel node (the active craft included), or a hop between two vessels.</summary>
    Relay,
    /// <summary>Not reported by the shipped backends: vessel nodes, the active craft included, arrive as <see cref="Relay"/>.</summary>
    Vessel,
}

/// <summary>
/// One ordered hop toward home in the active vessel's path. Per-hop RealAntennas
/// facts are not fields on this shared shape: the forward band rate rides the
/// RealAntennas Uplink's own <c>realantennas.hopRates</c> channel (a per-hop
/// annotation keyed by these same node ids, joined onto the route
/// client-side), and the other RealAntennas per-hop facts ride
/// <see cref="Extensions"/> under <c>"realantennas"</c>.
///
/// <para>A ground station is named in <see cref="From"/> and <see cref="To"/>
/// by its centre id without <c>"ground:"</c>, not by a shared "home" label, and an install with
/// RealAntennas can have a dozen of them. Two consecutive samples that each
/// show a one-hop direct link, one to Kourou and one to Canberra, are a
/// handoff between stations, not one station whose range changed.</para>
/// </summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class CommsHop
{
    /// <summary>
    /// The node id at the end of the hop nearer the vessel, in the same id space as
    /// <see cref="CommsNetworkNode.Id"/>: a vessel's persistent id for a craft,
    /// and for a ground station its centre id without <c>"ground:"</c>, so
    /// prefixing it with <c>"ground:"</c> gives its id on <c>commandCentre.roster</c>.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string From { get; set; } = "";
    /// <summary>The node id at the end of the hop nearer home, in the same id space as <see cref="From"/>.</summary>
    [SitrepUnit(Units.Id)]
    public string To { get; set; } = "";
    /// <summary>True when the <see cref="From"/> end is a ground station.</summary>
    [SitrepUnit(Units.Flag)]
    public bool FromIsHome { get; set; }
    /// <summary>True when the <see cref="To"/> end is a ground station.</summary>
    [SitrepUnit(Units.Flag)]
    public bool ToIsHome { get; set; }
    /// <summary>
    /// <see cref="CommsHopKind.Home"/> when either end is a ground station,
    /// otherwise <see cref="CommsHopKind.Relay"/>. One value for the whole hop,
    /// so read <see cref="FromIsHome"/> and <see cref="ToIsHome"/> for which end.
    /// </summary>
    [SitrepUnit(Units.Enumeration)]
    public CommsHopKind Kind { get; set; }
    /// <summary>
    /// Straight-line distance the signal crosses on this hop, in metres. Null
    /// when the hop's geometry is not known, never 0.
    /// </summary>
    [SitrepUnit(Units.Metres)]
    [SitrepSampleKind(SampleKind.Continuous)]
    public double? DistanceMeters { get; set; }

    /// <summary>
    /// What this hop's link is worth at the distance it crosses, from 0 to 1,
    /// in the comms backend's own terms (see <see cref="CommsSignal"/>). On
    /// <c>comms.path</c> it is worked out for this hop of the active route,
    /// from what the receiving command centre has heard of the two ends'
    /// antennas, so it is a model and not a measurement. Null when the
    /// backend states no strength for the hop, or the centre has not heard
    /// enough to work one out.
    /// </summary>
    [SitrepUnit(Units.Ratio)]
    [SitrepSampleKind(SampleKind.Continuous)]
    public double? Strength { get; set; }

    /// <summary>
    /// Which quantity <see cref="Strength"/> is, as the comms backend stated it
    /// for this hop. Null exactly when <see cref="Strength"/> is.
    /// </summary>
    [SitrepUnit(Units.Enumeration)]
    public SignalQuantity? Quantity { get; set; }

    /// <summary>
    /// Per-hop facts the comms mod in use reports beyond this shape, keyed by
    /// that mod's name.
    /// A RealAntennas install fills <c>Extensions["realantennas"]</c> with
    /// band, tech level, modulation, encoder, required Eb/N0, beamwidth, EC
    /// draw and the reverse-direction rate, typed by the RealAntennas client's
    /// own <c>RealAntennasHopExt</c>.
    ///
    /// <para>On <c>comms.path</c> a hop carries the facts the active vessel's
    /// radio last reported of that same hop, as the receiving command centre
    /// heard them, and a report reaches a centre no sooner than light from the
    /// farthest node on the path it was measured over. A hop of the active
    /// route the centre has heard no report of carries the facts the backend
    /// works out for it, from what the centre has heard of the two ends'
    /// antennas, or none where the backend states none.</para>
    /// </summary>
    // The key is omitted when no provider filled a bag, so a payload no provider
    // extended carries no trace of the mechanism.
    [SitrepOmittedWhenNull]
    [ProviderExtensionBag]
    public Dictionary<string, object?>? Extensions { get; set; }
}

/// <summary>
/// The <c>comms.path</c> payload: the route the active vessel's samples take
/// to the receiving command centre. Ordered hops from the active vessel to the
/// receiving centre itself, or, for the home centre, to whichever ground
/// station the signal reaches first. An empty <see cref="Hops"/> means the
/// centre knows of no path that is open all the way now, which includes a path
/// that would have the signal wait at a relay (<c>comms.route</c> says where it
/// would wait).
///
/// <para>Each command centre is sent its own, and no other centre's. Where
/// the game routes the vessel's samples to the centre (at home, the vessel's
/// own path to the ground), the hops are that route, the one
/// <c>comms.delay</c> and the arrival of every sample are timed over. Where the
/// game states no route, they are worked out from that centre's contact plan,
/// which is made of what the centre has heard of each craft, so a hop changes
/// here only once the news of it has reached the centre: a relay that drops out
/// is still on the path until its silence has crossed to you. Predictions
/// (<c>comms.route</c>, held commands, cancel deadlines) are always the plan's.
/// Nothing is sent until the centre has a contact plan or a game route, so the
/// topic is absent, not empty, for the first moments of a session.</para>
///
/// <para>The route sent here is the active route: the route this command
/// centre has the active vessel on. The other comms topics use the term in
/// this sense.</para>
///
/// <para>Not reckonable: a route changes in steps (a relay drops below the
/// horizon and the whole chain re-solves to different hops), and every
/// reckoning basis moves a continuous quantity.</para>
/// <internal>
/// Published by Sitrep.Host.Comms.ContactPlanSource through CentrePath, with
/// comms.network and comms.commandCentre, from the same route. The elected
/// backend's ICommsBackend.Path is not published: it is every hop's state at
/// this instant, so a centre shown it would learn of a far hop's change after
/// only its own signal delay to the craft. It is read for the delivery delay.
/// </internal>
/// </summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepTopic("comms.path")]
public class CommsPath
{
    /// <summary>The hops in order, the first starting at the active vessel and the last ending at the receiving centre, or at a ground station for the home centre. Empty when the centre knows of no open path, never null.</summary>
    public IReadOnlyList<CommsHop> Hops { get; set; } = new List<CommsHop>();
}

/// <summary>
/// One node in the <see cref="CommsNetwork"/> relay graph.
/// <see cref="DisplayName"/> carries the label and <see cref="Kind"/> carries
/// home-ness, so nothing has to read meaning out of <see cref="Id"/>.
/// </summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class CommsNetworkNode
{
    /// <summary>
    /// A unique, stable join key in the same id space
    /// <see cref="CommsHop.From"/> and <see cref="CommsHop.To"/> use: a vessel's
    /// persistent id for a craft, and for a ground station its centre id
    /// without <c>"ground:"</c>. Never a display name, which can be localised
    /// and which two craft or two stations can share.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string Id { get; set; } = "";
    /// <summary>The node's human-facing name: the vessel's name as the receiving centre last heard it, or the ground station's. The node's <see cref="Id"/> when no name is known.</summary>
    [SitrepUnit(Units.Text)]
    public string DisplayName { get; set; } = "";
    /// <summary><see cref="CommsHopKind.Home"/> for a ground station, <see cref="CommsHopKind.Relay"/> for a vessel.</summary>
    [SitrepUnit(Units.Enumeration)]
    public CommsHopKind Kind { get; set; }
}

/// <summary>One edge in the <see cref="CommsNetwork"/> relay graph, joining two <see cref="CommsNetworkNode.Id"/> values.</summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class CommsNetworkEdge
{
    /// <summary>The <see cref="CommsNetworkNode.Id"/> of the end nearer the vessel.</summary>
    [SitrepUnit(Units.Id)]
    public string A { get; set; } = "";
    /// <summary>The <see cref="CommsNetworkNode.Id"/> of the end nearer home.</summary>
    [SitrepUnit(Units.Id)]
    public string B { get; set; } = "";
    /// <summary>
    /// True when the edge carries the vessel's path. Only the path's own edges
    /// are sent, so every edge is true.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool Active { get; set; }
    /// <summary>
    /// What this edge's link is worth at the distance it crosses, from 0 to 1,
    /// in the comms backend's own terms: the same figure the matching
    /// <see cref="CommsHop.Strength"/> carries, for any client that draws the
    /// graph without the path. Null when the backend states no strength for
    /// the edge, or the centre has not heard enough to work one out.
    /// </summary>
    [SitrepUnit(Units.Ratio)]
    [SitrepSampleKind(SampleKind.Continuous)]
    public double? Strength { get; set; }
    /// <summary>
    /// Which quantity <see cref="Strength"/> is, as the comms backend stated it
    /// for this edge. Null exactly when <see cref="Strength"/> is.
    /// </summary>
    [SitrepUnit(Units.Enumeration)]
    public SignalQuantity? Quantity { get; set; }
}

/// <summary>
/// The <c>comms.network</c> payload: the nodes and edges of the active route
/// as it stands now, which is <c>comms.path</c> in graph form with each node
/// named. The graph
/// is empty when the centre knows of no open path.
///
/// <para>As with <c>comms.path</c>, each command centre is sent its own,
/// made from what that centre has heard.</para>
/// </summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepTopic("comms.network")]
public class CommsNetwork
{
    /// <summary>Every node in the graph, each <see cref="CommsNetworkNode.Id"/> once. Never null.</summary>
    public IReadOnlyList<CommsNetworkNode> Nodes { get; set; } = new List<CommsNetworkNode>();
    /// <summary>Every edge in the graph. Never null.</summary>
    public IReadOnlyList<CommsNetworkEdge> Edges { get; set; } = new List<CommsNetworkEdge>();
    /// <summary>The payload's provenance (<c>"vessel:&lt;guid&gt;"</c> or <c>"game"</c>).</summary>
    public PayloadMeta Meta { get; set; } = new();
}

/// <summary>Why <see cref="CommsDelay.OneWaySeconds"/> has the value it has.</summary>
/// <category>Comms</category>
#if SITREP_CODEGEN
[TsEnum]
#endif
[SitrepContract]
public enum CommsDelaySource
{
    /// <summary>No delay measured: either there is no measurable path (the value is null) or delay is switched off (the value is 0).</summary>
    None,
    /// <summary>A signal delay computed over the route's hop geometry.</summary>
    SignalDelay,

    /// <summary>
    /// Zero, because this save models no comms network at all: the stock
    /// CommNet difficulty option is off, so there are no ground stations, no
    /// relay graph and no path to measure a signal delay over. Control reaches a
    /// craft directly, from anywhere, instantly.
    ///
    /// <para>Not the same as a null <see cref="CommsDelay.OneWaySeconds"/>,
    /// which means there is a comms model and it can measure nothing right now:
    /// a blackout. A save with no comms model reports this alongside
    /// <c>connected:true</c>, and its channels keep arriving with nothing held
    /// back; a blackout reports null and they stop.</para>
    /// </summary>
    NoCommsModel,
}

/// <summary>
/// The <c>comms.delay</c> payload: the one-way signal delay to the active
/// vessel, gated by the <c>SIGNAL_DELAY/enabled</c> setting.
/// <see cref="OneWaySeconds"/> tells two different "no delay" cases apart by
/// value:
/// <list type="bullet">
/// <item><description><b>null</b>: no measurable <see cref="CommsPath"/>
/// (no path home, or incomplete hop geometry). There is nothing to measure,
/// so nothing is reported. <see cref="Source"/> is
/// <see cref="CommsDelaySource.None"/>. A ground centre is sent null from the
/// moment it learns the game's route from the vessel is gone until it learns
/// of a new one, unless the newest radio reading to reach it says the vessel
/// is connected; the last figure before that is the one to hold. A route its
/// plan still holds through that stretch is offered as a prediction on
/// <c>comms.route</c>, never as this delay.</description></item>
/// <item><description><b>0</b>: the delay feature is disabled
/// (<c>SIGNAL_DELAY/enabled</c> is false). A genuine "zero delay
/// applied", not an absence. <see cref="Source"/> is also
/// <see cref="CommsDelaySource.None"/> here: the two cases share the same
/// <c>Source</c> and are told apart only by whether the value is
/// null.</description></item>
/// <item><description>a real number: <see cref="Source"/> is
/// <see cref="CommsDelaySource.SignalDelay"/>, a signal delay computed over
/// the hop geometry of the comms model in use.</description></item>
/// </list>
/// One zero names its own reason instead of sharing
/// <see cref="CommsDelaySource.None"/>:
/// <see cref="CommsDelaySource.NoCommsModel"/>, which is what tells a
/// client that a board showing no path and no relay graph is a save with the
/// CommNet difficulty option off, not a craft in a permanent blackout: the
/// blackout reports <c>null</c> here and <c>connected:false</c> on
/// <see cref="CommsLink"/>, and this reports <c>0</c> and
/// <c>connected:true</c>.
///
/// <para>Each command centre is sent its own, and no other centre's. It is
/// the signal delay of the active vessel's path that centre is sent on
/// <c>comms.path</c>, so the two always agree. Where the game routes the
/// vessel's samples to the centre (at home, the vessel's own path to the
/// ground), that path is the game's route and this is the delay the samples
/// arrive by. Wherever the game states no route, it is the path the centre's own plan has
/// (save for the lost route above, which reports null),
/// worked out from what the centre has heard of each craft, so the figure
/// moves only once the news that moves it has reached the centre. A zero that
/// is a setting (delay switched off, or a save with no comms network) is sent
/// at once.</para>
/// <internal>
/// Published by Sitrep.Host.Comms.ContactPlanSource through CentreDelay.
/// The null through a lost route is ContactPlanSource.LostRoute: the plan's
/// geometry can keep a route open the game has cut by occultation or range,
/// often through a nearer relay, and a client taking that route's shorter
/// light-time as the delay would move its view clock ahead of the light.
/// Deliveries are timed by <c>INetwork.DelayTo</c>, fed from the game's own
/// links on the ungated capture path; at a non-home centre the path published
/// here is the hops that ledger row was measured over
/// (<c>IActiveRouteHost</c>).
/// </internal>
/// </summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepTopic("comms.delay", DisplayName = "Signal delay")]
public class CommsDelay
{
    /// <summary>
    /// The one-way signal delay to the command centre, in seconds. Null when
    /// nothing is measurable, 0 for a measured or applied zero; this type's
    /// summary says which case is which.
    ///
    /// <para><b>Reckoning.</b> Between samples the value is modelled by the live
    /// run's pass over the route home: at each instant the run is flown, the
    /// route is the one the comms model picks among the links the contact plan
    /// has open (<c>@comms.contacts</c>), or the shortest where the model states
    /// no figure to pick by, between the craft and a ground station
    /// (<c>@comms.groundStations</c>), each end placed where the run, the
    /// provider's body turning and the relays' catalogued orbits
    /// (<c>@trackingStation.catalog</c>) put it, and the delay is that route's
    /// length over <see cref="CommsOcclusion.SignalSpeedMetersPerSecond"/> (<c>@comms.occlusion</c>).
    /// A relay handover inside the run is a change in the value at the sample
    /// where the run finds the new route. The value is not known where no link
    /// is open, where the craft burns off the orbit the plan holds it on, and
    /// where any end of a link cannot be placed.</para>
    ///
    /// <para><see cref="Source"/> is an input because two of its members are a
    /// zero that does not mean "no distance": delay switched off, or a save
    /// with no comms network. Neither changes as the craft moves, so only
    /// <see cref="CommsDelaySource.SignalDelay"/> is carried forward.</para>
    /// <internal>
    /// The game's own route is the greatest product of per-link signal strength
    /// under stock CommNet and the least total route cost under a mod that
    /// replaces the network.
    /// The run takes whichever figure the comms model's answer for a link
    /// carries, and the shortest open route where it carries none, saying so
    /// in its gaps.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.Seconds)]
    [SitrepReckonable(
        ReckoningBases.LiveRun,
        "source",
        "@comms.contacts",
        "@comms.groundStations",
        "@comms.occlusion",
        "@trackingStation.catalog")]
    public double? OneWaySeconds { get; set; }

    /// <summary>Why <see cref="OneWaySeconds"/> has the value it has; see <see cref="CommsDelaySource"/>.</summary>
    [SitrepUnit(Units.Enumeration)]
    public CommsDelaySource Source { get; set; }
    /// <summary>The payload's provenance (<c>"vessel:&lt;guid&gt;"</c> or <c>"game"</c>).</summary>
    public PayloadMeta Meta { get; set; } = new();
}

/// <summary>
/// The <c>comms.link</c> payload: the one statement a client should read for
/// "is there a control link home right now?". Read <c>comms.link.connected</c>
/// for that question rather than any raw <c>comms.*</c> observation such as
/// <see cref="CommsConnectivity"/>.
///
/// <para><b>Delayed, and never frozen.</b> This channel is what reports a
/// signal-loss freeze, so it keeps arriving through one. It reports a
/// disconnect one signal delay after it happens and goes on reporting
/// <c>connected:false</c> through the blackout, so a "no signal" indicator
/// changes at the right delayed instant. The <see cref="VesselComms"/>
/// readings (signal strength, control state) are delayed too, but do freeze:
/// they hold their last value through the outage.</para>
/// <internal>
/// Published by <c>ChannelEngine.ConnectivityMetaTopic</c>. Its readers include
/// the app's SignalLossIndicator and CameraFeed and the kOS terminal's
/// line-mode gate.
/// </internal>
/// </summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepTopic("comms.link", DisplayName = "Comms link")]
public class CommsLink
{
    /// <summary>
    /// True while the active vessel has a control link home, as of one signal
    /// delay ago; false through a blackout. <c>null</c> when nothing is reported
    /// yet, which is not a lost link: no craft is on screen, or the game has not
    /// yet solved the link of one that just came on screen.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool? Connected { get; set; }
    /// <summary>
    /// Whether the craft has a route to a command centre, sent only to a pilot
    /// aboard the craft, whose <see cref="Connected"/> always reads true because
    /// the crew are never cut off from their own craft. False while the craft is
    /// out of contact with mission control. <c>null</c> at every other vantage
    /// and whenever the craft is in contact, where <see cref="Connected"/> already
    /// says it.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool? RouteHome { get; set; }
    /// <summary>The payload's provenance (<c>"vessel:&lt;guid&gt;"</c> or <c>"game"</c>).</summary>
    public PayloadMeta Meta { get; set; } = new();
}

/// <summary>
/// The <c>comms.commandCentre</c> payload: which command centre the active
/// route ends at as it stands now, so a client can show its own stats against
/// the right name
/// instead of assuming KSC. It is where <c>comms.path</c>'s last hop ends: the
/// receiving centre itself, or, for the home centre, whichever ground station
/// the signal reaches first. Shares its id and kind scheme with
/// <see cref="CommandCentreEntry"/> (the <c>commandCentre.roster</c>
/// entries).
///
/// <para>As with <c>comms.path</c>, each command centre is sent its own,
/// made from what that centre has heard.</para>
///
/// <para>Every field is null when the centre knows of no open path.</para>
/// </summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepTopic("comms.commandCentre", DisplayName = "Command centre comms")]
public class CommsCommandCentre
{
    /// <summary>
    /// Stable centre key, same scheme as <see cref="CommandCentreEntry.Id"/>:
    /// <c>"ground:&lt;name&gt;"</c> or <c>"vessel:&lt;guid&gt;"</c>. Null when no
    /// remote centre resolved.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string? Id { get; set; }
    /// <summary>The centre's human-facing name. Null when no remote centre resolved.</summary>
    [SitrepUnit(Units.Text)]
    public string? DisplayName { get; set; }
    /// <summary>
    /// <c>GroundStation</c> or <c>CrewedVessel</c>, as
    /// <see cref="CommandCentreEntry.Kind"/> spells them. Null when
    /// no remote centre resolved.
    /// </summary>
    [SitrepUnit(Units.Text)]
    public string? Kind { get; set; }
    /// <summary>
    /// Index into <c>trackingStation.bodies</c> of the body this centre sits on. Null
    /// when unknown, not surface-anchored, or the centre is a moving vessel.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public int? BodyIndex { get; set; }
}

/*
 * What belongs in this file, and what does not.
 *
 * The boundary is the PROVIDER axis this file's own header describes, never a
 * filename: an elected backend fills the shared shapes, so those shapes are
 * core no matter which backend is winning today. A payload only ONE backend
 * could ever source is NOT core, and is declared in that backend's own
 * contract slice instead. Its producer flattens it itself, so core's serializer
 * needs no case for it either.
 *
 * A provider-only nullable field on a shared type is still a core change an
 * out-of-tree comms provider cannot land. A per-provider fact rides either
 * that provider's own channel, keyed by these same node ids and joined onto
 * the route client-side, or CommsHop.Extensions under the provider's
 * namespace.
 */

/// <summary>
/// One hop of a route a backend has solved: the geometry between its two
/// endpoints, whether either end is a ground station, and the two endpoints'
/// nodes.
///
/// <para>Unlike a <see cref="CommsHop"/> it carries no node ids, only the
/// backend's own node handles, which a caller resolves to a name only when it
/// needs one.</para>
///
/// <para><see cref="FromHandle"/> and <see cref="ToHandle"/> are the same
/// <see cref="CommsNodeHandle"/> a <see cref="CommsNodeView.Handle"/> carries.
/// They are optional, for a hop built outside a live backend, such as in a
/// test.</para>
///
/// <para>Carries no KSP type.</para>
/// <internal>
/// Naming a node costs a walk over every vessel in the game, which the
/// centre-to-centre delay matrix (centres squared, every tick) cannot pay.
/// </internal>
/// </summary>
/// <category>Uplink API</category>
public readonly struct CommsRouteHop
{
    /// <summary>A hop with no node handles.</summary>
    /// <param name="distanceMeters">Straight-line distance between the two endpoints, in metres.</param>
    /// <param name="touchesHome">True when either endpoint is a ground station.</param>
    public CommsRouteHop(double distanceMeters, bool touchesHome)
        : this(distanceMeters, touchesHome, fromHandle: null, toHandle: null, CommsDirection.Both)
    {
    }

    /// <summary>A hop carrying the backend's own handles for its two endpoints and the directions it can carry a signal in.</summary>
    /// <param name="distanceMeters">Straight-line distance between the two endpoints, in metres.</param>
    /// <param name="touchesHome">True when either endpoint is a ground station.</param>
    /// <param name="fromHandle">The origin endpoint's node, or null.</param>
    /// <param name="toHandle">The destination endpoint's node, or null.</param>
    /// <param name="carries">The directions the hop can carry a signal in, relative to the way the route runs.</param>
    public CommsRouteHop(double distanceMeters, bool touchesHome, CommsNodeHandle? fromHandle, CommsNodeHandle? toHandle, CommsDirection carries)
        : this(distanceMeters, touchesHome, fromHandle, toHandle, carries, CommsDirection.None)
    {
    }

    /// <summary>A hop that also names the directions whose rate could not be read.</summary>
    /// <param name="distanceMeters">Straight-line distance between the two endpoints, in metres.</param>
    /// <param name="touchesHome">True when either endpoint is a ground station.</param>
    /// <param name="fromHandle">The origin endpoint's node, or null.</param>
    /// <param name="toHandle">The destination endpoint's node, or null.</param>
    /// <param name="carries">The directions the hop is known to carry a signal in, relative to the way the route runs.</param>
    /// <param name="unread">The directions whose rate could not be read, which are left out of <paramref name="carries"/>.</param>
    public CommsRouteHop(double distanceMeters, bool touchesHome, CommsNodeHandle? fromHandle, CommsNodeHandle? toHandle, CommsDirection carries, CommsDirection unread)
        : this(distanceMeters, touchesHome, fromHandle, toHandle, carries, unread, fromWorldPosition: null, toWorldPosition: null)
    {
    }

    /// <summary>A hop that also carries where each end is in the game's own world axes.</summary>
    /// <param name="distanceMeters">Straight-line distance between the two endpoints, in metres.</param>
    /// <param name="touchesHome">True when either endpoint is a ground station.</param>
    /// <param name="fromHandle">The origin endpoint's node, or null.</param>
    /// <param name="toHandle">The destination endpoint's node, or null.</param>
    /// <param name="carries">The directions the hop is known to carry a signal in, relative to the way the route runs.</param>
    /// <param name="unread">The directions whose rate could not be read, which are left out of <paramref name="carries"/>.</param>
    /// <param name="fromWorldPosition">Where the origin endpoint is now, in metres in the game's world axes, or null where the game gives none.</param>
    /// <param name="toWorldPosition">Where the destination endpoint is now, in the same axes, or null where the game gives none.</param>
    public CommsRouteHop(
        double distanceMeters,
        bool touchesHome,
        CommsNodeHandle? fromHandle,
        CommsNodeHandle? toHandle,
        CommsDirection carries,
        CommsDirection unread,
        Vector3d? fromWorldPosition,
        Vector3d? toWorldPosition)
    {
        FromWorldPosition = fromWorldPosition;
        ToWorldPosition = toWorldPosition;
        DistanceMeters = distanceMeters;
        TouchesHome = touchesHome;
        FromHandle = fromHandle;
        ToHandle = toHandle;
        Carries = carries & ~unread;
        Unread = unread;
    }

    /// <summary>Straight-line distance between the hop's two endpoints, in metres.</summary>
    public double DistanceMeters { get; }

    /// <summary>
    /// Where the origin endpoint is now, in metres, in the game's own world axes,
    /// not the contact plan's; null where the backend has none to give. A host that
    /// needs it in the plan's axes converts it where it can fit the two frames, and
    /// treats the hop's geometry as not known where it cannot.
    /// </summary>
    public Vector3d? FromWorldPosition { get; }

    /// <summary>Where the destination endpoint is now, in the same axes as <see cref="FromWorldPosition"/>; null where the backend has none to give.</summary>
    public Vector3d? ToWorldPosition { get; }

    /// <summary>True when either endpoint is a ground station.</summary>
    public bool TouchesHome { get; }

    /// <summary>This hop's origin endpoint's node, or null when the caller had
    /// none to give.</summary>
    public CommsNodeHandle? FromHandle { get; }

    /// <summary>This hop's destination endpoint's node, or null when the caller
    /// had none to give.</summary>
    public CommsNodeHandle? ToHandle { get; }

    /// <summary>
    /// The directions this hop can carry a signal in, relative to the way the
    /// route runs: <see cref="CommsDirection.Forward"/> is from
    /// <see cref="FromHandle"/> toward <see cref="ToHandle"/>. A backend whose
    /// links always work both ways leaves it at <see cref="CommsDirection.Both"/>.
    /// </summary>
    public CommsDirection Carries { get; }

    /// <summary>
    /// The directions whose data rate could not be read, so it is not known
    /// whether the hop carries a signal that way. A direction in here is never in
    /// <see cref="Carries"/>, and is neither a working direction nor a broken one.
    /// <see cref="CommsDirection.None"/> when every rate was read, or the backend
    /// has no rates to read.
    /// </summary>
    public CommsDirection Unread { get; }
}

/// <summary>
/// The directions a link or a whole route can carry a signal in, taken relative
/// to the way a route runs from its first node to its last. A route solved from
/// a command centre to a craft carries a command in
/// <see cref="Forward"/> and telemetry in <see cref="Reverse"/>.
///
/// <para>A backend reports it on each <see cref="CommsRouteHop"/>. A route
/// carries a direction only when every one of its hops does, so a direction a
/// hop lists in <see cref="CommsRouteHop.Unread"/> keeps the route from carrying
/// it without marking it broken.</para>
/// </summary>
/// <category>Uplink API</category>
[System.Flags]
public enum CommsDirection
{
    /// <summary>Neither direction carries a signal.</summary>
    None = 0,

    /// <summary>A signal travels from the route's first node toward its last.</summary>
    Forward = 1,

    /// <summary>A signal travels from the route's last node back toward its first.</summary>
    Reverse = 2,

    /// <summary>Both directions carry a signal.</summary>
    Both = Forward | Reverse,
}

/// <summary>
/// A comms backend: what the <c>"comms"</c> capability resolves to, supplying
/// the readouts every comms mod can honestly give. Facts only one mod has, such
/// as a RealAntennas link margin, belong on that mod's own channels.
///
/// <para>Gonogo resolves the elected backend through
/// <see cref="Kernel.Query{T}"/> and publishes what each accessor returns to
/// its channel. Implementations read live game state, so every accessor is
/// called on the main thread, during capture. Inherit
/// <see cref="CommsBackendBase"/> to have most of them built for you.</para>
///
/// <para>Every accessor about a route takes the craft it is asked about as
/// <c>vessel</c>, never assuming the one on screen. <c>vessel</c> is an opaque
/// handle, in practice a KSP <c>Vessel</c>; a null or unrecognised handle is a
/// craft with no route.</para>
/// </summary>
/// <category>Uplink API</category>
public interface ICommsBackend : ISitrepProvider
{
    /// <summary>
    /// Whether the active vessel is connected right now, and on which axis.
    /// Live read, main thread only, like every accessor here.
    /// </summary>
    /// <returns>The <c>comms.connectivity</c> payload.</returns>
    CommsConnectivity Connectivity();

    /// <summary>
    /// How good the active vessel's link is right now. A backend that models no
    /// signal strength still returns a value rather than throwing, since a throw
    /// reads as a failed read.
    /// </summary>
    /// <returns>The <c>comms.signal</c> payload.</returns>
    CommsSignal Signal();

    /// <summary>
    /// What the active vessel can be commanded to do right now. This differs
    /// from <see cref="Connectivity"/>: a crewed vessel out of contact cannot be
    /// commanded remotely but is fully controllable by its crew.
    /// </summary>
    /// <returns>The <c>comms.control</c> payload.</returns>
    CommsControl ControlState();

    /// <summary>
    /// <paramref name="vessel"/>'s ordered hops home, which signal delay is
    /// computed over. Empty when it has no route.
    /// </summary>
    /// <param name="vessel">The craft to route from, as an opaque handle.</param>
    /// <returns>The <c>comms.path</c> payload.</returns>
    CommsPath Path(object? vessel);

    /// <summary>
    /// The network as this backend sees it from <paramref name="vessel"/>: the
    /// nodes and links a client draws. It changes as craft move and ground
    /// stations rotate, so it is read every capture, never cached.
    /// </summary>
    /// <param name="vessel">The craft to view the network from, as an opaque handle.</param>
    /// <returns>The <c>comms.network</c> payload.</returns>
    CommsNetwork Network(object? vessel);

    /// <summary>
    /// The route this backend's own router finds between two nodes, as ordered
    /// hops, or null when it will not route between them.
    ///
    /// <para><paramref name="from"/> and <paramref name="to"/> are this
    /// backend's own nodes, in practice a KSP <c>CommNet.CommNode</c>. Returns
    /// null for an unrecognised or missing node, for the same node at both ends, and for
    /// an unreachable end. An empty list means routed with nothing to
    /// measure. Main thread only.</para>
    ///
    /// <para>Each hop reports in <see cref="CommsRouteHop.Carries"/> which
    /// directions it can carry a signal in, relative to the way the route runs
    /// from <paramref name="from"/> to <paramref name="to"/>. Gonogo refuses a
    /// command along a route that does not carry <see cref="CommsDirection.Forward"/>,
    /// and hears nothing back along one that does not carry
    /// <see cref="CommsDirection.Reverse"/>. A direction whose data rate could not
    /// be read goes in <see cref="CommsRouteHop.Unread"/> and is left out of
    /// <see cref="CommsRouteHop.Carries"/>: Gonogo treats it as not carrying, and
    /// reports it as unknown rather than broken. A backend whose links always work
    /// both ways reports <see cref="CommsDirection.Both"/>.</para>
    /// <internal>
    /// On the interface because routing is the elected backend's rule, not a
    /// stock method core can call for it: RealAntennas overrides
    /// <c>CommNetwork.FindClosestWhere</c> and leaves <c>FindPath</c> alone, so
    /// stock <c>FindPath</c> quotes signal delays over routes RealAntennas will not
    /// carry. Same-node is null because a route that does not exist has no
    /// signal delay, and a zero would claim one.
    /// </internal>
    /// </summary>
    /// <param name="from">The start node.</param>
    /// <param name="to">The end node.</param>
    /// <returns>The hops in order, or null when there is no route.</returns>
    IReadOnlyList<CommsRouteHop>? RouteBetween(CommsNodeHandle? from, CommsNodeHandle? to);

    /// <summary>
    /// Whether this backend can still carry a signal from
    /// <paramref name="vessel"/> to <paramref name="nodeId"/>, a node that
    /// vessel's route was recently running through. <c>null</c> means it cannot
    /// say.
    ///
    /// <para>It tells a reroute from a break, which <see cref="Path"/> alone
    /// cannot. A relay that leaves the route because a cheaper one appeared is
    /// still forwarding, so telemetry already crossing it arrives. A relay that
    /// was destroyed, or that a body moved in front of, is a break, and that
    /// telemetry is lost.</para>
    ///
    /// <para>Return <c>null</c> rather than guess. Gonogo treats null as no
    /// break and delivers, since a wrongly declared break deletes telemetry that
    /// did arrive. Main thread only.</para>
    /// </summary>
    /// <param name="vessel">The craft whose route is in question, as an opaque handle.</param>
    /// <param name="nodeId">The node id, as <see cref="CommsHop.From"/> and <see cref="CommsHop.To"/> carry it.</param>
    /// <returns>True when the signal still reaches the node, false when it does not, null when the backend cannot say.</returns>
    bool? StillCarriesTo(object? vessel, string nodeId);

    /// <summary>
    /// The reach rule this backend applies between two nodes: how far apart
    /// they can be and still carry a link. See <see cref="ICommsReachModel"/>.
    ///
    /// <para><paramref name="from"/> and <paramref name="to"/> are nodes, as
    /// for <see cref="RouteBetween"/>. Never null: for a pair it cannot rate, or
    /// a node it does not recognise, return
    /// <see cref="CommsReachModels.Unknown"/>, which asserts no limit.</para>
    ///
    /// <para>Called on the main thread, since building the rule may read the
    /// game. The model it returns is pure arithmetic and safe on any
    /// thread.</para>
    /// <internal>
    /// Without a declared reach a contact prediction models geometry alone and
    /// promises reacquisition on line of sight, which an operator plans against.
    /// </internal>
    /// </summary>
    /// <param name="from">One node.</param>
    /// <param name="to">The other node.</param>
    /// <returns>The reach rule for the pair, never null.</returns>
    ICommsReachModel ReachModel(CommsNodeHandle? from, CommsNodeHandle? to);

    /// <summary>
    /// How degraded this backend grades the active vessel's link home right now.
    /// See <see cref="ICommsDegradeModel"/> for the scale.
    ///
    /// <para>Never null: a backend with no opinion returns
    /// <see cref="CommsDegradeModels.Unknown"/>, whose rating is absent, rather
    /// than inventing one.</para>
    ///
    /// <para>Called on the main thread, since building the rating may read the
    /// game. The model it returns is safe on any thread.</para>
    /// <internal>
    /// A quality derived as <c>1 - comms.signal.strength</c> is a different
    /// curve per install: that field is KSP's signal strength under stock and a
    /// rate-ladder position under RealAntennas.
    /// </internal>
    /// </summary>
    /// <returns>The degrade rating for the active vessel's link, never null.</returns>
    ICommsDegradeModel DegradeModel();

    /// <summary>
    /// The node <paramref name="vessel"/>'s control path, as this backend solved
    /// it, terminates at, or null when it terminates
    /// nowhere (no connection, or a last hop that touches neither a ground
    /// station nor a crewed control source).
    ///
    /// <para>Return the node, not a <see cref="CommsCommandCentre"/>: Gonogo
    /// matches it against its command centres and builds the payload.</para>
    ///
    /// <para>Main thread only, and the handle must not cross a thread or outlive
    /// the capture that produced it.</para>
    /// </summary>
    /// <param name="vessel">The craft whose control path is read, as an opaque handle.</param>
    /// <returns>The terminal node, or null.</returns>
    CommsNodeHandle? ControlPathTerminus(object? vessel);

    /// <summary>
    /// The occlusion geometry this backend applies: which radius of a body
    /// blocks a radio path through it. See <see cref="ICommsOcclusionModel"/>.
    /// Stock CommNet shrinks the body by its occlusion multipliers and
    /// RealAntennas does not, a difference worth minutes of predicted blackout.
    ///
    /// <para>Returns a rule, not a reading. Called on the main thread during
    /// capture, since building the rule may read a difficulty setting; the model
    /// it returns is pure arithmetic and safe on any thread.</para>
    /// </summary>
    /// <returns>The occlusion rule, never null.</returns>
    ICommsOcclusionModel OcclusionModel();
}
