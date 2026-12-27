using System.Collections.Generic;
#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif

namespace Sitrep.Contract;

/// <summary>
/// One command centre in the <c>commandCentre.roster</c> channel: a vantage the
/// operator can command from and observe at. The roster is the union of the
/// CommNet home nodes (KSC, Extra Ground Stations, Kerbal Konstructs sites) and
/// crewed control-source vessels.
///
/// <para>The Topic payload is a bare array of these entries, like
/// <see cref="SpaceCenterPoiEntry"/>, one per centre, keyed by
/// <see cref="Id"/>.</para>
///
/// <para>Each command centre is sent its own roster, the centres it knows of.
/// A ground station is on every centre's. A vessel that is a command centre
/// joins a centre's roster when the vessel's own word that it is one has
/// reached that centre, and stays on it until its word that it no longer is,
/// or that it is gone, has: a crew boarding a vessel far away does not put a
/// new centre on your roster before the light of it could arrive. A centre
/// always lists itself.</para>
/// <internal>
/// Published raw: the producer builds this POCO and the publisher hands the
/// list straight over, so each element is written by JsonWriter's own
/// AppendCommandCentreEntry. Published by Sitrep.Host.Comms.ContactPlanSource
/// through CentreRoster, one roster per receiving centre.
/// </internal>
/// </summary>
/// <category>Comms</category>
[SitrepContract]
[SitrepTopic("commandCentre.roster", isArray: true, DisplayName = "Command centres")]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class CommandCentreEntry
{
    /// <summary>
    /// Stable centre id, the one <see cref="SetVantage.CentreId"/> takes:
    /// <c>"ground:&lt;name&gt;"</c> or <c>"vessel:&lt;guid&gt;"</c>.
    /// Every ground station is <c>"ground:&lt;name&gt;"</c>, the home one included:
    /// which centre is home is <see cref="IsHome"/>, never a special id.
    /// The <c>&lt;name&gt;</c> is the home node name as the active comms provider names it,
    /// so the same station has a different id under a different provider. The space
    /// centre is <c>"ground:Kerbin: KSC"</c> with stock CommNet and
    /// <c>"ground:Kerbal Space Center"</c> with a provider that names its home nodes by
    /// display name. Read the id from the
    /// <c>commandCentre.roster</c> entry and never hard-code or build it.
    /// Ground stations that share a name are told apart as
    /// <c>"ground:&lt;name&gt;#2"</c>, <c>"#3"</c> and so on.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public string? Id { get; set; }

    /// <summary>Human-facing name.</summary>
    [SitrepUnit(Units.Text)]
    public string? DisplayName { get; set; }

    /// <summary>One of <c>GroundStation</c>, <c>CrewedVessel</c> or <c>Custom</c>: the kind of centre.</summary>
    [SitrepUnit(Units.Text)]
    public string? Kind { get; set; }

    /// <summary>Index of the body this centre sits on among the bodies <c>trackingStation.bodies</c> lists; null when unknown or not surface-anchored.</summary>
    [SitrepUnit(Units.Id)]
    public int? BodyIndex { get; set; }

    /// <summary>
    /// Body-fixed surface latitude of the centre in degrees, when surface-anchored;
    /// null for a moving vessel centre.
    ///
    /// <para>Null means "not applicable", not "not computed". A
    /// <c>GroundStation</c> always reports coordinates. A <c>CrewedVessel</c>
    /// reports them only while landed, splashed or pre-launch, since a point
    /// under a craft in flight sweeps at orbital rate and is not a place the
    /// centre occupies. So null says the centre is airborne or in space, and a
    /// client may act on that rather than treating it as missing data.
    /// The one case where an anchored centre reports null is a body that could not be
    /// read at all, and then <see cref="BodyIndex"/> is null too: the two travel
    /// together, so a null coordinate never appears beside a known body.</para>
    ///
    /// <para>Always null or non-null together with <see cref="Longitude"/>.</para>
    /// </summary>
    [SitrepUnit(Units.Degrees)]
    public double? Latitude { get; set; }

    /// <summary>Body-fixed surface longitude of the centre in degrees, wrapped to (-180, 180], matching every other geographic value on the wire. Null under exactly the rule <see cref="Latitude"/> documents, and always null together with it.</summary>
    [SitrepUnit(Units.Degrees)]
    public double? Longitude { get; set; }

    /// <summary>Whether this centre is a valid command source right now.</summary>
    [SitrepUnit(Units.Flag)]
    public bool Active { get; set; }

    /// <summary>
    /// Whether this centre is the home command centre: the one that holds the
    /// career ledger.
    ///
    /// <para>At most one entry carries it. When the game cannot say which
    /// centre is home, as on an install whose ground stations all look alike to
    /// it, the first active ground station in ordinal id order carries it in
    /// home's place, with <see cref="IsHomeFallback"/> set: the same centre a
    /// connection that has not chosen a command centre starts at. No entry carries it only
    /// when the roster holds no ground station at all.</para>
    ///
    /// <para>Not the same fact as <see cref="CommsHop.FromIsHome"/>, which is true of
    /// every ground station and so cannot say which one is home.</para>
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool IsHome { get; set; }

    /// <summary>
    /// Whether this centre is home only because no home was identified: true on the
    /// one entry that carries <see cref="IsHome"/> in its place, false on every other
    /// entry and on an identified home.
    ///
    /// <para>A client that shows this centre as home can still tell the operator
    /// that it is standing in, and name it, without working out the stand-in itself.</para>
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool IsHomeFallback { get; set; }

    /// <summary>
    /// Whether this centre can be routed to: <c>"routed"</c> (it has a CommNet
    /// node, so a control path can be found, occlusion-aware) or
    /// <c>"unroutable"</c> (no CommNet node, so no command path and no delay).
    /// No delay is estimated from position alone: commands travel over the
    /// relay network, so a centre with no route has no delay to quote.
    /// </summary>
    [SitrepUnit(Units.Text)]
    public string? DelayQuality { get; set; }

    /// <summary>
    /// Whether commands can be sent from this centre: absent or true for every
    /// centre that can, false for a craft with a kerbal aboard that is listed
    /// only so a message can be addressed to it. Such an entry is never a vantage
    /// to choose, is not active, and has no command rights; what is said to it
    /// waits in its ledger until a screen sits aboard.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool? Commandable { get; set; }
}

/// <summary>
/// One command centre that was on <c>commandCentre.roster</c> earlier in this
/// session and is not now, in the <c>commandCentre.unreachable</c> channel: a
/// ground station whose node went away, a crewed vessel that lost its crew or
/// was destroyed or recovered.
///
/// <para>The Topic payload is a bare array of these entries, one per
/// remembered centre that is currently off the roster, keyed by <see cref="Id"/>.
/// A centre that comes back leaves this channel and rejoins the roster, and a
/// centre that has not been on the roster since the mod started is not
/// listed at all: an absent id is a fact about what is unknown, not about what
/// is reachable.</para>
///
/// <para>Each command centre is sent its own: the centres that have left its
/// own <c>commandCentre.roster</c>. A vessel centre that is destroyed
/// or loses its crew is listed here when its own word of that, or its silence,
/// has reached the receiving centre, and <see cref="LastReachableUt"/> is when
/// it was last on that centre's roster.</para>
/// <internal>
/// Published raw, like the roster: each element is written by JsonWriter's own
/// AppendUnreachableCentreEntry.
/// </internal>
/// </summary>
/// <category>Comms</category>
[SitrepContract]
[SitrepTopic("commandCentre.unreachable", isArray: true, DisplayName = "Unreachable command centres")]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class UnreachableCentreEntry
{
    /// <summary>The centre's roster <c>Id</c> (<c>"ground:&lt;name&gt;"</c> | <c>"vessel:&lt;guid&gt;"</c>), the key it had while it was reachable.</summary>
    [SitrepUnit(Units.Id)]
    public string Id { get; set; } = "";

    /// <summary>The name the centre had on the roster, kept so a client can name it after it has gone.</summary>
    [SitrepUnit(Units.Text)]
    public string DisplayName { get; set; } = "";

    /// <summary>One of <c>GroundStation</c>, <c>CrewedVessel</c> or <c>Custom</c>, as the roster reported it.</summary>
    [SitrepUnit(Units.Text)]
    public string Kind { get; set; } = "";

    /// <summary>Universal time at which this centre was last on <c>commandCentre.roster</c>.</summary>
    [SitrepUnit(Units.UniversalTime)]
    public double LastReachableUt { get; set; }

    /// <summary>
    /// Why the centre left the roster, as far as the receiving centre has been
    /// told. Null when the centre's own word does not say, so absence is not a
    /// reason.
    /// </summary>
    [SitrepUnit(Units.Enumeration)]
    public UnreachableReason? Reason { get; set; }
}

/// <summary>Why a command centre is no longer on a roster: the two ways a centre leaves it that the game tells apart.</summary>
/// <category>Comms</category>
#if SITREP_CODEGEN
[TsEnum]
#endif
[SitrepContract]
public enum UnreachableReason
{
    /// <summary>The centre no longer exists: a crewed vessel destroyed or recovered, or a ground station the game no longer lists.</summary>
    NoLongerExists,

    /// <summary>The vessel still exists but has reported that it is no longer a command centre.</summary>
    NoLongerCentre,
}

/// <summary>
/// One ordered pair in the <c>commandCentre.separation</c> channel: how far
/// <see cref="From"/> is from <see cref="To"/>, in one-way seconds along the
/// routed CommNet path.
///
/// <para>Both ends are command-centre ids from <c>commandCentre.roster</c>, so a
/// pair is a ground station against another ground station, a crewed craft
/// against a ground station, or two crewed craft: a crewed control-source
/// vessel is a centre like any other.</para>
/// </summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class CentreSeparationEntry
{
    /// <summary>The centre the separation is measured from, as a roster <c>Id</c>.</summary>
    [SitrepUnit(Units.Id)]
    public string From { get; set; } = "";

    /// <summary>The centre the separation is measured to, as a roster <c>Id</c>.</summary>
    [SitrepUnit(Units.Id)]
    public string To { get; set; } = "";

    /// <summary>One-way signal time along the routed path between the two.</summary>
    [SitrepUnit(Units.Seconds)]
    public double OneWaySeconds { get; set; }
}

/// <summary>
/// How far every active command centre is from every other, one-way, along the
/// routed CommNet path: how long a message from someone at one centre takes
/// to reach someone at another.
///
/// <para><b>Sparse.</b> A pair with no route has no entry, rather than a
/// zero or a sentinel: messages travel over the relay network, so an
/// unroutable pair has no separation to quote. No entry for a pair means the
/// separation is unavailable, which is a different fact from it being
/// large.</para>
///
/// <para>Each centre is always paired with itself at an explicit zero, so
/// the one pair that is certain never reads as unavailable.</para>
///
/// <para>Each command centre is sent its own. The pairs are between the
/// centres on the receiving centre's own <c>commandCentre.roster</c>, and each
/// figure is the signal delay of the route that centre's own contact plan has
/// open now, so a centre is quoted no separation from a vessel it has not
/// heard is a command centre, and a figure moves when the news that moves it
/// has arrived. Every ground station is the home centre's own antenna, so home
/// is as far from a vessel as its nearest station is.</para>
/// <internal>
/// Published by Sitrep.Host.Comms.ContactPlanSource through CentreFigures.
/// Traffic between vantages is scheduled by the delay
/// <c>ChannelEngine.SetCentreDelay</c>/<c>SetAuthorityDelays</c> write from the
/// game's own links, not by this.
/// </internal>
/// </summary>
/// <category>Comms</category>
[SitrepContract]
[SitrepTopic("commandCentre.separation")]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class CommandCentreSeparation
{
    /// <summary>Every ordered pair with a routed path, plus each centre's own zero.</summary>
    public IReadOnlyList<CentreSeparationEntry> Pairs { get; set; } = new List<CentreSeparationEntry>();
}

/// <summary>
/// One command centre's own one-way delay to the active craft, in the
/// <c>commandCentre.activeVesselDelay</c> channel.
/// </summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class CentreDelayEntry
{
    /// <summary>The centre, as a roster <c>Id</c>.</summary>
    [SitrepUnit(Units.Id)]
    public string Id { get; set; } = "";

    /// <summary>One-way signal time along the centre's own routed path to the active craft.</summary>
    [SitrepUnit(Units.Seconds)]
    public double OneWaySeconds { get; set; }
}

/// <summary>
/// How far each command centre is from the active craft, one-way, along its own
/// routed path: the delay every ordinary channel reaches that centre at, and
/// the delay a command from it takes to arrive.
///
/// <para><b>Sparse.</b> A centre is listed only when it has a delay of its
/// own. The home centre is never listed: its delay is
/// <c>comms.delay</c>, which also carries the hold through a loss of signal. A
/// centre other than home that is not listed has either no route to the craft
/// or has not yet heard it, and <see cref="NoRoute"/> says which for the
/// receiving centre. Neither absence is a zero, so a client must not quote a
/// delay for a centre that is missing from the list.</para>
///
/// <para>A crewed centre that is the active craft is listed at an explicit
/// zero: a craft is no distance from itself.</para>
///
/// <para>Each command centre is sent its own. The centres listed are those
/// on the receiving centre's own <c>commandCentre.roster</c>, and each figure
/// is worked out from that centre's own contact plan, as <c>comms.delay</c>
/// is: the receiving centre's own entry and its <c>comms.delay</c> are the
/// same path.</para>
/// <internal>
/// Published by Sitrep.Host.Comms.ContactPlanSource through CentreFigures. The
/// rows <c>IUplinkHost.SetActiveVesselDelays</c> writes into the ledger are the
/// game's own and are not these.
/// </internal>
/// </summary>
/// <category>Comms</category>
[SitrepContract]
[SitrepTopic("commandCentre.activeVesselDelay")]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class CommandCentreActiveVesselDelay
{
    /// <summary>Every centre with a delay of its own to the active craft.</summary>
    public IReadOnlyList<CentreDelayEntry> Centres { get; set; } = new List<CentreDelayEntry>();

    /// <summary>
    /// Whether the command centre this payload is sent to has no route to the
    /// active craft, so nothing the craft sends will ever reach it. False while
    /// the centre has a route, including the first signal delay after a switch to
    /// it, when the craft's first report is still on its way. A screen at a centre
    /// with this set has no link to report on and should say so rather than wait
    /// for a first signal.
    /// <internal>
    /// For a centre other than home, a route lost or found is told when the news
    /// of it reaches that centre, from the same received routes as its
    /// <c>comms.delay</c>. A centre that has never had a route, and home, read the
    /// ledger's route-carried set. Neither reads the centre's contact plan: the
    /// plan omits a centre that has not heard the craft yet, which looks the same
    /// as a centre with no route.
    /// </internal>
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool NoRoute { get; set; }
}
