using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Host.Commcast;
using Sitrep.Host.Propagation;
using Sitrep.Propagation;
using Sitrep.Propagation.Contacts;
using Sitrep.Propagation.Visibility;

namespace Sitrep.Host.Comms
{
    /// <summary>
    /// One place that can hold a link, as the game shows it at one instant: a
    /// craft on its orbit, a craft standing on a surface, or a ground station.
    /// </summary>
    public sealed class ContactGameNode
    {
        private ContactGameNode(
            string id, int bodyIndex, OrbitElements? orbit, RotatingGroundStation? surface, bool station, CommsNodeHandle? radio, string? displayName)
        {
            DisplayName = displayName;
            Id = id;
            BodyIndex = bodyIndex;
            Orbit = orbit;
            Surface = surface;
            Station = station;
            Radio = radio;
        }

        /// <summary>The node's id, in the <c>commandCentre.roster</c> vocabulary.</summary>
        public string Id { get; }

        /// <summary>The body the node orbits, or stands on.</summary>
        public int BodyIndex { get; }

        /// <summary>The node's orbit, or null for one fixed to a surface.</summary>
        public OrbitElements? Orbit { get; }

        /// <summary>The node's place on its body, for one fixed to the surface.</summary>
        public RotatingGroundStation? Surface { get; }

        /// <summary>Whether the node is a ground station rather than a craft. Two stations are never planned against each other.</summary>
        public bool Station { get; }

        /// <summary>The node as the comms backend knows it, handed back to the backend's reach and link models and never read here.</summary>
        public CommsNodeHandle? Radio { get; }

        /// <summary>The node's human-facing name: the craft's, or the ground station's as the roster shows it. Null when the game gives none.</summary>
        public string? DisplayName { get; }

        /// <summary>The craft's entry on <c>commandCentre.roster</c> while it is a command centre, or null.</summary>
        public CommandCentreEntry? Centre { get; set; }

        /// <summary>What the craft could do to leave its path, as last read while it was loaded, or null when it has not been.</summary>
        public CraftCapability? Capability { get; set; }

        public static ContactGameNode OrbitingCraft(
            string id, int bodyIndex, OrbitElements orbit, CommsNodeHandle? radio = null, string? displayName = null) =>
            new ContactGameNode(id, bodyIndex, orbit, null, false, radio, displayName);

        public static ContactGameNode LandedCraft(
            string id, int bodyIndex, RotatingGroundStation surface, CommsNodeHandle? radio = null, string? displayName = null) =>
            new ContactGameNode(id, bodyIndex, null, surface, false, radio, displayName);

        public static ContactGameNode GroundStation(
            string id, int bodyIndex, RotatingGroundStation surface, CommsNodeHandle? radio = null, string? displayName = null) =>
            new ContactGameNode(id, bodyIndex, null, surface, true, radio, displayName);
    }

    /// <summary>Everything a contact plan needs of the game, read at one instant on the main thread.</summary>
    public sealed class ContactGameLook
    {
        public ContactGameLook(
            IReadOnlyList<ContactGameNode> nodes,
            IReadOnlyList<SystemBody> bodies,
            int frameBodyIndex,
            Func<ICommsOcclusionModel, int, double> occludingRadius)
        {
            Nodes = nodes;
            Bodies = bodies;
            FrameBodyIndex = frameBodyIndex;
            OccludingRadius = occludingRadius;
        }

        public IReadOnlyList<ContactGameNode> Nodes { get; }

        /// <summary>The body table positions are solved over.</summary>
        public IReadOnlyList<SystemBody> Bodies { get; }

        /// <summary>The body whose frame the plan is solved in.</summary>
        public int FrameBodyIndex { get; }

        /// <summary>How large a body is as an occluder under a backend's occlusion model, in metres, or zero for an index that names no body.</summary>
        public Func<ICommsOcclusionModel, int, double> OccludingRadius { get; }

        /// <summary>What the active craft's radio says of its own link now, or null when there is no active craft or no backend to ask.</summary>
        public ContactRadio? Radio { get; set; }

        /// <summary>Whether the game is still bringing its links up after a load, so a craft it finds no route for has not lost one.</summary>
        public bool LinksSettling { get; set; }

        /// <summary>Every command centre as the game has them now, or null for a game that keeps no roster.</summary>
        public IReadOnlyList<CommandCentreEntry>? Roster { get; set; }

        /// <summary>
        /// For each object the game's tracking can place, by node id, the
        /// straight-line signal delay from it to each command centre, in seconds
        /// at the speed the game is set to model, by centre id. Null when
        /// nothing can be tracked by sight at all, which leaves every craft
        /// known by its radio alone.
        /// </summary>
        public IReadOnlyDictionary<string, IReadOnlyDictionary<string, double>>? Sight { get; set; }

        /// <summary>
        /// For each object that has left the game within
        /// <see cref="CraftSighting.GoneSightHorizonSeconds"/>, by node id, the
        /// same delays to each command centre that would now have it in view
        /// where it would be had it gone on as it was: on its last orbit, or at
        /// its last place over the body if it was on the ground or coming down.
        /// A centre that should see it there and
        /// does not sees it gone. Shaped like <see cref="Sight"/>, and null
        /// whenever that is.
        /// </summary>
        public IReadOnlyDictionary<string, IReadOnlyDictionary<string, double>>? GoneSight { get; set; }

        /// <summary>
        /// Every vessel the game lists, by bare guid, whether or not it has a
        /// radio or can be planned for. Null from a game that cannot say,
        /// which leaves nothing judged to have gone by it.
        /// </summary>
        public IReadOnlyCollection<string>? Vessels { get; set; }

        /// <summary>
        /// Each vessel that has become part of another since the last look, by
        /// docking or by a kerbal boarding, with the one it joined, both by bare
        /// guid. Null from a game that cannot say.
        /// </summary>
        public IReadOnlyDictionary<string, string>? Joined { get; set; }

        /// <summary>
        /// How each vessel the game has said is leaving left it, by bare guid,
        /// as the game reported it since the last look: destroyed or recovered.
        /// A vessel that leaves with no word here was docked into another, or
        /// removed some way the game gave no sign of. Null from a game that
        /// cannot say.
        /// </summary>
        public IReadOnlyDictionary<string, CraftEnd>? Ends { get; set; }

        /// <summary>
        /// What became of the crew of each vessel the player ended from the
        /// Tracking Station, by bare guid, read from the game's roster after
        /// the end. Null from a game that cannot say.
        /// </summary>
        public IReadOnlyDictionary<string, CrewAtEnd>? EndCrews { get; set; }

        /// <summary>
        /// Whether the game's vessel list could not be read on this look: it
        /// was still being filled, or the scene does not fill it. The look then
        /// holds the ground stations and the centres the game can still name,
        /// and no craft. That is not the craft having gone, so none is read,
        /// none is taken as gone and nothing is planned from such a look.
        /// </summary>
        public bool VesselsUnread { get; set; }

        /// <summary>
        /// Whether the game is in a scene that never fills its vessel list, an
        /// editor, so an unread list stays unread for as long as the scene is
        /// open rather than for the moments a scene takes to load.
        /// </summary>
        public bool ListStaysUnread { get; set; }
    }

    /// <summary>The game a contact plan is made of. Asked on the main thread only.</summary>
    public interface IContactGame
    {
        /// <summary>The nodes and bodies as they stand, or null while there is no game to plan for.</summary>
        ContactGameLook? Look();

        /// <summary>The active command centres' ids.</summary>
        IReadOnlyList<string> Centres();
    }

    /// <summary>Who a contact plan is made for. Any thread.</summary>
    public interface IPlanAudienceHost
    {
        /// <summary>The centres a plan is kept for: the home centre always, and every centre a session is sitting at.</summary>
        IReadOnlyCollection<string> PlanningCentres();

        /// <summary>The home centre's id, or null while there is none.</summary>
        string? HomeCentre();

        /// <summary>The longest a report of contact with the craft, by bare guid, can take to reach the home centre, in seconds.</summary>
        double NewsAllowanceSeconds(string vesselId);

        /// <summary>The signal delay <paramref name="centre"/> last had to the craft, by bare guid, in seconds: 0 when it never had a route.</summary>
        double LastDelaySeconds(string vesselId, string centre);

        /// <summary>Whether the ledger holds <paramref name="centre"/> at "never" from the active craft, so nothing the craft sends reaches it.</summary>
        bool HasNoRouteToActiveCraft(string centre);

        /// <summary>
        /// The signal delay, in seconds, that the newest reading of the active
        /// craft, by bare guid, to have reached <paramref name="centre"/> came
        /// by. Null when none made since the timeline last started over has, and
        /// null for a craft with no route once the last it sent has landed.
        /// </summary>
        double? ActiveCraftArrivingSeconds(string vesselId, string centre);

        /// <summary>What a real signal delay is multiplied by to get the delay the game is set to model: see <see cref="DeliveryInputs.LightFactor"/>.</summary>
        double LightFactor();

        /// <summary>Whether the save models a comms network at all: see <see cref="DeliveryInputs.NetworkModelled"/>.</summary>
        bool NetworkModelled();

        /// <summary>The signal delay of the active craft's control route to the home centre as the game has it now, in seconds, or null while it has no route.</summary>
        double? ControlRouteSeconds();

        /// <summary>The signal delay of the direct radio link between two nodes as the game has it now, in seconds, or null when they have none.</summary>
        double? LiveLinkSeconds(string from, string to);

        /// <summary>How a route may use the plan's retarget windows, or null while no comms backend can turn a dish.</summary>
        RetargetRouting? DishRouting();
    }

    /// <summary>
    /// Publishes <c>comms.contacts</c> and <c>comms.route</c>: for each command
    /// centre, the windows over the coming hours when it believes a link will
    /// hold between each ground station and craft it knows of, and its
    /// earliest-arrival route to and from the active craft over them.
    ///
    /// <para>A centre's plan is made only of what that centre has heard. The
    /// main thread reads each craft's <see cref="CraftState"/> when it changes
    /// and it is recorded on the craft's own node; <see cref="CentreHearing"/>
    /// receives it at each centre one signal delay later; and
    /// <see cref="ReckonedPlan"/> reckons every craft a centre has heard of
    /// forward from the orbit it last reported. So nothing a craft does moves
    /// a centre's plan until the news has reached that centre.</para>
    ///
    /// <para>Each plan and each centre's routes are published to that centre
    /// alone, zero seconds after they are made: the signal delay was spent by
    /// the craft states on their way in. No other centre is ever sent them,
    /// and they are on no craft's node, so a centre keeps planning while the
    /// active craft is out of contact.</para>
    ///
    /// <para>It publishes <c>comms.path</c>, <c>comms.network</c> and
    /// <c>comms.commandCentre</c> the same way: the active craft's path as each
    /// centre's own plan has it (see <see cref="CentrePath"/>), to that centre
    /// alone.</para>
    ///
    /// <para>And <c>trackingStation.catalog</c>: every object a centre knows of, as
    /// it last heard or saw it, to that centre alone. A craft's entry is the one
    /// read with its state, so its orbit, its situation and its crew are as old
    /// as the light that brought them; whether its radio answers, and the
    /// centre's contact with it, are what the centre has heard. An object the
    /// centre has not heard of or seen is not listed.</para>
    ///
    /// <para>A centre is planned for again when news reaches it, when the
    /// ground stations change, and when half its plan's horizon has passed.
    /// The plans run off both threads, on a stock analytic propagator over a
    /// snapshot of the body table, because one takes tens of milliseconds for
    /// a busy save.</para>
    /// </summary>
    public sealed class ContactPlanSource
    {
        public const string ContactsTopic = "comms.contacts";

        public const string RouteTopic = "comms.route";

        public const string NextLossTopic = "comms.nextLoss";

        public const string PathTopic = "comms.path";

        public const string NetworkTopic = "comms.network";

        public const string CommandCentreTopic = "comms.commandCentre";

        public const string CatalogTopic = SystemViewProvider.CatalogTopic;

        public const string TargetsTopic = "target.available";

        public const string RosterTopic = "commandCentre.roster";

        public const string UnreachableTopic = "commandCentre.unreachable";

        public const string SeparationTopic = "commandCentre.separation";

        public const string ActiveVesselDelayTopic = "commandCentre.activeVesselDelay";

        public const string DelayTopic = "comms.delay";

        public const string SignalTopic = "comms.signal";

        public const string DegradeTopic = "comms.degrade";

        private static readonly string[] PathTopics = { PathTopic, NetworkTopic, CommandCentreTopic, DelayTopic, SignalTopic, DegradeTopic };

        /// <summary>
        /// Soft cap on contact plans started per second of game time. A centre is
        /// planned for when news reaches it or half its horizon has passed, so a
        /// steady save starts one per centre every few hours and a burn one per
        /// centre every few seconds. Sustained above this, plans are being made
        /// on noise rather than on news.
        /// </summary>
        private static readonly PerfBudget PlansStartedBudget = new PerfBudget(
            "ContactPlanUplink plans started", threshold: 20, windowSec: 1.0, unit: "plans");

        /// <summary>
        /// The least wall time between two looks at the game, but for the one
        /// taken at once when another craft becomes the active one. Reading every
        /// craft's orbit is cheap but not free, and nothing else about a contact
        /// plan needs to notice a change within half a second.
        /// </summary>
        public const float LookIntervalSeconds = 0.5f;

        /// <summary>
        /// The least wall time between two route publishes. A route is re-planned
        /// for the current send instant every time, so it moves continuously; once
        /// a second is as fine as anyone reads an arrival time.
        /// </summary>
        public const float RouteIntervalSeconds = 1.0f;

        /// <summary>
        /// Soft cap on route rows published per second: two per command centre,
        /// once a second, so a save with twenty centres sits at forty.
        /// </summary>
        private static readonly PerfBudget RouteRowsBudget = new PerfBudget(
            "ContactPlanUplink route rows", threshold: 400, windowSec: 1.0, unit: "rows");

        /// <summary>
        /// Soft cap on path frames published per second: a path, and a network
        /// and a terminus when they change, per command centre, once a second.
        /// </summary>
        private static readonly PerfBudget PathFramesBudget = new PerfBudget(
            "ContactPlanUplink path frames", threshold: 600, windowSec: 1.0, unit: "frames");

        /// <summary>
        /// Soft cap on catalogs published per second: one per command centre each
        /// time news of an object reaches it or a silent craft becomes overdue
        /// there, and once for a session that has just sat down.
        /// </summary>
        private static readonly PerfBudget CatalogFramesBudget = new PerfBudget(
            "ContactPlanUplink catalogs", threshold: 120, windowSec: 1.0, unit: "catalogs");

        /// <summary>
        /// Soft cap on lists of the kerbals outside published per second: one
        /// per command centre when what it knows of them changes, when the game
        /// loads or unloads one of them, and once for a session that has just
        /// sat down.
        /// </summary>
        private static readonly PerfBudget OutsideFramesBudget = new PerfBudget(
            "ContactPlanUplink kerbals outside", threshold: 120, windowSec: 1.0, unit: "lists");

        /// <summary>
        /// Soft cap on camera part ids sent in catalogs per second of game time,
        /// each about a dozen bytes on the wire. A fleet of fifty craft with four
        /// cameras each is 200 ids a catalog, and a busy second sends a few
        /// catalogs; sustained above this, a provider is naming parts that are
        /// not cameras or the catalogs are going out unchanged.
        /// </summary>
        private static readonly PerfBudget CatalogCameraPartsBudget = new PerfBudget(
            "ContactPlanUplink catalog camera part ids", threshold: 5000, windowSec: 1.0, unit: "ids");

        /// <summary>What one centre's current plan was made from.</summary>
        private sealed class Planned
        {
            public Planned(long news, int ground, double fromUt, ContactPlanRequest request)
            {
                News = news;
                Ground = ground;
                FromUt = fromUt;
                Request = request;
            }

            /// <summary>The centre's news count when the plan was asked for, or when later news was last found to change nothing.</summary>
            public long News { get; set; }

            public int Ground { get; }

            public double FromUt { get; }

            public ContactPlanRequest Request { get; }
        }

        /// <summary>What the main thread read of the game on one look.</summary>
        private sealed class Looked
        {
            public Looked(
                double ut,
                CraftStateRecorder.Batch craft,
                PlanGround ground,
                IReadOnlyList<ContactGameNode> stations,
                IReadOnlyList<string> centres,
                string? activeCraft,
                bool routesDue,
                ContactRadio? radio,
                IReadOnlyList<CommandCentreEntry>? roster,
                IReadOnlyList<object?>? targets,
                ICollection<string> inRange)
            {
                Radio = radio;
                Roster = roster;
                Targets = targets;
                InRange = inRange;
                Ut = ut;
                Craft = craft;
                Ground = ground;
                Stations = stations;
                Centres = centres;
                ActiveCraft = activeCraft;
                RoutesDue = routesDue;
            }

            public double Ut { get; }

            public CraftStateRecorder.Batch Craft { get; }

            public PlanGround Ground { get; }

            public IReadOnlyList<ContactGameNode> Stations { get; }

            public IReadOnlyList<string> Centres { get; }

            public string? ActiveCraft { get; }

            /// <summary>Every vessel the game lists, by bare guid, or null where the game cannot say.</summary>
            public IReadOnlyCollection<string>? VesselsInGame { get; set; }

            /// <summary>See <see cref="ContactGameLook.Joined"/>.</summary>
            public IReadOnlyDictionary<string, string>? Joined { get; set; }

            /// <summary>Whether the game's vessel list could not be read on this look: see <see cref="ContactGameLook.VesselsUnread"/>.</summary>
            public bool VesselsUnread { get; set; }

            /// <summary>The craft the game says is on screen while its vessel list cannot be read, or null.</summary>
            public string? CraftOfUnreadScene { get; set; }

            /// <summary>Whether the list stays unread while this scene is open: see <see cref="ContactGameLook.ListStaysUnread"/>.</summary>
            public bool ListStaysUnread { get; set; }

            /// <summary>Whether there was no game to read at all, so the ground it carries is not the game's and is not noted.</summary>
            public bool NoGame { get; set; }

            /// <summary>What the active craft's radio said on this look, or null.</summary>
            public ContactRadio? Radio { get; }

            /// <summary>See <see cref="ContactGameLook.LinksSettling"/>.</summary>
            public bool LinksSettling { get; set; }

            /// <summary>Every command centre as the game had them on this look, or null.</summary>
            public IReadOnlyList<CommandCentreEntry>? Roster { get; }

            /// <summary>The game's own target list on this look, or null when the snapshot carried none.</summary>
            public IReadOnlyList<object?>? Targets { get; }

            /// <summary>The bare guids of the craft within physics range of the active one on this look.</summary>
            public ICollection<string> InRange { get; }

            /// <summary>The kerbals outside a craft that the game does not have loaded on this look, by bare guid, or null where the capture does not say who is outside.</summary>
            public IReadOnlyCollection<string>? KerbalsOnRails { get; set; }

            public bool RoutesDue { get; }

            /// <summary>The comms backend's rule for what a whole path is worth from its hops, or null when it states none.</summary>
            public Func<IReadOnlyList<double>, double>? PathStrength { get; set; }
        }

        private readonly IContactGame _game;
        private readonly Func<float> _wallSeconds;
        private readonly AddressedKeyframes _keyframes;
        private readonly Action<string> _warn;

        /* Each link model defect is reported once, not once a round. */
        private readonly HashSet<string> _reportedDefects = new HashSet<string>(StringComparer.Ordinal);
        private readonly bool _planInline;
        private readonly ContactPlanRunner _runner = new ContactPlanRunner();
        private readonly Action<string> _log;
        private readonly CraftStateRecorder _craft = new CraftStateRecorder();
        private IUplinkHost? _host;
        private ICraftStateHost? _craftHost;
        private IPlanAudienceHost? _audience;

        private CommandCentres.IActiveRouteHost? _routes;

        /// <summary>The game's route for the active craft as each centre has learned it.</summary>
        private readonly ReceivedRoutes _receivedRoutes = new ReceivedRoutes();

        /// <summary>The marks of saves written since the last look, whose routes are still to be kept. Written by the thread that saves.</summary>
        private readonly System.Collections.Concurrent.ConcurrentQueue<string> _routesToKeep = new System.Collections.Concurrent.ConcurrentQueue<string>();

        private IAddressedStreamHost? _streams;
        private volatile string? _lastFailure;

        // Main-thread pacing.
        private float _lookedAt = float.NegativeInfinity;
        private float _routedAt = float.NegativeInfinity;

        /// <summary>The active craft as of the last look taken for one, by bare guid.</summary>
        private string? _lookedCraft;

        /// <summary>Whether that look was taken when the game named the craft and nothing of it could be read, so the first look that can read it is still owed.</summary>
        private bool _lookedByNameAlone;

        // Courier-thread state from here down.
        private CentreHearing? _hearing;
        private readonly Dictionary<string, ContactPlan> _plans = new Dictionary<string, ContactPlan>(StringComparer.Ordinal);
        private readonly Dictionary<string, Planned> _planned = new Dictionary<string, Planned>(StringComparer.Ordinal);
        private Dictionary<string, Planned> _offered = new Dictionary<string, Planned>(StringComparer.Ordinal);
        private IReadOnlyList<ContactGameNode> _stations = new ContactGameNode[0];
        private PlanGround? _ground;
        private int _groundVersion;
        private readonly Dictionary<string, IReadOnlyCollection<string>> _unsettled = new Dictionary<string, IReadOnlyCollection<string>>(StringComparer.Ordinal);
        private readonly HashSet<string> _unpublished = new HashSet<string>(StringComparer.Ordinal);
        private readonly HashSet<string> _routesAsked = new HashSet<string>(StringComparer.Ordinal);

        /// <summary>The centres with a session that has just subscribed to <c>comms.nextLoss</c>.</summary>
        private readonly HashSet<string> _nextLossAsked = new HashSet<string>(StringComparer.Ordinal);

        /// <summary>The figure last sent to each centre, so an unchanged one is not sent again.</summary>
        private readonly Dictionary<string, CommsNextLoss> _nextLossSent = new Dictionary<string, CommsNextLoss>(StringComparer.Ordinal);

        /// <summary>Each planning centre's next loss as last worked out, kept until an instant passes that can change it.</summary>
        private readonly Dictionary<string, ContactLossMemo> _nextLossMemo = new Dictionary<string, ContactLossMemo>(StringComparer.Ordinal);
        private readonly Dictionary<string, HashSet<string>> _pathsAsked = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);
        private readonly Dictionary<string, string> _pathShapes = new Dictionary<string, string>(StringComparer.Ordinal);

        /// <summary>The radio reading last recorded of each craft, so only a change is said.</summary>
        private readonly Dictionary<string, ContactRadio> _radioSaid = new Dictionary<string, ContactRadio>(StringComparer.Ordinal);

        /// <summary>The radio reading each centre was last sent its signal and grading from.</summary>
        private readonly Dictionary<string, ContactRadio> _radioSent = new Dictionary<string, ContactRadio>(StringComparer.Ordinal);

        /// <summary>The craft that was on screen on the last look, and whether the next reading of its radio is the first since it was put there.</summary>
        private string? _radioCraft;
        private bool _radioFirstLook;

        private readonly BelievedPaths _believed = new BelievedPaths();

        /// <summary>What each centre was last told of the signal and its grading, to the quantum a change is said at, and which kind of figure it was: measured on its path, worked out, or measured on another.</summary>
        private readonly Dictionary<string, (string Craft, long? Strength, SignalQuantity Quantity, int Kind, string? GradedBy, long? Grade, string? MeasuredOn)> _signalSent =
            new Dictionary<string, (string, long?, SignalQuantity, int, string?, long?, string?)>(StringComparer.Ordinal);
        /// <summary>The look each centre was last sent a reading at, so a steady one is said again once the keyframe interval has gone by.</summary>
        private readonly Dictionary<string, double> _signalSentAt = new Dictionary<string, double>(StringComparer.Ordinal);
        private readonly HashSet<string> _vesselsAsked = new HashSet<string>(StringComparer.Ordinal);
        private readonly Dictionary<string, long> _vesselsNews = new Dictionary<string, long>(StringComparer.Ordinal);
        private volatile bool _timelineReset;

        // What every centre has heard, for a save taken from another thread.
        private HeardSnapshot? _heardNow;
        private long _heardNowNews = -1;

        /// <summary>What a reset starts every centre knowing, held from the reset until the centres have been given it.</summary>
        private sealed class Restore
        {
            public Restore(HeardSnapshot? heard) => Heard = heard;

            /// <summary>What the loaded game carried, or null for nothing.</summary>
            public HeardSnapshot? Heard { get; }
        }

        /*
         * Written by the reset on the Courier thread and read by a save from
         * another. The centres are given it at the first look after the
         * reset, which waits for the game's vessel list to stand, and the
         * game saves in between: until then this, and not what was heard on
         * the timeline the load left, is what every centre knows.
         */
        private Restore? _restore;
        private int _plansVersion;

        /// <summary>Each centre's plan as it stood when the timeline last reset, until its next plan arrives.</summary>
        private Dictionary<string, ContactPlan> _plansBeforeReset = new Dictionary<string, ContactPlan>(StringComparer.Ordinal);

        /// <summary>How far a window edge may move between rounds and still be the same contact: the refinement of a crossing is not exact.</summary>
        private const double SameContactToleranceSeconds = 2.0;

        /// <param name="game">The game the plan is made of.</param>
        /// <param name="wallSeconds">Wall time in seconds, for pacing how often the game is looked at.</param>
        /// <param name="warn">Where a plan that threw is reported.</param>
        /// <param name="log">Where what the radius of each craft read in the air is made of is written, one line per read.</param>
        /// <param name="planInline">Run each round of plans on the Courier thread instead of a pool thread, so the tick that starts one also publishes it. For a scripted game, where which tick a plan lands on has to be the same every run.</param>
        public ContactPlanSource(IContactGame game, Func<float> wallSeconds, Action<string>? warn = null, bool planInline = false, Action<string>? log = null)
        {
            _log = log ?? (_ => { });
            _game = game;
            _wallSeconds = wallSeconds;
            _keyframes = new AddressedKeyframes(() => _wallSeconds());
            _warn = warn ?? (_ => { });
            Knowledge = new CraftKnowledgeBoard(_warn);
            _planInline = planInline;
        }

        /// <summary>Degraded while the most recent round of plans threw, naming what it threw; the next round that finishes clears it.</summary>
        public UplinkHealth Health()
        {
            var failure = _lastFailure;
            return failure == null
                ? UplinkHealth.Healthy
                : UplinkHealth.Degraded("the last contact plan failed: " + failure);
        }

        /// <summary>The keyframe interval of the roster and its figures, the contact plan, the routes and the next loss, matching the 1000 those channels declare.</summary>
        private const double PlanKeyframeIntervalUt = 1000;

        /// <summary>How long a reading may go unsaid before it is sent again unchanged, matching the 30 the path channels declare (a literal there, which the AsyncAPI document reads).</summary>
        private const double SignalKeyframeIntervalUt = 30;

        /// <summary>
        /// One of the three path channels. Addressed: each centre is sent the
        /// path its own plan has and no other's. Never aboard anything, so there
        /// is nothing to replay on reacquisition.
        /// </summary>
        private static ChannelDeclaration PathChannel(string topic, SampleKind kind) => new ChannelDeclaration
        {
            Kind = kind,
            Requires = Requirement.None,
            Topic = topic,
            Delivery = Delivery.LossyLatest,
            Delay = DelayRole.Delayed,
            Addressed = true,
            Recordable = false,
            Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
        };

        /// <summary>
        /// One of the three channels that describe the centres on a roster.
        /// Addressed: each centre is sent figures for its own roster, from its
        /// own plan. Never aboard anything, so nothing to replay.
        /// </summary>
        private static ChannelDeclaration RosterFigureChannel(string topic, SampleKind kind) => new ChannelDeclaration
        {
            Kind = kind,
            Requires = Requirement.None,
            Topic = topic,
            Delivery = Delivery.LossyLatest,
            Delay = DelayRole.Delayed,
            Addressed = true,
            Recordable = false,
            Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
        };

        /// <summary>Takes an ended craft off the catalog of the centre that sends it.</summary>
        public const string DismissCommand = "trackingStation.catalog.dismiss";

        /// <summary>The commands, for the manifest of the Uplink that registers this.</summary>
        public static List<CommandDeclaration> Commands() => new List<CommandDeclaration>
        {
            new CommandDeclaration { Command = DismissCommand },
        };

        /// <summary>The channels, for the manifest of the Uplink that registers this.</summary>
        public static List<ChannelDeclaration> Channels() => new List<ChannelDeclaration>
        {
            PathChannel(PathTopic, SampleKind.Discrete),
            PathChannel(NetworkTopic, SampleKind.Discrete),
            PathChannel(CommandCentreTopic, SampleKind.Discrete),
            PathChannel(DelayTopic, SampleKind.Continuous),
            PathChannel(SignalTopic, SampleKind.Continuous),
            PathChannel(DegradeTopic, SampleKind.Continuous),
            new ChannelDeclaration
            {
                Kind = SampleKind.Discrete,
                Requires = Requirement.None,
                Topic = RosterTopic,
                Delivery = Delivery.LossyLatest,
                // Addressed: each centre is sent the centres it knows of.
                Delay = DelayRole.Delayed,
                Addressed = true,
                Recordable = false,
                Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
            },
            new ChannelDeclaration
            {
                Kind = SampleKind.Continuous,
                Requires = Requirement.None,
                Topic = TargetsTopic,
                Delivery = Delivery.LossyLatest,
                // The active craft's own list of what it knows of, so it is the
                // craft's telemetry: on its node, at its light-time, held
                // through its blackouts. Not addressed.
                Delay = DelayRole.Delayed,
                // The craft holds it, but it is put together here and not aboard, so there is no recording of it to replay.
                Recordable = false,
                Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
            },
            RosterFigureChannel(UnreachableTopic, SampleKind.Discrete),
            RosterFigureChannel(SeparationTopic, SampleKind.Continuous),
            RosterFigureChannel(ActiveVesselDelayTopic, SampleKind.Continuous),
            new ChannelDeclaration
            {
                Kind = SampleKind.Discrete,
                Requires = Requirement.None,
                Topic = CatalogTopic,
                Delivery = Delivery.LossyLatest,
                // Addressed: each centre is sent the objects it knows of, as it knows them.
                Delay = DelayRole.Delayed,
                Addressed = true,
                Recordable = false,
                Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
            },
            new ChannelDeclaration
            {
                Kind = SampleKind.Discrete,
                Requires = Requirement.None,
                Topic = VesselViewProvider.EvaCrewTopic,
                Delivery = Delivery.LossyLatest,
                // Addressed: each centre is sent the kerbals it has heard are outside, each from the craft they left.
                Delay = DelayRole.Delayed,
                Addressed = true,
                Recordable = false,
                Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
            },
            new ChannelDeclaration
            {
                Kind = SampleKind.Discrete,
                Requires = Requirement.None,
                Topic = ContactsTopic,
                Delivery = Delivery.LossyLatest,
                // Addressed: each centre is sent its own plan and no other's.
                Delay = DelayRole.Delayed,
                Addressed = true,
                // Never aboard anything, so nothing to replay on reacquisition.
                Recordable = false,
                Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
            },
            new ChannelDeclaration
            {
                Kind = SampleKind.Discrete,
                Requires = Requirement.None,
                Topic = NextLossTopic,
                Delivery = Delivery.LossyLatest,
                // Addressed: each centre is sent the loss of its own route and no other's.
                Delay = DelayRole.Delayed,
                Addressed = true,
                Recordable = false,
                Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
            },
            new ChannelDeclaration
            {
                Kind = SampleKind.Discrete,
                Requires = Requirement.None,
                Topic = RouteTopic,
                Delivery = Delivery.LossyLatest,
                // Addressed: each centre is sent its own routes and no other's.
                Delay = DelayRole.Delayed,
                Addressed = true,
                Recordable = false,
                Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
            },
        };

        /// <summary>The plan <paramref name="centre"/> currently holds, or null. Courier thread only.</summary>
        public ContactPlan? PlanOf(string centre) => _plans.TryGetValue(centre, out var plan) ? plan : null;

        public void Register(IUplinkHost host)
        {
            _host = host;
            _craftHost = host as ICraftStateHost;
            _audience = host as IPlanAudienceHost;
            _routes = host as CommandCentres.IActiveRouteHost;
            _streams = host as IAddressedStreamHost;
            if (_craftHost == null || _audience == null || _streams == null)
            {
                _warn("this host carries no craft states or no addressed streams, so no contact plan can be made");
                return;
            }
            var plans = host as ICentrePlanHost;
            plans?.SetCentrePlans(PlanOf, () => System.Threading.Volatile.Read(ref _plansVersion));
            plans?.SetNodeNames(NameAt);
            plans?.SetHeardStore(HeardNow, heard => System.Threading.Volatile.Write(ref _restore, new Restore(heard)));
            _streams.DeclareAddressedTopic(ContactsTopic);
            _streams.DeclareAddressedTopic(RouteTopic);
            _streams.DeclareAddressedTopic(NextLossTopic);
            // A plan is state, and an addressed sample is not kept for whoever
            // subscribes after it landed, so a session that has just sat down is
            // told its centre's current plan and routes again.
            _streams.OnAddressedSubscribed(ContactsTopic, centre => _unpublished.Add(centre));
            _streams.OnAddressedSubscribed(RouteTopic, centre => _routesAsked.Add(centre));
            _streams.OnAddressedSubscribed(NextLossTopic, centre => _nextLossAsked.Add(centre));
            _streams.DeclareAddressedTopic(RosterTopic);
            _streams.OnAddressedSubscribed(RosterTopic, centre => _rosterAsked.Add(centre));
            foreach (var topic in FigureTopics)
            {
                var asked = new HashSet<string>(StringComparer.Ordinal);
                _figuresAsked[topic] = asked;
                _streams.DeclareAddressedTopic(topic);
                _streams.OnAddressedSubscribed(topic, centre => asked.Add(centre));
            }
            _streams.DeclareAddressedTopic(CatalogTopic);
            _streams.OnAddressedSubscribed(CatalogTopic, centre => _vesselsAsked.Add(centre));
            _streams.DeclareAddressedTopic(VesselViewProvider.EvaCrewTopic);
            _streams.OnAddressedSubscribed(VesselViewProvider.EvaCrewTopic, centre => _outsideAsked.Add(centre));
            foreach (var topic in PathTopics)
            {
                var asked = new HashSet<string>(StringComparer.Ordinal);
                _pathsAsked[topic] = asked;
                _streams.DeclareAddressedTopic(topic);
                _streams.OnAddressedSubscribed(topic, centre => asked.Add(centre));
            }
            _hearing = new CentreHearing(_craftHost, plans == null ? (Action<string, string>?)null : plans.NoteHeard);
            (host as ICraftEdgeHost)?.SetCraftEdges(Edges);
            host.AddVantageCommandHandler<TrackingStationDismissArgs, CommandResult>(DismissCommand, Dismiss);
            _craftHost.OnTimelineReset(() =>
            {
                _craft.ReadAllAgain();
                _timelineReset = true;
            });
            // Ungated: a centre can only plan from what it has heard, so a craft's
            // state has to be on record, and on its way, before anyone asks for a
            // plan of it.
            host.AddSampledSource(LookOnMain, PlanOnCourier);
        }

        /// <summary>Main thread: reads the craft whose state is out of date, the ground stations, and who is planning.</summary>
        internal object? LookOnMain(KspSnapshot? snapshot)
        {
            if (snapshot == null || _host == null || _craftHost == null)
            {
                return null;
            }
            var wall = _wallSeconds();
            var active = VesselViewProvider.TryGetLinkedVesselId(snapshot);
            // While a scene loads the game names its craft before anything of the craft can be read.
            var named = active ?? SystemViewProvider.TryGetNamedActiveVesselId(snapshot);
            // The word that another craft is active goes out this tick, and its delay and path have to be there with it.
            var switched = !string.IsNullOrEmpty(named) && (named != _lookedCraft || (_lookedByNameAlone && active != null));
            if (!switched && wall - _lookedAt < LookIntervalSeconds)
            {
                return null;
            }
            if (switched)
            {
                // Noted whatever the look finds, so a scene that is still loading is not looked at every frame.
                _lookedCraft = named;
                _lookedByNameAlone = active == null;
                _routedAt = float.NegativeInfinity;
            }
            var started = System.Diagnostics.Stopwatch.GetTimestamp();
            var look = _game.Look();
            Sitrep.Host.SampleTiming.Add("cp.look", System.Diagnostics.Stopwatch.GetTimestamp() - started);
            var lookedTicks = System.Diagnostics.Stopwatch.GetTimestamp() - started;
            _lookedAt = wall;
            if (look == null)
            {
                if (!_noGameLogged)
                {
                    _noGameLogged = true;
                    _warn("the game has no bodies or vessel list to read, so every centre holds what it knew until it has");
                }
                return NoGameLook(snapshot.Ut);
            }
            _noGameLogged = false;

            var stations = new List<ContactGameNode>();
            var stationNodes = new List<PlanNode>();
            foreach (var node in look.Nodes)
            {
                if (node.Station && node.Surface != null)
                {
                    stations.Add(node);
                    stationNodes.Add(PlanNode.OnSurface(node.Id, node.BodyIndex, node.Surface.Value));
                }
            }
            // The radii are read here because the game's bodies may only be read
            // on this thread; the plan is handed numbers.
            var occlusion = CommsElection.OcclusionModel(_host.Kernel);
            var radii = new double[look.Bodies.Count];
            var shapes = new double[look.Bodies.Count];
            for (var i = 0; i < radii.Length; i++)
            {
                radii[i] = look.OccludingRadius(occlusion, i);
                shapes[i] = look.OccludingRadius(BareRadius, i);
            }
            var ground = new PlanGround(
                stationNodes,
                look.Bodies,
                look.FrameBodyIndex,
                index => index >= 0 && index < radii.Length ? radii[index] : 0.0,
                index => index >= 0 && index < shapes.Length ? shapes[index] : 0.0);

            if (look.VesselsUnread)
            {
                // No craft is read, so none can be recorded, missed or measured to.
                var none = new string[0];
                return new Looked(
                    snapshot.Ut,
                    new CraftStateRecorder.Batch(snapshot.Ut, none, new CraftState[0], none),
                    ground,
                    stations,
                    new List<string>(_game.Centres()),
                    null,
                    false,
                    null,
                    look.Roster,
                    null,
                    none)
                {
                    VesselsUnread = true,
                    ListStaysUnread = look.ListStaysUnread,
                    CraftOfUnreadScene = string.IsNullOrEmpty(named) ? null : CraftStateRecorder.VesselPrefix + named,
                    PathStrength = CommsElection.PathStrength(_host.Kernel),
                };
            }

            var routesDue = wall - _routedAt >= RouteIntervalSeconds;
            if (routesDue)
            {
                _routedAt = wall;
            }
            var readStarted = System.Diagnostics.Stopwatch.GetTimestamp();
            var batch = _craft.Capture(look, snapshot.Ut, _host.Kernel, RosterOf(snapshot, _host.Kernel));
            Sitrep.Host.SampleTiming.Add("cp.craft", System.Diagnostics.Stopwatch.GetTimestamp() - readStarted);
            LogBounds(batch.States);
            ReportSlowLook(wall, lookedTicks, System.Diagnostics.Stopwatch.GetTimestamp() - readStarted, batch.States.Count, look.Nodes.Count);
            return new Looked(
                snapshot.Ut,
                batch,
                ground,
                stations,
                new List<string>(_game.Centres()),
                string.IsNullOrEmpty(active) ? null : CraftStateRecorder.VesselPrefix + active,
                routesDue,
                look.Radio,
                look.Roster,
                SystemViewProvider.BuildTargetAvailable(snapshot) is IDictionary<string, object?> targets
                    && targets.TryGetValue("entries", out var listed)
                    ? listed as IReadOnlyList<object?>
                    : null,
                SystemViewProvider.TargetsInRange(snapshot))
            {
                PathStrength = CommsElection.PathStrength(_host.Kernel),
                VesselsInGame = batch.InGame,
                Joined = look.Joined,
                LinksSettling = look.LinksSettling,
                KerbalsOnRails = CraftOutside.OnRails(snapshot),
            };
        }

        /// <summary>The occlusion rule that reads each body at its own radius, which is where a craft's path meets the ground.</summary>
        private static readonly ICommsOcclusionModel BareRadius = new ScaledRadiusOcclusionModel("bare-radius", "Body radius", 1.0, 1.0);

        /// <summary>A look that holds the game's own thread this long, in real seconds, is reported.</summary>
        internal const double SlowLookSeconds = 0.05;

        /// <summary>The least real time between two slow-look reports.</summary>
        private const float SlowLookReportIntervalSeconds = 30f;

        private float _slowLookReportedAt = float.NegativeInfinity;

        /// <summary>Writes what each craft's radius in the air is made of. One that cannot be described is warned of and passed over, so it costs no other craft the look.</summary>
        private void LogBounds(IReadOnlyList<CraftState> states)
        {
            foreach (var state in states)
            {
                try
                {
                    if (PlacePrediction.DescribeBound(state, state.CapturedUt + 2.0) is string bound)
                    {
                        _log("[BOUND] " + bound);
                    }
                }
                catch (Exception ex)
                {
                    if (_undescribed.ShouldLog(state.Id, out var held))
                    {
                        _warn(LogLimiter.Compose("craft " + state.Id + " could not be described: " + ex, held));
                    }
                }
            }
        }

        /// <summary>Main thread: says how a slow look divided between reading the scene and reading craft links, at most once per <see cref="SlowLookReportIntervalSeconds"/>.</summary>
        private void ReportSlowLook(float wall, long sceneTicks, long craftTicks, int craftRead, int nodes)
        {
            var frequency = (double)System.Diagnostics.Stopwatch.Frequency;
            if ((sceneTicks + craftTicks) / frequency < SlowLookSeconds || wall - _slowLookReportedAt < SlowLookReportIntervalSeconds)
            {
                return;
            }
            _slowLookReportedAt = wall;
            var culture = System.Globalization.CultureInfo.InvariantCulture;
            _warn("slow look: scene " + (sceneTicks * 1000.0 / frequency).ToString("F0", culture) + " ms, "
                + craftRead.ToString(culture) + " craft read against " + nodes.ToString(culture) + " nodes in "
                + (craftTicks * 1000.0 / frequency).ToString("F0", culture) + " ms");
        }

        private readonly LogLimiter _undescribed = new LogLimiter();

        /// <summary>Main thread: whether the log already says the game could not be read.</summary>
        private bool _noGameLogged;

        /// <summary>
        /// The round for a game that cannot be read at all, such as the editor or a scene
        /// still loading: no craft is read, so every centre's topics stay as they were
        /// instead of the round being skipped.
        /// </summary>
        private Looked NoGameLook(double ut)
        {
            var none = new string[0];
            var ground = new PlanGround(new PlanNode[0], new List<SystemBody>(), 0, _ => 0.0);
            return new Looked(
                ut,
                new CraftStateRecorder.Batch(ut, none, new CraftState[0], none),
                ground,
                new List<ContactGameNode>(),
                new List<string>(_game.Centres()),
                null,
                false,
                null,
                null,
                null,
                none)
            {
                VesselsUnread = true,
                NoGame = true,
            };
        }

        private IReadOnlyDictionary<string, IReadOnlyDictionary<string, PlacedRoute>>? _craftRoutesNoted;

        /// <summary>
        /// Notes the route every other craft's samples take to each centre, once for
        /// each set the game gives, so a centre has a craft's route already when that
        /// craft is put on screen.
        /// </summary>
        private void NoteOtherCraftRoutes(Looked looked, IReadOnlyCollection<string> planning, double lightFactor)
        {
            var routes = (_routes as CommandCentres.ICraftRouteHost)?.CraftRoutes;
            if (routes == null || ReferenceEquals(routes, _craftRoutesNoted))
            {
                return;
            }
            _craftRoutesNoted = routes;
            foreach (var craft in routes)
            {
                var id = CraftStateRecorder.VesselPrefix + craft.Key;
                if (id == looked.ActiveCraft)
                {
                    continue;
                }
                foreach (var centre in planning)
                {
                    _receivedRoutes.NoteOther(centre, id, looked.Ut, craft.Value.TryGetValue(centre, out var placed) ? placed : null, lightFactor);
                }
            }
            _receivedRoutes.EndOthers();
            var inGame = looked.VesselsInGame;
            if (inGame != null)
            {
                // The craft just left is in no set read while it was active, so a set alone does not say a craft is gone.
                _receivedRoutes.KeepOnly(id => id == looked.ActiveCraft || routes.ContainsKey(CraftStateRecorder.GuidOf(id)) || inGame.Contains(CraftStateRecorder.GuidOf(id)));
            }
        }

        /// <summary>A route a centre held to be standing at a load, until the centre is told how it stands now.</summary>
        private sealed class RouteOwed
        {
            public string Centre { get; set; } = "";

            /// <summary>The craft, as <c>vessel:&lt;guid&gt;</c>.</summary>
            public string NodeId { get; set; } = "";

            /// <summary>The craft's bare guid.</summary>
            public string VesselId { get; set; } = "";

            /// <summary>The last instant the centre is known to have had the route.</summary>
            public double LastReachedUt { get; set; }

            /// <summary>The signal delay the centre was hearing the craft at, in seconds.</summary>
            public double Seconds { get; set; }

            /// <summary>Whether the craft, found gone from the game, has been asked for news still on its way.</summary>
            public bool AskedForNews { get; set; }

            /// <summary>The instant news the gone craft said is first due at a centre, or null when none is on its way.</summary>
            public double? NewsDueUt { get; set; }
        }

        /// <summary>The routes the centres held to be standing at the load, each until its centre has been told. Courier thread only.</summary>
        private readonly List<RouteOwed> _routesOwed = new List<RouteOwed>();

        /// <summary>The instant of the first look at the loaded game. Courier thread only.</summary>
        private double _loadedUt;

        /// <summary>
        /// Takes up, at the first look that can say which craft a loaded game
        /// has, every route a centre held to be standing by the save, with the
        /// signal delay the centre was hearing the craft at.
        /// </summary>
        /// <param name="saved">What the save carried, or null where it carried nothing.</param>
        private void OweRoutesHeldStanding(HeardSnapshot? saved)
        {
            var savedEdges = saved?.Edges;
            /*
             * The host starts a load knowing of no route, and sends word of one
             * only to the centres that have had a route since. A centre that
             * had one at the save and has none after the load would otherwise
             * hold for good that it can hear the craft.
             *
             * While a route stands, the newest instant of the craft to have
             * arrived at the centre is one signal delay behind the present, so
             * the delay is the load's instant less that edge. A save with no
             * edge for the pair has the newest state the centre heard instead.
             * Either is used only where the save has no measured delay.
             */
            _routesOwed.Clear();
            foreach (var route in _hearing!.RoutesHeldStanding())
            {
                var vesselId = CraftStateRecorder.GuidOf(route.NodeId);
                double? edge = null;
                if (savedEdges != null && savedEdges.TryGetValue(route.Centre, out var edges) && edges.TryGetValue(vesselId, out var savedEdge))
                {
                    edge = savedEdge;
                }
                edge ??= route.HeardUt;
                var seconds = edge is double arrived && arrived < _loadedUt ? _loadedUt - arrived : 0.0;
                if (saved != null
                    && saved.Delays.TryGetValue(route.Centre, out var delays)
                    && delays.TryGetValue(vesselId, out var measured)
                    && measured >= 0.0 && !double.IsInfinity(measured))
                {
                    seconds = measured;
                }
                _routesOwed.Add(new RouteOwed
                {
                    Centre = route.Centre,
                    NodeId = route.NodeId,
                    VesselId = vesselId,
                    LastReachedUt = edge is double sent ? Math.Max(route.LastReachedUt, Math.Min(sent, _loadedUt)) : route.LastReachedUt,
                    Seconds = seconds,
                });
            }
        }

        /// <summary>
        /// Tells each centre owed it how its route to a craft stands since the
        /// load. A craft the game still has is handed to the host, once the
        /// game's links have come up, which sends the centre word under the
        /// route's delay if it has no route now. A craft the game no longer
        /// has sends nothing more. Its centre is told by the word of its end,
        /// or of the route lost before it, where either is on its way there,
        /// and otherwise has no route from this look.
        /// </summary>
        private void SettleRoutesOwed(Looked looked)
        {
            if (_routesOwed.Count == 0 || looked.VesselsInGame == null)
            {
                return;
            }
            var inGame = looked.VesselsInGame as HashSet<string> ?? new HashSet<string>(looked.VesselsInGame, StringComparer.Ordinal);
            for (var i = _routesOwed.Count - 1; i >= 0; i--)
            {
                var owed = _routesOwed[i];
                if (SettleRouteOwed(owed, inGame.Contains(owed.VesselId), looked))
                {
                    _routesOwed.RemoveAt(i);
                }
            }
        }

        /// <summary>Settles one route owed, and says whether it is settled. Courier thread only.</summary>
        private bool SettleRouteOwed(RouteOwed owed, bool inGame, Looked looked)
        {
            if (!inGame)
            {
                if (_craftHost!.EndOnItsWay(owed.VesselId, owed.Centre) != null || _craftHost.NoRouteOnItsWay(owed.VesselId, owed.Centre))
                {
                    return true;
                }
                /*
                 * With no word of the craft's end or its lost route on its way, as from a save
                 * that does not hold either, the centre would read the craft in
                 * contact for good. It is told when the crash report is due.
                 * A craft with no report on its way, or one that does not name
                 * it, has its centre told at this look.
                 */
                if (!owed.AskedForNews)
                {
                    owed.AskedForNews = true;
                    owed.NewsDueUt = _craftHost!.CraftNewsDueUt(owed.VesselId);
                }
                if (owed.NewsDueUt > looked.Ut)
                {
                    return false;
                }
                if (_hearing!.NoRouteAt(owed.Centre, owed.NodeId, looked.Ut))
                {
                    _heardNowNews = -1;
                }
                return true;
            }
            // Until the links are up a craft in contact reads as having no route, which is not a route lost.
            if (looked.LinksSettling)
            {
                return false;
            }
            _craftHost!.RecallCraftReach(owed.VesselId, owed.Centre, owed.LastReachedUt, owed.Seconds);
            return true;
        }

        /// <summary>The ground stations on the newest roster, by id. Courier thread only.</summary>
        private List<string> _groundCentres = new List<string>();

        private void NoteGroundCentres(Looked looked)
        {
            if (looked.Roster == null)
            {
                return;
            }
            var ground = new List<string>();
            foreach (var entry in looked.Roster)
            {
                if (entry.Kind == nameof(CommandCentreKind.GroundStation))
                {
                    ground.Add(entry.Id);
                }
            }
            _groundCentres = ground;
        }

        /// <summary>What the home centre knows of contact with the craft from every centre whose word has reached it: see <see cref="CentreHearing.HomeContactAt"/>. Courier thread only.</summary>
        internal CentreContact? HomeContact(string nodeId)
        {
            var home = _audience?.HomeCentre();
            return home == null || _hearing == null ? null : _hearing.HomeContactAt(home, _groundCentres, nodeId);
        }

        /// <summary>
        /// The home centre's judgement of each craft, by node id. Taken back from
        /// what home itself last heard of its own judgements after a load, which
        /// is how a save carries them. Courier thread only.
        /// </summary>
        private readonly Dictionary<string, HomeVerdict> _verdicts = new Dictionary<string, HomeVerdict>(StringComparer.Ordinal);

        /// <summary>Home's view of each craft, by bare guid, written by the judgement on the courier thread and read from any thread under its own lock.</summary>
        private readonly Dictionary<string, HomeCraftView> _homeViews = new Dictionary<string, HomeCraftView>(StringComparer.Ordinal);

        /// <summary>
        /// Judges every craft the home centre has word of, and sends out each
        /// judgement that changed: see <see cref="HomeJudgement"/>.
        /// </summary>
        private void JudgeAtHome(double ut)
        {
            var home = _audience?.HomeCentre();
            if (home == null || _hearing == null || _craftHost == null)
            {
                return;
            }
            var ids = new HashSet<string>(_hearing.ContactsAt(home).Keys, StringComparer.Ordinal);
            foreach (var ground in _groundCentres)
            {
                ids.UnionWith(_hearing.ContactsAt(ground).Keys);
            }
            foreach (var report in _hearing.ReportsAt(home))
            {
                ids.UnionWith(report.Contacts.Keys);
            }
            var waitedFor = new List<string>();
            foreach (var id in ids)
            {
                try
                {
                    JudgeCraftAtHome(home, id, ut, waitedFor);
                }
                catch (Exception ex)
                {
                    if (_unjudged.ShouldLog(id, out var held))
                    {
                        _warn(LogLimiter.Compose("craft " + id + " could not be judged at home: " + ex, held));
                    }
                }
            }
            _hearing.ListenForVerdicts(waitedFor);
            SettleUnknown(ids, ut);
        }

        private readonly LogLimiter _unjudged = new LogLimiter();

        /// <summary>Judges one craft at home. One that throws is warned of by <see cref="JudgeAtHome"/> and costs no other craft its judgement.</summary>
        private void JudgeCraftAtHome(string home, string id, double ut, List<string> waitedFor)
        {
            var contact = _hearing!.HomeContactAt(home, _groundCentres, id);
            if (contact == null || !id.StartsWith(CraftStateRecorder.VesselPrefix, StringComparison.Ordinal))
            {
                return;
            }
            if (!_verdicts.TryGetValue(id, out var verdict))
            {
                verdict = _hearing.VerdictAt(home, id)?.Copy() ?? new HomeVerdict { Id = id };
                _verdicts[id] = verdict;
            }
            var vesselId = CraftStateRecorder.GuidOf(id);
            if (_hearing.LeftTheGame(id))
            {
                waitedFor.Add(vesselId);
            }
            var forecast = _hearing.ForecastAt(home, id, contact.Value.LastContactUt);
            var allowance = _audience!.NewsAllowanceSeconds(vesselId);
            var departure = contact.Value.State == CentreContactState.Silent && verdict.State != HomeVerdictState.Lost
                ? SilentDeparture(id, contact.Value, ut)
                : null;
            // Only a craft that was destroyed is ever declared lost: one that was recovered or docked is not missing.
            var judgedBy = departure == null || departure.End == CraftEnd.Destroyed ? forecast : null;
            if (HomeJudgement.Judge(verdict, contact, judgedBy, allowance, ut))
            {
                _craftHost!.RecordHomeVerdict(vesselId, verdict, ut);
            }
            var settled = departure != null && departure.SettledBy(ut) && (departure.End != CraftEnd.Destroyed || departure.SettlesUt == null);
            lock (_homeViews)
            {
                _homeViews[vesselId] = settled
                    ? departure!.View
                    : new HomeCraftView(contact.Value.State, contact.Value.LastContactUt, verdict.State, verdict.LostSeq);
            }
        }

        /// <summary>
        /// Each craft that left the game while home still held a record of it, by
        /// bare guid, with how it left and when home stops waiting for it. Courier
        /// thread only.
        /// </summary>
        private readonly Dictionary<string, CraftDeparture> _departures = new Dictionary<string, CraftDeparture>(StringComparer.Ordinal);

        /// <summary>Each craft the game has said joined another, with the one it joined, both by bare guid, until its departure is noted. Courier thread only.</summary>
        private readonly Dictionary<string, string> _joined = new Dictionary<string, string>(StringComparer.Ordinal);

        /// <summary>
        /// Takes in how each craft that has just gone left the game, before any
        /// record of it is dropped, and forgets the departure of each craft the
        /// game has again.
        /// </summary>
        private void NoteDepartures(Looked looked)
        {
            foreach (var vesselId in new List<string>(_departures.Keys))
            {
                if (!_hearing!.LeftTheGame(CraftStateRecorder.VesselPrefix + vesselId))
                {
                    _departures.Remove(vesselId);
                    _heardNowNews = -1;
                }
            }
            foreach (var end in looked.Craft.Ends)
            {
                var id = CraftStateRecorder.VesselPrefix + end.Key;
                if (_hearing!.LeftTheGame(id) && HomeContact(id) is CentreContact contact)
                {
                    SetDeparture(new CraftDeparture(end.Key, end.Value, looked.Ut, WaitFor(id, contact, end.Value, looked.Ut)));
                }
            }
            // The game may say what a craft joined on a look before or after the one that finds it gone.
            foreach (var joined in looked.Joined ?? new Dictionary<string, string>())
            {
                _joined[joined.Key] = joined.Value;
            }
            foreach (var vesselId in new List<string>(_joined.Keys))
            {
                if (_departures.TryGetValue(vesselId, out var departure))
                {
                    SetDeparture(departure.Joining(_joined[vesselId]));
                    _joined.Remove(vesselId);
                }
            }
        }

        private void SetDeparture(CraftDeparture departure)
        {
            _departures[departure.VesselId] = departure;
            _heardNowNews = -1;
        }

        /// <summary>
        /// When home stops waiting for a craft that has left the game: at once for
        /// one the player recovered or ended, which is done from home, and when
        /// its forecast's wait runs out for any other. Null with no forecast.
        /// </summary>
        private double? WaitFor(string id, CentreContact contact, CraftEnd end, double leftUt)
        {
            if (end == CraftEnd.Recovered || end == CraftEnd.Terminated)
            {
                return leftUt;
            }
            var home = _audience!.HomeCentre();
            return home == null
                ? null
                : HomeJudgement.Wait(contact, _hearing!.ForecastAt(home, id, contact.LastContactUt), _audience.NewsAllowanceSeconds(CraftStateRecorder.GuidOf(id)));
        }

        /// <summary>
        /// The departure of a silent craft, or null while the game has it. One
        /// that nothing was said of, as a save from before departures were kept
        /// holds, was destroyed.
        /// </summary>
        private CraftDeparture? SilentDeparture(string id, CentreContact contact, double ut)
        {
            if (!_hearing!.LeftTheGame(id))
            {
                return null;
            }
            var vesselId = CraftStateRecorder.GuidOf(id);
            if (!_departures.TryGetValue(vesselId, out var departure))
            {
                departure = new CraftDeparture(vesselId, CraftEnd.Destroyed, ut, null);
            }
            var settles = WaitFor(id, contact, departure.End, departure.Ut);
            if (!_departures.ContainsKey(vesselId) || settles != departure.SettlesUt)
            {
                departure = departure.Settling(settles);
                SetDeparture(departure);
            }
            return departure;
        }

        /// <summary>
        /// Settles home's view of each craft it holds no record of and the game
        /// no longer has: as its departure says, or by <see cref="HomeViewOf"/>'s
        /// own rule where there is none.
        /// </summary>
        private void SettleUnknown(HashSet<string> known, double ut)
        {
            lock (_homeViews)
            {
                foreach (var vesselId in new List<string>(_homeViews.Keys))
                {
                    var id = CraftStateRecorder.VesselPrefix + vesselId;
                    if (!known.Contains(id) && _hearing!.LeftTheGame(id) && !_departures.ContainsKey(vesselId))
                    {
                        _homeViews.Remove(vesselId);
                    }
                }
                foreach (var departure in _departures.Values)
                {
                    if (known.Contains(CraftStateRecorder.VesselPrefix + departure.VesselId))
                    {
                        continue;
                    }
                    _homeViews[departure.VesselId] = departure.SettledBy(ut)
                        ? departure.View
                        : new HomeCraftView(CentreContactState.Silent, null, HomeVerdictState.Silent, 0);
                }
            }
        }

        /// <summary>The departures a save needs: every one but those settled of a craft no centre has on a list.</summary>
        private List<CraftDeparture> DeparturesToSave()
        {
            var kept = new List<CraftDeparture>();
            foreach (var departure in _departures.Values)
            {
                var id = CraftStateRecorder.VesselPrefix + departure.VesselId;
                if (!departure.SettledBy(_lastReadUt) || HomeContact(id) != null || _hearing!.KnownAnywhere(id))
                {
                    kept.Add(departure);
                }
            }
            return kept;
        }

        /// <summary>
        /// Courier thread: the plan grids' kept positions, the knowledge board's
        /// sight samples, and how many plans each replan reason has asked for
        /// (<c>replan.&lt;reason&gt;=</c>, with <c>replan.ground.&lt;change&gt;</c> for
        /// what made the ground differ), and the farthest a station has been read
        /// from its last reading (<c>ground.stationDriftMaxM=</c>), as one fragment of
        /// a census line.
        /// </summary>
        public string CensusDescribe()
        {
            var planner = _runner.CensusCounts();
            var knowledge = Knowledge.CensusCounts();
            var line = new System.Text.StringBuilder()
                .Append("plan.positions=").Append(planner.Positions)
                .Append(" plan.grids=").Append(planner.Grids)
                .Append(" plan.rounds=").Append(planner.Rounds)
                .Append(" knowledge.samples=").Append(knowledge.Samples)
                .Append(" knowledge.pairs=").Append(knowledge.Pairs)
                .Append(" plans=").Append(_plans.Count)
                .Append(" ground.last=").Append(_lastGroundChange ?? "none")
                .Append(" ground.stationDriftMaxM=").Append(Math.Round(_stationDriftMaxMeters));
            foreach (var reason in ReplanReasons)
            {
                _replanReasons.TryGetValue(reason, out var count);
                line.Append(" replan.").Append(reason).Append('=').Append(count);
            }
            return line.ToString();
        }

        /* Ground first, then the order Due tests them in, then what made a ground differ. */
        private static readonly string[] ReplanReasons =
        {
            "ground", "noPlan", "rewind", "halfHorizon", "nodes", "air", "drift",
            "ground.first", "ground.bodies", "ground.frame", "ground.stations", "ground.radius", "ground.station",
        };

        private readonly Dictionary<string, long> _replanReasons = new Dictionary<string, long>(StringComparer.Ordinal);
        private string? _lastGroundChange;
        private double _stationDriftMaxMeters;

        private void CountReplanReason(string reason)
        {
            _replanReasons.TryGetValue(reason, out var count);
            _replanReasons[reason] = count + 1;
        }

        /// <summary>What each centre knows of where each craft is, for the <c>craftKnowledge</c> capability. Any thread.</summary>
        public CraftKnowledgeBoard Knowledge { get; }

        /// <summary>The newest instant of each craft's telemetry to have reached each centre, for the <c>craftEdges</c> capability. Any thread.</summary>
        public CraftEdges Edges { get; } = new CraftEdges();

        /// <summary>The home centre's judgement of the craft as it has reached <paramref name="centre"/>. Courier thread only.</summary>
        internal HomeVerdict? VerdictHeardAt(string centre, string nodeId) => _hearing?.VerdictAt(centre, nodeId);

        /// <summary>The ground's forecast for the craft as it has reached <paramref name="centre"/>. Courier thread only.</summary>
        internal CraftForecast? ForecastHeardAt(string centre, string nodeId) => _hearing?.ForecastAt(centre, nodeId);

        /// <summary>
        /// How many looks must find a craft missing after it was first asked for
        /// before it reads as gone. A look taken before the game made the craft
        /// can be read after the craft is asked for, so one look is not enough.
        /// </summary>
        private const int LooksToMissACraft = 2;

        /// <summary>The craft the game listed at the last look judged at home, by bare guid, or null before one. Under the lock of <see cref="_homeViews"/>.</summary>
        private HashSet<string>? _listedAtHome;

        /// <summary>How many looks at the game's list have been judged at home. Under the lock of <see cref="_homeViews"/>.</summary>
        private long _looksJudged;

        /// <summary>The count of looks when each craft neither listed nor known at home was first asked for. Under the lock of <see cref="_homeViews"/>.</summary>
        private readonly Dictionary<string, long> _missingSince = new Dictionary<string, long>(StringComparer.Ordinal);

        /// <summary>
        /// What the home centre knows of the craft, by bare guid, as of its latest
        /// judgement, or null when no word of it has reached home. A craft that
        /// neither the game nor home has any record of reads as gone, since no
        /// word of it can come: news held for it would wait for ever. Any thread.
        /// </summary>
        public HomeCraftView? HomeViewOf(string vesselId)
        {
            lock (_homeViews)
            {
                if (_homeViews.TryGetValue(vesselId, out var view))
                {
                    return view;
                }
                if (string.IsNullOrEmpty(vesselId) || _listedAtHome == null || _listedAtHome.Contains(vesselId))
                {
                    _missingSince.Remove(vesselId ?? "");
                    return null;
                }
                if (!_missingSince.TryGetValue(vesselId, out var since))
                {
                    _missingSince[vesselId] = _looksJudged;
                    return null;
                }
                return _looksJudged - since >= LooksToMissACraft
                    ? new HomeCraftView(CentreContactState.Gone, null, HomeVerdictState.Gone, 0)
                    : (HomeCraftView?)null;
            }
        }

        private void NoteListedAtHome(IReadOnlyCollection<string>? vesselsInGame)
        {
            if (vesselsInGame == null)
            {
                return;
            }
            lock (_homeViews)
            {
                _listedAtHome = new HashSet<string>(vesselsInGame, StringComparer.Ordinal);
                _looksJudged++;
            }
        }

        /// <summary>The home centre's judgement of the craft as it stands. Courier thread only.</summary>
        internal HomeVerdict? HomeVerdictOf(string nodeId) => _verdicts.TryGetValue(nodeId, out var verdict) ? verdict : null;

        /// <summary>What each crewed centre's contact count stood at when it was last looked at, by centre id. Courier thread only.</summary>
        private readonly Dictionary<string, long> _reportsSaid = new Dictionary<string, long>(StringComparer.Ordinal);

        /// <summary>The last report each crewed centre sent, by centre id. Courier thread only.</summary>
        private readonly Dictionary<string, CentreReport> _reportsSent = new Dictionary<string, CentreReport>(StringComparer.Ordinal);

        /// <summary>
        /// Has each crewed centre whose contact with some craft may have changed
        /// report what it now knows, aboard its own craft, when that differs
        /// from what it last reported. A craft it stays in contact with is no
        /// news however recently it was heard from. A ground station does not
        /// report: it is the home centre's own antenna.
        /// </summary>
        private void SayCentreReports(Looked looked)
        {
            if (looked.Roster == null)
            {
                return;
            }
            foreach (var entry in looked.Roster)
            {
                if (entry.Kind != nameof(CommandCentreKind.CrewedVessel)
                    || !entry.Id.StartsWith(CraftStateRecorder.VesselPrefix, StringComparison.Ordinal))
                {
                    continue;
                }
                var news = _hearing!.ContactNewsAt(entry.Id);
                if (_reportsSaid.TryGetValue(entry.Id, out var said) && said == news)
                {
                    continue;
                }
                _reportsSaid[entry.Id] = news;
                var contacts = _hearing.ContactsAt(entry.Id);
                if (_reportsSent.TryGetValue(entry.Id, out var sent) && SameNews(sent.Contacts, contacts))
                {
                    continue;
                }
                var report = new CentreReport(entry.Id, looked.Ut, contacts);
                _reportsSent[entry.Id] = report;
                _craftHost!.RecordCentreReport(entry.Id.Substring(CraftStateRecorder.VesselPrefix.Length), report, looked.Ut);
            }
        }

        private static bool SameNews(IReadOnlyDictionary<string, CentreContact> was, IReadOnlyDictionary<string, CentreContact> now)
        {
            if (was.Count != now.Count)
            {
                return false;
            }
            foreach (var row in now)
            {
                if (!was.TryGetValue(row.Key, out var before) || before.State != row.Value.State)
                {
                    return false;
                }
                if (row.Value.State != CentreContactState.InContact && before.LastContactUt != row.Value.LastContactUt)
                {
                    return false;
                }
            }
            return true;
        }

        /// <summary>
        /// Courier thread: records what was read, listens at every centre,
        /// publishes the round of plans that finished, and starts the next for
        /// each centre whose plan is out of date.
        /// </summary>
        internal void PlanOnCourier(object? captured)
        {
            while (_routesToKeep.TryDequeue(out var mark))
            {
                _receivedRoutes.KeepFor(mark);
            }
            if (captured == null && _listeningAtLook != null && _hearing != null && !_timelineReset)
            {
                // No look this tick, but word has arrived since the last one.
                CourierSteps.Mark("knowledge refresh");
                ForgetVanished();
                Knowledge.Refresh(_listeningAtLook, _hearing);
                return;
            }
            if (!(captured is Looked looked) || _craftHost == null || _hearing == null || _audience == null || _host == null)
            {
                return;
            }
            var reset = _timelineReset;
            /* Not moved by a look that read no craft: a loading scene already stands at the
               save's clock, and would hide from the reset below that the clock went back. */
            var previousUt = _lastReadUt;
            if (!looked.VesselsUnread || reset)
            {
                _lastReadUt = looked.Ut;
            }
            if (looked.VesselsUnread && !reset && !_unreadSinceReset)
            {
                /*
                 * A scene that is loading, on the same timeline: every centre
                 * knows what it knew, and nothing but the route it has of the
                 * craft on screen is said until the craft can be read. In a scene whose list stays unread for as long as it is
                 * open (an editor entered from the Space Center), nothing new is
                 * heard either, but a screen that asks for a centre's catalog or
                 * roster is told what that centre knows.
                 */
                if (looked.ListStaysUnread)
                {
                    var screens = _audience.PlanningCentres();
                    PublishCatalogs(looked, screens);
                    PublishOutside(looked, screens);
                    var centres = new HashSet<string>(looked.Centres, StringComparer.Ordinal);
                    centres.UnionWith(screens);
                    PublishRosters(looked, centres);
                }
                PublishKnownPaths(looked, _audience.PlanningCentres());
                return;
            }
            if (reset)
            {
                _timelineReset = false;
                _loadedUt = looked.Ut;
                _routesOwed.Clear();
                var knownBefore = _craftHost.TimelineResetChangedSave || looked.Ut < previousUt ? null : _hearing.Snapshot();
                _hearing.Reset();
                // A load starts every centre where the save left it, knowing what
                // it had heard by then and nothing that was still on its way.
                var carried = System.Threading.Volatile.Read(ref _restore)?.Heard;
                if (carried != null)
                {
                    _hearing.Restore(carried);
                    // Before home next judges a silent craft: with no delay it would wait for no news on its way.
                    _craftHost.RecallMeasuredDelays(carried.Delays);
                }
                if (knownBefore != null)
                {
                    _hearing.Restore(StillKnown(knownBefore, carried));
                }
                System.Threading.Volatile.Write(ref _abandoned, new Restore(carried));
                _heardNowNews = -1;
                _plansBeforeReset = new Dictionary<string, ContactPlan>(_plans, StringComparer.Ordinal);
                _plans.Clear();
                _planned.Clear();
                _nextLossMemo.Clear();
                _unsettled.Clear();
                _pathShapes.Clear();
                var pastIsHere = !_craftHost.TimelineResetChangedSave && _receivedRoutes.HasKept(carried?.Mark);
                if (!pastIsHere)
                {
                    _receivedRoutes.StartAfresh(looked.Ut);
                }
                if (pastIsHere && knownBefore == null)
                {
                    _receivedRoutes.GoBackTo(carried?.Mark);
                }
                _arriving.Clear();
                _radioSaid.Clear();
                _radioCraft = null;
                _radioSent.Clear();
                _signalSent.Clear();
                _signalSentAt.Clear();
                _keyframes.Clear();
                _believed.Clear();
                _rosterSent.Clear();
                _said.Clear();
                _lastRead.Clear();
                _homeKnew.Clear();
                _homeLinkKnew.Clear();
                _homeRouteKnew.Clear();
                _seenNow.Clear();
                _knowledge.Clear();
                Knowledge.Reset();
                _rosterMemory.Clear();
                _unreachableSent.Clear();
                _ownDelaySent.Clear();
                _vesselsNews.Clear();
                _outsideSent.Clear();
                _catalogDueAt.Clear();
                _reportsSaid.Clear();
                _reportsSent.Clear();
                _verdicts.Clear();
                lock (_homeViews)
                {
                    _homeViews.Clear();
                    _missingSince.Clear();
                    _listedAtHome = null;
                }
                _departures.Clear();
                _joined.Clear();
                foreach (var departure in carried?.Departures ?? new CraftDeparture[0])
                {
                    _departures[departure.VesselId] = departure;
                }
                // The version does not move here: the first plan after the reset is judged against the
                // one it replaces, so a load that finds the same contacts is not a change to them.
                _offered = new Dictionary<string, Planned>(StringComparer.Ordinal);
                // A round still running was made of the old timeline; it is
                // taken and dropped when it finishes, by the FromUt check below.
            }

            var planning = _audience.PlanningCentres();
            var listening = new HashSet<string>(looked.Centres, StringComparer.Ordinal);
            listening.UnionWith(planning);
            if (looked.VesselsUnread)
            {
                SayWhatIsKnown(looked, planning, listening);
                PublishKnownPaths(looked, planning);
                return;
            }
            _unreadSinceReset = false;
            // Owed from the reset until a look can say which craft the loaded game has.
            if (_abandoned != null && looked.VesselsInGame != null)
            {
                _hearing.ForgetCraftOfAbandonedTimeline(looked.VesselsInGame, _abandoned.Heard);
                Edges.GameLoaded(looked.VesselsInGame, _abandoned.Heard?.Edges, looked.LinksSettling);
                OweRoutesHeldStanding(_abandoned.Heard);
                System.Threading.Volatile.Write(ref _abandoned, null);
            }
            else
            {
                Edges.NoteLook(looked.LinksSettling);
            }
            SettleRoutesOwed(looked);

            CourierSteps.Mark("record");
            CraftStateRecorder.Record(looked.Craft, _craftHost);
            CourierSteps.Mark("radio");
            SayRadio(looked);
            CourierSteps.Mark("listen");
            _hearing.Listen(listening, looked.Craft.Known.Concat(_craftHost.CraftWhoseEndIsCrossing()));
            if (looked.VesselsInGame != null)
            {
                _hearing.NoteGame(looked.VesselsInGame);
                if (_hearing.ForgetGone(looked.VesselsInGame) > 0)
                {
                    // What is kept for the next save no longer holds them.
                    _heardNowNews = -1;
                }
                NoteDepartures(looked);
                ForgetVanished();
            }
            CourierSteps.Mark("ground centres");
            NoteGroundCentres(looked);
            CourierSteps.Mark("centre reports");
            SayCentreReports(looked);
            CourierSteps.Mark("judge at home");
            JudgeAtHome(looked.Ut);
            NoteListedAtHome(looked.VesselsInGame);
            foreach (var state in looked.Craft.States)
            {
                _lastRead[state.Id] = state;
            }
            _listeningAtLook = listening;
            foreach (var centre in listening)
            {
                foreach (var state in _hearing.SaidAt(centre))
                {
                    Edges.Heard(centre, CraftStateRecorder.GuidOf(state.Id), state.CapturedUt);
                }
            }
            CourierSteps.Mark("knowledge board");
            using (PerfTelemetry.Time("courier.knowledgeBoard"))
            {
                Knowledge.Note(listening, _hearing, looked.Ut, looked.Craft.Sight, (id, centre, from, to) => LineCrossed(looked, id, centre, from, to), looked.Ground.BodyRadius);
            }
            CourierSteps.Mark("keep heard");
            KeepHeardForSave(listening);
            // What is kept for a save is now what the centres were given back and have heard since.
            System.Threading.Volatile.Write(ref _restore, null);

            CourierSteps.Mark("ground");
            NoteGround(looked);
            CourierSteps.Mark("planner");
            using (PerfTelemetry.Time("courier.contactPlanner"))
            {
                TakeFinished(looked.Ut);
                Forget(planning);
                StartDue(planning, looked.Ut);
                if (_planInline)
                {
                    TakeFinished(looked.Ut);
                }
            }
            CourierSteps.Mark("plans");
            foreach (var centre in _keyframes.DueCentres(ContactsTopic, looked.Ut, PlanKeyframeIntervalUt))
            {
                if (planning.Contains(centre, StringComparer.Ordinal))
                {
                    _unpublished.Add(centre);
                }
            }
            PublishPlans(looked.Ut);
            CourierSteps.Mark("routes");
            PublishRoutes(looked, planning);
            CourierSteps.Mark("next loss");
            PublishNextLoss(looked, planning);
            CourierSteps.Mark("paths");
            PublishPaths(looked, planning);
            CourierSteps.Mark("catalogs");
            PublishCatalogs(looked, planning);
            CourierSteps.Mark("outside");
            PublishOutside(looked, planning);
            CourierSteps.Mark("rosters");
            PublishRosters(looked, listening);
            CourierSteps.Mark("targets");
            PublishTargets(looked);
        }

        /// <summary>The newest state read of each craft, by node id, which a crossing is reckoned from.</summary>
        /// <summary>The centres the last look listened for, which a tick with no look refreshes the board for.</summary>
        private HashSet<string>? _listeningAtLook;

        private readonly Dictionary<string, CraftState> _lastRead = new Dictionary<string, CraftState>(StringComparer.Ordinal);

        /// <summary>
        /// Courier thread: every time the line from a craft to a centre closed or opened
        /// between two looks, reckoned on the craft's orbit and the ground's
        /// stations and bodies, or null when it cannot be.
        /// </summary>
        private IReadOnlyList<LineChange>? LineCrossed(Looked looked, string id, string centre, double fromUt, double toUt)
        {
            if (!_lastRead.TryGetValue(id, out var state))
            {
                return null;
            }
            var stations = new List<PlanNode>();
            var home = _audience?.HomeCentre();
            foreach (var station in looked.Ground.Stations)
            {
                if (string.Equals(station.Id, centre, StringComparison.Ordinal) || string.Equals(centre, home, StringComparison.Ordinal))
                {
                    stations.Add(station);
                }
            }
            if (!ReferenceEquals(_linesLook, looked))
            {
                _linesLook = looked;
                _lines.Clear();
            }
            if (!_lines.TryGetValue((id, fromUt, toUt), out var lines))
            {
                lines = new SightCrossing.Lines(state, looked.Ground, fromUt, toUt);
                _lines[(id, fromUt, toUt)] = lines;
            }
            return lines.Between(stations);
        }

        /// <summary>Each craft's lines across the span since the look before, solved once for every centre asking of this look.</summary>
        private readonly Dictionary<(string Id, double FromUt, double ToUt), SightCrossing.Lines> _lines =
            new Dictionary<(string, double, double), SightCrossing.Lines>();

        /// <summary>The look <see cref="_lines"/> is of.</summary>
        private Looked? _linesLook;

        /// <summary>What each craft has said, by when it said it.</summary>
        private readonly SaidByWhen _said = new SaidByWhen();

        /// <summary>What the home centre knew of each craft, by when it came to know it.</summary>
        private readonly SaidByWhen _homeKnew = new SaidByWhen();

        /// <summary>Whether the home centre held each craft's link as up, by when it held it so.</summary>
        private readonly LinkByWhen _homeLinkKnew = new LinkByWhen();

        /// <summary>How long the home centre believed each craft's word would take to reach it, by when it believed so.</summary>
        private readonly RouteDelayByWhen _homeRouteKnew = new RouteDelayByWhen();

        /// <summary>The newest sighting of each object, as it stands in the game.</summary>
        private readonly Dictionary<string, CraftSighting> _seenNow = new Dictionary<string, CraftSighting>(StringComparer.Ordinal);

        /// <summary>What each craft that has been the active one knows of the others, by its node id.</summary>
        private readonly Dictionary<string, CraftKnowledge> _knowledge = new Dictionary<string, CraftKnowledge>(StringComparer.Ordinal);

        private IChannelPublisher? _targets;

        /// <summary>
        /// Works out what the active craft knows of every other, and publishes
        /// it as the craft's own <c>target.available</c>. The knowledge is kept
        /// whether or not anyone is watching, so a list first asked for after
        /// an hour out of contact is the hour-old one.
        /// </summary>
        private void PublishTargets(Looked looked)
        {
            foreach (var state in looked.Craft.States)
            {
                _said.Note(state.Id, looked.Ut, state);
            }
            foreach (var sighted in looked.Craft.Sightings)
            {
                _seenNow[sighted.Sighting.Id] = sighted.Sighting;
            }
            var home = _audience!.HomeCentre();
            if (home != null)
            {
                foreach (var state in _hearing!.HeardAt(home))
                {
                    _homeKnew.Note(state.Id, looked.Ut, state);
                    var up = _hearing.LinkAt(home, state.Id);
                    if (up != null)
                    {
                        _homeLinkKnew.Note(state.Id, looked.Ut, up.Value);
                    }
                }
                NoteHomeRoutes(looked, home);
            }
            var active = looked.ActiveCraft;
            if (active == null)
            {
                return;
            }
            if (!_knowledge.TryGetValue(active, out var knowledge))
            {
                knowledge = new CraftKnowledge();
                _knowledge[active] = knowledge;
            }

            var route = _audience.ControlRouteSeconds();
            var via = home == null ? null : NameAt(home, home) ?? home;
            var others = new HashSet<string>(_said.Ids, StringComparer.Ordinal);
            others.UnionWith(_homeKnew.Ids);
            others.UnionWith(_seenNow.Keys);
            foreach (var guid in looked.InRange)
            {
                others.Add(CraftStateRecorder.VesselPrefix + guid);
            }
            others.Remove(active);
            foreach (var id in others)
            {
                if (looked.InRange.Contains(CraftStateRecorder.GuidOf(id)))
                {
                    // Beside it, so seen as it is: what it last said and where it was last seen, which nothing has changed since.
                    _seenNow.TryGetValue(id, out var seen);
                    var asItIs = CraftSighting.Known(_said.AsOf(id, looked.Ut), seen);
                    if (asItIs != null)
                    {
                        knowledge.Learn(asItIs.Exists ? asItIs : CraftState.Gone(id, looked.Ut), looked.Ut, TargetKnowledge.InRange, null);
                    }
                    continue;
                }
                var link = _audience.LiveLinkSeconds(active, id);
                if (link != null && _said.AsOf(id, looked.Ut - link.Value) is CraftState said)
                {
                    knowledge.Learn(said, said.CapturedUt, TargetKnowledge.DirectLink, null);
                    // The link is up and that is still the newest it has carried: nothing has changed as late as its light-time ago.
                    knowledge.HeardNothingNewTo(id, said.CapturedUt, looked.Ut - link.Value);
                }
                if (route != null && home != null && _homeKnew.AsOf(id, looked.Ut - route.Value) is CraftState told)
                {
                    knowledge.Learn(told, told.CapturedUt, TargetKnowledge.CommandCentre, via);
                    // What home knew a control route's light-time ago is what the craft knows now, of the link as of everything else.
                    var homeKnewAt = looked.Ut - route.Value;
                    if (_homeLinkKnew.AsOf(id, homeKnewAt) == true)
                    {
                        // Home's silence from a craft whose link it held as up is word of no change, as late as a word could have left the craft and reached home by then.
                        var lastWord = Math.Max(0.0, (_homeKnew.NotedAt(id, homeKnewAt) ?? told.CapturedUt) - told.CapturedUt);
                        var unchangedTo = _homeRouteKnew.UnchangedTo(id, homeKnewAt, lastWord, CrossingSeconds(home, id, told, homeKnewAt));
                        if (unchangedTo != null)
                        {
                            knowledge.HeardNothingNewTo(id, told.CapturedUt, unchangedTo.Value, TargetKnowledge.CommandCentre);
                        }
                    }
                }
            }

            if (!looked.RoutesDue || !_host!.IsAnyTopicSubscribed(TargetsTopic))
            {
                return;
            }
            _targets ??= _host.Publisher(TargetsTopic);
            _targets.Publish(new Dictionary<string, object?> { ["entries"] = knowledge.Entries(looked.Targets, looked.InRange) }, looked.Ut);
        }

        /// <summary>
        /// Whether a load has been finished on a look that could read no craft,
        /// with no look that could since. While it is so, each centre is told
        /// its lists whenever a screen asks, from what it was given back.
        /// </summary>
        private bool _unreadSinceReset;

        /// <summary>The instant of the last look that read the craft, or of the last reset.</summary>
        private double _lastReadUt = double.NegativeInfinity;

        /// <summary>What the last load carried, while the craft only the abandoned timeline had are still to be forgotten; null otherwise.</summary>
        private Restore? _abandoned;

        private void ForgetVanished()
        {
            if (_hearing!.ForgetVanished(id => _departures.TryGetValue(CraftStateRecorder.GuidOf(id), out var departure) ? departure : null) > 0)
            {
                _heardNowNews = -1;
            }
        }

        /// <summary>
        /// Courier thread: finishes a load into a scene whose vessel list cannot
        /// be read. Each centre has been given back what the loaded game
        /// carried, and is told its roster and its craft from that, as true as
        /// the save. No craft is recorded or missed, no radio is said, and no
        /// plan is made or kept: all of that waits for a look that can read
        /// the craft.
        ///
        /// <para>Without it a game loaded into such a scene, as an editor
        /// entered by reverting a flight is, left every centre told nothing for
        /// as long as the player stayed there, though each still knew what it
        /// knew.</para>
        /// </summary>
        private void SayWhatIsKnown(Looked looked, IReadOnlyCollection<string> planning, HashSet<string> listening)
        {
            _unreadSinceReset = true;
            _hearing!.Listen(listening, new string[0]);
            KeepHeardForSave(listening);
            // What is kept for a save is now what the centres were given back.
            System.Threading.Volatile.Write(ref _restore, null);
            if (!looked.NoGame)
            {
                NoteGround(looked);
            }
            PublishCatalogs(looked, planning);
            PublishOutside(looked, planning);
            PublishRosters(looked, listening);
        }

        /// <summary>
        /// Notes, each time routes are due, how long the home centre's own plan
        /// says a word leaving each craft it knows of now would take to reach
        /// the ground, or that the plan gives it no route.
        /// </summary>
        private void NoteHomeRoutes(Looked looked, string home)
        {
            if (!looked.RoutesDue || !_plans.TryGetValue(home, out var plan) || looked.Ut < plan.FromUt)
            {
                return;
            }
            var stations = StationIds();
            var lightFactor = _audience!.LightFactor();
            foreach (var state in _hearing!.HeardAt(home))
            {
                if (!state.Exists || !state.Plannable)
                {
                    continue;
                }
                var route = ContactRouter.EarliestArrivalAtAny(plan, state.Id, stations, looked.Ut, null, lightFactor);
                _homeRouteKnew.Note(state.Id, looked.Ut, route == null ? (double?)null : route.ArrivalUt - looked.Ut);
            }
        }

        /// <summary>
        /// The delay to go by for a craft's word to the home centre where that
        /// centre had believed nothing of the craft's route yet, in seconds:
        /// the larger of what home measured for the last word it had from the
        /// craft (when that word arrived, less when it was read) and the
        /// straight line home's own plan gives for the moment asked about.
        ///
        /// <para>Each falls short in one case the other covers. The measured
        /// time is as old as the word, so it is short for a craft that has
        /// moved away since; the planned line is short for a craft whose word
        /// reaches home through a relay. The larger of the two can only make
        /// the craft known unchanged to an earlier moment. The plan is used
        /// only while it was made of the same word the craft holds: one made of
        /// newer word is of an orbit the craft has not been told yet.</para>
        /// </summary>
        private double CrossingSeconds(string home, string id, CraftState told, double homeKnewAt)
        {
            var measured = Math.Max(0.0, (_homeKnew.NotedAt(id, homeKnewAt) ?? told.CapturedUt) - told.CapturedUt);
            if (!_plans.TryGetValue(home, out var plan))
            {
                return measured;
            }
            foreach (var state in _hearing!.HeardAt(home))
            {
                if (state.Id == id && state.CapturedUt != told.CapturedUt)
                {
                    return measured;
                }
            }
            foreach (var pair in plan.Pairs)
            {
                if ((pair.A == home && pair.B == id) || (pair.A == id && pair.B == home))
                {
                    var metres = pair.SeparationAt(homeKnewAt);
                    return metres == null
                        ? measured
                        : Math.Max(measured, metres.Value / PairPlan.SpeedOfLight * _audience!.LightFactor());
                }
            }
            return measured;
        }

        /// <summary>The roster each centre was last sent.</summary>
        private readonly Dictionary<string, List<CommandCentreEntry>> _rosterSent =
            new Dictionary<string, List<CommandCentreEntry>>(StringComparer.Ordinal);

        private readonly HashSet<string> _rosterAsked = new HashSet<string>(StringComparer.Ordinal);

        /// <summary>What has been on each centre's own roster, and left it.</summary>
        private readonly Dictionary<string, RosterMemory> _rosterMemory = new Dictionary<string, RosterMemory>(StringComparer.Ordinal);

        /// <summary>The ids each centre was last told have left its roster, joined.</summary>
        private readonly Dictionary<string, string> _unreachableSent = new Dictionary<string, string>(StringComparer.Ordinal);

        /// <summary>The centres with a session that has just subscribed to each of the three figure topics.</summary>
        private readonly Dictionary<string, HashSet<string>> _figuresAsked = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);

        private static readonly string[] FigureTopics = { UnreachableTopic, SeparationTopic, ActiveVesselDelayTopic };

        /// <summary>
        /// Sends each centre the centres it knows of, which of them have left,
        /// how far apart they are and how far each is from the active craft.
        /// The roster and what has left it go when they change, the two sets
        /// of signal delays once a second, and all four at once where a session
        /// has just sat down. The delays to the active craft also go at once when
        /// the centre learns that its own route is lost or found. What has left is remembered whether or not
        /// anyone is watching, so a centre's last time on a roster does not
        /// depend on who was subscribed when it went.
        /// </summary>
        private void PublishRosters(Looked looked, IReadOnlyCollection<string> centres)
        {
            if (looked.Roster == null)
            {
                return;
            }
            var home = _audience!.HomeCentre();
            var lightFactor = _audience.LightFactor();
            IReadOnlyCollection<string>? stations = null;
            foreach (var centre in centres)
            {
                var roster = CentreRoster.For(centre, looked.Roster, _hearing!.HeardAt(centre));
                if (!_rosterMemory.TryGetValue(centre, out var memory))
                {
                    memory = new RosterMemory();
                    _rosterMemory[centre] = memory;
                }
                memory.Observe(roster, looked.Ut, _hearing.HeardAt(centre));
                var to = ToItself(centre);

                var changed = !_rosterSent.TryGetValue(centre, out var sent) || !CentreRoster.Same(sent, roster);
                if (_host!.IsAnyTopicSubscribed(RosterTopic)
                    && (changed || _rosterAsked.Contains(centre) || _keyframes.Due(RosterTopic, centre, looked.Ut, PlanKeyframeIntervalUt)))
                {
                    _rosterSent[centre] = roster;
                    _keyframes.Said(RosterTopic, centre, looked.Ut);
                    _streams!.PublishAddressedTo(RosterTopic, roster, looked.Ut, to);
                }

                if (_host.IsAnyTopicSubscribed(UnreachableTopic))
                {
                    var gone = memory.Unreachable();
                    var ids = string.Join("\u0001", gone.ConvertAll(entry => entry.Id));
                    if (_figuresAsked[UnreachableTopic].Contains(centre) || !_unreachableSent.TryGetValue(centre, out var told) || told != ids
                        || _keyframes.Due(UnreachableTopic, centre, looked.Ut, PlanKeyframeIntervalUt))
                    {
                        _unreachableSent[centre] = ids;
                        _keyframes.Said(UnreachableTopic, centre, looked.Ut);
                        _streams!.PublishAddressedTo(UnreachableTopic, gone, looked.Ut, to);
                    }
                }

                var separationDue = _host.IsAnyTopicSubscribed(SeparationTopic) && (looked.RoutesDue || _figuresAsked[SeparationTopic].Contains(centre));
                var delaysWatched = _host.IsAnyTopicSubscribed(ActiveVesselDelayTopic);
                var craft = ActiveCraftAt(looked, centre) ?? (looked.ActiveCraft == null ? looked.CraftOfUnreadScene : null);
                var own = delaysWatched ? OwnDelay(centre, craft, home, lightFactor) : default;
                var ownNow = (craft, own.NoRoute, own.Seconds != null);
                var ownChanged = looked.ActiveCraft != null && (!_ownDelaySent.TryGetValue(centre, out var ownSent) || ownSent != ownNow);
                var delaysDue = delaysWatched && (looked.RoutesDue || ownChanged || _figuresAsked[ActiveVesselDelayTopic].Contains(centre));
                if (!separationDue && !delaysDue)
                {
                    continue;
                }
                _plans.TryGetValue(centre, out var plan);
                if (plan != null && looked.Ut < plan.FromUt)
                {
                    plan = null;
                }
                stations ??= StationIds();
                if (separationDue)
                {
                    _streams!.PublishAddressedTo(
                        SeparationTopic, CentreFigures.Separation(roster, plan, home, stations, looked.Ut, lightFactor), looked.Ut, to);
                }
                if (delaysDue)
                {
                    _ownDelaySent[centre] = ownNow;
                    _streams!.PublishAddressedTo(
                        ActiveVesselDelayTopic,
                        CentreFigures.ActiveVesselDelays(roster, plan, craft, home, stations, looked.Ut, lightFactor, own.NoRoute, centre, own.Seconds),
                        looked.Ut,
                        to);
                }
            }
            ForgetAsks(_rosterAsked, centres);
            foreach (var asked in _figuresAsked.Values)
            {
                ForgetAsks(asked, centres);
            }
        }

        /// <summary>The craft each centre was last told its own delay to, whether it was told it has no route, and whether a figure had reached it.</summary>
        private readonly Dictionary<string, (string? Craft, bool NoRoute, bool Reached)> _ownDelaySent =
            new Dictionary<string, (string? Craft, bool NoRoute, bool Reached)>(StringComparer.Ordinal);

        /// <summary>
        /// What has reached <paramref name="centre"/> of its own route to
        /// <paramref name="craft"/>: whether it knows it has none, and the signal
        /// delay it is told on <c>comms.delay</c> while one is open to it, or null
        /// where only its plan can say. Both come from the routes
        /// <see cref="PublishPaths"/> has noted, so they change with that centre's
        /// path and with the craft's own report of its link. The home centre, a
        /// centre aboard the craft and one the craft has never had a route to go by
        /// the ledger.
        /// </summary>
        private (bool NoRoute, double? Seconds) OwnDelay(string centre, string? craft, string? home, double lightFactor)
        {
            var ledgerHasNone = _audience!.HasNoRouteToActiveCraft(centre);
            if (craft == null || centre == home || centre == craft || _routes == null || !_audience.NetworkModelled())
            {
                return (ledgerHasNone, null);
            }
            var route = _receivedRoutes.OpenRoute(centre, craft);
            if (route != null)
            {
                return (false, lightFactor > 0.0 ? CentreDelay.Over(new CommsPath { Hops = new List<CommsHop>(route) }, lightFactor, craft).OneWaySeconds : 0.0);
            }
            if (_arriving.TryGetValue(centre, out var arriving) && arriving.Craft == craft && arriving.Seconds != null)
            {
                return (false, arriving.Seconds);
            }
            return (_receivedRoutes.KnownToHaveNone(centre, craft) ?? ledgerHasNone, null);
        }

        /// <summary>Keeps a copy of what every centre has heard whenever any of it changes, so a save on the main thread reads a whole one.</summary>
        private void KeepHeardForSave(IReadOnlyCollection<string> centres)
        {
            long news = centres.Count;
            foreach (var centre in centres)
            {
                news += _hearing!.NewsAt(centre) + _hearing.ReadingsAt(centre) + _hearing.ContactNewsAt(centre);
            }
            if (news == _heardNowNews)
            {
                return;
            }
            _heardNowNews = news;
            System.Threading.Volatile.Write(ref _heardNow, _hearing!.Snapshot().WithDepartures(DeparturesToSave()));
        }

        /// <summary>
        /// What a centre knew of its craft before a reset in the same save and
        /// still knows after it: every craft, and every ended craft not yet
        /// dismissed, that the save the game went back to does not hold. A
        /// load that does not turn the clock back leaves the centre's list as it
        /// was.
        /// </summary>
        private static HeardSnapshot StillKnown(HeardSnapshot before, HeardSnapshot? restored)
        {
            var centres = new List<HeardAtCentre>(before.Centres.Count);
            foreach (var centre in before.Centres)
            {
                var held = new HashSet<string>(StringComparer.Ordinal);
                if (restored != null)
                {
                    foreach (var other in restored.Centres)
                    {
                        if (other.Centre == centre.Centre)
                        {
                            foreach (var state in other.States)
                            {
                                held.Add(state.Id);
                            }
                        }
                    }
                }
                var states = new List<CraftState>();
                foreach (var state in centre.States)
                {
                    if (!held.Contains(state.Id))
                    {
                        states.Add(state);
                    }
                }
                centres.Add(new HeardAtCentre(centre.Centre, states, new Dictionary<string, bool>(), dismissed: centre.Dismissed));
            }
            return new HeardSnapshot(centres);
        }

        /// <summary>What every centre has heard, for saving with the game. Any thread.</summary>
        public HeardSnapshot? HeardNow()
        {
            var restore = System.Threading.Volatile.Read(ref _restore);
            if (restore != null)
            {
                return restore.Heard ?? new HeardSnapshot(new HeardAtCentre[0]);
            }
            // Until a look can say which craft the loaded game has, the edges it carried are not yet handed to Edges.
            var carried = System.Threading.Volatile.Read(ref _abandoned)?.Heard?.Edges;
            var heard = System.Threading.Volatile.Read(ref _heardNow)?.WithEdges(carried ?? Edges.Snapshot());
            if (heard == null)
            {
                return null;
            }
            var mark = Guid.NewGuid().ToString("N");
            _routesToKeep.Enqueue(mark);
            return heard.WithDelays(DelaysOfKnownCraft(heard)).Marked(mark);
        }

        /// <summary>The measured delays of each craft a centre still holds a state of. Any thread.</summary>
        private IReadOnlyDictionary<string, IReadOnlyDictionary<string, double>> DelaysOfKnownCraft(HeardSnapshot heard)
        {
            var known = new HashSet<string>(StringComparer.Ordinal);
            foreach (var centre in heard.Centres)
            {
                foreach (var state in centre.States)
                {
                    known.Add(CraftStateRecorder.GuidOf(state.Id));
                }
            }
            var kept = new Dictionary<string, IReadOnlyDictionary<string, double>>(StringComparer.Ordinal);
            foreach (var centre in _craftHost!.MeasuredDelays())
            {
                var byCraft = new Dictionary<string, double>(StringComparer.Ordinal);
                foreach (var row in centre.Value)
                {
                    if (known.Contains(row.Key))
                    {
                        byCraft[row.Key] = row.Value;
                    }
                }
                if (byCraft.Count > 0)
                {
                    kept[centre.Key] = byCraft;
                }
            }
            return kept;
        }

        /// <summary>Main thread: each craft's <c>trackingStation.catalog</c> entry as the game shows it now, by node id, or null when the game lists no craft at all.</summary>
        private static IReadOnlyDictionary<string, IReadOnlyDictionary<string, object?>>? RosterOf(KspSnapshot snapshot, Kernel? kernel)
        {
            if (!(SystemViewProvider.BuildTrackingStationCatalog(snapshot) is IDictionary<string, object?> built)
                || !built.TryGetValue("entries", out var list)
                || !(list is IEnumerable<object?> entries))
            {
                return null;
            }
            var cameras = CraftCameraParts.Providers(kernel);
            var roster = new Dictionary<string, Dictionary<string, object?>>(StringComparer.Ordinal);
            foreach (var entry in entries)
            {
                if (entry is Dictionary<string, object?> listed && listed.TryGetValue("vesselId", out var id) && id is string vesselId)
                {
                    if (cameras.Count > 0)
                    {
                        listed[CraftCameraParts.Fact] = CraftCameraParts.Said(cameras, vesselId);
                    }
                    roster[CraftStateRecorder.VesselPrefix + vesselId] = listed;
                }
            }
            CraftOutside.List(snapshot, roster);
            var read = new Dictionary<string, IReadOnlyDictionary<string, object?>>(roster.Count, StringComparer.Ordinal);
            foreach (var craft in roster)
            {
                read[craft.Key] = craft.Value;
            }
            return read;
        }

        /// <summary>The next instant a silent craft in each centre's catalog becomes overdue there, by centre. Courier thread only.</summary>
        private readonly Dictionary<string, double> _catalogDueAt = new Dictionary<string, double>(StringComparer.Ordinal);

        /// <summary>
        /// Sends each planning centre its catalog, as it knows each object: when
        /// news has reached it since it was last sent one, when a silent craft
        /// in it has become overdue, and at once where a session has just sat
        /// down.
        /// </summary>
        private void PublishCatalogs(Looked looked, IReadOnlyCollection<string> planning)
        {
            TakeDismissals();
            if (!_host!.IsAnyTopicSubscribed(CatalogTopic))
            {
                _vesselsAsked.Clear();
                _vesselsNews.Clear();
                _catalogDueAt.Clear();
                return;
            }
            var sent = 0;
            var cameraParts = 0;
            List<string>? unserved = null;
            foreach (var centre in planning)
            {
                var news = _hearing!.NewsAt(centre) + _hearing.ContactNewsAt(centre);
                var due = _catalogDueAt.TryGetValue(centre, out var dueAt) && looked.Ut >= dueAt;
                var keyframe = _keyframes.Due(CatalogTopic, centre, looked.Ut, SignalKeyframeIntervalUt);
                if (!_vesselsAsked.Contains(centre) && !due && !keyframe && _vesselsNews.TryGetValue(centre, out var told) && told == news)
                {
                    continue;
                }
                _vesselsNews[centre] = news;
                _catalogDueAt.Remove(centre);
                var heard = new List<CraftState>(_hearing.HeardAt(centre));
                heard.Sort((a, b) => string.CompareOrdinal(a.Id, b.Id));
                var entries = new List<object?>(heard.Count);
                foreach (var state in heard)
                {
                    var end = state.Exists ? null : _hearing.EndAt(centre, state.Id);
                    if (state.Roster == null || (!state.Exists && !ListedAsEnded(centre, state, end)))
                    {
                        continue;
                    }
                    // Every screen of the craft being flown says it is lost from its entry here, so that one stays.
                    if (state.Id != looked.ActiveCraft && _hearing.LostAt(centre, state.Id) && _hearing.DismissedAt(centre, state.Id))
                    {
                        continue;
                    }
                    var entry = new Dictionary<string, object?>(state.Roster.Count);
                    foreach (var fact in state.Roster)
                    {
                        // Who is outside goes out on its own topic, from what the craft itself said.
                        if (fact.Key != CraftOutside.Fact)
                        {
                            entry[fact.Key] = fact.Value;
                        }
                    }
                    /*
                     * The link is the craft's own report as it has reached this
                     * centre, and unknown until one has. The listing's own value is
                     * never shown: a listing is not read again for a link change,
                     * so it holds whatever the craft first reported. A craft this
                     * centre knows has ended has no link, whatever it last said.
                     */
                    entry["commsConnected"] = NeverConnected(state.Roster) ? null : end.HasValue ? false : _hearing.LinkAt(centre, state.Id);
                    var place = _hearing.PlaceAt(centre, state.Id);
                    entry["placeSource"] = place.HasValue ? (int)place.Value.Source : (int?)null;
                    entry["placeAsOfUt"] = place?.AsOfUt;
                    var noRadio = NeverConnected(state.Roster);
                    (CatalogContact? State, double? LastContactUt, double? ExpectedReturnUt, double? OverdueAfterUt, double? DeclaredLostUt) contact =
                        noRadio ? default : CatalogContactOf(centre, state.Id, looked.Ut);
                    entry["contact"] = contact.State.HasValue ? (int)contact.State.Value : (int?)null;
                    entry["lastContactUt"] = contact.LastContactUt;
                    entry["expectedReturnUt"] = contact.ExpectedReturnUt;
                    entry["overdueAfterUt"] = contact.OverdueAfterUt;
                    entry["declaredLostUt"] = contact.DeclaredLostUt;
                    // A route is only a route while the link it carries stands, as this centre knows it.
                    var linked = entry["commsConnected"] is true && (!contact.State.HasValue || contact.State == CatalogContact.InContact);
                    entry.TryGetValue(CraftRoute.Fact, out var hops);
                    entry[CraftRoute.Fact] = linked ? hops : null;
                    entry["crew"] = noRadio ? null : CrewOf(contact.State, end?.Source, end?.End, entry.TryGetValue("crewCount", out var crewCount) ? crewCount : null);
                    entry["endSource"] = end.HasValue ? (int)end.Value.Source : (int?)null;
                    entry["endedUt"] = end?.Ut;
                    entry["endKind"] = end.HasValue ? (int)(end.Value.End == CraftEnd.Terminated ? CatalogEnd.Terminated : CatalogEnd.Destroyed) : (int?)null;
                    var endCrew = end?.End == CraftEnd.Terminated ? _hearing.EndCrewAt(centre, state.Id) : null;
                    entry["crewDead"] = endCrew?.Dead;
                    entry["crewMissing"] = endCrew?.Missing;
                    // An entry that does not name the fact says nothing of it, which goes out as null like any other unsaid fact.
                    entry.TryGetValue(CraftCameraParts.Fact, out var cameras);
                    entry[CraftCameraParts.Fact] = cameras;
                    cameraParts += (cameras as System.Collections.ICollection)?.Count ?? 0;
                    if (contact.State == CatalogContact.Silent && contact.OverdueAfterUt is double overdueAt
                        && (!_catalogDueAt.TryGetValue(centre, out var soonest) || overdueAt < soonest))
                    {
                        _catalogDueAt[centre] = overdueAt;
                    }
                    entries.Add(entry);
                }
                if (looked.VesselsUnread && entries.Count == 0)
                {
                    // The game still holds its craft where its list cannot be read, so a centre that heard of none has nothing to say, which is not a list of none. Its news is forgotten and its ask kept, so the catalog goes once the list is readable.
                    _vesselsNews.Remove(centre);
                    if (_vesselsAsked.Contains(centre))
                    {
                        (unserved ??= new List<string>()).Add(centre);
                    }
                    continue;
                }
                _streams!.PublishAddressedTo(
                    CatalogTopic, new Dictionary<string, object?> { ["entries"] = entries }, looked.Ut, ToItself(centre));
                _keyframes.Said(CatalogTopic, centre, looked.Ut);
                sent++;
            }
            ForgetAsks(_vesselsAsked, planning);
            if (unserved != null)
            {
                foreach (var centre in unserved)
                {
                    _vesselsAsked.Add(centre);
                }
            }
            CatalogFramesBudget.Record(sent, looked.Ut);
            CatalogCameraPartsBudget.Record(cameraParts, looked.Ut);
        }

        /// <summary>The centres whose sessions have just asked who is outside. Courier thread only.</summary>
        private readonly HashSet<string> _outsideAsked = new HashSet<string>(StringComparer.Ordinal);

        /// <summary>
        /// What each centre was last sent of the kerbals outside, and what it
        /// was made from: the centre's news count and what the game had loaded.
        /// Courier thread only.
        /// </summary>
        private readonly Dictionary<string, (long News, string Loaded, string Said)> _outsideSent =
            new Dictionary<string, (long News, string Loaded, string Said)>(StringComparer.Ordinal);

        /// <summary>
        /// Sends each planning centre the kerbals it has heard are outside a
        /// craft: when that changes, and at once where a session has just sat
        /// down. A centre that has heard no craft say who is outside is sent
        /// nothing, since that is not a list of nobody, and its ask is kept.
        /// </summary>
        private void PublishOutside(Looked looked, IReadOnlyCollection<string> planning)
        {
            const string topic = VesselViewProvider.EvaCrewTopic;
            if (!_host!.IsAnyTopicSubscribed(topic))
            {
                _outsideAsked.Clear();
                _outsideSent.Clear();
                return;
            }
            var loaded = CraftOutside.LoadedNow(looked.ActiveCraft, looked.InRange, looked.KerbalsOnRails);
            var sent = 0;
            foreach (var centre in planning)
            {
                var asked = _outsideAsked.Contains(centre) || _keyframes.Due(topic, centre, looked.Ut, SignalKeyframeIntervalUt);
                var news = _hearing!.NewsAt(centre);
                var before = _outsideSent.TryGetValue(centre, out var last);
                if (!asked && before && last.News == news && last.Loaded == loaded.Key)
                {
                    continue;
                }
                var known = CraftOutside.KnownFrom(_hearing.SaidAt(centre), id => _hearing.EndAt(centre, id) != null, loaded);
                if (known == null)
                {
                    continue;
                }
                var said = CraftOutside.Key(known);
                _outsideSent[centre] = (news, loaded.Key, said);
                if (!asked && before && last.Said == said)
                {
                    continue;
                }
                _streams!.PublishAddressedTo(topic, VesselViewProvider.ToWire(known), looked.Ut, ToItself(centre));
                _keyframes.Said(topic, centre, looked.Ut);
                _outsideAsked.Remove(centre);
                sent++;
            }
            OutsideFramesBudget.Record(sent, looked.Ut);
        }

        /// <summary>What a centre with <paramref name="contact"/> knows of a craft's crew of <paramref name="crewCount"/>, and of a destroyed one's crew by how it learned of the end: see <see cref="CatalogEntry.Crew"/>.</summary>
        private static int? CrewOf(CatalogContact? contact, RosterPlaceSource? endSource, CraftEnd? end, object? crewCount)
        {
            if (!(crewCount is int aboard) || aboard <= 0 || contact == null)
            {
                return null;
            }
            var crew = contact switch
            {
                CatalogContact.InContact => CatalogCrew.Known,
                CatalogContact.Lost => CatalogCrew.PresumedLost,
                CatalogContact.Gone => endSource == RosterPlaceSource.Heard || end == CraftEnd.Terminated ? CatalogCrew.Lost : CatalogCrew.PresumedLost,
                _ => CatalogCrew.Unknown,
            };
            return (int)crew;
        }

        /// <summary>The kinds of object a centre lists after their end: craft someone flew. Debris, flags, asteroids, kerbals on EVA and deployed science leave when they go.</summary>
        private static readonly HashSet<int> ListedAfterTheirEnd = new HashSet<int>
        {
            (int)VesselType.Ship, (int)VesselType.Station, (int)VesselType.Lander, (int)VesselType.Probe,
            (int)VesselType.Rover, (int)VesselType.Base, (int)VesselType.Relay,
        };

        /// <summary>Whether a centre still lists an object of this kind, as the game names it, after its end.</summary>
        public static bool ListedAfterItsEnd(string gameVesselType) =>
            ListedAfterTheirEnd.Contains((int)SharedMappers.ParseVesselType(gameVesselType));

        /// <summary>
        /// Whether a craft <paramref name="centre"/> knows has gone stays in its
        /// catalog: one destroyed, of a kind someone flew, until the player
        /// dismisses it. A recovered craft and one docked into another leave.
        /// </summary>
        private bool ListedAsEnded(string centre, CraftState state, (RosterPlaceSource Source, double Ut, CraftEnd End)? end) =>
            (end?.End == CraftEnd.Destroyed || end?.End == CraftEnd.Terminated)
            && state.Roster != null
            && state.Roster.TryGetValue("vesselType", out var type) && type is int kind && ListedAfterTheirEnd.Contains(kind)
            && !_hearing!.DismissedAt(centre, state.Id);

        /// <summary>Dismissals sent since the catalogs were last published, each a centre and a craft's node id. Any thread.</summary>
        private readonly System.Collections.Concurrent.ConcurrentQueue<(string Centre, string NodeId)> _dismissals =
            new System.Collections.Concurrent.ConcurrentQueue<(string, string)>();

        /// <summary>
        /// Takes the ended or lost craft off the catalog of the centre the command came
        /// from, on the next pass: see <see cref="TrackingStationDismissArgs"/>.
        /// Any thread.
        /// </summary>
        public CommandResult Dismiss(TrackingStationDismissArgs? args, string vantage)
        {
            if (args == null || string.IsNullOrEmpty(args.VesselId))
            {
                return CommandResult.Fail(CommandErrorCode.Range, "name the craft to dismiss");
            }
            _dismissals.Enqueue((vantage, CraftStateRecorder.VesselPrefix + args.VesselId));
            return CommandResult.Ok();
        }

        /// <summary>Applies each dismissal sent since the last pass. One for a craft the centre knows neither an end nor a loss of changes nothing. Courier thread.</summary>
        private void TakeDismissals()
        {
            while (_dismissals.TryDequeue(out var dismissal))
            {
                _hearing?.Dismiss(dismissal.Centre, dismissal.NodeId);
            }
        }

        /// <summary>Whether the listed craft is a kind CommNet never gives a connection, whose link is unknown on every sample.</summary>
        private static bool NeverConnected(IReadOnlyDictionary<string, object?> listing) =>
            listing.TryGetValue("vesselType", out var type) && type is int kind
            && (kind == (int)VesselType.Debris || kind == (int)VesselType.SpaceObject || kind == (int)VesselType.Unknown);

        /// <summary>
        /// What <paramref name="centre"/> knows of its contact with the craft at
        /// <paramref name="nowUt"/>: see <see cref="CatalogEntry.Contact"/>.
        ///
        /// <para>The ground's expected return is in the craft's own time, and
        /// is shown on the centre's clock: the light of a craft heard again then
        /// reaches the centre one of its delays later, so a craft is overdue
        /// only once that has passed too. A crewed centre is given no expected
        /// return, since the ground's geometry predicts its own line to the
        /// craft and not the centre's.</para>
        /// </summary>
        private (CatalogContact? State, double? LastContactUt, double? ExpectedReturnUt, double? OverdueAfterUt, double? DeclaredLostUt) CatalogContactOf(
            string centre, string nodeId, double nowUt)
        {
            var verdict = _hearing!.VerdictAt(centre, nodeId);
            var declaredLostUt = verdict?.DeclaredLostUt;
            var contact = _hearing.ContactAt(centre, nodeId);
            if (contact == null)
            {
                return (null, null, null, null, declaredLostUt);
            }
            var last = contact.Value.LastContactUt;
            switch (contact.Value.State)
            {
                case CentreContactState.Gone:
                    return (CatalogContact.Gone, last, null, null, declaredLostUt);
                case CentreContactState.InContact:
                    return (CatalogContact.InContact, last, null, null, declaredLostUt);
            }
            if (verdict?.State == HomeVerdictState.Lost)
            {
                return (CatalogContact.Lost, last, null, null, declaredLostUt);
            }
            var forecast = _hearing.ForecastAt(centre, nodeId);
            if (centre.StartsWith(CraftStateRecorder.VesselPrefix, StringComparison.Ordinal) || forecast?.PredictedReacquisitionUt is not double predicted)
            {
                return (CatalogContact.Silent, last, null, null, declaredLostUt);
            }
            var delay = _audience!.LastDelaySeconds(nodeId.Substring(CraftStateRecorder.VesselPrefix.Length), centre);
            var expected = predicted + delay;
            var overdueAfter = expected + (forecast.PredictionGraceSec ?? 0.0);
            return (nowUt > overdueAfter ? CatalogContact.Overdue : CatalogContact.Silent, last, expected, overdueAfter, declaredLostUt);
        }

        /// <summary>Keeps the ground the next plans are made over, and counts each time the stations or the bodies' sizes change.</summary>
        private void NoteGround(Looked looked)
        {
            var drift = 0.0;
            var change = _ground == null ? "first" : GroundChange(_ground, _stations, looked.Ground, looked.Stations, out drift);
            _stationDriftMaxMeters = Math.Max(_stationDriftMaxMeters, drift);
            if (change != null)
            {
                _groundVersion++;
                _lastGroundChange = change;
                CountReplanReason("ground." + change);
            }
            _ground = looked.Ground;
            _stations = looked.Stations;
        }

        /// <summary>
        /// What differs between two grounds (<c>bodies</c>, <c>frame</c>, <c>stations</c>,
        /// <c>radius</c> or <c>station</c>), or null when they are the same, and the
        /// farthest any station was read from where it was read last, in metres.
        ///
        /// <para>A ground station stands still on its body, so where it is read is
        /// no part of the ground: a station read from the live game lands more than a
        /// kilometre from its last reading on every look while the craft is in orbit,
        /// so treating that as a change would plan again on every look. Only a station
        /// that appears, goes, or stands on another body changes the ground.</para>
        /// </summary>
        private static string? GroundChange(
            PlanGround was, IReadOnlyList<ContactGameNode> wasStations, PlanGround now, IReadOnlyList<ContactGameNode> nowStations,
            out double stationDriftMeters)
        {
            stationDriftMeters = 0.0;
            if (was.Bodies.Count != now.Bodies.Count)
            {
                return "bodies";
            }
            if (was.FrameBodyIndex != now.FrameBodyIndex)
            {
                return "frame";
            }
            if (wasStations.Count != nowStations.Count)
            {
                return "stations";
            }
            for (var i = 0; i < now.Bodies.Count; i++)
            {
                if (was.OccludingRadius(i) != now.OccludingRadius(i))
                {
                    return "radius";
                }
            }
            for (var i = 0; i < nowStations.Count; i++)
            {
                var a = wasStations[i];
                var b = nowStations[i];
                if (a.Id != b.Id || a.BodyIndex != b.BodyIndex)
                {
                    return "station";
                }
                if (a.Surface != null && b.Surface != null)
                {
                    stationDriftMeters = Math.Max(stationDriftMeters, (a.Surface.Value.PositionAt(0.0) - b.Surface.Value.PositionAt(0.0)).Magnitude());
                }
            }
            return null;
        }

        private void TakeFinished(double ut)
        {
            if (!_runner.TryTake(out var finished) || finished == null)
            {
                return;
            }
            _lastFailure = null;
            foreach (var entry in finished)
            {
                foreach (var defect in entry.Value.Defects)
                {
                    if (_reportedDefects.Add(defect))
                    {
                        _warn("contact plan: " + defect + "; the pair is planned on range alone");
                    }
                }

                // A plan from after this instant belongs to a timeline the game
                // has left, by a revert or a load; the next round replaces it.
                if (!_offered.TryGetValue(entry.Key, out var from) || entry.Value.FromUt > ut)
                {
                    continue;
                }
                // Only a plan that predicts different contacts is a change a held
                // message needs to hear of: a round that finds the same windows
                // further on leaves what was excluded after a catch excluded.
                // After a reset the first plan of a centre is judged against the one it replaced,
                // so a load that finds the same contacts changes nothing a held message was excluded under.
                if (!_plans.TryGetValue(entry.Key, out var before) && _plansBeforeReset.TryGetValue(entry.Key, out var beforeReset))
                {
                    before = beforeReset;
                }
                _plansBeforeReset.Remove(entry.Key);
                var changed = before == null || !before.SameContactsAs(entry.Value, SameContactToleranceSeconds);
                _plans[entry.Key] = entry.Value;
                _planned[entry.Key] = from;
                _unsettled[entry.Key] = from.Request.Unsettled;
                _unpublished.Add(entry.Key);
                if (changed)
                {
                    System.Threading.Interlocked.Increment(ref _plansVersion);
                }
            }
        }

        /// <summary>Drops the plan of a centre nobody is planning for any more.</summary>
        private void Forget(IReadOnlyCollection<string> planning)
        {
            foreach (var centre in new List<string>(_plans.Keys))
            {
                if (!Has(planning, centre))
                {
                    _plans.Remove(centre);
                    _planned.Remove(centre);
                    _nextLossMemo.Remove(centre);
                    _unsettled.Remove(centre);
                    _pathShapes.Remove(centre);
                    _radioSent.Remove(centre);
                    _signalSent.Remove(centre);
                    _signalSentAt.Remove(centre);
                    _believed.Forget(centre);
                    System.Threading.Interlocked.Increment(ref _plansVersion);
                }
            }
        }

        private void StartDue(IReadOnlyCollection<string> planning, double ut)
        {
            if (_runner.Running || _ground == null || _hearing == null)
            {
                return;
            }
            var requests = new Dictionary<string, ContactPlanRequest>(StringComparer.Ordinal);
            var offered = new Dictionary<string, Planned>(StringComparer.Ordinal);
            foreach (var centre in planning)
            {
                var request = Due(centre, ut);
                if (request == null)
                {
                    continue;
                }
                requests[centre] = request;
                offered[centre] = new Planned(_hearing.NewsAt(centre), _groundVersion, ut, request);
            }
            if (requests.Count == 0)
            {
                return;
            }

            _offered = offered;
            if (_runner.Offer(requests, _hearing.EverythingHeard(), Failed, _planInline))
            {
                PlansStartedBudget.Record(requests.Count, ut);
            }
        }

        /// <summary>
        /// The plan to make for <paramref name="centre"/> now, or null while the
        /// one it has still stands. It is planned for when it has no plan, when
        /// the clock went back, when half its horizon has passed, when the ground
        /// changed, and when news has reached it that changes what would be
        /// planned: at once for a craft arriving or leaving, and once the drift
        /// interval has passed for one whose orbit moved.
        ///
        /// <para>News that changes nothing starts no plan, so a craft read again
        /// with the same orbit and the same links is not something a centre's
        /// screen can see happen.</para>
        /// </summary>
        private ContactPlanRequest? Due(string centre, double ut)
        {
            var heard = _hearing!.HeardAt(centre);
            var always = !_planned.TryGetValue(centre, out var planned) ? "noPlan"
                : ut < planned.FromUt ? "rewind"
                : ut >= planned.FromUt + (ContactPlanSchedule.HorizonSeconds / 2.0) ? "halfHorizon"
                : planned.Ground != _groundVersion ? "ground"
                : null;
            if (always != null)
            {
                CountReplanReason(always);
                return ReckonedPlan.Request(heard, _ground!, ut, ContactPlanSchedule.HorizonSeconds);
            }
            var news = _hearing.NewsAt(centre);
            if (planned!.News == news)
            {
                return null;
            }
            var request = ReckonedPlan.Request(heard, _ground!, ut, ContactPlanSchedule.HorizonSeconds);
            if (request.Matches(planned.Request))
            {
                planned.News = news;
                return null;
            }
            if (request.Nodes.Count != planned.Request.Nodes.Count)
            {
                CountReplanReason("nodes");
                return request;
            }
            if (ContactPlanSchedule.NewsOfACraftInTheAir(heard, request, planned.Request))
            {
                CountReplanReason("air");
                return request;
            }
            if (ut >= planned.FromUt + ContactPlanSchedule.MinDriftReplanSeconds)
            {
                CountReplanReason("drift");
                return request;
            }
            return null;
        }

        /// <summary>
        /// A round that threw is forgotten, so the next look plans again rather
        /// than waiting out half a horizon on plans that never published.
        /// </summary>
        private void Failed(Exception ex)
        {
            _lastFailure = ex.GetType().Name + ": " + ex.Message;
            _warn("contact plan failed: " + ex);
        }

        /// <summary>Sends each centre whose plan has changed, or where a session has just sat down, its own plan.</summary>
        private void PublishPlans(double ut)
        {
            foreach (var centre in _unpublished)
            {
                if (_plans.TryGetValue(centre, out var plan))
                {
                    _unsettled.TryGetValue(centre, out var unsettled);
                    _streams!.PublishAddressedTo(ContactsTopic, ContactPlanWire.ToPayload(plan, unsettled), ut, ToItself(centre));
                    _keyframes.Said(ContactsTopic, centre, ut);
                }
            }
            _unpublished.Clear();
        }

        /// <summary>
        /// The active craft as <paramref name="centre"/> knows it: null once the centre knows
        /// that craft has ended. The game keeps a wreck as its active craft until the player
        /// leaves the scene, and a centre its end has not reached still has the craft.
        /// </summary>
        private string? ActiveCraftAt(Looked looked, string centre) =>
            looked.ActiveCraft != null && _hearing!.EndAt(centre, looked.ActiveCraft) == null ? looked.ActiveCraft : null;

        /// <summary>
        /// Plans each centre's routes for now from that centre's own plan, and
        /// sends them to it: every planning centre once a second, and at once a
        /// centre where a session has just sat down.
        /// </summary>
        private void PublishRoutes(Looked looked, IReadOnlyCollection<string> planning)
        {
            if (looked.ActiveCraft == null || !_host!.IsAnyTopicSubscribed(RouteTopic))
            {
                _routesAsked.Clear();
                return;
            }
            var rows = 0;
            foreach (var centre in planning)
            {
                if (!looked.RoutesDue && !_routesAsked.Contains(centre))
                {
                    continue;
                }
                var active = ActiveCraftAt(looked, centre);
                if (active == null)
                {
                    _streams!.PublishAddressedTo(RouteTopic, new CommsRoutes(), looked.Ut, ToItself(centre));
                    continue;
                }
                if (!_plans.TryGetValue(centre, out var plan) || looked.Ut < plan.FromUt)
                {
                    continue;
                }
                var routes = ContactRouting.RoutesFor(
                    plan, active, new[] { centre }, looked.Ut, _audience!.LightFactor(), _audience.HomeCentre(), StationIds(), _audience.DishRouting());
                var heardCut = HeardCut(centre, _hearing!.RadioAt(centre, active));
                if (heardCut)
                {
                    routes = ContactRouting.NoneLive(routes);
                }
                if (!heardCut && _receivedRoutes.OpenSeconds(centre, active) is double gameSeconds)
                {
                    routes = ContactRouting.WithGameRoute(routes, gameSeconds);
                }
                rows += routes.Routes.Count;
                _streams!.PublishAddressedTo(RouteTopic, routes, looked.Ut, ToItself(centre));
            }
            _routesAsked.Clear();
            RouteRowsBudget.Record(rows, looked.Ut);
        }

        /// <summary>
        /// Sends each planning centre the instant its own plan next has no open
        /// route to the active craft. A figure that has not changed is sent
        /// again only on its keyframe interval and to a session that has just
        /// sat down.
        /// </summary>
        private void PublishNextLoss(Looked looked, IReadOnlyCollection<string> planning)
        {
            if (!_host!.IsAnyTopicSubscribed(NextLossTopic))
            {
                _nextLossAsked.Clear();
                return;
            }
            IReadOnlyCollection<string>? stations = null;
            var home = _audience!.HomeCentre();
            foreach (var centre in planning)
            {
                if (!looked.RoutesDue && !_nextLossAsked.Contains(centre))
                {
                    continue;
                }
                _plans.TryGetValue(centre, out var plan);
                _unsettled.TryGetValue(centre, out var unsettled);
                stations ??= StationIds();
                var active = ActiveCraftAt(looked, centre);
                var heard = active == null ? null : _hearing!.RadioAt(centre, active);
                if (!_nextLossMemo.TryGetValue(centre, out var memo))
                {
                    memo = new ContactLossMemo();
                    _nextLossMemo[centre] = memo;
                }
                var figure = memo.Next(plan, active, centre, home, stations, looked.Ut, unsettled, heard?.Connected);
                var changed = !_nextLossSent.TryGetValue(centre, out var sent) || !SameLoss(sent, figure);
                if (!changed && !_nextLossAsked.Contains(centre)
                    && !_keyframes.Due(NextLossTopic, centre, looked.Ut, PlanKeyframeIntervalUt))
                {
                    continue;
                }
                _nextLossSent[centre] = figure;
                _streams!.PublishAddressedTo(NextLossTopic, figure, looked.Ut, ToItself(centre));
                _keyframes.Said(NextLossTopic, centre, looked.Ut);
            }
            ForgetAsks(_nextLossAsked, planning);
        }

        /// <summary>The delay the active craft's readings are reaching a centre by, while the centre has yet to learn the route they take.</summary>
        private sealed class ArrivingReadings
        {
            public ArrivingReadings(string craft) => Craft = craft;

            public string Craft { get; }

            public double? Seconds { get; set; }

            public bool Sent { get; set; }
        }

        private readonly Dictionary<string, ArrivingReadings> _arriving = new Dictionary<string, ArrivingReadings>(StringComparer.Ordinal);

        /// <summary>
        /// The delay the active craft's readings are reaching <paramref name="centre"/>
        /// by, for a centre no route of the craft's has reached, or null where
        /// none of them is arriving.
        ///
        /// <para>A craft just switched to has been sending all along, so the
        /// centre knows its delay from the readings it already has. The route
        /// itself is still learned one delay after the switch, and only the
        /// figure is stated until then. A craft the game has no route from is
        /// still heard until the last reading it sent over one has landed.</para>
        /// </summary>
        private ArrivingReadings? ArrivingDelay(Looked looked, string centre, bool awaitingRoute, bool cut)
        {
            var stillHeard = awaitingRoute || _receivedRoutes.FirstRouteCrossing(centre) || _audience!.HasNoRouteToActiveCraft(centre);
            if (!stillHeard || (cut && !awaitingRoute) || _receivedRoutes.Lost(centre))
            {
                _arriving.Remove(centre);
                return null;
            }
            var craft = looked.ActiveCraft!;
            var first = !_arriving.TryGetValue(centre, out var held) || held.Craft != craft;
            if (first)
            {
                held = new ArrivingReadings(craft);
                _arriving[centre] = held;
            }
            if (first || looked.RoutesDue || _pathsAsked[DelayTopic].Contains(centre))
            {
                held!.Seconds = _audience!.ActiveCraftArrivingSeconds(CraftStateRecorder.GuidOf(craft), centre);
            }
            return held!.Seconds == null ? null : held;
        }

        private bool PathDue(string topic, string centre, double ut) => _keyframes.Due(topic, centre, ut, SignalKeyframeIntervalUt);

        /// <summary>Drops the asks of the centres a pass visited, keeping those of a centre it did not reach so they are served when it is.</summary>
        private static void ForgetAsks(HashSet<string> asked, IReadOnlyCollection<string> visited)
        {
            if (asked.Count == 0)
            {
                return;
            }
            foreach (var centre in visited)
            {
                asked.Remove(centre);
            }
        }

        private static bool SameLoss(CommsNextLoss a, CommsNextLoss b) =>
            a.Basis == b.Basis
            && a.LowConfidence == b.LowConfidence
            && a.Ut == b.Ut
            && a.NextAcquisitionUt == b.NextAcquisitionUt
            && a.CoveredToUt == b.CoveredToUt;

        /// <summary>
        /// The path a centre is told its delay over while delay is switched off.
        /// With no network modelled there is none. Between one plan and the next,
        /// with the craft not routed by the game, it is the path the centre last
        /// believed, as its signal reading is; otherwise it is worked out from the
        /// game's route or the plan.
        /// </summary>
        internal static CommsPath? DelayOffPath(bool modelled, bool betweenPlans, CommsPath? believed, Func<CommsPath?> worked)
        {
            if (!modelled)
            {
                return null;
            }

            return betweenPlans ? believed : worked();
        }

        /// <summary>
        /// Sends each planning centre the active craft's path: every centre once a second, and at once a centre where a session
        /// has just sat down. The hop lengths move with the craft, so the path is
        /// sent each time; the network and the terminus are sent when the path
        /// names different nodes, and to a session that has just sat down.
        ///
        /// <para>A centre the game routes the craft's samples to is sent that
        /// route and its signal delay, the very hops the delay ledger times the
        /// samples by, so the figure is the delay of what arrives. Any other
        /// centre is sent the path its own plan has.</para>
        ///
        /// <para>A centre with no plan yet and no game route is sent nothing
        /// while there is a craft to have a path: it has no belief to state,
        /// which is not the same as believing there is no path.</para>
        /// </summary>
        private void PublishPaths(Looked looked, IReadOnlyCollection<string> planning)
        {
            var frames = 0;
            var home = _audience!.HomeCentre();
            var lightFactor = _audience.LightFactor();
            var modelled = _audience.NetworkModelled();
            // A path that has gone is still said to be the wreck's, so that a screen can name whose it was.
            var source = looked.ActiveCraft ?? "game";
            NoteOtherCraftRoutes(looked, planning, lightFactor);
            List<string>? waiting = null;
            foreach (var centre in planning)
            {
                var active = ActiveCraftAt(looked, centre);
                var radio = active == null ? null : _hearing!.RadioAt(centre, active);
                var radioNews = radio != null && (!_radioSent.TryGetValue(centre, out var sent) || !ReferenceEquals(sent, radio));
                if (radio != null)
                {
                    _radioSent[centre] = radio;
                }
                _plans.TryGetValue(centre, out var plan);
                if (plan != null && looked.Ut < plan.FromUt)
                {
                    plan = null;
                }
                var placedNow = active == null ? null : (_routes as CommandCentres.IPlacedRouteHost)?.ActivePlacedRoute(centre);
                var gameRoute = active == null
                    ? null
                    : _receivedRoutes.Note(centre, active, looked.Ut, placedNow?.Hops ?? _routes?.ActiveVesselRoute(centre), lightFactor, placedNow, looked.Radio != null, looked.LinksSettling);
                var ended = active == null && looked.ActiveCraft != null;
                var cut = ended || (gameRoute == null && (HeardCut(centre, radio) || LostRoute(centre, radio)));
                // The game's route is known to the centre only once the first sample over it lands; until then the plan's path would state a belief the centre does not have.
                var awaitingRoute = active != null && gameRoute == null && _receivedRoutes.AwaitingFirst(centre);
                // A delay that is switched off, or a save with no network to cross, is a setting and not a distance: it needs no plan to state. Where delay is merely off, a craft the centre believes has no path still has none.
                var measured = modelled && lightFactor > 0.0;
                if (!measured && _host!.IsAnyTopicSubscribed(DelayTopic) && (looked.RoutesDue || _pathsAsked[DelayTopic].Contains(centre)))
                {
                    var offHeard = _hearing!.HeardAt(centre);
                    var offPath = DelayOffPath(
                        modelled,
                        plan == null && active != null && gameRoute == null,
                        _believed.Of(centre, source)?.Path,
                        () => gameRoute != null
                            ? CentrePath.Taken(gameRoute, active!, _stations, id => NameOf(offHeard, id), looked.Ut).Path
                            : cut ? CentrePath.None(looked.ActiveCraft).Path
                            : CentrePath.For(plan, active, centre, centre == home, _stations, id => NameOf(offHeard, id), looked.Ut, lightFactor).Path);
                    _streams!.PublishAddressedTo(DelayTopic, CentreDelay.NotMeasured(modelled, offPath, source), looked.Ut, ToItself(centre));
                    frames++;
                }
                var arriving = active != null && gameRoute == null && measured && _routes != null
                    ? ArrivingDelay(looked, centre, awaitingRoute, cut)
                    : null;
                if (((plan == null || awaitingRoute) && active != null && gameRoute == null) || arriving != null)
                {
                    if (arriving != null && _host!.IsAnyTopicSubscribed(DelayTopic) && (!arriving.Sent || looked.RoutesDue || _pathsAsked[DelayTopic].Contains(centre)))
                    {
                        _streams!.PublishAddressedTo(DelayTopic, CentreDelay.OfArrivingReadings(arriving.Seconds!.Value, source), looked.Ut, ToItself(centre));
                        _keyframes.Said(DelayTopic, centre, looked.Ut);
                        _pathsAsked[DelayTopic].Remove(centre);
                        arriving.Sent = true;
                        frames++;
                    }
                    // Between one plan and the next the centre believes what it last believed.
                    frames += PublishSignal(looked, centre, _believed.Of(centre, active), radio);
                    (waiting ??= new List<string>()).Add(centre);
                    continue;
                }
                var asked = false;
                foreach (var topic in PathTopics)
                {
                    asked |= _pathsAsked[topic].Contains(centre);
                }
                var keyframeDue = PathDue(PathTopic, centre, looked.Ut) || PathDue(NetworkTopic, centre, looked.Ut)
                    || PathDue(CommandCentreTopic, centre, looked.Ut) || PathDue(DelayTopic, centre, looked.Ut);
                if (!looked.RoutesDue && !asked && !radioNews && !keyframeDue)
                {
                    continue;
                }

                var heard = _hearing!.HeardAt(centre);
                var strengths = PathStrengths.For(heard, looked.PathStrength);
                var view = gameRoute != null
                    ? CentrePath.Taken(
                        gameRoute,
                        active!,
                        _stations,
                        id => NameOf(heard, id),
                        looked.Ut,
                        strengths,
                        _receivedRoutes.PlacedOf(centre, active!),
                        plan?.Positions)
                    : cut ? CentrePath.None(looked.ActiveCraft)
                    : CentrePath.For(
                        plan,
                        active,
                        centre,
                        centre == home,
                        _stations,
                        id => NameOf(heard, id),
                        looked.Ut,
                        lightFactor,
                        strengths);
                WithHeardFacts(view.Path, radio);
                if (active != null)
                {
                    _believed.Keep(centre, active, view);
                }
                frames += PublishSignal(looked, centre, view, radio);
                var reshaped = !_pathShapes.TryGetValue(centre, out var shape) || shape != view.Shape;
                _pathShapes[centre] = view.Shape;
                var to = ToItself(centre);
                if (_host!.IsAnyTopicSubscribed(PathTopic) && (reshaped || view.Path.Hops.Count > 0 || _pathsAsked[PathTopic].Contains(centre) || PathDue(PathTopic, centre, looked.Ut)))
                {
                    _streams!.PublishAddressedTo(PathTopic, view.Path, looked.Ut, to);
                    _keyframes.Said(PathTopic, centre, looked.Ut);
                    frames++;
                }
                if (_host.IsAnyTopicSubscribed(NetworkTopic) && (reshaped || _pathsAsked[NetworkTopic].Contains(centre) || PathDue(NetworkTopic, centre, looked.Ut)))
                {
                    _streams!.PublishAddressedTo(NetworkTopic, view.Network, looked.Ut, to);
                    _keyframes.Said(NetworkTopic, centre, looked.Ut);
                    frames++;
                }
                if (_host.IsAnyTopicSubscribed(CommandCentreTopic) && (reshaped || _pathsAsked[CommandCentreTopic].Contains(centre) || PathDue(CommandCentreTopic, centre, looked.Ut)))
                {
                    _streams!.PublishAddressedTo(CommandCentreTopic, view.CommandCentre, looked.Ut, to);
                    _keyframes.Said(CommandCentreTopic, centre, looked.Ut);
                    frames++;
                }
                // The light-time of the very path the centre was just sent, so the two never disagree.
                if (measured && _host.IsAnyTopicSubscribed(DelayTopic) && (reshaped || view.Path.Hops.Count > 0 || _pathsAsked[DelayTopic].Contains(centre) || PathDue(DelayTopic, centre, looked.Ut)))
                {
                    _streams!.PublishAddressedTo(DelayTopic, CentreDelay.Over(view.Path, lightFactor, source), looked.Ut, to);
                    _keyframes.Said(DelayTopic, centre, looked.Ut);
                    frames++;
                }
            }
            foreach (var pair in _pathsAsked)
            {
                // A centre waiting on its first plan keeps its asks for the path figures it was not sent; the signal ones it was served.
                if (waiting == null || pair.Key == SignalTopic || pair.Key == DegradeTopic)
                {
                    pair.Value.Clear();
                    continue;
                }
                var keep = new List<string>();
                foreach (var centre in waiting)
                {
                    if (pair.Value.Contains(centre))
                    {
                        keep.Add(centre);
                    }
                }
                pair.Value.Clear();
                foreach (var centre in keep)
                {
                    pair.Value.Add(centre);
                }
            }
            if (looked.ActiveCraft != null)
            {
                _receivedRoutes.EndLook(looked.LinksSettling);
            }
            PathFramesBudget.Record(frames, looked.Ut);
        }

        /// <summary>
        /// Sends the paths of the craft on screen while the scene cannot be read
        /// yet, from the routes its readings have already arrived over. A craft no
        /// centre has a route of is sent nothing.
        /// </summary>
        private void PublishKnownPaths(Looked looked, IReadOnlyCollection<string> planning)
        {
            var craft = looked.CraftOfUnreadScene;
            if (craft == null || !planning.Any(centre => _receivedRoutes.OpenSeconds(centre, craft) != null))
            {
                return;
            }
            PublishPaths(
                new Looked(looked.Ut, looked.Craft, looked.Ground, looked.Stations, looked.Centres, craft, true, null, looked.Roster, null, looked.InRange)
                {
                    VesselsUnread = true,
                    LinksSettling = true,
                    PathStrength = looked.PathStrength,
                },
                planning);
        }

        /// <summary>
        /// Gives each hop of a centre's path the facts the craft's radio
        /// measured of it, where the newest reading to have reached that
        /// centre was taken over the same hop. A hop of the active route the
        /// centre has heard no reading of keeps what the backend worked out for
        /// it, or nothing where the backend states nothing.
        /// </summary>
        internal static void WithHeardFacts(CommsPath path, ContactRadio? radio)
        {
            if (radio == null)
            {
                return;
            }
            foreach (var hop in path.Hops)
            {
                foreach (var read in radio.Hops)
                {
                    if (read.Extensions != null && read.From == hop.From && read.To == hop.To)
                    {
                        hop.Extensions = read.Extensions;
                    }
                }
            }
        }

        /// <summary>Every ground station's id, as the plans name them.</summary>
        /// <summary>
        /// Whether the newest reading of the active craft's radio to reach
        /// <paramref name="centre"/> says its link home is gone. The game has then
        /// cut the craft whatever the plan's geometry holds, so a centre on the
        /// ground is shown no path open now; what the plan holds for later still
        /// stands. A craft acting as a centre may still be reached over a link of
        /// its own and keeps its plan.
        /// </summary>
        private bool HeardCut(string centre, ContactRadio? radio)
        {
            if (radio == null || radio.Connected)
            {
                return false;
            }
            return IsGroundCentre(centre);
        }

        /// <summary>
        /// Whether a centre on the ground has learned that the game's route
        /// from the active craft to it is gone, and the newest radio reading to
        /// reach it does not say the craft is connected (none has yet, or it
        /// says the link is down). A reading that says connected counts only while
        /// the craft still had a radio to read as the route went: a destroyed craft
        /// never reports its link down, so its last reading would stand for good.
        /// The plan's geometry can still hold an open route then, through another
        /// relay or one the game has cut by occultation or range, and showing it
        /// as the centre's path would give the centre a signal delay no sample is
        /// arriving over. What the plan holds for later stays on <c>comms.route</c>.
        /// </summary>
        private bool LostRoute(string centre, ContactRadio? heard)
        {
            if (_routes == null || !_receivedRoutes.Lost(centre))
            {
                return false;
            }
            if (heard?.Connected == true && !_receivedRoutes.LostWithItsRadio(centre))
            {
                return false;
            }
            return IsGroundCentre(centre);
        }

        private bool IsGroundCentre(string centre)
        {
            if (centre == _audience!.HomeCentre())
            {
                return true;
            }
            foreach (var station in _stations)
            {
                if (station.Id == centre)
                {
                    return true;
                }
            }
            return false;
        }

        private IReadOnlyCollection<string> StationIds()
        {
            var ids = new List<string>(_stations.Count);
            foreach (var station in _stations)
            {
                ids.Add(station.Id);
            }
            return ids;
        }

        /// <summary>Records what the active craft's radio said on this look, when it says something new.</summary>
        private void SayRadio(Looked looked)
        {
            if (_radioCraft != looked.ActiveCraft)
            {
                // Another craft is on screen now, or this is the first look of a timeline.
                // What was said of it before is of another stay on screen, and the next reading is the first of this one.
                _radioCraft = looked.ActiveCraft;
                if (looked.ActiveCraft != null)
                {
                    _radioSaid.Remove(looked.ActiveCraft);
                }
                _radioFirstLook = true;
            }
            var radio = looked.Radio;
            if (radio == null)
            {
                return;
            }
            var firstLook = _radioFirstLook;
            _radioFirstLook = false;
            if (firstLook && !radio.Connected)
            {
                // The game takes a moment to bring a radio up when a craft is put on screen. One look with no link is that, and not a link lost: if the next look still has none, it is said then.
                return;
            }
            if (_radioSaid.TryGetValue(radio.CraftId, out var said) && radio.SaysTheSameAs(said))
            {
                return;
            }
            radio.CapturedUt = looked.Ut;
            _radioSaid[radio.CraftId] = radio;
            _craftHost!.RecordCraftRadio(CraftStateRecorder.GuidOf(radio.CraftId), radio, looked.Ut);
        }

        /// <summary>
        /// Sends <paramref name="centre"/> the strength and grading of the
        /// active craft's link as that centre has it: the radio's own report
        /// where it is of the active route, and what the backend works out for
        /// the active route where it is not. Where the report is of another
        /// route and nothing can be worked out, the report is sent marked as
        /// being of another route. Sent when either
        /// moves by <see cref="ContactRadio.Quantum"/> or changes kind, and at
        /// once where another craft is put on screen or a session has just sat down. A centre with nothing heard
        /// and nothing to work out is sent nothing. Returns how many frames it
        /// sent.
        /// </summary>
        /// <param name="view">The active route, or null when the centre has no plan.</param>
        /// <param name="radio">The newest reading of the craft's radio to have reached the centre, or null.</param>
        private int PublishSignal(Looked looked, string centre, CentrePathView? view, ContactRadio? radio)
        {
            if (looked.ActiveCraft == null)
            {
                return 0;
            }
            var told = CentreSignal.For(view?.Path ?? new CommsPath(), view?.Strength, radio);
            if (told == null)
            {
                return 0;
            }
            var degrade = told.Value.Degrade;
            var measuredPath = told.Value.MeasuredOver == null ? null : MeasuredPath(centre, looked.ActiveCraft, told.Value.MeasuredOver);
            var said = (
                looked.ActiveCraft,
                told.Value.Strength == null ? (long?)null : Quanta(told.Value.Strength.Value),
                told.Value.Quantity,
                told.Value.Modelled ? 1 : told.Value.OtherPath ? 2 : 0,
                degrade?.ModelId,
                degrade?.Level == null ? (long?)null : Quanta(degrade.Level.Value),
                measuredPath == null ? null : ShapeOf(measuredPath));
            var news = !_signalSent.TryGetValue(centre, out var was) || !was.Equals(said)
                || !_signalSentAt.TryGetValue(centre, out var sentAt) || looked.Ut - sentAt >= SignalKeyframeIntervalUt;
            _signalSent[centre] = said;
            if (news)
            {
                _signalSentAt[centre] = looked.Ut;
            }
            var to = ToItself(centre);
            var frames = 0;
            if (_host!.IsAnyTopicSubscribed(SignalTopic) && (news || _pathsAsked[SignalTopic].Contains(centre)))
            {
                _streams!.PublishAddressedTo(
                    SignalTopic,
                    new CommsSignal
                    {
                        Strength = told.Value.Strength,
                        Quantity = told.Value.Quantity,
                        Modelled = told.Value.Modelled,
                        OtherPath = told.Value.OtherPath,
                        MeasuredPath = measuredPath,
                    },
                    looked.Ut,
                    to);
                frames++;
            }
            if (degrade != null && _host.IsAnyTopicSubscribed(DegradeTopic) && (news || _pathsAsked[DegradeTopic].Contains(centre)))
            {
                _streams!.PublishAddressedTo(DegradeTopic, degrade, looked.Ut, to);
                frames++;
            }
            return frames;
        }

        private static long Quanta(double value) => (long)Math.Round(value / ContactRadio.Quantum);

        /// <summary>
        /// The path a radio reading was measured over, as <paramref name="centre"/>
        /// is sent it: the craft and then the far end of each of the reading's
        /// own hops, with each craft named as that centre last heard it named.
        /// Nothing is read of the game or of the active route, so it
        /// is exactly as old as the reading.
        /// </summary>
        private CommsMeasuredPath MeasuredPath(string centre, string activeCraft, IReadOnlyList<RadioHop> measuredOver)
        {
            var craftId = CraftStateRecorder.GuidOf(activeCraft);
            var nodes = new List<CommsNetworkNode>(measuredOver.Count + 1)
            {
                new CommsNetworkNode { Id = craftId, DisplayName = NameAt(centre, activeCraft) ?? craftId, Kind = CommsHopKind.Relay },
            };
            foreach (var hop in measuredOver)
            {
                var station = !hop.ToIsCraft;
                nodes.Add(new CommsNetworkNode
                {
                    Id = hop.To,
                    DisplayName = station ? hop.To : NameAt(centre, CraftStateRecorder.VesselPrefix + hop.To) ?? hop.To,
                    Kind = station ? CommsHopKind.Home : CommsHopKind.Relay,
                });
            }
            return new CommsMeasuredPath { Nodes = nodes };
        }

        /// <summary>A measured path's ends and names as one string, so a change of either is seen as news.</summary>
        private static string ShapeOf(CommsMeasuredPath path)
        {
            var shape = new System.Text.StringBuilder();
            foreach (var node in path.Nodes)
            {
                shape.Append(node.Id).Append('\u0001').Append(node.DisplayName).Append('\u0001');
            }
            return shape.ToString();
        }

        /// <summary>The name <paramref name="centre"/> knows <paramref name="nodeId"/> by: a ground station's own, or a craft's as the centre last heard it. Courier thread only.</summary>
        private string? NameAt(string centre, string nodeId)
        {
            foreach (var station in _stations)
            {
                if (station.Id == nodeId)
                {
                    return station.DisplayName;
                }
            }
            return _hearing == null ? null : NameOf(_hearing.HeardAt(centre), nodeId);
        }

        private static string? NameOf(IReadOnlyCollection<CraftState> heard, string nodeId)
        {
            foreach (var state in heard)
            {
                if (state.Id == nodeId)
                {
                    return state.Name;
                }
            }
            return null;
        }

        /// <summary>An audience of one centre, reached at once: what a centre reckons is no distance from it.</summary>
        private static IReadOnlyDictionary<string, double> ToItself(string centre) =>
            new Dictionary<string, double>(StringComparer.Ordinal) { [centre] = 0.0 };

        private static bool Has(IReadOnlyCollection<string> centres, string centre)
        {
            foreach (var candidate in centres)
            {
                if (candidate == centre)
                {
                    return true;
                }
            }
            return false;
        }
    }
}
