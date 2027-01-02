using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Threading;
using Sitrep.Propagation;
using Sitrep.Contract;
using Sitrep.Core;
using Sitrep.Contract.Serialization;
using Sitrep.Host.Settings;
using Sitrep.Transport;

using StreamData = Sitrep.Contract.StreamData<object?>;

namespace Sitrep.Host
{
    /// <summary>
    /// The multi-topic generalization of <c>Gonogo.KSP.GonogoBodiesServer</c> /
    /// <c>Sitrep.Host.IntegrationTests.ReplayBodiesServer</c> (both retired).
    /// Owns everything those two paired, hand-copied classes
    /// owned: the <see cref="SubscriptionRegistry"/> outer gate, the
    /// per-topic <see cref="ChannelEmitter"/> inner gate, the <see cref="Courier"/>
    /// + delay, the timeline-reset broadcast, and the three-domain threading
    /// model (main-loop / Courier / socket): but drives a set of channels
    /// and commands registered by <see cref="ISitrepUplink"/>s, not one
    /// hardwired <c>trackingStation.bodies</c> topic. This embodies the central rule:
    /// "providers are registered mappers; the engine owns the pipeline."
    ///
    /// KSP is never touched here, same discipline <c>GonogoBodiesServer</c>
    /// followed: the caller (<c>GonogoAddon.FixedUpdate</c> in production, a
    /// test driver headlessly) samples <see cref="IKspHost"/> and hands the
    /// already-built <see cref="KspSnapshot"/> to <see cref="Tick"/>, which
    /// only ever touches primitives, registered mapper delegates, and the
    /// explicit job queue.
    /// </summary>
    public sealed partial class ChannelEngine : IUplinkHost, ISessionDirectory, Comms.IDelayModifierSource, IVesselJourneyWriter, CommandCentres.ICommandReachWriter, Comms.ICraftForecastWriter, CommandCentres.ICentreRouteWriter, Comms.ICraftPowerWriter, CommandCentres.IActiveRouteHost, CommandCentres.IPlacedRouteHost, CommandCentres.ICraftRouteHost, Commcast.IAddressedStreamHost, Commcast.ILaneHost, IFirstSubscriberHost, IDisposable
    {
        public const string NodeId = "system";

        /// <summary>
        /// The everywhere-at-once observer vantage: <c>DelayTo(MetaVantage, *)</c>
        /// is a vantage row of 0, so instant topics are never delayed by the ledger
        /// on any node. Keeps "instant" a vantage, not a separate code path.
        /// </summary>
        public const string MetaVantage = "meta";

        /// <summary>
        /// The reserved <c>set-vantage</c> id that asks the host to keep a connection at the
        /// active craft, wherever the game moves it. It names no place of its own: the
        /// connection stands at the craft's id while there is an active craft, and at the
        /// fresh-connection vantage while there is none.
        /// </summary>
        public const string ActiveCraftVantage = "active-craft";

        /// <summary>
        /// Per-vessel node namespace: a topic "fleet.&lt;guid&gt;.&lt;field&gt;"
        /// records under the per-vessel Courier node "fleet.&lt;guid&gt;", so
        /// <c>DelayTo(vantage, node)</c> can give each vessel its own signal delay.
        /// Every other topic uses the single <see cref="NodeId"/>. The delay per
        /// vessel node is populated by the fleet capture; freeze stays global
        /// (the reveal gate is unchanged).
        /// </summary>
        public const string FleetNodePrefix = "fleet.";

        /// <summary>
        /// Per-centre node namespace: the id under which a command centre can be
        /// addressed as the destination of a command, mirroring
        /// <see cref="FleetNodePrefix"/>'s per-vessel one. A centre is otherwise
        /// only ever a vantage (the left-hand side of
        /// <c>DelayTo(vantage, node)</c>), which leaves no id to name when the
        /// thing being commanded is another centre rather than a craft, and a
        /// currency spend routed to the program's home centre is exactly that.
        ///
        /// <para>Delay-only for now: no channel publishes under this prefix, so
        /// <see cref="NodeForTopic"/> deliberately does not map it. The node
        /// exists to be the right-hand side of a delay lookup, not to carry
        /// telemetry.</para>
        /// </summary>
        public const string CentreNodePrefix = "centre.";

        /// <summary>
        /// The node every <see cref="ChannelDeclaration.HeldAtHome"/> channel records
        /// under: the career ledger's address, the place a change to it happens.
        ///
        /// <para>Deliberately not a centre id. Which station is home is the elected
        /// home-command claimant's answer, it can change once a save loads, and a
        /// topic's node is fixed at record and subscribe time, so a node named after
        /// the station would strand every stream bound before the answer moved.
        /// What the claimant decides is instead written into this node's rows through
        /// <see cref="SetHomeCommandDelays"/>, one per centre with a path home.</para>
        ///
        /// <para>Nor is it <see cref="CommandCentres.AuthorityMatrixPass.CentreNode"/>'s <c>centre.&lt;home&gt;</c>. Those
        /// rows are a route to that one station, and a vessel talking to another
        /// ground station reaches the ledger over that station instead: every ground
        /// station acts as home, so the ledger is as far away as the vessel's own path
        /// home and no further.</para>
        ///
        /// <para>The node default is zero, pinned at construction: a vantage that is
        /// no command centre is standing on the ground network. A command centre
        /// with no row has no path home and hears nothing from this node.</para>
        /// </summary>
        public const string HomeCommandNode = "home-command";

        /// <summary>
        /// The node every addressed topic records under. Its own node, so nothing
        /// said about the active craft's link (a path drop, a blackout) is ever
        /// read as being about a conversation.
        /// </summary>
        public const string AddressedNode = "addressed";

        /// <summary>
        /// Source-attributed currency-event namespace: a
        /// "currency.&lt;guid&gt;.&lt;currency&gt;" topic records under the same
        /// per-vessel node "fleet.&lt;guid&gt;" that vessel's telemetry uses, so the
        /// event is revealed at <c>DelayTo(vantage, thatVessel)</c> -- the signal delay
        /// of the vessel the delta came from, not the observer's ambient
        /// delay to home (which is 0 for an operator standing at home, i.e. no
        /// delay at all) and not the active vessel's.
        ///
        /// <para>A currency total reveals at home instantly (<c>career.status</c> is
        /// held at the home command, and it gates spend decisions) while the vessel
        /// telemetry that would confirm the underlying event is Delayed, so an
        /// operator at home could infer a distant event early by watching the
        /// number. Attributing a delta to its source vessel and revealing it on that
        /// vessel's own clock closes that gap without touching the gating total.</para>
        ///
        /// <para>A disjoint prefix rather than publishing under
        /// <see cref="FleetNodePrefix"/> directly, because
        /// <see cref="RegisterDynamicNamespace"/> keeps a prefix with the Uplink that
        /// registered it first: a second uplink registering "fleet." would otherwise overwrite the fleet
        /// capture's LossyLatest template (and its channel ownership) with the
        /// event lane's ReliableOrdered one. Same node, own namespace, earned by
        /// declaring <see cref="ChannelDeclaration.PerVesselNode"/> at the
        /// registration rather than by being named here.</para>
        /// </summary>
        public const string CurrencyEventPrefix = "currency.";

        /// <summary>
        /// Resolves the Courier node a topic records/subscribes under, for the
        /// namespaces core owns itself: a per-vessel
        /// "fleet.&lt;guid&gt;.&lt;field&gt;" topic maps to its own node
        /// "fleet.&lt;guid&gt;", everything else to the single
        /// <see cref="NodeId"/>. An Uplink's own per-vessel namespace routes
        /// through <see cref="NodeFor"/> instead, which consults what each
        /// namespace declared; this is the fallback beneath it. Together they
        /// are the only seam that makes the node axis per-vessel, the
        /// Courier/Archive already key by opaque node.
        /// </summary>
        internal static string NodeForTopic(string topic)
        {
            if (!topic.StartsWith(FleetNodePrefix, StringComparison.Ordinal))
            {
                return NodeId;
            }
            var dot = topic.IndexOf('.', FleetNodePrefix.Length);
            return dot < 0 ? NodeId : topic.Substring(0, dot);
        }

        /// <summary>
        /// The node a topic records/subscribes under, honouring every dynamic
        /// namespace registered with <see cref="ChannelDeclaration.PerVesselNode"/>:
        /// a "&lt;prefix&gt;&lt;guid&gt;.&lt;field&gt;" topic under one of those
        /// records on that craft's own "fleet.&lt;guid&gt;" node, so it reveals
        /// at that craft's signal delay rather than the active vessel's. Falls
        /// back to <see cref="NodeForTopic"/> for core's own namespaces.
        ///
        /// <para>Every per-vessel namespace is a declaration rather than a name
        /// written in here, <see cref="CurrencyEventPrefix"/> included: the
        /// routing an Uplink needs cannot be conditional on core having heard
        /// of that Uplink.</para>
        /// </summary>
        internal string NodeFor(string topic)
        {
            if (_addressedTopics.Contains(topic))
            {
                return AddressedNode;
            }
            if (SaysWhatTheGameFlies(topic) || _heldAtHomeTopics.Contains(topic) || UnderHeldAtHomePrefix(topic))
            {
                return HomeCommandNode;
            }
            var lensNode = LensNodeFor(topic);
            if (lensNode != null)
            {
                return lensNode;
            }
            foreach (var prefix in _perVesselNamespacePrefixes)
            {
                if (!topic.StartsWith(prefix, StringComparison.Ordinal))
                {
                    continue;
                }
                var key = KeySegment(topic, prefix.Length);
                if (key == null)
                {
                    return UnplacedLensNode;
                }
                // A namespace keyed by something other than a vessel says so by
                // declaring a resolver; without one the key IS the vessel id,
                // which is how every fleet.<guid> namespace reads.
                var vesselId = ResolveVesselKey(prefix, key);
                return vesselId == null ? UnplacedLensNode : FleetNodePrefix + vesselId;
            }
            return NodeForTopic(topic);
        }

        /// <summary>
        /// The key segment of a per-vessel topic: the text between
        /// <paramref name="start"/> and the next '.', or to the end of the topic
        /// when no field follows the key (a namespace keyed by a processor id,
        /// such as a terminal, is addressed by its bare key). Null when the key
        /// is empty, which routes to <see cref="UnplacedLensNode"/> rather than
        /// inventing a node.
        ///
        /// <para>The key is usually a vessel guid, and is not always: see
        /// <see cref="ChannelDeclaration.VesselIdForKey"/>. Named for what it is
        /// positionally rather than for what it usually contains, because a
        /// namespace whose key is a processor id reads this same slot.</para>
        /// </summary>
        private static string? KeySegment(string topic, int start)
        {
            var dot = topic.IndexOf('.', start);
            var end = dot < 0 ? topic.Length : dot;
            return end <= start ? null : topic.Substring(start, end - start);
        }

        /// <summary>
        /// The vessel a namespace's key belongs to: the key itself for a
        /// namespace keyed by craft, or whatever its declared resolver says for
        /// one keyed by anything else.
        ///
        /// <para>Null means unroutable, and the caller routes the topic to
        /// <see cref="UnplacedLensNode"/>, where it is held, rather than minting
        /// <c>fleet.&lt;key&gt;</c> for a node the ledger has never heard of or
        /// borrowing the active craft's delay. A resolver that throws is treated the same
        /// way: this runs inside topic resolution on the Courier thread, where
        /// an escaping exception would take down the tick for every channel, and
        /// one Uplink's bad resolver must not do that.</para>
        /// </summary>
        private string? ResolveVesselKey(string prefix, string key)
        {
            if (!_dynamicNamespaces.TryGetValue(prefix, out var template)
                || template?.VesselIdForKey == null)
            {
                return key;
            }
            try
            {
                var vesselId = template.VesselIdForKey(key);
                return string.IsNullOrEmpty(vesselId) ? null : vesselId;
            }
            catch (Exception ex)
            {
                FailSoftNamespaceResolver(prefix, ex, "VesselIdForKey threw; its topics are held until it stops");
                return null;
            }
        }

        /// <summary>
        /// Reports a namespace resolver that threw, once per namespace: this sits
        /// on the per-topic resolution path, so an unthrottled report would write
        /// a line per channel per tick for as long as the fault lasted.
        /// </summary>
        private void FailSoftNamespaceResolver(string prefix, Exception ex, string outcome)
        {
            if (!_reportedResolverFaults.Add(prefix))
            {
                return;
            }
            LogHost(
                "dynamic namespace \"" + prefix + "\" " + outcome + ": "
                + SafeExceptionMessage(ex));
        }

        private readonly HashSet<string> _reportedResolverFaults = new HashSet<string>(StringComparer.Ordinal);

        private static readonly TimeSpan JobPollInterval = TimeSpan.FromMilliseconds(50);

        /// <summary>
        /// C1-pub tolerance: <see cref="ProcessPublish"/> clamps a
        /// caller-stamped <c>ut</c> that lands meaningfully ahead of the
        /// clock's current position at processing time (a ghost publish from
        /// before a quickload rewind: see ProcessPublish's own comment). A
        /// tiny epsilon (rather than an exact `&gt;`) absorbs floating-point
        /// noise only: it is not meant to tolerate genuine slack between when
        /// an uplink reads "now" and when its Publish call is processed.
        /// </summary>
        private const double PublishUtToleranceSeconds = 1e-6;

        private readonly ManualClock _clock;

        /// <summary>Test-only: how many clock callbacks have fired since the engine was made. Any thread.</summary>
        internal long ClockCallbacksFired => _clock.FiredCount;
        private readonly INetwork _network;
        private readonly StubNetwork _ledger;
        private readonly Courier _courier;
        private readonly FleckTransportListener _listener;
        private readonly HandshakeRefusalLog _refusalLog = new HandshakeRefusalLog();
        private readonly Kernel _kernel = new Kernel();

        /// <summary>
        /// The registered command-centre sources. MAIN-THREAD-ONLY: a
        /// production source answers through Unity (<c>FindObjectsOfType</c>, the live
        /// vessel list), so this is enumerated solely by
        /// <see cref="CaptureCommandCentresOnMain"/>. A vantage check reads
        /// <see cref="_activeCentreIds"/> instead.
        /// </summary>
        private readonly CommandCentres.CommandCentreRegistry _commandCentres = new CommandCentres.CommandCentreRegistry();

        private static readonly HashSet<string> NoActiveCentreIds = new HashSet<string>(StringComparer.Ordinal);

        /// <summary>
        /// The ids of the command centres active at the last main-loop tick, the
        /// cross-thread window onto <see cref="_commandCentres"/> in the way
        /// <see cref="_subscribedTopics"/> is onto <c>_subscriptions</c>. Written on the
        /// main-loop thread by <see cref="CaptureCommandCentresOnMain"/>, read on Fleck's
        /// socket threads by <see cref="IsSelectableVantage"/>. Each capture publishes a
        /// new set by reference swap and never mutates a published one, so a reader
        /// needs no lock.
        ///
        /// <para>Empty until the first tick, so a client that connects before the main
        /// loop has run can select no vantage at all. That is also what the live sources
        /// would answer at the main menu, where no game is loaded.</para>
        /// </summary>
        private volatile HashSet<string> _activeCentreIds = NoActiveCentreIds;

        /// <summary>
        /// Main-loop-thread only: the centres behind <see cref="_activeCentreIds"/>, kept by
        /// the same capture under the same rule, and handed to the home-command claimant
        /// so it names home from the ids core minted.
        /// </summary>
        private IReadOnlyList<ICommandCentre> _activeCentres = new ICommandCentre[0];

        /// <summary>
        /// The ids of the seats at the last main-loop tick: the active craft, crewed
        /// or not, while it is not itself a command centre. Published by
        /// <see cref="CaptureCommandCentresOnMain"/> the same way as
        /// <see cref="_activeCentreIds"/> and read by <see cref="IsSelectableVantage"/>.
        /// Deliberately a separate set, so a seat is selectable as a vantage without
        /// becoming a centre to the node rows, the home election or the roster.
        /// </summary>
        private volatile HashSet<string> _seatIds = NoActiveCentreIds;

        /// <summary>Main-loop-thread only: the active craft's id as this tick's capture read it, handed to the settle that follows.</summary>
        private string? _nextActiveCraftVantage;

        /// <summary>
        /// The ground stations among <see cref="_activeCentreIds"/>, published by the same
        /// capture and under the same rule.
        /// </summary>
        private volatile HashSet<string> _activeGroundIds = NoActiveCentreIds;

        /// <summary>
        /// The same ground stations with where each stands, which
        /// <see cref="CommandCentres.FreshConnectionVantage"/> falls back across when
        /// no home is identified.
        /// </summary>
        private volatile IReadOnlyList<CommandCentres.GroundSite> _activeGroundSites = Array.Empty<CommandCentres.GroundSite>();

        private Func<CommandCentres.SurfaceSite?> _spaceCentre = () => null;

        private Func<bool> _homeReadable = () => true;

        /// <summary>
        /// Whether the game's homes can be read as what exists, asked on the main thread each
        /// tick. While it says false (a scene is changing) the elected claimant is not asked and
        /// the last answer stands, since the homes named in that gap are not the homes there are.
        /// </summary>
        public void SetHomeReadable(Func<bool> readable) =>
            _homeReadable = readable ?? throw new ArgumentNullException(nameof(readable));

        /// <summary>
        /// Where the space centre stands, read on the main thread each tick. With no
        /// home identified, the ground station nearest it stands in for home.
        /// </summary>
        public void SetSpaceCentre(Func<CommandCentres.SurfaceSite?> spaceCentre) =>
            _spaceCentre = spaceCentre ?? throw new ArgumentNullException(nameof(spaceCentre));

        /// <summary>
        /// Where a connection that has never chosen a vantage is, as
        /// <see cref="CommandCentres.FreshConnectionVantage.Choose"/> answered at the last main-loop tick.
        /// Written on the main-loop thread, read on the Courier thread by
        /// <see cref="VantageOf"/>. A change re-points every such connection's
        /// subscriptions (see <see cref="ProcessFreshConnectionVantageMoved"/>).
        /// </summary>
        private volatile string _freshConnectionVantage = CommandCentres.FreshConnectionVantage.None;

        /// <summary>
        /// The id of the active craft's seat as of the last main-loop tick, or null while
        /// there is no active craft (the Space Center, the Tracking Station, the main menu).
        /// Where a connection that asked to follow the active craft stands. Written on the
        /// main-loop thread, read on the Courier thread by <see cref="VantageOf"/>.
        /// </summary>
        private volatile string? _activeCraftVantage;

        /// <summary>Main-loop-thread only: the last home state logged, so a steady one is logged once.</summary>
        private string? _loggedHomeState;

        /// <summary>Main-loop-thread only: throttles the capture's throw report the way a sampled source's is.</summary>
        private int _consecutiveCentreCaptureThrows;

        /// <summary>Courier-thread only: throttles the report of a job other than a dispatch throwing, which a broken tick would otherwise make once a tick.</summary>
        private int _courierJobThrows;

        /// <summary>
        /// The elected home-command claimant's answer at the last main-loop tick.
        /// Written on the main-loop thread by <see cref="CaptureCommandCentresOnMain"/>,
        /// read from any thread through <see cref="CurrentHomeCommand"/>. The answer is
        /// immutable and published by reference swap, so a reader needs no lock.
        /// </summary>
        private volatile HomeCommand _homeCommand = HomeCommand.NotIdentified;

        /// <summary>Main-loop-thread only: throttles the home-command capture's throw report.</summary>
        private int _consecutiveHomeCaptureThrows;

        /// <summary>
        /// Gate evaluators by <see cref="CommandRequirement.Kind"/>. Populated
        /// during Uplink registration, in no controllable order, which is why the
        /// declared-kind-has-an-evaluator check is a pass after registration
        /// rather than a guard inside <see cref="AddCommandHandler{TArgs,TResult}"/>.
        /// </summary>
        private readonly Dictionary<string, ICommandGateEvaluator> _gateEvaluators =
            new Dictionary<string, ICommandGateEvaluator>(StringComparer.Ordinal);

        // Requirements an Uplink contributed to a command it does not own (see
        // IUplinkHost.AddCommandRequirement). Kept apart from the owning
        // declaration rather than merged into it so the two orders stay fixed:
        // the owner's static requirements are evaluated first and can darken a
        // control in advance, contributions follow in the order they arrived.
        private readonly Dictionary<string, List<ContributedRequirement>> _contributedRequirements =
            new Dictionary<string, List<ContributedRequirement>>(StringComparer.Ordinal);

        /// <summary>A requirement and the Uplink that contributed it, so a fault in it is that Uplink's alone.</summary>
        private readonly struct ContributedRequirement
        {
            public ContributedRequirement(string owner, CommandRequirement requirement)
            {
                Owner = owner;
                Requirement = requirement;
            }

            public string Owner { get; }
            public CommandRequirement Requirement { get; }
        }

        // The last main-thread gate sample, published to system.uplink.gates by
        // the Courier-thread mapper. See SampleCommandGates.
        private CommandGateReport _commandGateReport = new CommandGateReport();

        /*
         * True from a first subscriber to system.uplink.gates until the main
         * thread's next pass has written the report, so the report on hand is
         * never published as the answer for a game it no longer describes.
         */
        private bool _gateReportStale = true;

        // Per declared channel, each payload field a [SitrepRequires] gates, by
        // its wire name. Built once at Start; read by the main-thread sampler.
        private Dictionary<string, List<KeyValuePair<string, CommandRequirement[]>>> _fieldRequirements =
            new Dictionary<string, List<KeyValuePair<string, CommandRequirement[]>>>();

        // The fields the last gate sample found locked, per topic, with the
        // unlocks each is missing. Written by the main-thread sampler, read by
        // the Courier tick, replaced whole so a reader never sees it half-built.
        private Dictionary<string, Dictionary<string, List<MissingUnlock>>> _lockedFields =
            new Dictionary<string, Dictionary<string, List<MissingUnlock>>>();

        // Wall clock for the gate cadence, not UT: GonogoAddon drives the sample
        // from Update(), which keeps running while the game is paused, and a
        // paused game is exactly when an operator has time to read the console.
        // A UT-keyed throttle would stall the whole channel there.
        private readonly System.Diagnostics.Stopwatch _gateSampleClock = System.Diagnostics.Stopwatch.StartNew();
        private double _lastGateSampleAtSec = double.NegativeInfinity;
        private PerfBudget? _commandGateBudget;

        // Set from the Courier thread when someone starts watching a topic the
        // sampler feeds, so the first verdicts do not wait out the throttle.
        private int _gateSampleDue;

        // Main-thread only, like everything below it up to GateSampleIntervalSec:
        // the sampler runs from the Unity update and nothing else touches this.
        private readonly Dictionary<string, ItemCommand> _itemCommands =
            new Dictionary<string, ItemCommand>(StringComparer.Ordinal);
        private readonly Dictionary<string, GateInput> _gateInputReaders =
            new Dictionary<string, GateInput>(StringComparer.Ordinal);
        private readonly Dictionary<string, object?> _gateInputLast =
            new Dictionary<string, object?>(StringComparer.Ordinal);
        private static readonly HashSet<string> NoInputsChanged = new HashSet<string>(StringComparer.Ordinal);
        private static readonly object InputReadFailed = new object();
        private Dictionary<string, GateVerdict> _itemMemo = new Dictionary<string, GateVerdict>(StringComparer.Ordinal);
        private int _itemCursor;
        private double _itemTokens;
        private double _itemTokensAtSec = double.NegativeInfinity;
        private bool _itemBacklog;
        private int _passCost;
        private double _itemTokenHold;

        /// <summary>
        /// How often <see cref="SampleCommandGates"/> actually re-reads the
        /// game, however often it is called.
        ///
        /// <para>2 Hz, and the number is set by the FASTEST-moving gate rather
        /// than the average one. Almost every requirement in the tree changes on
        /// a discrete career event: a facility upgrade, a hire, a contract
        /// accepted, a scene load. Those would be happy at 0.2 Hz.
        /// <c>ClearToSaveStatus</c> is the exception: its arms include
        /// "throttled up" and "under acceleration", which an operator changes
        /// with a keypress, so a recovery control has to go dark within about a
        /// beat of the throttle moving or the console is lying about the
        /// present.</para>
        ///
        /// <para>Not faster, because this runs on the Unity main thread inside
        /// the frame budget and there is nothing to buy above a beat: the
        /// verdict is advisory, and the dispatch re-evaluates the same gates
        /// against live state anyway, so a stale Pass can never actually let a
        /// command through.</para>
        /// </summary>
        internal const double GateSampleIntervalSec = 0.5;

        /// <summary>
        /// Soft cap on evaluator calls per second from the gate sampler.
        ///
        /// <para>Steady state is roughly a dozen: eleven gated commands sharing
        /// six or so distinct requirements (nine of them declare the same
        /// career-mode gate), memoised per pass, sampled at
        /// <see cref="GateSampleIntervalSec"/>. A hundred is about 8x that, so it
        /// tolerates the gated set tripling without noise and trips when
        /// something has either lost the memo or started sampling per frame,
        /// which are the two ways this becomes a main-thread cost.</para>
        /// </summary>
        internal const double GateEvaluationBudget = 100;

        /**
         * How many per-item evaluations the gate sampler may spend in a second,
         * half of what the budget allows; the argument-free requirements, one
         * call per distinct requirement, and the burst below share the rest.
         *
         * A career install names hundreds of items (every researchable node,
         * every strategy), so the cost of asking them must be set by what
         * changes rather than by the save. The allowance is a bucket of
         * <see cref="GateItemsPerPass"/>, refilling at this rate: an item whose
         * inputs changed is asked in the frame the change is seen while the
         * bucket holds, and a change that touches more items than it holds
         * drains over the following frames, items never asked before first.
         * Any one-second window then holds at most the bucket plus a second's
         * refill, which with the argument-free calls stays under the budget
         * when those are few. When they are many, the budget's own rolling
         * total bounds the items as well: they spend only what the window has
         * left after the next argument-free pass is set aside.
         */
        internal const int GateItemsPerSecond = (int)(GateEvaluationBudget * 0.5);

        /**
         * The bucket's size, and how many items a pass re-asks for an evaluator
         * that declares no inputs: half a second's allowance. Past this many
         * the walk takes a window of them per pass, round-robin, and the rest
         * keep the verdict the last window gave them: such an item's published
         * verdict is at most a full lap old, and the dispatch re-asks live in
         * any case.
         */
        internal const int GateItemsPerPass = (int)(GateItemsPerSecond * GateSampleIntervalSec);

        /*
         * The last built system.channels roster, and when it was built.
         * Courier-thread-only: unlike _commandGateReport above, nothing here
         * crosses a thread, because every input (the emitter, the subscription
         * registry, _born, _availability) is Courier-owned and the mapper runs
         * on the Courier thread too. So no Volatile, and no lock.
         */
        private double _lastChannelCounterAtSec = double.NegativeInfinity;
        private double _channelCounterIntervalSec = ChannelCounterIntervalSec;
        private ChannelEmissionReport _channelCounterReport = new ChannelEmissionReport();
        private PerfBudget? _channelCounterBudget;

        /// <summary>
        /// How often the <see cref="ChannelsTopic"/> roster is actually rebuilt,
        /// however often its mapper is called.
        ///
        /// <para>Wall clock rather than UT, for the same reason the gate sampler
        /// next door uses one: the cost this paces is building and serialising a
        /// list once per declared channel, which is spent in wall-clock time
        /// whatever the game's clock is doing. A UT throttle would rebuild it a
        /// hundred times a second under time warp and never under a pause.</para>
        ///
        /// <para>Five seconds because this is a counter, not a sample. Nobody
        /// reads a monotonic total to watch it move; they read it to see whether
        /// it moved at all, and the answer to that does not improve with
        /// cadence. The change path follows the throttle for free: an unchanged
        /// report is the same object, so the change-gate declines it, which is
        /// why the declaration below needs no deadband of its own. The periodic
        /// keyframe resends it whatever it holds, on the declaration's UT
        /// interval floored by <see cref="ChannelEmitter.KeyframeFloorRealSec"/>,
        /// so under warp the roster goes out once per real second rather than
        /// once per rebuild.</para>
        /// </summary>
        internal const double ChannelCounterIntervalSec = 5.0;

        /*
         * Monotonic real seconds, read by both the emitter's keyframe floor and
         * the roster throttle above, so the two agree on how much wall-clock
         * time has passed. Replaceable before Start for tests that step real
         * time independently of UT.
         */
        private Func<double> _nowRealSec = StopwatchSeconds();

        private static Func<double> StopwatchSeconds()
        {
            var clock = System.Diagnostics.Stopwatch.StartNew();
            return () => clock.Elapsed.TotalSeconds;
        }

        /// <summary>
        /// Soft cap on channel rows published per second from
        /// <see cref="ChannelsTopic"/>.
        ///
        /// <para>Rows rather than payloads, because rows are what the wire and
        /// the serialiser actually cost and a payload count cannot see the
        /// roster growing. Steady state is the declared-channel count divided by
        /// <see cref="ChannelCounterIntervalSec"/>: around 120 bundled channels
        /// plus the dynamic per-vessel and per-processor ones, so roughly 30 to
        /// 60 rows a second. Three hundred is about 5x that, which tolerates the
        /// roster doubling and trips on the two ways this becomes a firehose:
        /// the throttle collapsing to per-tick (thousands a second), or a
        /// dynamic namespace minting topics without bound.</para>
        /// </summary>
        internal const double ChannelCounterRowBudget = 300;

        private readonly ConcurrentQueue<IEngineJob> _jobs = new ConcurrentQueue<IEngineJob>();
        private readonly SemaphoreSlim _jobSignal = new SemaphoreSlim(0, int.MaxValue);
        private readonly Thread _courierThread;

        /// <summary>
        /// How many ticks the Courier may still owe before <see cref="TryTick"/>
        /// declines another: the one it is working on and one waiting behind it.
        /// One waiting keeps the Courier from idling between ticks; any more is
        /// a queue that every other job, a subscribe among them, waits out.
        /// </summary>
        internal const int TickBacklogLimit = 2;

        /// <summary>Ticks enqueued and not yet finished by the Courier. Written from the ticking thread and the Courier thread.</summary>
        private int _ticksOutstanding;

        /// <summary>Ticks <see cref="TryTick"/> has declined since the last slow-tick report. Written from the ticking thread, taken on the Courier thread.</summary>
        private int _ticksDeclined;

        /// <summary>Where the Courier is inside the job it is running.</summary>
        private readonly CourierSteps _steps = new CourierSteps();

        /// <summary>Where the Courier is inside its current job, and which step of each handle took longest.</summary>
        internal CourierSteps Steps => _steps;

        /// <summary>The stopwatch timestamp the Courier's current job started at, or 0 between jobs. Written on the Courier, read by <see cref="ReportStuckCourier"/>.</summary>
        private long _jobStarted;

        /// <summary>The kind of job the Courier is running, or null between jobs.</summary>
        private string? _jobKind;

        /// <summary>How many clock callbacks had fired when the current job started.</summary>
        private long _jobFiredAtStart;

        /// <summary>A Courier job that runs this many real seconds is reported, while it runs and when it ends.</summary>
        internal double CourierStuckSeconds { get; set; } = 10;

        /// <summary>The least real time between two reports of a Courier job still running.</summary>
        private const double CourierStuckReportIntervalSeconds = 60;

        private long _lastStuckReport = long.MinValue;

        // F2 Part 1 (main-thread command execution): when true, a command
        // handler is NOT run inline on the Courier thread but marshaled onto
        // this queue, drained by RunPendingCommands on the Unity main thread
        // (GonogoAddon.FixedUpdate). The Courier thread blocks on the queued
        // job's completion signal and returns its typed result, the symmetric
        // WRITE-side twin of F1's capture-on-main / handle-on-Courier read
        // seam (AddSampledSource). KSP/Unity actuation (KspVesselActuator)
        // MUST run on the main thread; calling it from the Courier thread is
        // the crash class this closes. When false (the default, and every
        // headless test that doesn't stand up a main-thread pump), handlers
        // run inline on the Courier thread exactly as before, same behavior
        // the pre-F2 engine had.
        private readonly bool _executeCommandsOnMainThread;
        private readonly ConcurrentQueue<MainThreadCommand> _mainThreadCommands = new ConcurrentQueue<MainThreadCommand>();

        // F2-fix backstop: the longest a Courier-thread command will block on
        // the main-thread pump before giving up with a Timeout failure result.
        // Bounded so a paused game / scene-load stall (FixedUpdate frozen, but
        // in production the drain now rides Update so this is a last resort) can
        // never park the single-drain Courier thread indefinitely.
        private readonly TimeSpan _mainThreadCommandTimeout;

        // F2-fix shutdown gate: set true in Stop() BEFORE the pending-command
        // flush so any command the Courier dequeues AFTER the flush fails fast
        // in RunOnMainThread instead of enqueuing+blocking on a pump that has
        // already stopped: closing the single-pass-flush race. Engine-level;
        // distinct from ChannelOutbox._stopping (a per-connection field).
        private volatile bool _engineStopping;

        // The OUTER (SubscriptionRegistry) / INNER (ChannelEmitter) gate pair,
        // Courier-thread-only, shared across every registered topic: both
        // classes are already keyed by channelId/topic internally, so no
        // per-topic instance is needed (see their own doc comments).
        private readonly SubscriptionRegistry _subscriptions = new SubscriptionRegistry();
        private readonly ChannelEmitter _emitter;

        /*
         * How delay and signal loss actually work, end to end.
         *
         * Two gates sit between a channel value and the wire, and they answer
         * two different questions.
         *
         *   1. The REVEAL GATE, below (Emit / RevealDelayFor / FlushReveal).
         *      It asks MAY THIS CROSS AT ALL. While the subject is in contact
         *      an ordinary Delayed channel passes straight through it
         *      (RevealDelayFor returns 0); while the subject is dark it returns
         *      +Inf and the sample is held in the blackout recorder instead,
         *      to be replayed on reacquisition. The freeze-exempt link/contact
         *      reports pass it even then, because they must be able to report
         *      the outage from inside it.
         *
         *   2. The LEDGER, in the Courier/Archive (INetwork.DelayTo). It asks
         *      WHEN DOES IT ARRIVE. Every recorded sample is scheduled at
         *      validAt + DelayTo(vantage, node), and the delivery reads the
         *      vantage's archive cursor at fireUt − DelayTo. For ordinary
         *      telemetry this is the gate that decides, not the reveal buffer.
         *
         * So a cut at UT T behaves the way a broadcast does. Everything the
         * craft recorded in the window (T − delay, T] had already left before
         * the link died; those samples are scheduled and keep arriving, one at
         * a time, in order, until T + delay. Only then does the stream go
         * quiet. Nothing recorded after T ever crosses: it is held by the
         * reveal gate and surfaces only if the link comes back
         * (ReplayInBlackoutBacklog), stamped as a recording rather than as
         * live telemetry. LATE and GONE stay distinguishable.
         *
         * Holding the tail is not automatic, and this is the subtle part: a
         * lost path has no geometry to measure, so the live comms.delay
         * collapses to 0 on the cut tick. Left alone, that collapse drags every
         * in-flight delivery's archive read a full light-time forward and the
         * operator is handed the last pre-cut sample immediately, skipping the
         * seconds of telemetry that were genuinely still on their way.
         * RefreshLedgerDelays holds a dark subject's ledger row at its
         * last-connected light-time to stop that. The SDK's DelayAuthority
         * holds the same number client-side, for the same reason.
         *
         * ---- Server-side reveal gate (spec-streaming-delay-model §4 / §7.3
         * Steps 1–3): the choke point that makes DelayRole LIVE on the host.
         * A Delayed channel's change-gated (UT,value) decisions are routed
         * through Emit and reach the Courier: i.e. the wire, for EVERY client
         * (SDK, curl, third-party, station relay): only once their reveal
         * horizon allows. TrueNow channels bypass entirely and are recorded
         * live. comms.delay is not among them: the delay is DEFINED by the
         * ledger the capture pass writes, and the channel of that name is a
         * readout off the same numbers, so it is delayed like anything else it
         * describes. Courier-thread-only, same discipline as _emitter/_born.
         */

        // The literal MUST match Gonogo.KSP.CommsCoreUplink.DelayTopic, that
        // uplink is KSP-facing (this project builds without the KSP DLLs), so
        // the topic is duplicated here rather than referenced.
        internal const string CommsDelayTopic = "comms.delay";

        // The connectivity MetaTopic (comms.link): a Delayed channel that is
        // EXEMPT from the freeze-on-disconnect gate, exactly as CommsDelayTopic
        // is exempt from its own delay. It REPORTS the freeze (link up/down), so
        // it must escape it: it keeps reporting connected:false through the
        // blackout, each sample landing at a centre one of that centre's own
        // last-connected light-times after its instant, so the client's
        // "NO SIGNAL" flips at the correct delayed instant. Every OTHER Delayed
        // channel still freezes. The literal MUST match
        // Gonogo.KSP.CommsCoreUplink.LinkTopic (duplicated for the same
        // KSP-DLL-free reason as CommsDelayTopic above) and
        // Sitrep.Contract.CommsLink's [SitrepTopic].
        //
        // Not held at home, and not TrueNow either. It is the ACTIVE craft's
        // link, observed from the ground end at that craft's last-connected
        // light-time, so its place is the craft's node: what a vantage learns
        // is when the far end went quiet, which no ledger records and no
        // station holds. Moving it to the home node would reveal an outage at
        // a ground centre the instant it began.
        internal const string ConnectivityMetaTopic = "comms.link";

        /// <summary>
        /// The channels that report the active craft's link itself: whether it is
        /// up (<c>comms.link</c>, <c>comms.connectivity</c>), how strong it is
        /// (<c>comms.signal</c>) and what it lets the ground command
        /// (<c>comms.control</c>). Delayed, and exempt from the freeze, because
        /// each is how an operator learns the link went down: they reveal at the
        /// signal delay in force when the link was last up, through the blackout.
        /// The literals match <c>Gonogo.KSP.CommsCoreUplink</c>'s topics, which
        /// this project cannot reference.
        /// </summary>
        private static readonly HashSet<string> ActiveLinkReports = new HashSet<string>(StringComparer.Ordinal)
        {
            ConnectivityMetaTopic,
            "comms.connectivity",
            "comms.control",
        };

        /// <summary>
        /// Whether <paramref name="topic"/> escapes the freeze-on-disconnect
        /// gate. Each exempt topic reports the blackout, so none can be subject
        /// to it: <see cref="ConnectivityMetaTopic"/> and its siblings for the
        /// active craft's link, and the engine's own report of each craft's
        /// link beside its craft state. A report of a link going quiet sent down
        /// a lane frozen by that same silence would be held until the link came
        /// back, which is the opposite of what it is for.
        ///
        /// <para>Exactly those topics, and each craft's lane of them. A craft's
        /// ordinary telemetry keeps freezing on its own link, and an Uplink's own
        /// per-vessel topic that happens to end the same way is that craft's
        /// telemetry: it is held through a blackout and revealed on the ordinary
        /// terms.</para>
        /// </summary>
        private static bool IsFreezeExempt(string topic) =>
            ActiveLinkReports.Contains(topic)
            || (TryReadLane(topic, out _, out var kept) && ActiveLinkReports.Contains(kept))
            || IsPerVesselField(topic, CraftStatePrefix, CraftLinkSuffix);

        /// <summary>
        /// Whether a craft's blackout leaves <paramref name="topic"/> flowing: a
        /// report of the blackout, or a reading taken where the ground is, which
        /// the freeze never holds.
        /// </summary>
        private bool CrossesBlackout(string topic) =>
            IsFreezeExempt(topic)
            || (_channelDeclarations.TryGetValue(topic, out var declared) && declared.Delay == DelayRole.TrueNow);

        /// <summary>
        /// Whether a sample is the news that a craft was recovered: the end of a
        /// flight by recovery, or the recovery summary and its flag. A crash or
        /// any other end of a flight is not.
        /// </summary>
        private static bool IsRecoveryNews(string topic, object? value) =>
            topic == Sitrep.Host.Recovery.RecoveryTopics.LastSummaryTopic
            || topic == Sitrep.Host.Recovery.RecoveryTopics.HasRecentTopic
            || (topic == Sitrep.Host.Flight.FlightTopics.EndedTopic
                && value is FlightEnded ended
                && ended.Reason == FlightEndReason.Recovered);

        /// <summary>
        /// Whether a sample is the end of a flight by a rewind. A craft with no link
        /// (a kerbal on EVA, a probe out of contact) has no route to say it, and the
        /// rewind that ended its flight does not wait for one.
        /// </summary>
        private static bool IsRevertedEnd(string topic, object? value) =>
            topic == Sitrep.Host.Flight.FlightTopics.EndedTopic
            && value is FlightEnded ended
            && ended.Reason == FlightEndReason.Reverted;

        /// <summary>Whether <paramref name="topic"/> is exactly <paramref name="prefix"/>, one key segment, and <paramref name="suffix"/>.</summary>
        private static bool IsPerVesselField(string topic, string prefix, string suffix)
        {
            if (!topic.StartsWith(prefix, StringComparison.Ordinal))
            {
                return false;
            }
            var dot = topic.IndexOf('.', prefix.Length);
            return dot > prefix.Length
                && topic.Length - dot == suffix.Length
                && string.CompareOrdinal(topic, dot, suffix, 0, suffix.Length) == 0;
        }

        // The built-in uplink-health-self-report channel (see
        // BuildSystemUplinksPayload's doc comment). Unlike every other
        // channel on this class, it is NOT owned by any ISitrepUplink's
        // Manifest: the engine declares and sources it directly in the
        // constructor, because it is the only component that ever sees
        // EVERY registered uplink at once. No _channelOwner entry is ever
        // recorded for it, so IsChannelAvailable treats it as always
        // available (untracked topic == available, per that method's doc
        // comment): appropriate here since the channel reports on OTHER
        // uplinks' availability rather than having any of its own.
        internal const string UplinksTopic = "system.uplinks";

        /// <summary>Every declared setting and whether the settings file holds it; see <see cref="SettingsModel"/>.</summary>
        internal const string SettingsTopic = "settings.gonogo";

        /// <summary>One save press; see <see cref="SaveSettingsArgs"/>.</summary>
        internal const string SaveSettingsCommand = "settings.save";

        /// <summary>Change one of a host mod's own settings; see <see cref="WriteModSettingArgs"/>.</summary>
        internal const string WriteModSettingCommand = "settings.mod.write";


        /// <summary>
        /// <c>trackingStation.bodies.statesAt</c>: where a body is at instants the caller
        /// chose, from the elected propagation provider.
        ///
        /// <para>A command rather than a channel because nothing publishes an answer
        /// to a question nobody has asked: the instants belong to a planning search
        /// over times that have not happened.</para>
        ///
        /// <para>The vantage is ignored, and that is not an oversight. A body's
        /// conic is a published fact rather than something one command centre knows
        /// and another does not, and the elements it is solved from already reach
        /// every client on <c>trackingStation.bodies</c>. There is nothing here for a vantage
        /// to gate.</para>
        /// </summary>
        internal const string BodyStatesAtCommand = "trackingStation.bodies.statesAt";

        /// <summary>
        /// The command asking where the active craft goes from what the asking
        /// command centre last heard. The engine's own, because the answer comes from
        /// the elected propagation provider and the seed from the Courier.
        /// </summary>
        internal const string LastKnownPathCommand = "vessel.trajectory.fromLastKnown";

        /// <summary>
        /// The command asking where a craft goes from each of a list of states the
        /// caller gives. The engine's own, because the answer comes from the elected
        /// propagation provider.
        /// </summary>
        internal const string StatePathsCommand = "system.trajectory.fromState";

        // The ground-side pending-uplink queue self-report channel (see
        // Sitrep.Contract.PendingUplink's doc comment for the prediction-only
        // invariant this carries). Same "engine declares/sources it directly"
        // treatment as UplinksTopic above, for the same reason: no single
        // ISitrepUplink owns the whole in-flight-dispatch roster across every
        // uplink. THIS TASK declares the channel with an EMPTY-queue source
        // only: a declared channel must have a source or sampling
        // KeyNotFounds: the real pending list is wired up in a follow-on
        // task once dispatch bookkeeping exists to populate it.
        internal const string UplinkPendingTopic = "system.uplink.pending";

        // Every gated command's CURRENT verdict, evaluated with no arguments:
        // the addressability answer, published so a control can be drawn dark
        // before the operator presses it. Same "engine declares and sources it
        // directly" treatment as the two topics above, and for the same reason:
        // only the engine sees every CommandDeclaration and every registered
        // ICommandGateEvaluator at once, so no single ISitrepUplink could own
        // this.
        //
        // SAMPLED ON THE MAIN THREAD, unlike every other channel source here.
        // See SampleCommandGates: an evaluator reads live game state, channel
        // mappers run on the Courier thread, and a Unity read from there raises
        // a cross-thread exception that EvaluateGates catches as Unknown. Unknown
        // refuses, so a gate sampled off the main thread would publish every
        // gated command as permanently unavailable and look entirely deliberate
        // doing it. So the mapper below only hands back what the main-thread
        // sampler last wrote.
        internal const string UplinkGatesTopic = "system.uplink.gates";

        /// <summary>
        /// The gate verdicts of delayed commands whose subject is held at the home
        /// command (the career orders), delivered to each vantage after its delay
        /// to home, like the figures those commands act on.
        /// </summary>
        internal const string UplinkGatesHomeTopic = "system.uplink.gates.home";

        /// <summary>
        /// The gate verdicts of every other delayed command, delivered after the
        /// delay to the active craft, like the telemetry those commands act on.
        /// </summary>
        internal const string UplinkGatesCraftTopic = "system.uplink.gates.craft";

        // The contract's unit knowledge, served so the stream describes
        // itself. Everything else the unit system knows is a TypeScript
        // artifact and none of it survives the wire: a consumer that is not
        // TypeScript receives {"heatShieldFlux": 3400.0} and has no way to
        // learn it is kilowatts. Same "engine declares and sources it
        // directly" treatment as the two topics above, for the same reason:
        // it describes the CONTRACT rather than anything an uplink owns.
        internal const string UnitsTopic = "system.units";

        /*
         * Every declared channel's emission counters, so a silent Topic can be
         * told apart from a Topic nobody looked at. Same "engine declares and
         * sources it directly" treatment as the four topics above, and for the
         * strongest version of the same reason: only the engine holds the
         * emitter, the subscription registry, the birth set and the
         * availability map, and the answer is the four of them read together.
         *
         * This exists because an outside observer cannot get it. One vessel
         * channel delivered zero frames in a 20-second capture while another
         * delivered throughout the same one, and every explanation was
         * eliminated by test or measurement without narrowing anything, because
         * "the engine never considered this channel" and "the engine considered
         * it and the emitter declined every value" are indistinguishable from
         * the wire: both are silence. Considered separates them, and the flags
         * on ChannelEmissionEntry name which upstream gate held a
         * never-considered channel back.
         *
         * See ChannelEmissionReport for the shape and for the two ways this
         * report is behind the frame that carries it.
         */
        internal const string ChannelsTopic = "system.channels";

        /// <summary>
        /// Each rate tier's samples a second and every topic some connection asks to have
        /// above base, so a client sizes what it keeps of a topic by the rate it arrives at.
        /// </summary>
        internal const string DataRatesTopic = "system.dataRates";

        // Current one-way signal delay (seconds), snooped off the comms.delay
        // channel's latest revealed value (§7.3 Step 2). 0 = no delay authority
        // (CommsDelaySource.None / signal-delay-disabled / pre-first-emit),
        // which reveals everything live, byte-identical to the pre-gate LAN
        // behaviour. Fail-soft: a non-finite/negative value is treated as 0.
        // Cached descriptor for UnitsTopic; see its source registration.
        private string _unitsDescriptorJson;

        private double _signalDelaySeconds;

        /// <summary>
        /// The unit descriptor, built once and never allowed to fail loudly.
        /// </summary>
        /// <remarks>
        /// Reflection over a contract assembly can fail when one of its types
        /// references something that is not deployed. That is a reason to
        /// serve no descriptor; it is not a reason to break the telemetry
        /// engine, which is what an exception escaping a channel source would
        /// do. An empty string is a consumer seeing "this stream does not
        /// describe itself", which is exactly the state every consumer was in
        /// before this channel existed.
        /// </remarks>
        private string UnitsDescriptorJson()
        {
            if (_unitsDescriptorJson != null)
            {
                return _unitsDescriptorJson;
            }

            try
            {
                _unitsDescriptorJson = UnitDescriptor.ToJson();
            }
            catch (Exception)
            {
                _unitsDescriptorJson = string.Empty;
            }

            return _unitsDescriptorJson;
        }

        /*
         * The craft on screen changed on this tick. What the active node held for
         * the previous craft (its last in-contact delay and rows) is not this
         * craft's to be held at, and the delay still in _signalDelaySeconds is the
         * previous craft's, so it must not be taken as this one's outgoing value.
         * Cleared once the tick's ledger is written. Courier-thread-only.
         */
        private bool _activeVesselSwitched;
        private string? _lastActiveVesselId;

        /*
         * Set on the tick the game, settled and loaded, first reports no active
         * vessel after one was active (the Space Center, an editor, the tracking
         * station with nothing flying, after a revert, a destroy or a recovery).
         * The active vessel's topics are then withdrawn once, as on a switch, so
         * no screen keeps showing a craft that is no longer flying. A craft out
         * of contact is still active and never sets it. _craftLeftFor holds the
         * craft already withdrawn, so the withdrawal is made once per departure.
         * Courier-thread-only.
         */
        private bool _activeVesselLeft;
        private string? _craftLeftFor;

        /*
         * The craft the game stopped flying, the instant its topics were withdrawn
         * at and the delay it was last measured at. The game has no active vessel
         * from that instant, but a command centre has not heard so until the
         * craft's delay has passed, and until then it reads the craft as its light
         * goes on arriving. Null while a craft is active, and when the craft left
         * with no measured delay or by a recovery, which the ground knows at once.
         * Courier-thread-only.
         */
        private sealed class DepartedCraft
        {
            public DepartedCraft(string vesselId, double withdrawnUt, DelayStamp stamp)
            {
                VesselId = vesselId;
                WithdrawnUt = withdrawnUt;
                Stamp = stamp;
            }

            public string VesselId { get; }
            public double WithdrawnUt { get; }
            public DelayStamp Stamp { get; }
        }

        private DepartedCraft? _departedCraft;

        /*
         * The craft the flown one came apart from, while the news of that is still
         * crossing to somebody: when the game moved focus and the delay the old
         * craft was measured at. The game moved, not the player, so a centre is
         * told at the old craft's delay and reads the old craft until then.
         * Courier-thread-only.
         */
        private DepartedCraft? _brokenFrom;

        /// <summary>The craft the game destroyed while it was flown, until the player leaves it or flies one.</summary>
        private string? _destroyedUnderThePlayer;

        /// <summary>
        /// <paramref name="measured"/> for the centres a craft has a radio route
        /// to, and never for the rest: a craft that is destroyed is heard to have
        /// ended only where it could be heard. Its own crew hear of it at once,
        /// in contact or not, whether they read from its seat or, once the seat is
        /// gone, from <see cref="MetaVantage"/>, where no screen on the ground reads
        /// a craft. Read before the tick's own routes are worked out, so these are
        /// the routes it had when it ended. Courier thread only.
        /// </summary>
        private DelayStamp WhereItsEndIsHeard(DelayStamp measured)
        {
            double Seconds(string vantage) => CanHear(vantage, NodeId) ? measured.For(vantage) : double.PositiveInfinity;
            var rows = new Dictionary<string, double> { [MetaVantage] = 0.0 };
            foreach (var centre in _activeCentreIds)
            {
                rows[centre] = Seconds(centre);
            }
            if (_lastActiveVesselId != null)
            {
                // Its own seat is no longer listed as a centre by now, and its crew have no delay to it.
                rows[VesselCentrePrefix + _lastActiveVesselId] = 0.0;
            }
            return new DelayStamp(SubjectConnected(NodeId) ? measured.BaseSeconds : double.PositiveInfinity, rows);
        }

        /// <summary>
        /// <paramref name="left"/>, the leaving of a wreck, timed so that a centre
        /// the craft's end reaches hears it when that end arrives: at once where it
        /// has arrived already, and exactly when it was due where it has not.
        /// A centre the end never reaches hears of the leaving at its own delay.
        /// Courier thread only.
        /// </summary>
        private DepartedCraft NoLaterThanItsEndIsHeard(DepartedCraft left, DepartedCraft ended)
        {
            double Seconds(double leaving, double ending)
            {
                var endDue = _courier.ArrivalUt(ended.WithdrawnUt, ending);
                return double.IsInfinity(endDue) ? leaving : Math.Max(0.0, endDue - left.WithdrawnUt);
            }
            var rows = new Dictionary<string, double>();
            var vantages = new HashSet<string>(_activeCentreIds, StringComparer.Ordinal) { MetaVantage };
            vantages.UnionWith(left.Stamp.ByVantage()?.Keys ?? Enumerable.Empty<string>());
            vantages.UnionWith(ended.Stamp.ByVantage()?.Keys ?? Enumerable.Empty<string>());
            foreach (var vantage in vantages)
            {
                rows[vantage] = Seconds(left.Stamp.For(vantage), ended.Stamp.For(vantage));
            }
            return new DepartedCraft(left.VesselId, left.WithdrawnUt, new DelayStamp(Seconds(left.Stamp.BaseSeconds, ended.Stamp.BaseSeconds), rows));
        }

        // Per-subject last-connected delay, keyed by NodeForTopic: what
        // RefreshLedgerDelays holds a dark subject's node default at.
        private readonly Dictionary<string, double> _subjectLastConnectedDelay =
            new Dictionary<string, double>();

        /// <summary>
        /// Each subject node's whole ledger row set as it stood on the last tick
        /// the subject was in contact: every centre's own signal delay to it, and
        /// "never" for a centre that had no route. A freeze-exempt report is
        /// sent under this while the subject is dark, so each centre learns of
        /// the outage at its own signal delay and a centre that could not hear
        /// the craft before it went quiet does not hear that it did.
        /// </summary>
        private readonly Dictionary<string, DelayStamp> _subjectLastConnectedStamp =
            new Dictionary<string, DelayStamp>();

        /*
         * The active-vessel node's rows as they stood on the last tick the delay
         * source could measure a path, and the UT of the first tick it could not.
         * A craft that is gone (destroyed, recovered) has no path, so the ledger
         * reads 0 for it from that tick on; a fact about the craft that is
         * recorded after that is timed by these rows instead, so the end of a
         * flight is never delivered ahead of the flight's own last samples.
         * Courier-thread-only.
         */
        private DelayStamp? _lastMeasuredStamp;
        private double? _unmeasuredSinceUt;

        /*
         * Set on a switch of active craft and cleared by the first tick the delay
         * source measures a path for the new one. Until then no delay to the
         * active craft is known, so its readings are held and a command to it is
         * refused, instead of being timed by the craft left behind or by 0.
         * ActivePathUnknown covers this and every other case.
         * Courier-thread-only.
         */
        private bool _awaitingFirstMeasuredPath;

        /*
         * Whether the delay source has measured a path since the active craft was
         * last out of contact, and whether the craft is in contact now with none
         * measured yet. A path that goes unmeasured after a measurement keeps the
         * last figure; one never measured has no figure to keep.
         * Courier-thread-only.
         */
        private bool _pathMeasuredInContact;
        private bool _unmeasuredInContact;

        /// <summary>Whether the newest reading of the active craft's delay home found no path to measure.</summary>
        private bool _activePathUnmeasured;

        // The routed light-time last written for each fleet.<guid> node. Shadows
        // the ledger's node-default purely so SetVesselDelay can snapshot the
        // OUTGOING value into _subjectLastConnectedDelay, the role
        // _signalDelaySeconds plays for the "system" subject in
        // CaptureSignalDelay. Courier-thread-only, cleaned with the subject.
        private readonly Dictionary<string, double> _vesselNodeDelay =
            new Dictionary<string, double>();

        // AUTHORITATIVE, subscription-independent server-side delay source (see
        // IUplinkHost.SetSignalDelaySource): the closure the bundled comms
        // uplink registers to compute comms.delay on the MAIN thread every tick,
        // reading the live elected backend the way its AddSampledSource capture
        // does. Invoked in RunCaptures (main-loop thread), its CommsDelay result
        // carried on the TickJob and applied to _signalDelaySeconds in
        // ProcessTick BEFORE the channel loop: so the gate learns the delay
        // regardless of how comms.delay is otherwise registered (Publisher /
        // AddSampledSource, never AddChannelSource in production) and regardless
        // of whether any client subscribed comms.delay. Set once at registration
        // (before Start), only read afterward; _signalDelaySourceDisabled is the
        // single mutable-after-start field (a volatile bool, same discipline as
        // SampledSource.Disabled) flipped by the fail-soft path / owner going
        // Unavailable so a throwing source stops running on the main-loop thread.
        private Func<KspSnapshot?, CommsDelay?>? _signalDelaySource;
        private string _signalDelaySourceOwnerId = "";
        private volatile bool _signalDelaySourceDisabled;

        // The DROP EVENT's source (see IUplinkHost.SetPathBreakSource), sourced
        // and disciplined exactly as _signalDelaySource above: a main-thread
        // closure reading the elected backend, captured every tick in
        // CapturePathBreakOnMain, carried on the TickJob and spent Courier-side
        // in ApplyPathBreak on INetwork.DropPath, BEFORE the clock advances so a
        // break is on the books before any delivery it dooms can fire.
        private Func<KspSnapshot?, double, IReadOnlyList<PathBreak>?>? _pathBreakSource;
        private string _pathBreakSourceOwnerId = "";
        private volatile bool _pathBreakSourceDisabled;

        // Freeze-on-disconnect (server-side reveal-gate enforcement): the
        // subscription-independent CONNECTED/DISCONNECTED signal, sourced the
        // SAME way _signalDelaySource sources the delay (a main-thread closure
        // reading the elected comms backend's Connectivity(), registered via
        // IUplinkHost.SetConnectivitySource, captured every tick in
        // CaptureConnectivityOnMain and applied Courier-side in
        // RefreshConnectivityFromCapability BEFORE the channel loop/FlushReveal).
        //
        // When the link is DOWN, a Delayed channel is withheld as if the reveal
        // horizon were infinitely far off (RevealDelayFor returns +Inf → Emit
        // buffers rather than records live) AND FlushReveal releases nothing,
        // even a pre-outage in-flight entry whose finite horizon the clock would
        // otherwise overtake: so telemetry FREEZES at last-known. TrueNow
        // channels (comms.connectivity / time.* / trackingStation.bodies) still flow,
        // along with the freeze-exempt comms.link, so the operator sees the
        // outage live. This is DISTINCT
        // from delay==0: a genuine connected, in-LOS zero-distance link still
        // reveals live; only a real down-link freezes.
        //
        // Default true and fail-soft to true: unknown / no authority / a source
        // that threw ⇒ treated as CONNECTED (reveal per normal delay), so this
        // can never worsen today's LAN (no-comms-uplink) behaviour. Only a
        // non-null capture result flips it; a null leaves the last value.
        // Courier-thread-only, same discipline as _signalDelaySeconds.
        // Per-subject current connectivity, keyed by NodeForTopic
        // (fleet.<guid> or "system"). A subject absent from the map reads as
        // CONNECTED (never spuriously frozen). This is the freeze lever: a
        // disconnected subject's Delayed topics get +Inf in RevealDelayFor.
        private readonly Dictionary<string, bool> _subjectConnected =
            new Dictionary<string, bool>();
        private Func<KspSnapshot?, bool?>? _connectivitySource;
        private string _connectivitySourceOwnerId = "";
        private volatile bool _connectivitySourceDisabled;

        // Connectivity history (UT-ascending): every CONNECTED/DISCONNECTED
        // TRANSITION the live source reported, stamped with the tick UT it took
        // effect. FlushReveal's per-entry gate consults ConnectivityAt(entry.Ut)
        // to decide whether a buffered Delayed sample was captured while the
        // link was up (reveal, the pre-outage tail) or during the blackout
        // (withhold: frozen). Bounded to a small window behind the current
        // horizon (PruneConnectivityHistory): once every buffered sample older
        // than a transition has revealed or been dropped, that transition can
        // never be queried again. Courier-thread-only, same discipline as
        // _commsConnected. Seeded with the default-connected state at UT 0 so a
        // lookup before the first real transition fails soft to CONNECTED.
        // Per-subject connectivity-interval history: node ->
        // UT-ascending transition list. FlushReveal's per-entry gate consults
        // ConnectivityAt(NodeFor(topic), entry.Ut) to decide whether a
        // buffered Delayed sample was captured while THAT subject's link was up
        // (reveal, the pre-outage tail) or during its blackout (withhold,
        // frozen). A stateless per-subject bool cannot do this: the decision is
        // per-sample-UT. Each list is bounded by PruneConnectivityHistory(node)
        // and seeded (-Inf, true) on first transition. Courier-thread-only.
        private readonly Dictionary<string, List<(double Ut, bool Connected)>> _subjectConnectivityHistory =
            new Dictionary<string, List<(double, bool)>>();

        // Per-topic buffer of change-gated (UT,value) decisions for Delayed
        // channels not yet past their reveal horizon. Flushed to the Courier in
        // insertion (UT-ascending) order once the horizon reaches each entry
        // (see FlushReveal). Bounded by the delay window, entries leave as the
        // horizon advances: never by session length (§5.1). Courier-thread-only.
        private readonly Dictionary<string, List<BufferedReveal>> _revealBuffer =
            new Dictionary<string, List<BufferedReveal>>();

        // Per-topic UT of the last sample that reached the Courier, i.e. the last
        // one the ground will ever have on that topic before whatever comes next.
        // It is the left-hand edge a Meta.GapSinceUt names, so it has to be known
        // at the moment a sample is DROPPED rather than reconstructed afterwards
        // (by then the record has no entry to read it off).
        // Courier-thread-only, same discipline as _revealBuffer.
        private readonly Dictionary<string, double> _lastRecordedUt = new Dictionary<string, double>();

        // Per-topic pending Meta.GapSinceUt: set the first time a sample is
        // dropped rather than held, cleared when the next delivered sample
        // carries it out. Set ONCE per break, not per dropped sample: every drop
        // in one run of them widens the same hole, and its left-hand edge is
        // fixed at the last sample the ground actually has.
        // Courier-thread-only.
        private readonly Dictionary<string, double> _pendingGapSinceUt = new Dictionary<string, double>();

        // The seat of the craft the last switch left, whose pages read live what the switch dropped.
        private string? _seatSwitchedFrom;

        // What each craft's topics took while it was out of contact, oldest first,
        // held until the link returns and the release hands it to the Courier. Kept
        // apart from _revealBuffer, whose entries all mature on a finite horizon.
        // Courier-thread-only.
        private readonly Dictionary<string, Recording> _recordings = new Dictionary<string, Recording>();

        // Topics that had a sample held since their craft lost its link, whether the
        // sample is still aboard or has left as a span. Courier-thread-only.
        private readonly HashSet<string> _recordedWhileDark = new HashSet<string>(StringComparer.Ordinal);

        // Heap held by _recordings, as HeldSampleSize counts it.
        private long _recordedBytes;

        // Per topic, the bytes one UNPACKED sample costs, re-measured every
        // HeldSampleRemeasureEvery samples: walking a 60 KB tree on each of the
        // samples a dark craft takes would cost more than holding them. Only a
        // tree the codec cannot pack is counted this way.
        private readonly HeldSampleCodec _heldSampleCodec = new HeldSampleCodec();

        private readonly Dictionary<string, (long Bytes, int Since)> _heldSampleBytes = new Dictionary<string, (long, int)>();

        private const int HeldSampleRemeasureEvery = 32;

        private const long UnsizedSampleBytes = 64 * 1024;

        // What an unpacked tree weighs in heap against its wire size, measured on
        // vessel.parts, comms.contacts and a flat scalar topic (5.0, 3.5 and 4.0).
        private const int HeldTreeToWireRatio = 4;

        // What a packed sample's JSON weighs against its pack before deflate, in
        // quarters: numbers are longer as text. Measured on vessel.parts (1.2).
        private const int WireQuartersPerPackedByte = 5;

        // Craft whose recording is still being released, and the release's
        // allowance: bytes and samples earned since it last spent any, never more
        // than one burst. See ReleaseBytesPerSecond.
        private readonly HashSet<string> _releasing = new HashSet<string>();
        private double _releaseBytesCredit = ReleaseBurstBytes;
        private double _releaseSamplesCredit = ReleaseSamplesPerSecond;
        private double _releaseCreditAtSec = double.NaN;
        private Func<double>? _releaseClock;

        private double _nowReleaseSec() => (_releaseClock ?? _nowRealSec)();

        // Per-subject UT of the current outage's start, held for as long as it
        // runs so the Courier's link-down mark can be re-applied at the ORIGINAL
        // instant on every disconnected tick rather than drifting forward.
        // See SetSubjectConnected. Courier-thread-only.
        private readonly Dictionary<string, double> _subjectDarkSinceUt = new Dictionary<string, double>();

        /// <summary>
        /// Which fleet vessels <see cref="SetVesselConnectivity"/> named during
        /// this tick: the roster, arriving one call at a time.
        ///
        /// <para>The engine is never told a vessel was destroyed, and there is no
        /// contract method that could tell it. What it has is the rule that the
        /// ungated capture reports every vessel on every tick, which makes an id
        /// missing from a tick the same fact. See
        /// <see cref="ReleaseSubjectsGoneFromTheRoster"/>.</para>
        ///
        /// <para>Courier-thread-only, cleared at the top of each tick's handle
        /// phase.</para>
        /// </summary>
        private readonly HashSet<string> _fleetVesselsThisTick = new HashSet<string>();

        /// <summary>
        /// The most managed heap, in bytes, the recorder may hold across every
        /// craft and topic at once. There is no count cap and no per-topic or
        /// per-craft share inside it: when it is passed, the oldest held samples
        /// go first, across all of them (see <see cref="ShedOldestRecordings"/>).
        ///
        /// <para>1 GiB, of samples packed by <see cref="HeldSampleCodec"/>. A held
        /// sample is the flattened tree a channel source returns, which costs about
        /// five times its wire size as a tree (a 68 part <c>vessel.parts</c> sample
        /// is 60 KB on the wire and 301 KB as a tree) and about a seventh of it
        /// packed (8 KB on measured shapes, 8 to 15 KB on a real craft). At the
        /// roughly 4 changes a second the old per-topic cap assumed, one craft's
        /// parts take 120 to 200 MB per hour at 1x and the rest of its topics add
        /// a quarter, so 1 GiB is about five craft-hours of full telemetry at 1x.
        /// Under warp the rate is per real second, not per game second: a three
        /// day outage at 1000x is 260 real seconds, 1200 samples of each topic and
        /// about 25 MB for the whole craft, so a constellation of forty craft dark
        /// for three days fits.</para>
        ///
        /// <para>It is a bound on what the process may pile up while waiting for a
        /// link, not a share of memory the mod expects to use: nothing is held
        /// while links are up.</para>
        /// </summary>
        internal const long RecorderBudgetBytes = 1L << 30;

        /// <summary>
        /// Heap the recorder may hold, after
        /// <see cref="SetRecorderBudgetForTests"/>.
        /// </summary>
        private long _recorderBudgetBytes = RecorderBudgetBytes;

        /// <summary>
        /// The pace a recording is released at, in bytes of the sample's packed
        /// form before deflate (within a tenth of its wire size) per second,
        /// across every craft and every command centre with a screen to send it
        /// to: 1 MiB. A centre with no screen adds nothing (see
        /// <see cref="TakeOldestFirst"/>). That is ten times the live stream's 97 KB/s
        /// on one client and nine times under the 9 MB in one second an unpaced
        /// three day release put on the wire. A 27 MB release (the rig's three
        /// day outage) takes under half a minute, and an hour of one craft at 1x
        /// (about 1 GB of wire) takes 16 minutes, over which the client keeps
        /// the part its chart can show.
        /// </summary>
        internal const long ReleaseBytesPerSecond = 1L << 20;

        /// <summary>The most a single moment of a release may carry: the first lump of a reacquisition, and the ceiling idle credit builds up to.</summary>
        internal const long ReleaseBurstBytes = 4L << 20;

        /// <summary>
        /// Samples released per second, across every topic and craft. Held under
        /// <see cref="BlackoutReplayBudget"/> with room to spare, because that
        /// budget counts per second of the same clock the pacing earns on.
        /// </summary>
        internal const int ReleaseSamplesPerSecond = 2000;

        /// <summary>
        /// Soft cap on samples a release hands the Courier per second of the
        /// release clock (the same real-time axis the pacing earns credit on),
        /// across every topic and subject.
        ///
        /// <para>A release is paced (see <see cref="ReleaseSamplesPerSecond"/>),
        /// so steady state is zero and a long outage's recovery is a flat run at
        /// the pacing rate for as long as it takes. The threshold is that rate
        /// with a margin, set to catch the shapes that are not a paced release: a
        /// link flapping across the edge every tick, or a recording being drained
        /// without being emptied.</para>
        /// </summary>
        internal const double BlackoutReplayBudget = ReleaseSamplesPerSecond * 2;

        private PerfBudget? _blackoutReplayBudget;

        /// <summary>
        /// Soft cap on BINARY-LANE frames this engine puts on the wire per
        /// second, counted per frame rather than per segment, and summed across
        /// every opaque topic and every subscriber.
        ///
        /// <para><b>Derived, not picked.</b> The lane exists for batched media,
        /// and the shape it was sized against is push-to-talk audio on the 20 ms
        /// Opus grid batched to 200 ms, which is 5 frames/sec per talker per
        /// subscriber. The realistic worst case anyone has argued for is three
        /// talkers heard by three screens: 9 combinations, 45 frames/sec.
        /// 250 is ~5.5x that, deliberately the same multiple the app-side
        /// <c>RADIO_CHUNK_BUDGET</c> already uses so the two numbers stay
        /// comparable when read side by side.</para>
        ///
        /// <para>What it is really watching for is a producer that forgot to
        /// batch. Unbatched, the same three-talkers-three-screens case is 450
        /// frames/sec and trips this immediately, which is the intended
        /// diagnosis: the per-frame envelope, not the payload, is what costs on
        /// this lane, and a linear-scan delivery schedule ticked once per UT
        /// second makes an unbatched grid expensive out of all proportion to
        /// its bandwidth.</para>
        /// </summary>
        internal const double BinaryFrameBudget = 250;

        private PerfBudget? _binaryFrameBudget;

        /// <summary>
        /// UT between two builds of a Delayed topic nobody is subscribed to. What a
        /// client joining later is handed is the newest sample that has arrived, so
        /// this bounds how old that can be beyond the delay itself.
        /// </summary>
        internal const double WarmIntervalUt = 5.0;

        /// <summary>Warm builds per UT second above which <see cref="_warmSampleBudget"/> warns: every Delayed topic of a large install, well within one tick's worth.</summary>
        internal const double WarmSampleBudget = 400;

        private PerfBudget? _warmSampleBudget;

        /// <summary>Evaluations per UT second of a topic an Uplink holds above the base rate, above which <see cref="_heldRateBudget"/> warns: the fastest rate a hold may ask for, several times over.</summary>
        internal const double HeldRateBudget = 200;

        private PerfBudget? _heldRateBudget;

        /// <inheritdoc />
        public IDisposable HoldRate(string topic, double samplesPerSecond)
        {
            RequireChannelDeclared(topic, nameof(HoldRate));
            return Cadence.Hold(topic, samplesPerSecond);
        }

        /// <summary>Courier-thread-only: the UT each unsubscribed Delayed topic was last built at.</summary>
        private readonly Dictionary<string, double> _lastWarmUt = new Dictionary<string, double>(StringComparer.Ordinal);

        /// <summary>Courier-thread-only: the UT each unsubscribed Delayed topic was last asked about, built or not.</summary>
        private readonly Dictionary<string, double> _lastWarmAskedUt = new Dictionary<string, double>(StringComparer.Ordinal);

        /// <summary>
        /// Courier-thread-only: whether a topic nobody reads is built this tick so its
        /// newest arrived sample is current when someone does. Only Delayed topics
        /// qualify, since a topic that reaches the centre at once is built for its
        /// first subscriber the moment it subscribes. A UT that has not advanced
        /// past the last build, a stopped clock or a rewind, is due, and so is a UT
        /// equal to the one the topic was last asked at, since the clock can stop
        /// less than one interval past the last build.
        /// </summary>
        private bool WarmSampleDue(string topic, double ut)
        {
            if (!_channelDeclarations.TryGetValue(topic, out var declaration) || declaration.Delay != DelayRole.Delayed)
            {
                return false;
            }
            var hasLast = _lastWarmUt.TryGetValue(topic, out var last);
            var clockStopped = _lastWarmAskedUt.TryGetValue(topic, out var asked) && ut == asked;
            _lastWarmAskedUt[topic] = ut;
            if (!clockStopped && hasLast && ut > last && ut - last < WarmIntervalUt)
            {
                return false;
            }
            _lastWarmUt[topic] = ut;
            /*
             * The budget's window is UT, which a stopped clock never advances: every
             * build at an unchanged UT would pile into one window that cannot trim.
             * Those builds are paced by the sample gate in real time instead.
             */
            if (!hasLast || ut > last)
            {
                _warmSampleBudget?.Record(1, ut);
            }
            _emitter.NotifySubscribed(topic);
            return true;
        }

        // Ground-side pending-uplink roster backing system.uplink.pending (see
        // UplinkPendingTopic's doc comment). Courier-thread-only, same
        // discipline as _signalDelaySeconds above: EVERY mutation/read happens
        // inside a job the single-threaded CourierLoop dequeues one at a
        // time -- ProcessDispatchCommand (appends), the UplinkPendingTopic
        // channel-source mapper and the prune step (both run inside
        // ProcessTick) -- so no lock is needed; the Courier thread itself is
        // the mutual-exclusion boundary. Confirmed by RefreshSignalDelayFromCapability's
        // own doc comment ("Mapper runs on the Courier thread") for the
        // identical _channelSources[topic] invocation pattern.
        private readonly List<PendingUplink> _pending = new List<PendingUplink>();

        /// <summary>Which connection dispatched each <see cref="_pending"/> entry, by its id, for <see cref="FilterPendingForViewer"/>. Courier-thread-only.</summary>
        private readonly Dictionary<string, string> _pendingDispatcher = new Dictionary<string, string>();

        /// <summary>
        /// The queued commands that came back refused or failed lately, oldest
        /// first, backing <see cref="PendingUplinkQueue.Settled"/>. Courier-thread-only,
        /// like <see cref="_pending"/>.
        /// </summary>
        private readonly List<SettledUplink> _settled = new List<SettledUplink>();

        /// <summary>Which connection dispatched each <see cref="_settled"/> entry, by its id. Courier-thread-only.</summary>
        private readonly Dictionary<string, string> _settledDispatcher = new Dictionary<string, string>();

        /// <summary>How long a settled outcome stays on the queue, in game seconds.</summary>
        private const double SettledKeepSeconds = 300.0;

        /// <summary>How many settled outcomes the queue keeps at most.</summary>
        private const int SettledKeepCount = 16;

        private readonly Dictionary<string, ChannelDeclaration> _channelDeclarations = new Dictionary<string, ChannelDeclaration>();

        /// <summary>The declaration <paramref name="topic"/> was registered with, or null when it was not.</summary>
        internal ChannelDeclaration? DeclarationOf(string topic) =>
            _channelDeclarations.TryGetValue(topic, out var declaration) ? declaration : null;

        /// <summary>Every static channel a registered Uplink declared, with whether it was declared addressed.</summary>
        internal IReadOnlyList<(ChannelDeclaration Declaration, bool Addressed)> UplinkChannels() =>
            _channelOwner.Keys
                .Where(topic => FindDynamicNamespaceForTopic(topic) == null)
                .Select(topic => (_channelDeclarations[topic], _addressedTopics.Contains(topic)))
                .ToList();

        /// <summary>Every dynamic namespace a registered Uplink declared, by prefix, with its template.</summary>
        internal IReadOnlyList<(string Prefix, ChannelDeclaration Template)> UplinkNamespaces() =>
            _dynamicNamespaces.Select(entry => (entry.Key, entry.Value)).ToList();

        private readonly Dictionary<string, Func<KspSnapshot?, object?>> _channelSources = new Dictionary<string, Func<KspSnapshot?, object?>>();

        /// <summary>
        /// How often each pull channel is built, UT per topic: every topic at
        /// <see cref="SampleCadence.IntervalUt"/> unless a connection asks for a
        /// faster tier on it or a development override says otherwise. See
        /// <see cref="TopicCadence"/>.
        /// </summary>
        public TopicCadence Cadence { get; } = new TopicCadence();

        /// <summary>The memory census, logged on an interval once a development tool turns it on. See <see cref="MemoryCensus"/>.</summary>
        public MemoryCensus Census { get; } = new MemoryCensus();

        /// <summary>Per-topic publish cost, logged on an interval once a development tool turns it on. See <see cref="TopicPublishStats"/>.</summary>
        public TopicPublishStats PublishStats { get; } = new TopicPublishStats();

        /// <summary>
        /// Run <paramref name="topic"/> at <paramref name="hz"/> samples per UT second
        /// from the next tick, and log what is now in force. Refused, with the reason in
        /// <paramref name="message"/>, for a topic that has no pull channel or a rate
        /// <see cref="TopicCadence.TrySetRateHz"/> will not take.
        /// </summary>
        public bool TrySetTopicRate(string topic, double hz, out string message)
        {
            if (!_channelSources.ContainsKey(topic))
            {
                message = topic + " is not a pull channel this engine builds";
                return false;
            }
            if (!Cadence.TrySetRateHz(topic, hz, out var refusal))
            {
                message = refusal ?? "refused";
                return false;
            }
            message = Cadence.Describe();
            LogHostInfo(TopicPublishStats.LogPrefix + " topic rates now: " + message);
            return true;
        }

        /// <summary>What <paramref name="topic"/>'s source produces now, with no snapshot, or null when it has no source.</summary>
        internal object? PayloadOf(string topic) =>
            _channelSources.TryGetValue(topic, out var source) ? source(null) : null;

        // Dynamic namespaces (see IUplinkHost.RegisterDynamicNamespace):
        // prefix -> (template declaration, owning uplink id). A concrete
        // "prefix + subTopic" topic is lazily materialized into
        // _channelDeclarations/_channelOwner (cloned from the template) the
        // first time it is published or subscribed; see
        // EnsureDynamicTopicDeclared/FindDynamicNamespaceForTopic. Ordered
        // by insertion is irrelevant; prefixes are matched by simple
        // StartsWith, so two prefixes where one is a prefix of the other
        // would be ambiguous, not a real concern for the small, hand-owned
        // set of dynamic namespaces this exists for today.
        private readonly Dictionary<string, ChannelDeclaration> _dynamicNamespaces = new Dictionary<string, ChannelDeclaration>();
        private readonly Dictionary<string, string> _dynamicNamespaceOwner = new Dictionary<string, string>();

        // Prefixes of the dynamic namespaces that declared
        // ChannelDeclaration.PerVesselNode: NodeFor routes a topic under one of
        // them onto that craft's own fleet.<guid> node. Written during
        // Register() (before Start()), same single-writer-before-start
        // discipline as _dynamicNamespaces above, then only read.
        private readonly List<string> _perVesselNamespacePrefixes = new List<string> { CraftStatePrefix };

        // Static topics that declared ChannelDeclaration.HeldAtHome: NodeFor routes
        // them onto HomeCommandNode. Written during RegisterUplink (before Start()),
        // same single-writer-before-start discipline as the prefixes above.
        private readonly HashSet<string> _heldAtHomeTopics = new HashSet<string>(StringComparer.Ordinal);

        // Prefixes of the dynamic namespaces that declared
        // ChannelDeclaration.HeldAtHome: every topic under one records on
        // HomeCommandNode. Same single-writer-before-start discipline.
        private readonly List<string> _heldAtHomePrefixes = new List<string>();

        // Topics and namespace prefixes that declared ChannelDeclaration.KeptAtHome.
        // Only stated on the roster: no routing reads them. Same single-writer-before-start discipline.
        private readonly HashSet<string> _keptAtHomeTopics = new HashSet<string>(StringComparer.Ordinal);
        private readonly List<string> _keptAtHomePrefixes = new List<string>();

        private bool UnderHeldAtHomePrefix(string topic)
        {
            foreach (var prefix in _heldAtHomePrefixes)
            {
                if (topic.StartsWith(prefix, StringComparison.Ordinal))
                {
                    return true;
                }
            }
            return false;
        }

        // Per-prefix listeners registered via IDynamicChannelSource.OnSubscribed
        // (Gap A of the terminal-integrity adversarial review), invoked from
        // ProcessSubscribe, on the COURIER thread, once per individual session
        // subscribe under the owning prefix. Populated only during Register()
        // (before Start()), same single-writer-before-start discipline as
        // _dynamicNamespaces/_dynamicNamespaceOwner above; read-only (well,
        // appended to via AddDynamicNamespaceSubscribeListener before Start(),
        // then only enumerated) on the Courier thread afterward.
        private readonly Dictionary<string, List<Action<string>>> _dynamicNamespaceSubscribeListeners = new Dictionary<string, List<Action<string>>>();

        private readonly Dictionary<string, CommandDeclaration> _commandDeclarations = new Dictionary<string, CommandDeclaration>();
        private readonly Dictionary<string, Func<object?, object?>> _commandHandlers = new Dictionary<string, Func<object?, object?>>();
        private readonly Dictionary<string, Func<object?, string, object?>> _vantageCommandHandlers =
            new Dictionary<string, Func<object?, string, object?>>();

        /// <summary>
        /// The args type each command's handler binds its wire args to, so a
        /// dispatch whose args cannot bind is refused as malformed before any
        /// handler runs (see <see cref="UnbindableArgsReason"/>).
        /// </summary>
        private readonly Dictionary<string, Type> _commandArgTypes = new Dictionary<string, Type>();

        // Owner travels WITH each sampler (rather than a parallel dictionary
        // keyed by the sampler instance) because a sampler has no natural
        // string key the way a channel/command topic does. Populated in
        // AddSampler from _currentRegisteringUplinkId, same mechanism
        // _channelOwner/_commandOwner use below.
        private readonly List<(string OwnerId, ISnapshotSampler Sampler)> _samplers = new List<(string OwnerId, ISnapshotSampler Sampler)>();

        // Capture-on-main / handle-on-Courier sources (see
        // IUplinkHost.AddSampledSource). Populated in AddSampledSource before
        // Start(), then only ENUMERATED afterward (RunCaptures on the
        // main-loop thread, ProcessTick's capture loop on the Courier thread);
        // never mutated post-Start, same single-writer-before-start rule
        // the other registration collections rely on. Each entry's Disabled
        // flag IS mutated post-start (fail-soft), but it is a volatile bool
        // whose read/write is atomic across the main-loop / Courier threads
        // (see SampledSource): the ONLY mutable-after-start cross-thread
        // state here, deliberately kept to a single atomic flag.
        private readonly List<SampledSource> _sampledSources = new List<SampledSource>();
        private readonly Dictionary<string, Availability> _availability = new Dictionary<string, Availability>();

        /// <summary>
        /// The Uplinks taken down by a throw while the game was running (a channel
        /// mapper, a sampler or a sampled source's handle), as against one refused
        /// at load. Courier-thread-owned, like <see cref="_availability"/>.
        /// </summary>
        private readonly HashSet<string> _stoppedWhileRunning = new HashSet<string>();

        /// <summary>
        /// Commands whose handler has thrown, by command. Courier thread only,
        /// the same rule as <see cref="_availability"/>.
        ///
        /// <para>Per command rather than per uplink. A throwing handler is a bug
        /// in that handler, and its siblings share no state through the engine
        /// that the throw could have corrupted, so refusing them protects nothing
        /// and hides the cause. One throw fails that one request and the command
        /// stays available, because the cause is as likely a single part or craft
        /// as the handler. <see cref="CommandFailureThreshold"/> consecutive throws
        /// suspend the command for <see cref="CommandSuspensionSeconds"/>, which
        /// keeps a handler that throws on every call from running at the rate it
        /// is pressed. A successful call clears the count, and a timeline reset
        /// clears every entry.</para>
        /// </summary>
        private readonly Dictionary<string, CommandFailure> _failedCommands =
            new Dictionary<string, CommandFailure>(StringComparer.Ordinal);

        private const int CommandFailureThreshold = 3;
        private const double CommandSuspensionSeconds = 30.0;

        private sealed class CommandFailure
        {
            public int Consecutive;
            public string Reason = "";
            public double SuspendedUntilSec = double.NegativeInfinity;
        }

        /// <summary>
        /// Gate evaluations that have thrown, by command and gate kind, so a
        /// throw repeated at the sampling cadence is logged once rather than
        /// twice a second. Written from whichever thread evaluates.
        /// </summary>
        private readonly ConcurrentDictionary<string, byte> _loggedGateThrows =
            new ConcurrentDictionary<string, byte>(StringComparer.Ordinal);

        // Retained uplink instances, keyed by Manifest.Id: populated in
        // RegisterUplink alongside _availability/_channelOwner/_commandOwner.
        // Unlike those maps (which only track ownership/status BY id), this
        // one keeps the actual ISitrepUplink reference, because the built-in
        // system.uplinks channel source (see BuildSystemUplinksPayload) needs
        // to poll each uplink's own ISitrepUplink.Health.Health(): the
        // engine is the only component that ever sees every registered
        // uplink at once, so this is the sole place that self-report can be
        // aggregated. Single-writer-before-start, same discipline as every
        // other registration collection on this class (see the NOTE above
        // Start()): read-only after Start(), safe for the Courier thread to
        // enumerate without locking.
        private readonly Dictionary<string, ISitrepUplink> _registeredUplinks = new Dictionary<string, ISitrepUplink>();

        /// <summary>
        /// The contract version each discovered uplink declared it was built against,
        /// keyed by id, recorded for the refused and the accepted alike so
        /// <see cref="BuildSystemUplinksPayload"/> can state it on every roster entry.
        /// Empty for an uplink registered through <see cref="RegisterUplink"/> directly
        /// (no discovery, so nothing declared a version), whose entry reports null.
        /// </summary>
        private readonly Dictionary<string, ContractDeclaration> _declaredContract = new Dictionary<string, ContractDeclaration>();

        /// <summary>
        /// Every uplink refused at discovery, keyed by id: by
        /// <see cref="PassesContractMajorCheck"/>, or for a manifest that cannot
        /// register (see <see cref="ManifestRefusal"/>).
        /// Refusal skips <see cref="RegisterUplink"/> entirely, so these ids are absent
        /// from <see cref="_registeredUplinks"/> and used to be absent from
        /// <see cref="UplinksTopic"/> with them: an operator saw the capability simply
        /// not exist, with nothing anywhere saying why. They ride the roster as
        /// present-and-refused instead.
        /// </summary>
        private readonly Dictionary<string, ContractRefusal> _contractRefusals = new Dictionary<string, ContractRefusal>();

        // Thread-safe MIRROR of "which topics currently have >=1 subscriber",
        // maintained on the Courier thread (the only writer, Process
        // Subscribe/Unsubscribe/Disconnect + the C2-3 subscribe rollback, in
        // lock-step with _subscriptions) and READ on the main-loop thread by
        // RunCaptures to subscription-gate a SampledSource's capture (see
        // AddSampledSource's prefix overload / SampledSource.TopicPrefixes).
        // _subscriptions itself is a plain Dictionary that must never be touched
        // off the Courier thread, so a capture running on the main-loop thread
        // cannot consult it directly; this ConcurrentDictionary is the
        // cross-thread window onto the same fact. Keyed by full concrete topic
        // (dynamic sub-topics included), value byte is unused.
        private readonly ConcurrentDictionary<string, byte> _subscribedTopics = new ConcurrentDictionary<string, byte>();

        /// <summary>
        /// Records a 0 -> 1 subscription in the mirror. A topic the gate sampler
        /// feeds also makes the next frame's sample due at once, because it has
        /// published nothing for a topic nobody was reading.
        /// </summary>
        private int _sampleRequested;

        /// <summary>
        /// Asks the sampling loop for a fresh sample at its next opportunity, outside its
        /// cadence. A topic's first subscriber is otherwise handed the last value held
        /// from the previous subscriber and waits out the cadence for a current one, which
        /// while the game is paused is up to a second.
        /// </summary>
        public void RequestSample() => Volatile.Write(ref _sampleRequested, 1);

        /// <summary>True once per <see cref="RequestSample"/>, to the sampling loop that acts on it.</summary>
        public bool TakeSampleRequest() => Interlocked.Exchange(ref _sampleRequested, 0) == 1;

        /// <summary>Counts every change to <see cref="_subscribedTopics"/>, moved after the change is made.</summary>
        private int _subscribedTopicsVersion;

        /// <summary>
        /// The subscribed topics as they stood at one count of
        /// <see cref="_subscribedTopicsVersion"/>, with each answer already given
        /// about them. A prefix is asked about by many sources on every tick, on the
        /// game's own thread, and the topics change only when a session subscribes
        /// or leaves, so an answer is worked out once for each time they change.
        /// </summary>
        private sealed class SubscribedTopics
        {
            public SubscribedTopics(int version, string[] topics)
            {
                Version = version;
                Topics = topics;
            }

            public int Version { get; }

            public string[] Topics { get; }

            /// <summary>Whether any topic starts with each prefix asked about so far.</summary>
            public ConcurrentDictionary<string, bool> StartsWith { get; } = new ConcurrentDictionary<string, bool>(StringComparer.Ordinal);
        }

        /// <summary>The most prefixes an answer is kept for, so a caller that asks about ever-new prefixes costs a scan each and no memory.</summary>
        private const int PrefixAnswersKept = 4096;

        private SubscribedTopics _subscribedNow = new SubscribedTopics(0, new string[0]);

        /// <summary>Any thread: the subscribed topics as they stand, taken afresh only when they have changed since the last ask.</summary>
        private SubscribedTopics SubscribedNow()
        {
            var now = Volatile.Read(ref _subscribedNow);
            // The count is read before the topics, so topics that change while they are read are held under the older count and read again on the next ask.
            var version = Volatile.Read(ref _subscribedTopicsVersion);
            if (now.Version == version)
            {
                return now;
            }
            var topics = new List<string>(_subscribedTopics.Keys);
            now = new SubscribedTopics(version, topics.ToArray());
            Volatile.Write(ref _subscribedNow, now);
            return now;
        }

        /// <summary>Any thread: whether any subscribed topic starts with <paramref name="prefix"/>.</summary>
        private bool AnySubscribedTopicStartsWith(string prefix)
        {
            var now = SubscribedNow();
            if (now.StartsWith.TryGetValue(prefix, out var known))
            {
                return known;
            }
            var any = false;
            foreach (var topic in now.Topics)
            {
                if (topic.StartsWith(prefix, StringComparison.Ordinal))
                {
                    any = true;
                    break;
                }
            }
            if (now.StartsWith.Count < PrefixAnswersKept)
            {
                now.StartsWith[prefix] = any;
            }
            return any;
        }

        private void ForgetTopicSubscribed(string topic)
        {
            _subscribedTopics.TryRemove(topic, out _);
            Interlocked.Increment(ref _subscribedTopicsVersion);
        }

        private void NoteTopicSubscribed(string topic)
        {
            _subscribedTopics[topic] = 0;
            Interlocked.Increment(ref _subscribedTopicsVersion);
            RequestSample();
            if (IsGateTopic(topic) || _fieldRequirements.ContainsKey(topic))
            {
                Volatile.Write(ref _gateSampleDue, 1);
            }
        }

        /// <summary>
        /// Who holds a standing subscription on each topic, by topic. Courier
        /// thread only, the same rule as the <c>_subscriptions</c> counts it
        /// adds to and removes from. A holder appears at most once per topic,
        /// so a repeated open leaves the count alone and a repeated close
        /// cannot drive it below what the clients hold. See
        /// <see cref="OpenStandingSubscription"/>.
        /// </summary>
        private readonly Dictionary<string, HashSet<string>> _standingSubscriptions =
            new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);

        // topic/command -> owning uplink id, populated in RegisterUplink
        // alongside _channelDeclarations/_commandDeclarations. Lets Tick's
        // channel loop and ProcessDispatchCommand consult _availability
        // per-channel/per-command (see IsChannelAvailable/IsCommandAvailable)
        // rather than tracking availability without acting on it. This is the
        // fail-soft half of the contract: a throwing Register(), or a channel
        // mapper that throws at RUNTIME (see FailSoftChannel), takes the WHOLE
        // owning uplink's channels and commands inert together, rather than
        // leaving already-registered ones live against a half-broken uplink.
        // The sampler loop (see ProcessTick) applies the same rule via each
        // pair's OwnerId above. A throwing command HANDLER is the exception: it
        // takes only itself down (see _failedCommands and FailSoftCommand).
        private readonly Dictionary<string, string> _channelOwner = new Dictionary<string, string>();
        private readonly Dictionary<string, string> _commandOwner = new Dictionary<string, string>();

        /// <summary>
        /// The refusal refinements each registered Uplink declared and was
        /// allowed, by Uplink id, and every accepted refinement's owner by code
        /// id so no two Uplinks share one.
        /// </summary>
        private readonly Dictionary<string, List<RefusalCode>> _uplinkErrorCodes = new Dictionary<string, List<RefusalCode>>();
        private readonly Dictionary<string, string> _refinementOwner = new Dictionary<string, string>(StringComparer.Ordinal);

        /// <summary>Refinements already reported as undeclared, so each is logged once rather than on every result.</summary>
        private readonly HashSet<string> _undeclaredRefinementsLogged = new HashSet<string>(StringComparer.Ordinal);

        // topic -> "this channel has emitted at least one non-null value" --
        // the M2 finding-B fix's channel-birth guard (see ProcessTick's
        // channel loop). A channel that has never been "born" produces no
        // tombstone when its mapper returns null (pre-flight/main-menu: not
        // yet a subject); once born, a null flows into Decide like any
        // other value, and Decide's existing null-vs-value Equals handling
        // (ChannelEmitter.HasChangedBeyondQuantum) already change-gates it
        // correctly -- present->null emits once, null->null is suppressed.
        //
        // On a quickload rewind, this is RECOMPUTED (not blanket-cleared --
        // see RecomputeChannelBirthFromArchive) from the archive's own
        // post-prune tail: a topic with ANY surviving sample -- a real
        // value OR a tombstone -- stays born (so a subsequent null mapper
        // result still corrects a stale real value with a tombstone instead
        // of leaving it archived forever as a frozen "ghost" a late
        // subscriber's catch-up would serve as Fresh, AND a surviving
        // tombstone tail keeps re-announcing the absence on the normal
        // cadence/reset-keyframe path rather than going silent for a
        // continuously-connected subscriber whose actual tombstone delivery
        // got dropped by the rewind -- see Archive.HasAnyTail's doc comment).
        // Only a topic with NO surviving sample at all is NOT born, so a null
        // mapper result keeps being skipped there, matching the pre-rewind
        // behaviour. Neither simpler definition of born survives the two cases
        // above: clearing _born wholesale on rewind makes every channel
        // unborn and silently suppresses the corrective tombstone for a stale
        // NON-NULL tail, and defining born as "has a non-null tail" silently
        // suppresses it for a stale TOMBSTONE tail.
        //
        // Subject-scoped (vessel-switch) resets are a SEPARATE, narrower
        // mechanism: see ResetChannelBirth/IUplinkHost.ResetChannelBirth,
        // called by VesselEpochSampler alongside (not instead of)
        // ForceKeyframe -- clearing birth on every 0->1 subscribe (which
        // ForceKeyframe alone doubles as) would wrongly suppress the
        // tombstone re-keyframe a reconnecting subscriber is supposed to
        // see for an already-tombstoned channel.
        private readonly HashSet<string> _born = new HashSet<string>();

        private string? _currentRegisteringUplinkId;

        /* The subscriptions each session holds, readable from any thread, since the sessions' own dictionaries belong to the Courier thread. */
        private readonly ConcurrentDictionary<string, byte> _liveSubscriptions = new ConcurrentDictionary<string, byte>(StringComparer.Ordinal);

        private static string LiveSubscriptionKey(string sessionId, string topic) => sessionId + "\n" + topic;

        public bool IsSessionConnected(string sessionId) => _sessions.ContainsKey(sessionId);

        public bool IsSessionSubscribed(string sessionId, string topic) =>
            _liveSubscriptions.ContainsKey(LiveSubscriptionKey(sessionId, topic));

        private readonly ConcurrentDictionary<string, ClientSession> _sessions = new ConcurrentDictionary<string, ClientSession>();

        /// <summary>
        /// Names this run to every connection (see <see cref="Hello"/>). Made
        /// with the engine and not with the process, because it is the
        /// engine's timeline epoch that counts from zero: a second engine in
        /// one process is as new to a client as a restarted game.
        /// </summary>
        public string BootId { get; } = Guid.NewGuid().ToString("N");

        private long _ackSeq;
        private long _requestSeq;

        public int BoundPort => _listener.BoundPort;

        /// <summary>Whether the WebSocket listener is bound and accepting. False while it is being rebuilt after a failure.</summary>
        public bool IsListening => _listener.IsListening;

        /// <summary>Raised with the new <see cref="IsListening"/> value whenever it changes, on whatever thread noticed.</summary>
        public event Action<bool>? ListeningChanged
        {
            add => _listener.ListeningChanged += value;
            remove => _listener.ListeningChanged -= value;
        }

        /// <param name="bindUri">A <c>ws://host:port</c> URI: see <see cref="FleckTransportListener"/>.</param>
        /// <param name="networkDelaySeconds">
        /// Seed for the active craft's delay as the home centre sees it: the
        /// <see cref="NodeId"/> node row, which answers only the home centre and a
        /// connection standing at no centre (see <see cref="RefreshFallbackVantages"/>).
        /// It is a seed, not the operating value: <see cref="CaptureSignalDelay"/>
        /// overwrites it every tick from the live <c>comms.delay</c> scalar, so
        /// production leaves it at 0.
        /// </param>
        /// <param name="executeCommandsOnMainThread">
        /// F2 Part 1: when <c>true</c>, command handlers are marshaled onto the
        /// main-thread queue (drained by <see cref="RunPendingCommands"/> from
        /// <c>GonogoAddon.FixedUpdate</c>) instead of running inline on the
        /// Courier thread: required in production so live KSP/Unity actuation
        /// runs on the main thread. Defaults to <c>false</c> (inline on the
        /// Courier thread) for headless callers/tests that don't stand up a
        /// main-thread pump.
        /// </param>
        /// <param name="mainThreadCommandTimeoutSeconds">
        /// F2-fix backstop: how long <see cref="RunOnMainThread"/> blocks the
        /// Courier thread waiting for the main-thread pump to drain a command
        /// before returning a synthetic <see cref="CommandErrorCode.Timeout"/>
        /// failure. Generous enough to ride a slow frame / brief load, finite
        /// so the Courier can never park indefinitely (the pause self-wedge the
        /// F2 review found), and (F4) kept below <see cref="Stop"/>'s 5s Join
        /// so the timeout backstop can never dead-heat the Join even if the
        /// shutdown re-check in <see cref="RunOnMainThread"/> is somehow missed.
        /// Only consulted when
        /// <paramref name="executeCommandsOnMainThread"/> is <c>true</c>.
        /// </param>
        public ChannelEngine(string bindUri, double networkDelaySeconds = 0, bool executeCommandsOnMainThread = false, double mainThreadCommandTimeoutSeconds = 4.0)
        {
            _executeCommandsOnMainThread = executeCommandsOnMainThread;
            _mainThreadCommandTimeout = TimeSpan.FromSeconds(mainThreadCommandTimeoutSeconds);
            _clock = new ManualClock();
            /*
             * No delay is ever borrowed: a pair with no row of its own reads
             * unknown, so the whole-network default is unknown, and every figure
             * the engine does mean is written as a row. The active craft's delay
             * home and the ledger's ground network are node rows, which answer only
             * the fallback vantages; MetaVantage is a vantage row of zero, so
             * instant and exempt topics stay instant on every node, whenever it was
             * minted. A centre's own site is pinned by PinOwnSites.
             */
            var stubNetwork = new StubNetwork(delay: double.PositiveInfinity, reachable: true);
            stubNetwork.SetVantageDelay(MetaVantage, 0.0);
            stubNetwork.SetNodeDelay(NodeId, networkDelaySeconds);
            stubNetwork.SetNodeDelay(HomeCommandNode, 0.0);
            _network = stubNetwork;
            _ledger = stubNetwork;
            // A craft's crew have no delay to it. Not the active-craft node, whose craft changes and whose seat has a row of its own.
            stubNetwork.SetAboard(node => string.Equals(node, NodeId, StringComparison.Ordinal) ? null : CraftIdFor(node));
            _courier = new Courier(_clock, _network) { NewestWins = topic => IsFreezeExempt(topic) || SaysWhatTheGameFlies(topic), CrossesBlackout = CrossesBlackout, KeepFrom = KeptForFarthestCentreFrom, IsEvent = topic => DeclarationOf(topic)?.Kind == SampleKind.Event };
            RegisterSaveSection(NewsSection, NewsInFlightNow, RestoreNewsInFlight);
            _courier.ReissueSkipped = skips => LogHost("reset: nothing re-sent for " + skips.Describe());
            // A break in a craft's route catches the light the craft sent. A
            // TrueNow channel is the ground's own state, and a freeze-exempt
            // report is a centre noticing the link, so neither was ever in flight.
            _courier.SetNotCarriedByTheNode(topic =>
                IsFreezeExempt(topic)
                || IsPerVesselField(topic, CraftStatePrefix, CraftSightingSuffix)
                || IsPerVesselField(topic, CraftStatePrefix, CraftRadioLostSuffix)
                || IsPerVesselField(topic, CraftStatePrefix, CraftReachSuffix)
                || (_channelDeclarations.TryGetValue(topic, out var declared) && declared.Delay == DelayRole.TrueNow));
            // Routed through InvokeCommandHandler (not a raw dictionary
            // lookup + call) so a handler that throws on THIS delayed path,
            // fired from the Courier thread's own clock callback, see
            // Courier.ScheduleCommand: is refused and takes down only itself
            // instead of unwinding out of the Courier's scheduled callback
            // and killing the thread. See InvokeCommandHandler's doc comment.
            _courier.SetCommandHandler(
                (command, args, node, vantage, craft) => RunArrived(command, args, vantage, craft));
            // A craft whose own link is down when a command lands, out of contact or with no electric charge to run its radio, never receives it.
            _courier.SetAboard((node, vantage) => IsOwnSeat(vantage, node));
            _courier.SetSentAtOnce(IsSentAtOnce);
            _courier.SetArrivalCheck(
                (node, vantage) => IsOwnSite(vantage, node) || IsOwnSeat(vantage, node) || SubjectConnected(node),
                requestId => _courierJobs.Remove(requestId));
            _courier.SetLightTime(DelayAsACommandArrives, () => _deliveryInputs.LightFactor);
            _listener = new FleckTransportListener(bindUri);
            _listener.ClientConnected += OnClientConnected;
            _listener.ConnectionRefused += refusal =>
            {
                if (_refusalLog.LineFor(refusal) is string line)
                {
                    LogHost(line);
                }
            };
            _courierThread = new Thread(CourierLoop) { IsBackground = true, Name = "Sitrep-ChannelEngine-Courier" };
            /*
             * The change-gate compares a structured payload by value, so an
             * identical rebuild of an unchanged payload is suppressed. That is
             * right for a LossyLatest channel, whose whole contract is that the
             * outbox coalesces to the freshest sample: a repeat of the value
             * the subscriber already holds is not news.
             *
             * It is wrong for the ReliableOrdered lane, where the contract is
             * that every sample is delivered and none is coalesced away. A kOS
             * terminal that prints the same line twice really did print it
             * twice, and suppressing the second corrupts the screen. Read here
             * off the lane each channel already declares, rather than asked of
             * every uplink again, so there is nothing new to remember when
             * declaring a channel.
             */
            _emitter = new ChannelEmitter(
                topic => _channelDeclarations[topic].Emission,
                topic => _channelDeclarations[topic].Delivery == Delivery.ReliableOrdered,
                () => _nowRealSec(),
                HomeReadingsPileUpFor);

            // Built-in system.uplinks declaration + source: see
            // UplinksTopic's doc comment for why this is registered directly
            // here rather than through an ISitrepUplink.Manifest. Declared
            // (and its mapper wired) BEFORE Start(), same single-writer-
            // before-start rule every other _channelDeclarations/
            // _channelSources entry follows.
            _channelDeclarations[UplinksTopic] = new ChannelDeclaration
            {
                Kind = SampleKind.Discrete,
                Requires = Requirement.None,
                Topic = UplinksTopic,
                Delivery = Delivery.LossyLatest,
                // A registered-uplink roster with mostly-static health barely
                // changes tick to tick, same cadence class as trackingStation.bodies,
                // so the 30s keyframe floor is what the steady state costs.
                Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                // Uplink health/availability is a ground-side fact about the
                // MOD itself (is this uplink even working), not something
                // that flows through a vessel's comms link, same class as
                // trackingStation.bodies/scansat.available, so TrueNow.
                Delay = DelayRole.TrueNow,
            };
            _channelSources[UplinksTopic] = BuildSystemUplinksPayload;
            _engineStateTopics.Add(UplinksTopic);

            _commandDeclarations[BodyStatesAtCommand] = new CommandDeclaration
            {
                Command = BodyStatesAtCommand,
            };
            _vantageCommandHandlers[BodyStatesAtCommand] =
                (args, _) => BodyStatesAt(args);
            _commandArgTypes[BodyStatesAtCommand] = typeof(BodyStatesRequest);

            _commandDeclarations[LastKnownPathCommand] = new CommandDeclaration
            {
                Command = LastKnownPathCommand,
            };
            _vantageCommandHandlers[LastKnownPathCommand] = LastKnownPath;
            _commandArgTypes[LastKnownPathCommand] = typeof(LastKnownPathRequest);

            _commandDeclarations[StatePathsCommand] = new CommandDeclaration
            {
                Command = StatePathsCommand,
            };
            _vantageCommandHandlers[StatePathsCommand] = (args, _) => StatePaths(args);
            _commandArgTypes[StatePathsCommand] = typeof(StatePathsRequest);

            // The settings model and its one write path. Declared here rather
            // than by an uplink because settings belong to the mod as a whole
            // and to every uplink in it. TrueNow: configuration of the system
            // the operator sits at, not a reading about a craft.
            _channelDeclarations[SettingsTopic] = new ChannelDeclaration
            {
                Kind = SampleKind.Discrete,
                Requires = Requirement.None,
                Topic = SettingsTopic,
                Delivery = Delivery.LossyLatest,
                Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                Delay = DelayRole.TrueNow,
            };
            _channelSources[SettingsTopic] = _ => _settingsPublisher?.Snapshot;
            _engineStateTopics.Add(SettingsTopic);
            _commandDeclarations[SaveSettingsCommand] = new CommandDeclaration
            {
                Command = SaveSettingsCommand,
            };
            _vantageCommandHandlers[SaveSettingsCommand] = (args, _) => _settingsPublisher == null
                ? CommandResult.Fail(CommandErrorCode.ModeUnavailable, "the mod has no settings store")
                : _settingsPublisher.Save(BindCommandArgs(args, typeof(SaveSettingsArgs)) as SaveSettingsArgs);
            _commandArgTypes[SaveSettingsCommand] = typeof(SaveSettingsArgs);
            _commandDeclarations[WriteModSettingCommand] = new CommandDeclaration
            {
                Command = WriteModSettingCommand,
            };
            _vantageCommandHandlers[WriteModSettingCommand] =
                (args, _) => WriteModSetting(BindCommandArgs(args, typeof(WriteModSettingArgs)) as WriteModSettingArgs);
            _commandArgTypes[WriteModSettingCommand] = typeof(WriteModSettingArgs);

            // Store-and-forward: comms.journey and the cancel and send-again commands.
            DeclareDeliveryChannels();

            DeclareHostRecord();

            DeclareModes();

            // Built-in system.uplink.pending declaration + source: see
            // UplinkPendingTopic's doc comment. Declared (and its source
            // wired) BEFORE Start(), same single-writer-before-start rule as
            // UplinksTopic above.
            _channelDeclarations[UplinkPendingTopic] = new ChannelDeclaration
            {
                Kind = SampleKind.Discrete,
                Requires = Requirement.None,
                Topic = UplinkPendingTopic,
                Delivery = Delivery.LossyLatest,
                Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                // Ground-side bookkeeping: what the CENTRE dispatched and
                // when: not vessel telemetry, so it does not ride gonogo's
                // reveal clock. Same class as UplinksTopic/comms.connectivity/
                // trackingStation.bodies: TrueNow.
                Delay = DelayRole.TrueNow,
                ViewerFilter = FilterPendingForViewer,
            };
            // Live pruned pending list -- populated by ProcessDispatchCommand's
            // delayed branch, pruned every Tick (see PrunePendingUplinks,
            // called from ProcessTick before this loop runs). _pending.ToList()
            // hands back a fresh List reference every call (same
            // always-reads-as-changed shape as BuildSystemUplinksPayload
            // above), and this mapper itself runs on the Courier thread (see
            // _pending's doc comment) -- same thread that
            // ProcessDispatchCommand appends on, so no synchronization is
            // needed here either.
            _channelSources[UplinkPendingTopic] = _ => new PendingUplinkQueue
            {
                Pending = _pending.Where(p => !InternalCommands.Contains(p.Command)).Select(SnapshotOf).ToList(),
                Settled = _settled.Where(s => !InternalCommands.Contains(s.Command)).ToList(),
                Cleared = ClearedNotices(),
            };
            _engineStateTopics.Add(UplinkPendingTopic);

            // Built-in system.uplink.gates declaration + source: see
            // UplinkGatesTopic's doc comment. Declared before Start(), same
            // single-writer-before-start rule as the two above.
            _channelDeclarations[UplinkGatesTopic] = new ChannelDeclaration
            {
                Kind = SampleKind.Discrete,
                Requires = Requirement.None,
                Topic = UplinkGatesTopic,
                Delivery = Delivery.LossyLatest,
                Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                // Whether the game will accept a command is a fact about the
                // GAME as the mod sees it, not something that travelled up a
                // vessel's comms link, same class as UplinksTopic and
                // UplinkPendingTopic. TrueNow.
                //
                // Worth being explicit about why this is not Delayed even though
                // it describes commands that ARE: the gate says what the ground
                // knows about the game right now, and holding it behind the
                // light-time horizon would tell an operator the pad was clear
                // minutes after a rocket rolled out onto it. The DISPATCH still
                // takes its delay; knowing in advance does not.
                Delay = DelayRole.TrueNow,
                // No report is the answer until a pass has run, which is
                // silence and not a report that there is nothing.
                NullIsUnreadable = true,
            };
            // The mapper hands back the last MAIN-THREAD sample and reads
            // nothing live. Volatile because the sampler writes from the Unity
            // main thread and this runs on the Courier thread; the reference
            // swap is the whole synchronisation, since each report is built
            // fresh and never mutated after publication.
            _channelSources[UplinkGatesTopic] = _ => GateReportFor(UplinkGatesTopic);
            _engineStateTopics.Add(UplinkGatesTopic);

            // A delayed command's verdict is a fact about the game the operator
            // is reading through the same delay as the figures beside it, so a
            // remote centre learns of a clear pad when it learns the pad is
            // clear, and not before. Two topics, one per subject node, because a
            // topic has one delay: career orders ride the home command's, every
            // other delayed command rides the active craft's. The instant
            // commands stay on UplinkGatesTopic, which is live.
            _channelDeclarations[UplinkGatesHomeTopic] = new ChannelDeclaration
            {
                Kind = SampleKind.Discrete,
                Requires = Requirement.None,
                Topic = UplinkGatesHomeTopic,
                Delivery = Delivery.LossyLatest,
                Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                Delay = DelayRole.Delayed,
                HeldAtHome = true,
                NullIsUnreadable = true,
            };
            _heldAtHomeTopics.Add(UplinkGatesHomeTopic);
            _channelSources[UplinkGatesHomeTopic] = _ => GateReportFor(UplinkGatesHomeTopic);
            _engineStateTopics.Add(UplinkGatesHomeTopic);

            _channelDeclarations[UplinkGatesCraftTopic] = new ChannelDeclaration
            {
                Kind = SampleKind.Discrete,
                Requires = Requirement.None,
                Topic = UplinkGatesCraftTopic,
                Delivery = Delivery.LossyLatest,
                Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                Delay = DelayRole.Delayed,
                NullIsUnreadable = true,
            };
            _channelSources[UplinkGatesCraftTopic] = _ => GateReportFor(UplinkGatesCraftTopic);
            _engineStateTopics.Add(UplinkGatesCraftTopic);
            DeclareGateCheck();
            DeclareUplinkDelays();
            _commandGateBudget = new PerfBudget(
                "ChannelEngine gate evaluations/sec",
                threshold: GateEvaluationBudget,
                windowSec: 1.0,
                unit: "evaluations",
                warn: LogHost);

            // Built-in system.units declaration + source: see UnitsTopic's
            // doc comment. The payload is a STRING holding the descriptor
            // JSON rather than a structured shape, deliberately: the document
            // describes the contract's own types, so giving it a contract
            // type would put it inside the thing it describes, and its schema
            // is the descriptor's `version` field rather than this assembly's.
            _channelDeclarations[UnitsTopic] = new ChannelDeclaration
            {
                Kind = SampleKind.Discrete,
                Requires = Requirement.None,
                Topic = UnitsTopic,
                Delivery = Delivery.LossyLatest,
                // It cannot change while the mod is loaded: it is reflected
                // off assembly metadata. A long keyframe floor is purely so a
                // late subscriber gets it without waiting for a restart.
                Emission = new EmissionPolicy(keyframeIntervalUt: 60, quantum: EmissionQuantum.Absolute(0)),
                // A fact about the CONTRACT, not about a vessel, so it does
                // not ride the reveal clock. Same class as UplinksTopic.
                Delay = DelayRole.TrueNow,
            };
            // LAZY, and fail-soft. Built on first sample rather than here,
            // and never allowed to throw: this channel is the engine
            // describing itself, which is a convenience for consumers that
            // are not TypeScript. Computing it in the constructor put a
            // reflection pass in the way of the engine EXISTING, so an
            // assembly whose types cannot all be resolved stopped telemetry
            // rather than stopping the descriptor. Cached after the first
            // build: the reflection is not free and the answer is immutable
            // for the lifetime of the process.
            _channelSources[UnitsTopic] = _ => UnitsDescriptorJson();

            // Built-in system.channels declaration + source: see ChannelsTopic's
            // comment. Declared before Start(), same single-writer-before-start
            // rule as the four above.
            _channelDeclarations[ChannelsTopic] = new ChannelDeclaration
            {
                Kind = SampleKind.Discrete,
                Requires = Requirement.None,
                Topic = ChannelsTopic,
                Delivery = Delivery.LossyLatest,
                /*
                 * The mapper's own throttle decides how often the report CHANGES;
                 * this decides how often it is looked at. At 1x the five-UT
                 * sample gate, which pairs with ChannelCounterIntervalSec, spares
                 * the structural compare of a few hundred rows on most ticks.
                 * Under warp it does not: UT outruns it, so the report is compared
                 * on every tick. What bounds the SEND under warp is the emitter's
                 * real-time keyframe floor, without which the 30 UT keyframe was
                 * due on every tick and resent the whole roster unconditionally.
                 */
                Emission = new EmissionPolicy(
                    keyframeIntervalUt: 30,
                    quantum: EmissionQuantum.Absolute(0),
                    minSampleIntervalUt: 5),
                // A fact about the ENGINE, not about a vessel, so it does not
                // ride the reveal clock. Same class as UplinksTopic. Holding a
                // diagnostic behind the light-time horizon would be perverse:
                // the operator asking why a channel is silent is asking about
                // the mod in front of them.
                Delay = DelayRole.TrueNow,
            };
            _channelSources[ChannelsTopic] = _ => ChannelEmissionRoster();
            _engineStateTopics.Add(ChannelsTopic);

            _channelDeclarations[DataRatesTopic] = new ChannelDeclaration
            {
                Kind = SampleKind.Discrete,
                Requires = Requirement.None,
                Topic = DataRatesTopic,
                Delivery = Delivery.LossyLatest,
                Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                // A fact about the stream rather than a vessel, so it does not ride the reveal clock.
                Delay = DelayRole.TrueNow,
            };
            _channelSources[DataRatesTopic] = _ => DataRateRoster();
            _engineStateTopics.Add(DataRatesTopic);
            _channelCounterBudget = new PerfBudget(
                "ChannelEngine channel-counter rows/sec",
                threshold: ChannelCounterRowBudget,
                windowSec: 1.0,
                unit: "rows",
                warn: LogHost);

            _blackoutReplayBudget = new PerfBudget(
                "ChannelEngine blackout-replay samples/sec",
                threshold: BlackoutReplayBudget,
                windowSec: 1.0,
                unit: "samples",
                warn: LogHost);

            _binaryFrameBudget = new PerfBudget(
                "ChannelEngine binary-lane frames/sec",
                threshold: BinaryFrameBudget,
                windowSec: 1.0,
                unit: "frames",
                warn: LogHost);

            _warmSampleBudget = new PerfBudget(
                "ChannelEngine unsubscribed-topic warm builds/sec",
                threshold: WarmSampleBudget,
                windowSec: 1.0,
                unit: "builds",
                warn: LogHost);

            _heldRateBudget = new PerfBudget(
                "ChannelEngine held-rate topic evaluations/sec",
                threshold: HeldRateBudget,
                windowSec: 1.0,
                unit: "evaluations",
                warn: LogHost);

            AddEngineCensus();
        }

        /// <summary>The engine's own long-lived collections, counted on the Courier thread that owns them.</summary>
        private void AddEngineCensus()
        {
            Census.Add(string.Empty, () => _courier.CensusDescribe());
            Census.Add("clock.pending", () => _clock.PendingCount);
            Census.Add("channels", () => _channelSources.Count);
            Census.Add("declarations", () => _channelDeclarations.Count);
            Census.Add("standing", () => _standingSubscriptions.Count);
            Census.Add("warm", () => _lastWarmUt.Count);
            Census.Add("born", () => _born.Count);
            Census.Add("recordings", () => _recordings.Count);
            Census.Add("heldBytes", () => HeldTotalBytes);
            Census.Add("keptForSavesBytes", () => _keptBytes);
            Census.Add("reveal", () =>
            {
                long buffered = 0;
                foreach (var list in _revealBuffer.Values)
                {
                    buffered += list.Count;
                }
                return buffered;
            });
            Census.Add("unknownDelay", () => _heldForUnknownDelay.Count);
            Census.Add("untimed", () => _untimed.Count);
            Census.Add("uplinkDelayHistory", () =>
            {
                long entries = 0;
                foreach (var list in _uplinkDelayHistory.Values)
                {
                    entries += list.Count;
                }
                return entries;
            });
            Census.Add("pendingUplinks", () => _pending.Count + _settled.Count);
            Census.Add("spans", () => _delivery?.Spans().Count ?? 0);
        }

        /// <summary>
        /// The <see cref="DataRatesTopic"/> mapper. Handed back unchanged while neither the
        /// tier table nor the demand moved, so the change-gate declines the repeat.
        /// </summary>
        private DataRateReport DataRateRoster()
        {
            var report = new DataRateReport { Tiers = Cadence.Tiers.Entries(), Topics = Cadence.DemandReport() };
            if (_dataRateReport != null && SameRates(_dataRateReport, report))
            {
                return _dataRateReport;
            }
            _dataRateReport = report;
            return report;
        }

        private DataRateReport? _dataRateReport;

        private static bool SameRates(DataRateReport left, DataRateReport right)
        {
            if (left.Tiers.Count != right.Tiers.Count || left.Topics.Count != right.Topics.Count)
            {
                return false;
            }
            for (var i = 0; i < left.Tiers.Count; i++)
            {
                if (left.Tiers[i].Tier != right.Tiers[i].Tier || left.Tiers[i].SamplesPerSecond != right.Tiers[i].SamplesPerSecond)
                {
                    return false;
                }
            }
            for (var i = 0; i < left.Topics.Count; i++)
            {
                if (left.Topics[i].Topic != right.Topics[i].Topic
                    || left.Topics[i].Tier != right.Topics[i].Tier
                    || left.Topics[i].SamplesPerSecond != right.Topics[i].SamplesPerSecond)
                {
                    return false;
                }
            }
            return true;
        }

        /// <summary>
        /// The <see cref="ChannelsTopic"/> mapper: every declared channel's
        /// emission counters, rebuilt at most once per
        /// <see cref="ChannelCounterIntervalSec"/> and otherwise handed back
        /// unchanged, so the change-gate declines the repeat.
        ///
        /// <para>Courier-thread only, which is what makes it able to answer at
        /// all: <c>_emitter</c>, <c>_subscriptions</c> and <c>_born</c> are all
        /// Courier-owned, and this reads the three of them plus the availability
        /// map together to say which gate held a never-considered channel
        /// back.</para>
        /// </summary>
        private ChannelEmissionReport ChannelEmissionRoster()
        {
            var nowSec = _nowRealSec();
            if (nowSec - _lastChannelCounterAtSec < _channelCounterIntervalSec)
            {
                return _channelCounterReport;
            }
            _lastChannelCounterAtSec = nowSec;

            var rows = new List<ChannelEmissionEntry>(_channelDeclarations.Count);
            foreach (var topic in _channelDeclarations.Keys)
            {
                var counters = _emitter.CountersFor(topic);
                rows.Add(new ChannelEmissionEntry
                {
                    Topic = topic,
                    Considered = counters.Considered,
                    Emitted = counters.Emitted,
                    Skipped = counters.Skipped,
                    Subscribers = _subscriptions.SubscriberCount(topic),
                    Available = IsChannelAvailable(topic),
                    Born = _born.Contains(topic),
                    TickMapped = _channelSources.ContainsKey(topic),
                });
            }
            // Sorted so a reader diffing two captures compares like with like:
            // dictionary order is registration order, which a dynamic namespace
            // changes as vessels come and go.
            rows.Sort((left, right) => string.CompareOrdinal(left.Topic, right.Topic));

            _channelCounterBudget?.Record(rows.Count, nowSec);
            _channelCounterReport = new ChannelEmissionReport { Channels = rows };
            return _channelCounterReport;
        }

        // NOTE: every RegisterUplink call MUST happen before Start().
        // Registration mutates plain (non-concurrent) Dictionary/List fields
        // (_channelDeclarations, _channelSources, _commandDeclarations,
        // _commandHandlers, _samplers, _channelOwner, _commandOwner) that the
        // Courier thread (started by Start()) later only ever ENUMERATES,
        // never mutates itself. That single-writer-before-start / read-only-
        // after-start split is what makes those plain collections safe
        // without locks; registering an uplink AFTER Start() would race
        // the Courier thread's enumeration of them with no synchronization.
        public void Start()
        {
            // Every Uplink has registered by now, so this is the first moment
            // the declared-kind/evaluator pairing is knowable. Before the
            // threads, so a bad declaration fails without a half-started engine
            // to tear down. See ValidateGateDeclarations for why it cannot live
            // in AddCommandHandler beside the missing-declaration check.
            ValidateGateDeclarations();
            _fieldRequirements = DiscoverFieldRequirements();
            ValidateCommandSubjects();
            _courierThread.Start();
            _listener.Start();
        }

        public void Stop()
        {
            // Same ordering rationale as GonogoBodiesServer.Stop: stop the
            // listener first so any Closed callback it raises while tearing
            // down enqueues its DisconnectJob before the sentinel StopJob,
            // guaranteeing FIFO drain processes it.
            _listener.Stop();

            // Before the sentinel, so the Courier still answers each command the worker never reached.
            FailQueuedWorkerCommands();
            EnqueueJob(new StopJob());
            // F2-fix (Fix #2): raise the shutdown gate BEFORE the flush so any
            // command the Courier dequeues after FailPendingMainThreadCommands
            // drains fails fast in RunOnMainThread (no enqueue, no wait) instead
            // of re-populating the queue and blocking the Courier past the Join.
            // Closes the single-pass-flush race the review flagged.
            _engineStopping = true;
            // Unblock any command handler currently marshaled onto the
            // main-thread queue (the pump has stopped, so it would never
            // complete on its own) BEFORE the Join, so the Courier thread can
            // finish its in-flight job and reach the StopJob rather than
            // wedging out the full 5s timeout.
            FailPendingMainThreadCommands();
            if (!_courierThread.Join(CourierStopDeadline))
            {
                // Never throws: Stop runs during shutdown and teardown, where a throw
                // would abort the rest of the cleanup and leak what follows.
                var failure = "Courier thread \"" + _courierThread.Name + "\" did not stop within "
                    + (int)CourierStopDeadline.TotalSeconds + " s";
                lock (_stopFailures)
                {
                    _stopFailures.Add(failure);
                }
                LogHost(failure);
            }
            JoinCommandWorker();

            foreach (var session in _sessions.Values)
            {
                session.Outbox.Stop();
            }
        }

        /// <summary>How long <see cref="Stop"/> waits for the Courier thread before recording a stop failure.</summary>
        internal TimeSpan CourierStopDeadline { get; set; } = TimeSpan.FromSeconds(5);

        private readonly List<string> _stopFailures = new List<string>();

        /// <summary>
        /// Threads <see cref="Stop"/> could not stop within their deadline, one line each. Empty after a
        /// clean stop, so a non-empty list is the host's health signal that a stop did not complete.
        /// </summary>
        public IReadOnlyList<string> StopFailures
        {
            get
            {
                lock (_stopFailures)
                {
                    return _stopFailures.ToArray();
                }
            }
        }

        public void Dispose() => Stop();

        // Uplink registration (main thread, at load)

        /// <summary>
        /// Registers one <see cref="ISitrepUplink"/>: records every
        /// channel/command it declares (manifest-first: see
        /// <see cref="ChannelDeclaration"/>'s doc comment), then calls its
        /// <see cref="ISitrepUplink.Register"/> so it can wire mappers/
        /// handlers against this engine (passed as <see cref="IUplinkHost"/>).
        /// A throwing <see cref="ISitrepUplink.Register"/> fail-softs only
        /// this uplink (see <see cref="Availability"/>): every other
        /// registered uplink is unaffected.
        /// </summary>
        public void RegisterUplink(ISitrepUplink uplink)
        {
            var id = uplink.Manifest.Id;
            if (_registeredUplinks.TryGetValue(id, out var incumbent) && !ReferenceEquals(incumbent, uplink))
            {
                // The incumbent keeps the id and its availability; the newcomer never registers.
                LogHost($"uplink \"{id}\" from {uplink.GetType().Assembly.GetName().Name} refused: the id already belongs to {incumbent.GetType().Assembly.GetName().Name}");
                return;
            }
            // Two-pass fix: do NOT clobber an existing availability entry. The
            // capability-declaration pass (DeclareUplinkCapabilities) may have
            // already marked this uplink Unavailable (its DeclareCapabilities
            // threw); overwriting to Available here would resurrect a broken
            // uplink. First registration (no prior entry) still starts Available.
            if (!_availability.ContainsKey(id))
            {
                _availability[id] = Availability.Available;
            }

            _registeredUplinks[id] = uplink;

            foreach (var channel in uplink.Manifest.Channels)
            {
                if (!Enum.IsDefined(typeof(SampleKind), channel.Kind))
                {
                    MarkUplinkUnavailable(id, UndefinedKind("channel \"" + channel.Topic + "\"", channel.Kind));
                    return;
                }
                if (channel.Emission == null)
                {
                    MarkUplinkUnavailable(id, NoEmission("channel \"" + channel.Topic + "\""));
                    return;
                }
                if (channel.FollowsActiveCraft
                    && (channel.Delay == DelayRole.TrueNow || channel.PerVesselNode || channel.PerLensNode || channel.HeldAtHome))
                {
                    MarkUplinkUnavailable(id, "channel \"" + channel.Topic + "\" declares FollowsActiveCraft with TrueNow, PerVesselNode, PerLensNode or HeldAtHome, which contradict:"
                        + " a channel that follows the active craft is kept on each craft's own node and read after that craft's delay");
                    return;
                }
                var sentAtOnce = SentAtOnceContradiction("channel \"" + channel.Topic + "\"", channel);
                if (sentAtOnce != null)
                {
                    MarkUplinkUnavailable(id, sentAtOnce);
                    return;
                }
            }
            foreach (var command in uplink.Manifest.Commands)
            {
                var offMainThread = OffMainThreadContradiction(command);
                if (offMainThread != null)
                {
                    MarkUplinkUnavailable(id, offMainThread);
                    return;
                }
            }

            var taken = TakenByAnother(id, uplink.Manifest);
            if (taken != null)
            {
                MarkUplinkUnavailable(id, taken);
                return;
            }

            string? contradiction = null;
            foreach (var channel in uplink.Manifest.Channels)
            {
                _channelDeclarations[channel.Topic] = channel;
                _channelOwner[channel.Topic] = id;
                if (channel.FollowsActiveCraft)
                {
                    FollowActiveCraft(channel.Topic);
                }
                if (channel.Requires == null)
                {
                    LogHost($"uplink \"{id}\" channel \"{channel.Topic}\" states no Requires, so it is read as Requirement.None");
                }
                if (channel.KeptAtHome && channel.Delay != DelayRole.TrueNow && !channel.HeldAtHome)
                {
                    _keptAtHomeTopics.Add(channel.Topic);
                }
                if (!channel.HeldAtHome)
                {
                    continue;
                }
                if (channel.Delay == DelayRole.TrueNow)
                {
                    contradiction ??= channel.Topic;
                    continue;
                }
                _heldAtHomeTopics.Add(channel.Topic);
            }
            if (contradiction != null)
            {
                MarkUplinkUnavailable(id,
                    "channel \"" + contradiction + "\" declares HeldAtHome and DelayRole.TrueNow, which contradict:"
                    + " a fact held at home reaches each vantage after its delay to home, and TrueNow says it reaches every vantage at once");
                return;
            }
            var modeRefusal = DeclareUplinkModes(id, uplink.Manifest);
            if (modeRefusal != null)
            {
                MarkUplinkUnavailable(id, modeRefusal);
                return;
            }
            foreach (var command in uplink.Manifest.Commands)
            {
                _commandDeclarations[command.Command] = command;
                _commandOwner[command.Command] = id;
                if (command.OffMainThread)
                {
                    _offMainThreadCommands.Add(command.Command);
                }
            }
            AcceptErrorCodes(id, uplink.Manifest.ErrorCodes);

            _currentRegisteringUplinkId = id;
            try
            {
                foreach (var declared in uplink.Manifest.Namespaces)
                {
                    RegisterDynamicNamespace(declared.Prefix, declared.Template);
                }
                uplink.Register(this);
            }
            catch (Exception ex)
            {
                // Fix #4: route through MarkUplinkUnavailable (NOT a direct
                // _availability write) so a Register() that added a SampledSource
                // and THEN threw has that source's Disabled flag set too,
                // otherwise RunCaptures (which gates only on source.Disabled)
                // would keep invoking the half-initialised capture every tick
                // forever. Safe here: registration is pre-Start, single-threaded.
                MarkUplinkUnavailable(id, "registration threw: " + SafeExceptionMessage(ex));
            }
            finally
            {
                _currentRegisteringUplinkId = null;
            }

            RefuseAddressedChannelsNothingPublishes(id, uplink);
        }

        /// <summary>
        /// The declaration of <paramref name="command"/> from the Uplink that owns it, or
        /// <c>null</c> when no Uplink does. Ownership is settled at registration, where a
        /// manifest declaring another Uplink's command is refused whole.
        /// </summary>
        private CommandDeclaration? MetaDeclarationOf(string? command)
        {
            if (command == null || !_commandOwner.ContainsKey(command))
            {
                return null;
            }
            return _commandDeclarations.TryGetValue(command, out var declaration) ? declaration : null;
        }

        /// <summary>
        /// The first topic or command <paramref name="manifest"/> declares that another
        /// Uplink, or core, already owns, as a refusal reason; null when none is taken.
        /// Owners are decided by registration, never replaced by it: a second claim on a
        /// topic would take the channel's source from the first owner, decided by
        /// nothing but assembly scan order.
        /// </summary>
        private string? TakenByAnother(string id, UplinkManifest manifest)
        {
            foreach (var channel in manifest.Channels)
            {
                if (_channelOwner.TryGetValue(channel.Topic, out var owner) && owner != id)
                {
                    return "channel \"" + channel.Topic + "\" already belongs to \"" + owner + "\"";
                }
                if (!_channelOwner.ContainsKey(channel.Topic) && _channelDeclarations.ContainsKey(channel.Topic))
                {
                    return "channel \"" + channel.Topic + "\" belongs to the engine itself";
                }
            }
            foreach (var command in manifest.Commands)
            {
                if (_commandOwner.TryGetValue(command.Command, out var owner) && owner != id)
                {
                    return "command \"" + command.Command + "\" already belongs to \"" + owner + "\"";
                }
                if (!_commandOwner.ContainsKey(command.Command) && _commandDeclarations.ContainsKey(command.Command))
                {
                    return "command \"" + command.Command + "\" belongs to the engine itself";
                }
            }
            return null;
        }

        /// <summary>
        /// Only Gonogo's own sources can publish an addressed sample, and a source
        /// says so by calling <see cref="DeclareAddressedTopic"/> while its Uplink
        /// registers. A channel declared <see cref="ChannelDeclaration.Addressed"/>
        /// that nothing declared that way would never be sent to any centre, so the
        /// Uplink is refused rather than left holding a channel that stays silent.
        /// </summary>
        private void RefuseAddressedChannelsNothingPublishes(string id, ISitrepUplink uplink)
        {
            if (!_availability.TryGetValue(id, out var availability) || !availability.IsAvailable)
            {
                return;
            }
            foreach (var channel in uplink.Manifest.Channels)
            {
                if (channel.Addressed && !_addressedTopics.Contains(channel.Topic))
                {
                    MarkUplinkUnavailable(id,
                        "channel \"" + channel.Topic + "\" declares Addressed, but only Gonogo's own sources can publish an addressed sample,"
                        + " so it would never reach a command centre");
                    return;
                }
            }
        }

        public Availability AvailabilityOf(string uplinkId)
        {
            return _availability.TryGetValue(uplinkId, out var availability)
                ? availability
                : Availability.Unavailable("unknown uplink \"" + uplinkId + "\"");
        }

        /// <summary>
        /// <see cref="UplinksTopic"/>'s mapper: the mod-side half of the
        /// Uplink health self-reporting feature. Walks every currently
        /// <see cref="_registeredUplinks"/> entry and produces one wire entry
        /// per uplink: <c>{ id, version, available, reason, health: { state,
        /// detail, facts } }</c>. <c>available</c>/<c>reason</c> come straight from
        /// <see cref="AvailabilityOf"/> (the registration-time fail-soft
        /// status this engine already tracked before this feature existed).
        /// <c>health</c> comes from <see cref="ISitrepUplink.Health"/>
        /// when the uplink implements it: wrapped in try/catch, same
        /// fail-soft shape <see cref="RegisterUplink"/>'s own Register() call
        /// uses, so a throwing Health() reports as
        /// <see cref="UplinkHealthState.Degraded"/> rather than taking down
        /// this whole channel (or the uplink's own availability/other
        /// channels: this is a read, not a registration step). An uplink
        /// that does not implement <see cref="ISitrepUplink.Health"/>
        /// derives its health straight from availability: Available →
        /// <see cref="UplinkHealthState.Healthy"/>, Unavailable →
        /// <see cref="UplinkHealthState.Unavailable"/> carrying the same
        /// reason: so every uplink shows some health, even the 14 built-ins
        /// that predate this interface and need no change to appear here.
        /// Ignores <paramref name="snapshot"/> entirely: this reads engine
        /// registration state, not KSP telemetry.
        /// </summary>
        /// <summary>Empty string to null, so an unset field is absent on the wire
        /// rather than an empty one a consumer has to special-case.</summary>
        private static string? Blank(string value) =>
            string.IsNullOrEmpty(value) ? null : value;

        /// <summary>
        /// Takes an Uplink's declared refinements, or none of them: a code that
        /// is a root, that is not under the Uplink's own id, or that another
        /// Uplink or core already declared drops the whole set with one log line,
        /// and the Uplink's refusals then travel undeclared.
        /// </summary>
        private void AcceptErrorCodes(string uplinkId, IReadOnlyList<RefusalCode>? codes)
        {
            if (codes == null || codes.Count == 0) return;
            var accepted = new List<RefusalCode>();
            foreach (var code in codes)
            {
                var problem = ErrorCodeProblem(uplinkId, code, accepted);
                if (problem != null)
                {
                    LogHost("uplink \"" + uplinkId + "\" declares no error codes: " + problem);
                    return;
                }
                accepted.Add(code);
            }
            foreach (var code in accepted) _refinementOwner[code.Id] = uplinkId;
            _uplinkErrorCodes[uplinkId] = accepted;
        }

        private string? ErrorCodeProblem(string uplinkId, RefusalCode? code, List<RefusalCode> accepted)
        {
            if (code is null) return "a declared code is null";
            if (code.IsRoot) return "\"" + code.Id + "\" is a root, and only core declares roots";
            if (!string.Equals(code.Owner, uplinkId, StringComparison.Ordinal))
            {
                return "\"" + code.Id + "\" is not under the Uplink's own id \"" + uplinkId + ".\"";
            }
            if (CommandErrorCode.Find(code.Id) != null) return "\"" + code.Id + "\" is already a core code";
            if (_refinementOwner.TryGetValue(code.Id, out var owner) && owner != uplinkId)
            {
                return "\"" + code.Id + "\" is already declared by \"" + owner + "\"";
            }
            foreach (var earlier in accepted)
            {
                if (earlier.Id == code.Id) return "\"" + code.Id + "\" is declared twice";
            }
            return null;
        }

        /// <summary>
        /// A result carrying a refinement no accepted Uplink declared travels as
        /// the mod sent it, detail included: the code is still a refusal of its
        /// root's kind, and a client that does not know it reads the detail
        /// instead of the root's generic sentence. The first occurrence per
        /// command owner and code is logged.
        ///
        /// <para>A refinement declared by another Uplink than the command's
        /// owner is declared: the roster carries every Uplink's codes, and an
        /// Uplink's backend can answer a command core owns.</para>
        /// </summary>
        private object? GuardRefinement(string command, object? result)
        {
            if (result is not CommandResult refused || refused.ErrorCode is not { IsRoot: false } code) return result;
            if (CommandErrorCode.Find(code.Id) != null) return result;
            if (_refinementOwner.ContainsKey(code.Id)) return result;
            _commandOwner.TryGetValue(command, out var owner);
            if (_undeclaredRefinementsLogged.Add((owner ?? "") + "|" + code.Id))
            {
                LogHost("command \"" + command + "\" answered with \"" + code.Id + "\", which Uplink \"" + owner + "\" does not declare; sent as the mod sent it");
            }
            return result;
        }

        /// <summary>An Uplink's accepted refinements as the roster carries them: <c>[{ id, refines, sentence }]</c>.</summary>
        private List<object?> ErrorCodesPayload(string uplinkId)
        {
            var entries = new List<object?>();
            if (!_uplinkErrorCodes.TryGetValue(uplinkId, out var codes)) return entries;
            foreach (var code in codes)
            {
                entries.Add(new Dictionary<string, object?>
                {
                    ["id"] = code.Id,
                    ["refines"] = code.Root.Id,
                    ["sentence"] = code.Sentence,
                });
            }
            return entries;
        }

        private object? BuildSystemUplinksPayload(KspSnapshot? snapshot)
        {
            var entries = new List<object?>();
            foreach (var kvp in _registeredUplinks)
            {
                var id = kvp.Key;
                var uplink = kvp.Value;
                var availability = AvailabilityOf(id);
                var clientSource = uplink.Manifest.ClientSource;
                var declared = _declaredContract.TryGetValue(id, out var contract)
                    ? (ContractDeclaration?)contract
                    : null;
                entries.Add(new Dictionary<string, object?>
                {
                    ["id"] = id,
                    ["version"] = uplink.Manifest.Version,
                    ["bundled"] = uplink.Manifest.Bundled,
                    // Provenance for the consent dialog: who wrote this, and
                    // where to go and look. Omitted entirely when unset, so an
                    // Uplink that predates the fields costs nothing on the wire.
                    ["name"] = Blank(uplink.Manifest.Name),
                    ["author"] = Blank(uplink.Manifest.Author),
                    ["repo"] = Blank(uplink.Manifest.Repo),
                    ["expectedClientHash"] = uplink.Manifest.ExpectedClientHash,   // H_mod (null for mod-only / older / dev DLL)
                    // D5: where the client bundle lives, so a third-party Uplink
                    // is self-describing. null for a mod-only Uplink (no client half).
                    ["clientSource"] = clientSource == null
                        ? null
                        : new Dictionary<string, object?>
                        {
                            ["url"] = clientSource.Url,
                            ["devPath"] = clientSource.DevPath,
                        },
                    ["available"] = availability.IsAvailable,
                    ["reason"] = availability.Reason,
                    // Whether it went unavailable by throwing while the game was running,
                    // rather than being refused at load.
                    ["stoppedWhileRunning"] = !availability.IsAvailable && _stoppedWhileRunning.Contains(id),
                    // What this uplink declared it was built against, so a client can
                    // read a version against the core's own without inferring it from
                    // prose. Null for an uplink registered outside discovery, which
                    // declared nothing.
                    ["contractMajor"] = declared.HasValue ? (int?)declared.Value.Major : null,
                    ["contractMinor"] = declared.HasValue ? (int?)declared.Value.Minor : null,
                    ["health"] = BuildUplinkHealthPayload(uplink, availability),
                    ["ownedPrefixes"] = ComputeOwnedPrefixes(id),
                    ["errorCodes"] = ErrorCodesPayload(id),
                    // Whether settings.<id> carries this uplink's host mod settings.
                    ["modSettings"] = _modSettings.ContainsKey(id),
                    // Whether one of those settings is tagged to be offered in the first-run setup.
                    ["setupModSettings"] = _modSettings.TryGetValue(id, out var modSettings) && modSettings.Lists(SettingTags.Setup),
                });
            }

            foreach (var kvp in _contractRefusals)
            {
                // An id that ALSO registered (two DLLs claiming one id, one stale and
                // one current) is already spoken for by the loop above, and the
                // registered one is the copy actually serving channels.
                if (_registeredUplinks.ContainsKey(kvp.Key))
                {
                    continue;
                }

                entries.Add(BuildContractRefusalEntry(kvp.Value));
            }

            return new Dictionary<string, object?>
            {
                ["uplinks"] = entries,
                // Stated once, because it is a fact about this core rather than about
                // any one uplink: the version the host speaks, which is the other half
                // of every refusal reason on the roster.
                ["coreContractMajor"] = Sitrep.Contract.ContractVersion.Major,
                ["coreContractMinor"] = Sitrep.Contract.ContractVersion.Minor,
                // The release the mod was built as, so the app can say whether it and the mod match.
                ["coreVersion"] = CoreBuildInfo.Version,
                ["delayRoles"] = DelayRolesPayload(),
                ["sampleKinds"] = SampleKindsPayload(),
                // What a sentence about orbits calls whatever works them out: an Uplink's
                // name, or "the game". Null when nothing is elected.
                ["orbitsBy"] = Propagation.PropagationElection.Elected(_kernel) is { } elected
                    ? PropagationAuthor(elected)
                    : null,
            };
        }

        private Dictionary<string, object?>? _sampleKindsPayload;
        private int _sampleKindsDeclarationCount = -1;
        private int _sampleKindsNamespaceCount = -1;

        /// <summary>
        /// Every registered channel's sample kind, as a client reads how to draw
        /// between its samples: <c>{ topics, prefixes }</c>, each a map from topic
        /// or namespace prefix to <c>continuous</c>, <c>discrete</c> or <c>event</c>.
        /// A topic under a dynamic namespace is covered by its prefix and not listed
        /// on its own, so the roster does not grow with every craft. Rebuilt only
        /// when a declaration or a namespace has been added, as the delay roles are.
        /// </summary>
        private Dictionary<string, object?> SampleKindsPayload()
        {
            if (_sampleKindsPayload != null
                && _sampleKindsDeclarationCount == _channelDeclarations.Count
                && _sampleKindsNamespaceCount == _dynamicNamespaces.Count)
            {
                return _sampleKindsPayload;
            }

            var topics = new SortedDictionary<string, object?>(StringComparer.Ordinal);
            foreach (var kvp in _channelDeclarations)
            {
                if (FindDynamicNamespaceForTopic(kvp.Key) != null)
                {
                    continue;
                }
                topics[kvp.Key] = SampleKindWireName(kvp.Value.Kind);
            }

            var prefixes = new SortedDictionary<string, object?>(StringComparer.Ordinal);
            foreach (var kvp in _dynamicNamespaces)
            {
                prefixes[kvp.Key] = SampleKindWireName(kvp.Value.Kind);
            }

            _sampleKindsPayload = new Dictionary<string, object?>
            {
                ["topics"] = topics,
                ["prefixes"] = prefixes,
            };
            _sampleKindsDeclarationCount = _channelDeclarations.Count;
            _sampleKindsNamespaceCount = _dynamicNamespaces.Count;
            return _sampleKindsPayload;
        }

        private static string SampleKindWireName(SampleKind kind) =>
            kind == SampleKind.Event ? "event" : kind == SampleKind.Discrete ? "discrete" : "continuous";

        private Dictionary<string, object?>? _delayRolesPayload;
        private int _delayRolesDeclarationCount = -1;
        private int _delayRolesNamespaceCount = -1;
        private int _delayRolesAddressedCount = -1;
        private int _delayRolesFollowingCount = -1;
        private int _delayRolesKeptCount = -1;

        /// <summary>
        /// Every registered channel's delay role, as the client reads its lane from:
        /// <c>{ trueNow, heldAtHome, trueNowPrefixes, heldAtHomePrefixes, addressed, followsActiveCraft, keptAtHome, keptAtHomePrefixes }</c>, each sorted
        /// ordinally.
        ///
        /// <para>Built from what this engine actually routes by rather than from what
        /// a manifest says: <c>heldAtHome</c> is <see cref="_heldAtHomeTopics"/>, so a
        /// channel refused for declaring both roles is not claimed as held at home.
        /// A topic materialized under a dynamic namespace is covered by that
        /// namespace's prefix and not listed on its own, so the roster does not grow
        /// with every craft and core that appears.</para>
        ///
        /// <para>Rebuilt only when a declaration or a namespace has been added, and
        /// never mutated once handed out, so an unchanged roster compares equal to
        /// the one before it and costs no emission.</para>
        /// </summary>
        private Dictionary<string, object?> DelayRolesPayload()
        {
            if (_delayRolesPayload != null
                && _delayRolesDeclarationCount == _channelDeclarations.Count
                && _delayRolesNamespaceCount == _dynamicNamespaces.Count
                && _delayRolesAddressedCount == _addressedTopics.Count
                && _delayRolesFollowingCount == _followsActiveCraft.Count
                && _delayRolesKeptCount == _keptAtHomeTopics.Count + _keptAtHomePrefixes.Count)
            {
                return _delayRolesPayload;
            }

            var trueNow = new List<string>();
            foreach (var kvp in _channelDeclarations)
            {
                if (kvp.Value.Delay != DelayRole.TrueNow)
                {
                    continue;
                }
                var prefix = FindDynamicNamespaceForTopic(kvp.Key);
                if (prefix != null && _dynamicNamespaces[prefix].Delay == DelayRole.TrueNow)
                {
                    continue;
                }
                trueNow.Add(kvp.Key);
            }

            var trueNowPrefixes = new List<string>();
            foreach (var kvp in _dynamicNamespaces)
            {
                if (kvp.Value.Delay == DelayRole.TrueNow)
                {
                    trueNowPrefixes.Add(kvp.Key);
                }
            }

            var heldAtHome = new List<string>(_heldAtHomeTopics);
            var heldAtHomePrefixes = new List<string>(_heldAtHomePrefixes);
            // Delayed, and already delivered to each listener after its own
            // journey, so a client must not take the active craft's light-time
            // off them a second time.
            var addressed = new List<string>(_addressedTopics);
            trueNow.Sort(StringComparer.Ordinal);
            heldAtHome.Sort(StringComparer.Ordinal);
            trueNowPrefixes.Sort(StringComparer.Ordinal);
            heldAtHomePrefixes.Sort(StringComparer.Ordinal);
            addressed.Sort(StringComparer.Ordinal);

            _delayRolesPayload = new Dictionary<string, object?>
            {
                ["trueNow"] = trueNow,
                ["heldAtHome"] = heldAtHome,
                ["trueNowPrefixes"] = trueNowPrefixes,
                ["heldAtHomePrefixes"] = heldAtHomePrefixes,
                ["addressed"] = addressed,
                ["followsActiveCraft"] = _followsActiveCraft.OrderBy(topic => topic, StringComparer.Ordinal).ToList(),
                ["keptAtHome"] = _keptAtHomeTopics.OrderBy(topic => topic, StringComparer.Ordinal).ToList(),
                ["keptAtHomePrefixes"] = _keptAtHomePrefixes.OrderBy(prefix => prefix, StringComparer.Ordinal).ToList(),
            };
            _delayRolesDeclarationCount = _channelDeclarations.Count;
            _delayRolesNamespaceCount = _dynamicNamespaces.Count;
            _delayRolesAddressedCount = _addressedTopics.Count;
            _delayRolesFollowingCount = _followsActiveCraft.Count;
            _delayRolesKeptCount = _keptAtHomeTopics.Count + _keptAtHomePrefixes.Count;
            return _delayRolesPayload;
        }

        /// <summary>
        /// One refused uplink's roster entry. Built entirely from the
        /// <see cref="ContractRefusal"/> record, never by calling back into the refused
        /// uplink: its <see cref="ISitrepUplink.Manifest"/>, its
        /// <see cref="ISitrepUplink.Health"/> and everything they carry belong to
        /// another contract major, which is the whole reason it was refused. So the
        /// provenance fields an operator would otherwise get (name, author, repo, the
        /// client bundle) are null here, and the entry says the one thing that is
        /// known and actionable: which version it was built for, and that this core
        /// speaks a different one.
        /// </summary>
        private static Dictionary<string, object?> BuildContractRefusalEntry(ContractRefusal refusal)
        {
            return new Dictionary<string, object?>
            {
                ["id"] = refusal.Id,
                // Its manifest is the unreadable half, so there is no version string to
                // report. Empty rather than null, keeping the field's type: the version
                // that matters for a refusal is the contract one below.
                ["version"] = "",
                ["name"] = null,
                ["author"] = null,
                ["repo"] = null,
                ["expectedClientHash"] = null,
                ["clientSource"] = null,
                ["available"] = false,
                ["reason"] = refusal.Reason,
                ["stoppedWhileRunning"] = false,
                ["contractMajor"] = refusal.DeclaredMajor,
                ["contractMinor"] = refusal.DeclaredMinor,
                ["health"] = new Dictionary<string, object?>
                {
                    ["state"] = (int)UplinkHealthState.Unavailable,
                    ["detail"] = refusal.Reason,
                    ["facts"] = new List<object?>(),
                    ["preventsStart"] = false,
                },
                // Register never ran, so it owns nothing. Present and empty, so a
                // client enumerates this entry exactly like every other one.
                ["ownedPrefixes"] = new List<string>(),
                ["bundled"] = false,
            };
        }

        /// <summary>
        /// Every topic/prefix this uplink owns: the Phase-1 half of the
        /// uplink-health render-gating design: the client resolves
        /// a widget's declared channels to an owning uplink via longest-prefix
        /// match against this list, instead of re-deriving a client-side
        /// TOPIC_OWNER map. Two sources, concatenated:
        /// <list type="bullet">
        /// <item><description>every statically-declared channel topic this uplink
        /// owns (<see cref="_channelOwner"/>: each entry there is already a
        /// maximal-length "prefix", since an exact match always wins longest-prefix
        /// resolution).</description></item>
        /// <item><description>every dynamic-namespace prefix this uplink registered
        /// (<see cref="_dynamicNamespaceOwner"/>: e.g. "kos.terminal.", covering
        /// every kos.terminal.&lt;coreId&gt; sub-topic before any one of them is
        /// ever materialized).</description></item>
        /// </list>
        /// note: once a dynamic sub-topic materializes (see
        /// <see cref="EnsureDynamicTopicDeclared"/>), it also gets its own
        /// <see cref="_channelOwner"/> entry: so this list can end up containing
        /// both the registered prefix ("kos.terminal.") and one of its already-
        /// materialized full topics ("kos.terminal.1"). Harmless redundancy: a
        /// longest-prefix match against either entry resolves to the same owner.
        /// </summary>
        private List<string> ComputeOwnedPrefixes(string uplinkId)
        {
            var prefixes = new List<string>();
            foreach (var kvp in _channelOwner)
            {
                if (kvp.Value == uplinkId)
                {
                    prefixes.Add(kvp.Key);
                }
            }
            foreach (var kvp in _dynamicNamespaceOwner)
            {
                if (kvp.Value == uplinkId)
                {
                    prefixes.Add(kvp.Key);
                }
            }
            return prefixes;
        }

        /// <summary>
        /// Resolves one uplink's <see cref="UplinkHealth"/>: self-reported
        /// via <see cref="ISitrepUplink.Health"/> when implemented (fail-soft
        /// wrapped), else derived from <paramref name="availability"/>: and
        /// packs it into the wire shape <see cref="BuildSystemUplinksPayload"/>
        /// uses. <see cref="UplinkHealthState"/> is serialized as its integer
        /// ordinal, matching every other enum in this codec (see
        /// <c>CareerViewProvider.ToWire(CareerMode)</c> for the identical
        /// convention).
        /// </summary>
        private static Dictionary<string, object?> BuildUplinkHealthPayload(ISitrepUplink uplink, Availability availability)
        {
            // Health is MANDATORY on ISitrepUplink, so this is a single
            // self-report call with no "does it implement Health?" branch. But
            // availability stays the presence
            // AUTHORITY: an uplink whose Register threw (fail-soft-caught by the
            // engine → marked Unavailable) never completed its health setup, so its
            // Health() cannot be trusted: report Unavailable with the registration
            // reason instead. An intentionally-inert uplink (RA/AGX/SCANsat) reports
            // the same Unavailable from its own Health() anyway, so this only changes
            // the register-threw case. When the uplink IS available, its Health() is
            // authoritative; the try/catch stays (a thrown Health() → Degraded, a read
            // fault must not crash the tick or take the uplink's channels down).
            UplinkHealth health;
            if (!availability.IsAvailable)
            {
                health = new UplinkHealth(UplinkHealthState.Unavailable, availability.Reason);
            }
            else
            {
                try
                {
                    health = uplink.Health();
                }
                catch (Exception ex)
                {
                    health = new UplinkHealth(UplinkHealthState.Degraded, "Health() threw: " + SafeExceptionMessage(ex));
                }
            }

            var facts = new List<object?>();
            foreach (var fact in health.Facts)
            {
                facts.Add(new Dictionary<string, object?>
                {
                    ["label"] = fact.Label,
                    ["value"] = fact.Value,
                });
            }

            return new Dictionary<string, object?>
            {
                ["state"] = (int)health.State,
                ["detail"] = health.Detail,
                // Flattened here rather than by the uplink, which is the point of
                // putting an uplink's dependency facts on this surface at all: the
                // wire writer emits core contract types and nothing else, so an
                // uplink publishing its own POCO on its own topic throws at the
                // boundary and takes every one of its channels and commands down
                // with it. Nothing an uplink hands to Health() reaches the writer
                // as anything but a string.
                ["facts"] = facts,
                // The Uplink's own word that this state stops Gonogo starting; the
                // host never sets it for an Uplink.
                ["preventsStart"] = health.PreventsStart,
            };
        }

        /// <summary>
        /// The version-checked entry point <see cref="UplinkDiscovery.Discover"/>'s
        /// caller uses instead of the raw <see cref="RegisterUplink(ISitrepUplink)"/>.
        /// A major mismatch between
        /// <paramref name="contractMajor"/> (what the Uplink was built
        /// against: see <see cref="Sitrep.Contract.SitrepUplinkAttribute"/>'s
        /// doc comment for why that's reliable even for a stale binary) and
        /// <see cref="Sitrep.Contract.ContractVersion.Major"/> (what this
        /// core actually is) fail-softs the Uplink without ever calling its
        /// <see cref="ISitrepUplink.Register"/>: an Uplink built against a
        /// different major is not just "maybe buggy", it may not even
        /// deserialize/type-check against this core's contract shapes at
        /// all, so skipping Register entirely (rather than letting it run
        /// and rely on ordinary fail-soft) avoids handing it live wire types
        /// it was never compiled to expect. An Uplink built against a newer
        /// minor is refused the same way: it may call members this older core
        /// does not have. An older minor is fine, Minor bumps are additive-only.
        /// </summary>
        public void RegisterDiscoveredUplink(ISitrepUplink uplink, int contractMajor, int contractMinor)
        {
            if (!PassesContractMajorCheck(uplink, declaredId: null, contractMajor, contractMinor))
            {
                return;
            }

            DeclareUplinkSettings(uplink);
            DeclareModSettings(uplink);
            RegisterUplink(uplink);
            _settingsPublisher?.Rebuild();
        }

        /// <summary>
        /// Registers an Uplink the host constructs itself rather than finds by
        /// scan: declares its capabilities first when it implements
        /// <see cref="IUplinkCapabilityDeclarer"/>, then runs
        /// <see cref="RegisterUplink"/>. The discovery pass does the same two
        /// steps over every discovered Uplink, so a capability declared here
        /// reaches the kernel the same way. An Uplink whose declaration throws
        /// is marked unavailable and its <see cref="ISitrepUplink.Register"/>
        /// does not run. Call before <see cref="ResolveCapabilities"/>.
        /// </summary>
        public void RegisterBundledUplink(ISitrepUplink uplink)
        {
            DeclareUplinkCapabilities(uplink);
            if (IsUplinkAvailable(uplink.Manifest.Id))
            {
                RegisterUplink(uplink);
            }
        }

        /// <summary>
        /// Two-pass discovery registration: the order-independent fix for the
        /// capability-vs-provider registration hazard. Assembly-scan discovery
        /// (<see cref="UplinkDiscovery.Discover()"/>) fixes no order between
        /// uplinks, and <see cref="Kernel.RegisterProvider"/> throws if its
        /// target capability is not yet registered. So registering uplinks
        /// one-at-a-time (each declaring its capability and registering its
        /// providers inside a single <see cref="ISitrepUplink.Register"/>) could
        /// run a provider uplink (e.g. RealAntennas' <c>"comms"</c> provider)
        /// before the CAPABILITY-owning uplink: the provider registration would
        /// throw and be lost, silently dropping that provider from the election.
        ///
        /// <para>This method closes that by splitting registration into two
        /// passes over the same discovered set:</para>
        /// <list type="number">
        /// <item><b>Pass A: capabilities:</b> every uplink that implements
        /// <see cref="IUplinkCapabilityDeclarer"/> declares its capability
        /// descriptor(s) on the <see cref="Kernel"/>.</item>
        /// <item><b>Pass B: providers/sources:</b> every uplink's
        /// <see cref="ISitrepUplink.Register"/> runs (via
        /// <see cref="RegisterUplink"/>), by which point every capability is
        /// already declared: so a provider registration can never miss its
        /// capability, whatever order discovery returned the uplinks in.</item>
        /// </list>
        /// Major-version-mismatched uplinks are filtered out up front (same
        /// rule as <see cref="RegisterDiscoveredUplink"/>) so neither pass ever
        /// touches them. An uplink whose Pass-A declaration throws is fail-softed
        /// to Unavailable and skipped in Pass B.
        /// </summary>
        public void RegisterDiscoveredUplinks(IEnumerable<UplinkDiscovery.DiscoveredUplink> discovered)
        {
            var all = discovered.ToList();
            var accepted = new List<ISitrepUplink>();
            foreach (var d in all)
            {
                if (d.LoadFailure != null)
                {
                    _availability[d.Id!] = Availability.Unavailable(d.LoadFailure);
                    _contractRefusals[d.Id!] = new ContractRefusal(d.Id!, null, null, d.LoadFailure);
                    LogHost($"uplink \"{d.Id}\" refused: {d.LoadFailure}");
                    continue;
                }
                if (TakenByRegisteredUplink(d.Id, d.Uplink))
                {
                    continue;
                }
                if (!PassesContractMajorCheck(d.Uplink, d.Id, d.ContractMajor, d.ContractMinor))
                {
                    continue;
                }
                var uplink = d.Uplink!;
                var refusal = ManifestRefusal(uplink, d.Id, all, out var id, d.ContractMajor, d.ContractMinor);
                if (refusal == null && TakenByRegisteredUplink(id, uplink))
                {
                    continue;
                }
                if (refusal != null)
                {
                    if (id != null)
                    {
                        _availability[id] = Availability.Unavailable(refusal);
                        _contractRefusals[id] = new ContractRefusal(id, d.ContractMajor, d.ContractMinor, refusal);
                    }
                    LogHost($"uplink \"{id ?? uplink.GetType().FullName}\" refused: {refusal}");
                    continue;
                }
                accepted.Add(uplink);
            }

            // Pass A: declare every capability before any provider registers.
            foreach (var uplink in accepted)
            {
                DeclareUplinkCapabilities(uplink);
            }

            // Between the passes: each uplink's settings, so Register can read
            // them. Fail-soft on its own terms: a throw here costs the settings,
            // never the uplink.
            foreach (var uplink in accepted)
            {
                if (IsUplinkAvailable(uplink.Manifest.Id))
                {
                    DeclareUplinkSettings(uplink);
                    DeclareModSettings(uplink);
                }
            }

            // Pass B: run Register (providers/channels/samplers). Skip any
            // uplink whose Pass-A declaration already failed it.
            foreach (var uplink in accepted)
            {
                if (!IsUplinkAvailable(uplink.Manifest.Id))
                {
                    continue;
                }
                RegisterUplink(uplink);
                if (IsUplinkAvailable(uplink.Manifest.Id))
                {
                    LogHostInfo($"uplink \"{uplink.Manifest.Id}\" {uplink.Manifest.Version} loaded");
                }
            }

            var loaded = accepted.Count(u => IsUplinkAvailable(u.Manifest.Id));
            LogHostInfo($"uplinks: {loaded} loaded, {all.Count - accepted.Count} refused, {accepted.Count - loaded} unavailable");

            _settingsPublisher?.Rebuild();
        }

        /// <summary>
        /// The settings document uplinks declare into, published on
        /// <see cref="SettingsTopic"/> and written by <see cref="SaveSettingsCommand"/>.
        /// Set before discovery; while it is null, an uplink's settings are not
        /// asked for, its stored block is left as it is, and nothing is published.
        /// </summary>
        public SettingsStore? Settings
        {
            get => _settings;
            set
            {
                _settings = value;
                _settingsPublisher = value == null
                    ? null
                    : new SettingsPublisher(value, () => _settingsFailures, () => _clock.Now());
                _listener.Rules = AddressRulesFrom(value);
            }
        }

        /*
         * The row is read without being declared. A declared row can be written by
         * settings.save, which would let anything already on the socket widen who
         * may join it, and is drawn on the Settings screen.
         */
        private HandshakeRules AddressRulesFrom(SettingsStore? settings)
        {
            var rules = new HandshakeRules(settings?.Text(HandshakeRefusalLog.AllowedAddressesRow));
            foreach (var entry in rules.Unusable)
            {
                LogHost("allowedAddresses in the settings file holds \"" + entry + "\", which allows nothing: give a name or an IP address, with a port if you like and without http:// or https://");
            }

            return rules;
        }

        private SettingsStore? _settings;
        private SettingsPublisher? _settingsPublisher;

        /// <summary>Whether an uplink registered this session and is available, so it is actually running.</summary>
        public bool IsUplinkRunning(string uplinkId) =>
            _registeredUplinks.ContainsKey(uplinkId) && IsUplinkAvailable(uplinkId);

        /// <summary>
        /// Why an uplink's settings could not be declared, keyed by uplink id.
        /// The uplink itself registered and publishes; only its settings are at
        /// their defaults for the session.
        /// </summary>
        public IReadOnlyDictionary<string, string> SettingsDeclarationFailures => _settingsFailures;

        private readonly Dictionary<string, string> _settingsFailures =
            new Dictionary<string, string>(StringComparer.Ordinal);

        /// <summary>
        /// One uplink's <see cref="IUplinkSettingsDeclarer.DeclareSettings"/>,
        /// run into a scope that holds everything back until it returns.
        ///
        /// <para>Deliberately not inside <see cref="DeclareUplinkCapabilities"/>'s
        /// pass: a throw there marks the whole uplink unavailable and skips its
        /// Register, so one mistyped settings row would silence every channel the
        /// uplink publishes. Here a throw is recorded, the uplink stays
        /// available, and nothing it declared before the throw reaches the
        /// document, so its stored block goes back to disk untouched.</para>
        /// </summary>
        private void DeclareUplinkSettings(ISitrepUplink uplink)
        {
            if (uplink is not IUplinkSettingsDeclarer declarer || Settings == null)
            {
                return;
            }

            var id = uplink.Manifest.Id;
            UplinkSettingsScope scope;
            try
            {
                scope = new UplinkSettingsScope(Settings, id, uplink.Manifest.Version);
            }
            catch (Exception ex)
            {
                RecordSettingsFailure(id, SafeExceptionMessage(ex));
                return;
            }

            try
            {
                declarer.DeclareSettings(scope);
                scope.Apply();
            }
            catch (Exception ex)
            {
                scope.Abandon();
                RecordSettingsFailure(id, "settings declaration threw: " + SafeExceptionMessage(ex));
            }
        }

        private readonly Dictionary<string, ModSettingsPublisher> _modSettings =
            new Dictionary<string, ModSettingsPublisher>(StringComparer.Ordinal);

        /// <summary>
        /// One uplink's <see cref="IModSettingsSource"/>: its list is taken once,
        /// here, and its settings ride their own TrueNow channel,
        /// <c>settings.&lt;id&gt;</c>, owned by the uplink so they go quiet with
        /// it. A list that throws or breaks a rule costs the mod settings alone:
        /// the channel still carries the reason.
        ///
        /// <para>Refused outright, with no channel, for an uplink whose id would
        /// name <see cref="SettingsTopic"/> or a channel already declared.</para>
        /// </summary>
        private void DeclareModSettings(ISitrepUplink uplink)
        {
            if (uplink is not IModSettingsSource source)
            {
                return;
            }

            var id = uplink.Manifest.Id;
            var topic = ModSettingsPublisher.TopicFor(id);
            if (topic == SettingsTopic || _channelDeclarations.ContainsKey(topic))
            {
                LogModSettings(id, topic + " is already a channel, so its mod settings are not shown");
                return;
            }

            var publisher = new ModSettingsPublisher(id, source);
            if (publisher.Failure != null)
            {
                LogModSettings(id, publisher.Failure);
            }

            _modSettings[id] = publisher;
            _channelDeclarations[topic] = new ChannelDeclaration
            {
                Kind = SampleKind.Discrete,
                Requires = Requirement.None,
                Topic = topic,
                Delivery = Delivery.LossyLatest,
                Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                // A mod setting configures the simulation on the KSP machine,
                // not a craft, so no vantage is waiting on it to arrive.
                Delay = DelayRole.TrueNow,
            };
            _channelOwner[topic] = id;
            _channelSources[topic] = _ => publisher.Snapshot;
            _engineStateTopics.Add(topic);
        }

        /// <summary>
        /// Read every running uplink's mod settings that are due. Call from the
        /// main thread in a game scene, as often as every frame: each publisher
        /// throttles itself. <paramref name="saveKey"/> changes whenever a save is
        /// loaded or the scene changes, which is when a save's settings are read
        /// again. Never throws.
        /// </summary>
        public void SampleModSettings(string saveKey)
        {
            var now = _nowRealSec();
            foreach (var pair in _modSettings)
            {
                if (!IsUplinkAvailable(pair.Key))
                {
                    continue;
                }

                try
                {
                    pair.Value.Sample(now, saveKey);
                }
                catch (Exception ex)
                {
                    LogModSettings(pair.Key, "reading its mod settings failed: " + SafeExceptionMessage(ex));
                }
            }
        }

        private CommandResult WriteModSetting(WriteModSettingArgs? args)
        {
            if (args == null)
            {
                return CommandResult.Fail(CommandErrorCode.Range, "no mod setting was named");
            }

            var uplinkId = args.Uplink ?? string.Empty;
            if (!_modSettings.TryGetValue(uplinkId, out var publisher) || !IsUplinkAvailable(uplinkId))
            {
                return CommandResult.Fail(CommandErrorCode.NotFound, "no running uplink " + uplinkId + " shows mod settings");
            }

            return publisher.Write(args.Id ?? string.Empty, args.Value ?? string.Empty);
        }

        private void LogModSettings(string id, string reason)
        {
            try
            {
                _diagnosticLog?.Invoke("uplink " + id + ": " + reason);
            }
            catch (Exception)
            {
                // Never take down registration over a failed log message.
            }
        }

        private void RecordSettingsFailure(string id, string reason)
        {
            _settingsFailures[id] = reason;
            try
            {
                _diagnosticLog?.Invoke("uplink " + id + ": " + reason
                    + ". Its settings are at their defaults for this session and its stored block is kept as it was.");
            }
            catch (Exception)
            {
                // Never take down registration over a failed log message.
            }
        }

        /// <summary>
        /// Pass-A helper: runs one uplink's <see cref="IUplinkCapabilityDeclarer.DeclareCapabilities"/>
        /// (if it implements it) against the engine Kernel, fail-softing a throw
        /// to the uplink's availability so Pass B skips it. A no-op for an uplink
        /// that declares no capability of its own.
        /// </summary>
        private void DeclareUplinkCapabilities(ISitrepUplink uplink)
        {
            if (uplink is not IUplinkCapabilityDeclarer declarer)
            {
                return;
            }

            var id = uplink.Manifest.Id;
            if (!_availability.ContainsKey(id))
            {
                _availability[id] = Availability.Available;
            }

            try
            {
                declarer.DeclareCapabilities(_kernel);
            }
            catch (Exception ex)
            {
                MarkUplinkUnavailable(id, "capability declaration threw: " + SafeExceptionMessage(ex));
            }
        }

        /// <summary>One discovered uplink's declared contract version, as it rides <see cref="UplinksTopic"/>.</summary>
        private readonly struct ContractDeclaration
        {
            public int Major { get; }
            public int Minor { get; }

            public ContractDeclaration(int major, int minor)
            {
                Major = major;
                Minor = minor;
            }
        }

        /// <summary>
        /// One contract-major refusal, holding everything <see cref="UplinksTopic"/>
        /// needs to name it. All of it comes from the
        /// <see cref="Sitrep.Contract.SitrepUplinkAttribute"/> the scan resolved
        /// against this core's contract, never from the refused uplink itself: a
        /// refusal that could only be voiced by reading the refused uplink's own
        /// manifest would not survive the mismatch it exists to report.
        /// </summary>
        private readonly struct ContractRefusal
        {
            public string Id { get; }
            public int? DeclaredMajor { get; }
            public int? DeclaredMinor { get; }
            public string Reason { get; }

            public ContractRefusal(string id, int? declaredMajor, int? declaredMinor, string reason)
            {
                Id = id;
                DeclaredMajor = declaredMajor;
                DeclaredMinor = declaredMinor;
                Reason = reason;
            }
        }

        /// <summary>
        /// Shared contract-version gate (a different major, or a newer minor) for both the single
        /// (<see cref="RegisterDiscoveredUplink"/>) and batch
        /// (<see cref="RegisterDiscoveredUplinks"/>) discovery paths. A major
        /// mismatch fail-softs the uplink to Unavailable without registering it,
        /// see <see cref="RegisterDiscoveredUplink"/>'s original doc comment for
        /// the full handshake rationale, and records the refusal so
        /// <see cref="BuildSystemUplinksPayload"/> can carry it. Returns true iff the
        /// uplink may proceed.
        ///
        /// <para><paramref name="declaredId"/> is the id off the discovery attribute,
        /// and the refusal path uses only that: a major-mismatched uplink's
        /// <see cref="ISitrepUplink.Manifest"/> is a shape belonging to a contract
        /// this core has just declared it cannot type-check against, so reaching for
        /// it can throw and take the whole registration pass with it. The
        /// manifest is still the fallback when the caller had no attribute to read,
        /// where it is the only name available and the uplink is one this core built
        /// its own discovery record for.</para>
        /// </summary>
        private bool PassesContractMajorCheck(ISitrepUplink? uplink, string? declaredId, int contractMajor, int contractMinor)
        {
            var refusal = ContractRefusalReason(contractMajor, contractMinor);
            if (refusal != null)
            {
                var refusedId = string.IsNullOrEmpty(declaredId) ? uplink?.Manifest.Id ?? "(unnamed Uplink)" : declaredId!;
                _availability[refusedId] = Availability.Unavailable(refusal);
                _contractRefusals[refusedId] = new ContractRefusal(refusedId, contractMajor, contractMinor, refusal);
                LogHost($"uplink \"{refusedId}\" refused: {refusal}");
                return false;
            }

            var acceptedId = string.IsNullOrEmpty(declaredId) ? uplink!.Manifest.Id : declaredId!;
            _declaredContract[acceptedId] = new ContractDeclaration(contractMajor, contractMinor);
            return true;
        }


        /// <summary>
        /// Why a discovered Uplink that passed the version check still cannot register,
        /// or null when it can: its manifest throws when read, names a different id from
        /// its attribute, or shares its id with another discovered Uplink (two installed
        /// copies, or two mods choosing one id). Every copy of a shared id is refused,
        /// since which one would win depends on nothing but assembly scan order.
        /// <paramref name="id"/> is the id the refusal is recorded under, null when none
        /// can be read.
        /// </summary>
        /// <summary>
        /// True, with a log line, when <paramref name="declaredId"/> already belongs to an
        /// Uplink registered directly (core's own, which register before discovery). The
        /// incumbent's availability and declared contract are left as they are: a
        /// discovered Uplink reusing a core id is the one that does not load.
        /// </summary>
        private bool TakenByRegisteredUplink(string? declaredId, ISitrepUplink? uplink)
        {
            string? id;
            try
            {
                id = string.IsNullOrEmpty(declaredId) ? uplink?.Manifest.Id : declaredId;
            }
            catch (Exception)
            {
                // ManifestRefusal reports a manifest that throws, with the reason.
                return false;
            }
            if (id == null || !_registeredUplinks.TryGetValue(id, out var incumbent) || ReferenceEquals(incumbent, uplink))
            {
                return false;
            }
            LogHost($"uplink \"{id}\" refused: the id already belongs to {incumbent.GetType().Assembly.GetName().Name}");
            return true;
        }

        private static string? ManifestRefusal(
            ISitrepUplink uplink,
            string? declaredId,
            IReadOnlyList<UplinkDiscovery.DiscoveredUplink> all,
            out string? id,
            int contractMajor = int.MaxValue,
            int contractMinor = int.MaxValue)
        {
            id = declaredId;
            string manifestId;
            try
            {
                manifestId = uplink.Manifest.Id;
            }
            catch (Exception ex)
            {
                return "its manifest threw when read: " + SafeExceptionMessage(ex);
            }
            id ??= manifestId;
            if (declaredId != null && !string.Equals(manifestId, declaredId, StringComparison.Ordinal))
            {
                return $"its manifest id \"{manifestId}\" differs from its [SitrepUplink] id \"{declaredId}\"";
            }

            /*
             * The operator is told which Uplink to update by its name and version, so one built
             * after 1.0 without either cannot load. One built against the 1.0 contract loads
             * under its id, since some 1.0 Uplinks never passed their name to the mod. A bundled
             * Uplink is part of the mod itself and is updated with it, so it needs neither.
             */
            var namesRequired = !uplink.Manifest.Bundled
                && (contractMajor > FirstReleaseContract.Major
                    || (contractMajor == FirstReleaseContract.Major && contractMinor > FirstReleaseContract.Minor));
            if (namesRequired && string.IsNullOrWhiteSpace(uplink.Manifest.Name))
            {
                return "its manifest declares no display name: set UplinkManifest.Name to the name the operator knows the Uplink by";
            }
            if (namesRequired && string.IsNullOrWhiteSpace(uplink.Manifest.Version))
            {
                return "its manifest declares no version: set UplinkManifest.Version, which uplink-tools bake writes";
            }

            var claimants = new List<string>();
            foreach (var other in all)
            {
                if (other.LoadFailure == null && string.Equals(other.Id, id, StringComparison.Ordinal))
                {
                    claimants.Add(other.Uplink?.GetType().Assembly.GetName().Name ?? "(refused before construction)");
                }
            }
            return claimants.Count > 1
                ? $"{claimants.Count} installed Uplinks claim the id \"{id}\" ({string.Join(", ", claimants)}); remove all but one"
                : null;
        }

        /// <summary>
        /// Why an Uplink built against <paramref name="contractMajor"/>.<paramref name="contractMinor"/>
        /// cannot load into this core, or null when it can: a different major, or a
        /// newer minor, whose members this core does not have and which would
        /// otherwise fail the first time the Uplink reached for one.
        /// </summary>
        internal static string? ContractRefusalReason(int contractMajor, int contractMinor)
        {
            var core = $"core v{Sitrep.Contract.ContractVersion.Major}.{Sitrep.Contract.ContractVersion.Minor}";
            if (contractMajor != Sitrep.Contract.ContractVersion.Major)
            {
                return $"contract v{contractMajor}.{contractMinor} vs {core}: major mismatch";
            }
            if (contractMinor > Sitrep.Contract.ContractVersion.Minor)
            {
                return $"contract v{contractMajor}.{contractMinor} vs {core}: built against a newer minor, so this core is too old for it";
            }
            return null;
        }

        // NOTE: called from the main thread (a registered uplink calling
        // this via its IUplinkHost during e.g. a command handler that
        // wants "now") while _clock itself is Courier-thread-owned, a
        // cross-thread READ of ManualClock's private double _currentUt with
        // no lock. This is fine on any 64-bit target (this mod's only
        // target, see the .csproj): a naturally-aligned double field read/
        // write is atomic on x86-64/ARM64, so this can observe a slightly
        // stale value but never a torn (half-written) one.
        double IUplinkHost.NowUt() => _clock.Now();

        // Recorded against the CURRENTLY-registering uplink id, same
        // mechanism AddChannelSource/AddCommandHandler rely on implicitly via
        // _channelOwner/_commandOwner: see the sampler loop in ProcessTick
        // for how this is consulted (skip-if-Unavailable) and acted on
        // (attribute-and-disable on a throw).
        public void AddSampler(ISnapshotSampler sampler) => _samplers.Add((_currentRegisteringUplinkId ?? "", sampler));

        // Recorded against the CURRENTLY-registering uplink id, same mechanism
        // as AddSampler above. The capture runs on the main-loop thread (see
        // RunCaptures, called from Tick), the handle on the Courier thread
        // (see ProcessTick's capture loop): see IUplinkHost.AddSampledSource
        // for the full threading contract.
        public void AddSampledSource(Func<KspSnapshot?, object?> captureOnMainThread, Action<object?> handleOffMainThread)
        {
            AddSampledSource(captureOnMainThread, handleOffMainThread, Array.Empty<string>());
        }

        // Subscription-gated overload (see IUplinkHost.AddSampledSource's
        // prefix overload): the declared topic prefixes let RunCaptures
        // early-out the capture on the main-loop thread when nothing this
        // source produces is subscribed. An empty prefix set means "never
        // gate": the original always-capture behaviour.
        public void AddSampledSource(Func<KspSnapshot?, object?> captureOnMainThread, Action<object?> handleOffMainThread, params string[] subscriptionTopicPrefixes)
        {
            _sampledSources.Add(new SampledSource(
                _currentRegisteringUplinkId ?? "",
                captureOnMainThread,
                handleOffMainThread,
                subscriptionTopicPrefixes ?? Array.Empty<string>()));
        }

        public void AddChannelSource(string topic, Func<KspSnapshot?, object?> map)
        {
            RequireChannelDeclared(topic, nameof(AddChannelSource));
            if (_currentRegisteringUplinkId != null
                && _channelOwner.TryGetValue(topic, out var owner)
                && owner != _currentRegisteringUplinkId)
            {
                throw new InvalidOperationException(
                    $"{nameof(AddChannelSource)}(\"{topic}\") names a channel \"{owner}\" owns; an uplink sources only the channels its own manifest declares.");
            }
            _channelSources[topic] = map;
        }

        // Recorded against the CURRENTLY-registering uplink id, same mechanism
        // as AddSampledSource above: its owner is what MarkUplinkUnavailable /
        // FailSoftSignalDelaySource disable. See _signalDelaySource's field
        // doc comment and IUplinkHost.SetSignalDelaySource. Last registration
        // wins (a single delay authority is expected, the exclusive "comms"
        // uplink); a second registration simply replaces it.
        public void SetSignalDelaySource(Func<KspSnapshot?, CommsDelay?> computeOnMainThread)
        {
            _signalDelaySource = computeOnMainThread;
            _signalDelaySourceOwnerId = _currentRegisteringUplinkId ?? "";
            _signalDelaySourceDisabled = false;
        }

        // Same ownership and last-registration-wins discipline as
        // SetSignalDelaySource above, and registered by the same exclusive comms
        // uplink: a break is a statement about the route the delay authority is
        // already measuring, so a second opinion on it would be a second delay
        // model. See IUplinkHost.SetPathBreakSource.
        public void SetPathBreakSource(Func<KspSnapshot?, double, IReadOnlyList<PathBreak>?> computeOnMainThread)
        {
            _pathBreakSource = computeOnMainThread;
            _pathBreakSourceOwnerId = _currentRegisteringUplinkId ?? "";
            _pathBreakSourceDisabled = false;
        }

        private Comms.DelayModifiers? _delayModifiers;

        /// <inheritdoc />
        public Comms.DelayModifiers DelayModifiers => _delayModifiers ??= new Comms.DelayModifiers(LogHost);

        public IDisposable RegisterDelayModifier(double factor, string reason) =>
            DelayModifiers.Register(factor, reason);

        public void SetVesselDelay(string vesselId, double oneWaySeconds)
        {
            if (OffTheRunningCourier())
            {
                EnqueueJob(new CourierActionJob(() => SetVesselDelay(vesselId, oneWaySeconds)));
                return;
            }
            // Per-vessel downlink delay: the vessel's fleet.<id> node
            // carries its own routed light-time for the single KSC observer.
            // NodeForTopic maps fleet.<id>.* topics to this node, so its
            // telemetry is delayed by DelayTo(vantage, fleet.<id>).
            var node = FleetNodePrefix + vesselId;

            // Snapshot the OUTGOING delay while the subject's link is still
            // known up, before this tick's fresh read replaces it: the per-vessel
            // twin of CaptureSignalDelay's _subjectLastConnectedDelay[NodeId]
            // write, and for the identical reason. The fleet capture keeps
            // reporting a vessel that has just gone dark, at a routed light-time
            // that has collapsed to 0 because there is no longer a path to
            // measure, so the incoming value on the disconnect tick is already
            // the useless one. fleet.<id>.contact reveals at this horizon (see
            // RevealDelayFor).
            if (SubjectConnected(node))
            {
                _subjectLastConnectedDelay[node] =
                    _vesselNodeDelay.TryGetValue(node, out var previous) ? previous : oneWaySeconds;
            }
            _vesselNodeDelay[node] = oneWaySeconds;

            _network.SetNodeDelay(node, oneWaySeconds);
        }

        public void SetVesselJourney(string vesselId, Journey journey)
        {
            // No freeze bookkeeping here: SetVesselDelay, called first for
            // the same vessel every capture pass, already did it against the
            // identical total these hops sum to.
            _network.SetNodeJourney(FleetNodePrefix + vesselId, journey);
        }

        public void SetCentreDelay(string fromCentreId, string toCentreId, double oneWaySeconds)
        {
            // Centre-to-centre command delay: the same explicit (vantage, node)
            // tier as SetAuthorityDelays, with a centre on BOTH sides. Writing it
            // is what makes "send this from a deep-space centre to the home
            // centre" a lookup rather than a missing number.
            _network.SetDelay(fromCentreId, CentreNodePrefix + toCentreId, oneWaySeconds);
        }

        /*
         * The (centre, fleet node) rows as of the last SetAuthorityDelays, so the
         * next call can remove the ones it no longer names. Courier-thread-only,
         * like every ledger write.
         */
        private readonly HashSet<(string Vantage, string Node)> _authorityRows = new HashSet<(string, string)>();

        public void SetAuthorityDelays(IReadOnlyCollection<(string CentreId, string VesselId, double OneWaySeconds)> rows)
        {
            var next = new HashSet<(string Vantage, string Node)>();
            foreach (var row in rows)
            {
                next.Add((row.CentreId, FleetNodePrefix + row.VesselId));
            }

            foreach (var pair in _authorityRows.ToList())
            {
                if (!next.Contains(pair))
                {
                    if (!IsOwnSite(pair.Vantage, pair.Node))
                    {
                        _network.ClearDelay(pair.Vantage, pair.Node);
                    }
                    _authorityRows.Remove(pair);
                }
            }

            // Each explicit (centre, fleet node) pair overrides the SetVesselDelay
            // node-default for that vantage only; every other vantage still reads
            // the node-default beneath it.
            foreach (var row in rows)
            {
                var node = FleetNodePrefix + row.VesselId;
                _network.SetDelay(row.CentreId, node, row.OneWaySeconds);
                _authorityRows.Add((row.CentreId, node));
            }
        }

        /*
         * The directions each centre's route to a subject node carries, as of the
         * last SetCarried. Courier-thread-only, like every ledger write, and read
         * by ProcessDispatchCommand on the same thread.
         */
        private readonly Comms.ReachLedger _reach = new Comms.ReachLedger();

        /*
         * The one-way seconds a command is quoted to a node whose route carries it
         * but not what comes back. The pair's ledger row says "never" so nothing
         * heard from the node reaches that centre, which leaves the row no seconds
         * to time the command by.
         */
        private Dictionary<(string Centre, string Node), double> _uplinkOnlySeconds = new Dictionary<(string, string), double>();

        /*
         * The one-way seconds each centre last knew to a node its route no longer
         * carries a command to. Its ledger row says "never", so a press into that
         * route is timed by this instead, and is lost a round trip later.
         */
        private Dictionary<(string Centre, string Node), double> _lostRouteSeconds = new Dictionary<(string, string), double>();

        public void SetCarried(IReadOnlyDictionary<string, IReadOnlyDictionary<string, CommsDirection>> nodesByCentre)
        {
            var next = new Dictionary<string, Dictionary<string, CommsDirection>>();
            var uplinkOnly = new Dictionary<(string, string), double>();
            var lastKnown = new Dictionary<(string, string), double>();
            foreach (var row in nodesByCentre)
            {
                var nodes = new Dictionary<string, CommsDirection>(StringComparer.Ordinal);
                foreach (var node in row.Value)
                {
                    nodes[node.Key] = node.Value;
                    var pair = (row.Key, node.Key);
                    var seconds = _network.DelayTo(row.Key, node.Key);
                    var finite = !double.IsInfinity(seconds) && !double.IsNaN(seconds);
                    if (node.Value.HasFlag(CommsDirection.Forward) && !node.Value.HasFlag(CommsDirection.Reverse) && finite)
                    {
                        uplinkOnly[pair] = seconds;
                    }
                    if (!node.Value.HasFlag(CommsDirection.Forward) && LastKnownSeconds(pair, seconds, finite) is double known)
                    {
                        lastKnown[pair] = known;
                    }
                }
                next[row.Key] = nodes;
            }
            _uplinkOnlySeconds = uplinkOnly;
            _lostRouteSeconds = lastKnown;

            /*
             * A centre that cannot hear a node is delivered nothing from it. With
             * no row of its own the pair fell through to the node's default, which
             * is the home centre's light-time, so a centre that could not hear a
             * craft at all was sent its telemetry on home's clock. The row says
             * "never" instead, and every sample recorded while it stands is
             * stamped that way for that centre.
             *
             * A pair that leaves the set gets its row back from whichever pass
             * measures it, in this same handle; the row is cleared here only if
             * nothing has replaced it.
             */
            var previous = _reach.ReplaceCarried(next);
            foreach (var row in previous)
            {
                next.TryGetValue(row.Key, out var still);
                foreach (var node in row.Value)
                {
                    var stillSilent = still != null && still.TryGetValue(node.Key, out var carried) && !carried.HasFlag(CommsDirection.Reverse);
                    if (!stillSilent && double.IsPositiveInfinity(_network.DelayTo(row.Key, node.Key)))
                    {
                        _network.ClearDelay(row.Key, node.Key);
                    }
                }
            }
            foreach (var row in next)
            {
                foreach (var node in row.Value)
                {
                    if (!node.Value.HasFlag(CommsDirection.Reverse))
                    {
                        _network.SetDelay(row.Key, node.Key, double.PositiveInfinity);
                    }
                }
            }
        }

        /// <summary>
        /// The delay a centre last knew to a node its route no longer carries a
        /// command to: the pair's own row when this pass still has one, otherwise
        /// what the last pass kept, or null when it never knew one.
        /// </summary>
        private double? LastKnownSeconds((string Centre, string Node) pair, double seconds, bool finite)
        {
            if (finite && _ledger.HasDelayFor(pair.Centre, pair.Node))
            {
                return seconds;
            }
            return _lostRouteSeconds.TryGetValue(pair, out var held) ? held : (double?)null;
        }

        /// <summary>
        /// The one-way seconds a press from <paramref name="vantage"/> into a link
        /// that is down is sent at: the pair's own delay, or the one the centre
        /// knew before its route stopped carrying commands, or null when it never
        /// knew one.
        /// </summary>
        private double? SecondsIntoALostLink(string vantage, string node)
        {
            var seconds = UplinkDelayTo(vantage, node);
            if (!double.IsInfinity(seconds) && !double.IsNaN(seconds))
            {
                return seconds;
            }
            return _lostRouteSeconds.TryGetValue((vantage, node), out var known) ? known : (double?)null;
        }

        /// <summary>
        /// The one-way seconds between <paramref name="vantage"/> and the craft a
        /// command on the live path was sent to, as the command is due there, or null
        /// when they are not known. Read for <paramref name="craft"/> where the command
        /// names one, since the active craft's node stands for another after a switch.
        /// </summary>
        private double? DelayAsACommandArrives(string node, string vantage, string? craft)
        {
            if (IsOwnSeat(vantage, node))
            {
                return 0.0;
            }
            var linkNode = craft == null ? node : LinkNodeOf(craft, node);
            return DelayKnown(vantage, linkNode) ? UplinkDelayTo(vantage, linkNode) : (double?)null;
        }

        /// <summary>
        /// The one-way seconds a command from <paramref name="vantage"/> is quoted to
        /// <paramref name="node"/>: the pair's ledger row, or the pass's own figure
        /// where that row is held at "never" because nothing comes back.
        /// </summary>
        internal double UplinkDelayTo(string vantage, string node)
        {
            if (IsOwnSite(vantage, node))
            {
                return 0.0;
            }
            return _uplinkOnlySeconds.TryGetValue((vantage, node), out var seconds) ? seconds : _network.DelayTo(vantage, node);
        }

        /*
         * Centre-to-centre pairs with a routed path as of the last SetCentreRoutes,
         * vantage -> destinations. Courier-thread-only, like every ledger write.
         */
        private Dictionary<string, HashSet<string>> _centreRoutes = new Dictionary<string, HashSet<string>>();

        public void SetCentreRoutes(IReadOnlyDictionary<string, IReadOnlyCollection<string>> routes)
        {
            var next = new Dictionary<string, HashSet<string>>();
            foreach (var row in routes)
            {
                next[row.Key] = new HashSet<string>(row.Value, StringComparer.Ordinal);
            }

            // A pair that lost its route loses its delay row with it.
            foreach (var row in _centreRoutes)
            {
                next.TryGetValue(row.Key, out var still);
                foreach (var destination in row.Value)
                {
                    if ((still == null || !still.Contains(destination)) && !IsOwnSite(row.Key, CentreNodePrefix + destination))
                    {
                        _network.ClearDelay(row.Key, CentreNodePrefix + destination);
                    }
                }
            }
            _centreRoutes = next;
        }

        /*
         * Topics whose samples are addressed rather than broadcast. Written only
         * while Uplinks register, so any thread may read it once the engine runs.
         */
        private readonly HashSet<string> _addressedTopics = new HashSet<string>(StringComparer.Ordinal);

        /*
         * Commands whose handlers run on the Courier thread whatever thread the
         * engine runs commands on. Written only while Uplinks register.
         */
        private readonly HashSet<string> _courierThreadCommands = new HashSet<string>(StringComparer.Ordinal);

        public void RunOnCourierThread(string command)
        {
            if (!_commandDeclarations.ContainsKey(command))
            {
                throw new InvalidOperationException(
                    $"RunOnCourierThread(\"{command}\") has no matching CommandDeclaration in the registering uplink's manifest.");
            }
            _courierThreadCommands.Add(command);
        }

        public void DeclareAddressedTopic(string topic)
        {
            if (!_channelDeclarations.ContainsKey(topic))
            {
                throw new InvalidOperationException(
                    $"DeclareAddressedTopic(\"{topic}\") has no matching ChannelDeclaration in the registering uplink's manifest.");
            }
            _addressedTopics.Add(topic);
        }

        public void PublishAddressed(
            string topic,
            object payload,
            double validAtUt,
            string fromCentre,
            IEnumerable<string> audience)
        {
            if (!_addressedTopics.Contains(topic))
            {
                throw new InvalidOperationException($"PublishAddressed(\"{topic}\"): the topic was never declared addressed.");
            }
            if (IsSeat(fromCentre))
            {
                _courier.RecordAddressed(AddressedNode, topic, payload, validAtUt, SeatStamp(fromCentre), audience);
                return;
            }
            _courier.RecordAddressed(AddressedNode, topic, payload, validAtUt, CentreNodePrefix + fromCentre, audience);
        }

        public void PublishAddressedTo(
            string topic,
            object payload,
            double validAtUt,
            IReadOnlyDictionary<string, double> arrivesAfterSeconds)
        {
            if (!_addressedTopics.Contains(topic))
            {
                throw new InvalidOperationException($"PublishAddressedTo(\"{topic}\"): the topic was never declared addressed.");
            }
            // The base is never read: a vantage outside the audience is not
            // delivered an addressed sample on any path.
            _courier.RecordAddressed(
                AddressedNode, topic, payload, validAtUt, new DelayStamp(double.PositiveInfinity, arrivesAfterSeconds), arrivesAfterSeconds.Keys);
        }

        /*
         * Who to tell when a session subscribes to an addressed topic. Written
         * only while Uplinks register, read on the Courier thread.
         */
        private readonly Dictionary<string, List<Action<string>>> _addressedSubscribeListeners =
            new Dictionary<string, List<Action<string>>>(StringComparer.Ordinal);

        public void OnAddressedSubscribed(string topic, Action<string> subscribed)
        {
            if (!_addressedSubscribeListeners.TryGetValue(topic, out var listeners))
            {
                listeners = new List<Action<string>>();
                _addressedSubscribeListeners[topic] = listeners;
            }
            listeners.Add(subscribed);
        }

        /// <summary>Courier thread: tells an addressed topic's producer that a session at <paramref name="vantage"/> has just subscribed. A listener that throws is reported and skipped.</summary>
        private void NotifyAddressedSubscribed(string topic, string vantage)
        {
            if (!_addressedSubscribeListeners.TryGetValue(topic, out var listeners))
            {
                return;
            }
            foreach (var listener in listeners)
            {
                try
                {
                    listener(vantage);
                }
                catch (Exception ex)
                {
                    LogHostFault("an addressed-subscribe listener for \"" + topic + "\" threw", ex);
                }
            }
        }

        public bool HasRoute(string fromCentre, string toCentre)
        {
            if (fromCentre == toCentre)
            {
                return true;
            }
            // A seat is written as an origin only, so its own row says whom it reaches; CommNet paths run both ways.
            if (IsSeat(fromCentre))
            {
                return _centreRoutes.TryGetValue(fromCentre, out var seatReached) && seatReached.Contains(toCentre);
            }
            // The ledger's orientation: a listener's row against the speaker's node.
            return _centreRoutes.TryGetValue(toCentre, out var reached) && reached.Contains(fromCentre);
        }

        private bool IsSeat(string centreId) => _seatIds.Contains(centreId);

        /// <summary>What a seat's words arrive after at each centre it reaches: its own origin row to that centre, and none to itself.</summary>
        private DelayStamp SeatStamp(string seat)
        {
            var seconds = new Dictionary<string, double>(StringComparer.Ordinal) { [seat] = 0.0 };
            if (_centreRoutes.TryGetValue(seat, out var reached))
            {
                foreach (var centre in reached)
                {
                    seconds[centre] = _network.DelayTo(seat, CentreNodePrefix + centre);
                }
            }
            return new DelayStamp(double.PositiveInfinity, seconds);
        }

        public DelayStamp StampFrom(string fromCentre) =>
            IsSeat(fromCentre) ? SeatStamp(fromCentre) : _network.StampFor(CentreNodePrefix + fromCentre);

        public IReadOnlyCollection<string> ReachedFrom(string fromCentre)
        {
            if (IsSeat(fromCentre))
            {
                var seatReached = new List<string> { fromCentre };
                if (_centreRoutes.TryGetValue(fromCentre, out var routed))
                {
                    seatReached.AddRange(routed.Where(c => c != fromCentre));
                }
                return seatReached;
            }
            var reached = new List<string> { fromCentre };
            foreach (var row in _centreRoutes)
            {
                if (row.Key != fromCentre && row.Value.Contains(fromCentre))
                {
                    reached.Add(row.Key);
                }
            }
            return reached;
        }

        private IReadOnlyDictionary<string, IReadOnlyList<CommsHop>> _activeVesselRoutes =
            new Dictionary<string, IReadOnlyList<CommsHop>>();

        public void SetActiveVesselRoutes(IReadOnlyDictionary<string, IReadOnlyList<CommsHop>> routes)
        {
            System.Threading.Volatile.Write(ref _activeVesselRoutes, routes);
        }

        private IReadOnlyDictionary<string, Comms.PlacedRoute> _activePlacedRoutes =
            new Dictionary<string, Comms.PlacedRoute>();

        public void SetActivePlacedRoutes(IReadOnlyDictionary<string, Comms.PlacedRoute> routes)
        {
            System.Threading.Volatile.Write(ref _activePlacedRoutes, routes);
        }

        private IReadOnlyDictionary<string, IReadOnlyDictionary<string, Comms.PlacedRoute>> _craftRoutes =
            new Dictionary<string, IReadOnlyDictionary<string, Comms.PlacedRoute>>();

        public void SetCraftRoutes(IReadOnlyDictionary<string, IReadOnlyDictionary<string, Comms.PlacedRoute>> routes) =>
            System.Threading.Volatile.Write(ref _craftRoutes, routes);

        public IReadOnlyDictionary<string, IReadOnlyDictionary<string, Comms.PlacedRoute>> CraftRoutes =>
            System.Threading.Volatile.Read(ref _craftRoutes);

        public Comms.PlacedRoute? ActivePlacedRoute(string centre) =>
            System.Threading.Volatile.Read(ref _activePlacedRoutes).TryGetValue(centre, out var placed) ? placed : null;

        public IReadOnlyList<CommsHop>? ActiveVesselRoute(string centre) =>
            System.Threading.Volatile.Read(ref _activeVesselRoutes).TryGetValue(centre, out var hops) ? hops : null;

        /*
         * The command centres with a row against HomeCommandNode as of the last
         * SetHomeCommandDelays, and those held silent there. Courier-thread-only,
         * like every ledger write.
         */
        private readonly HashSet<string> _homeRowCentres = new HashSet<string>(StringComparer.Ordinal);
        private HashSet<string> _homeSilentCentres = new HashSet<string>(StringComparer.Ordinal);

        public void SetHomeCommandDelays(IReadOnlyDictionary<string, double> oneWaySecondsByCentre)
        {
            /*
             * The explicit (vantage, node) tier, against the one node every
             * held-at-home channel records under. The node default beneath it is
             * pinned to zero for a vantage that is no command centre, so a centre
             * left out cannot simply lose its row: it would read the ledger at
             * zero. It is held at an infinite delay instead, which nothing ever
             * arrives across, until a pass names it again.
             */
            var silent = new HashSet<string>(_homeRowCentres, StringComparer.Ordinal);
            silent.UnionWith(_homeSilentCentres);
            silent.UnionWith(_activeCentreIds);
            silent.ExceptWith(oneWaySecondsByCentre.Keys);
            silent.Remove(MetaVantage);
            foreach (var centre in silent)
            {
                _network.SetDelay(centre, HomeCommandNode, double.PositiveInfinity);
            }
            _homeSilentCentres = silent;

            _homeRowCentres.Clear();
            foreach (var row in oneWaySecondsByCentre)
            {
                if (row.Key == MetaVantage)
                {
                    continue;
                }
                _network.SetDelay(row.Key, HomeCommandNode, row.Value);
                _homeRowCentres.Add(row.Key);
            }
        }

        /*
         * The centres holding a row against NodeId as of the last
         * SetActiveVesselDelays, so the next call can remove the ones it no
         * longer names. Courier-thread-only, like every ledger write.
         */
        private readonly HashSet<string> _activeVesselRowCentres = new HashSet<string>();

        public void SetActiveVesselDelays(IReadOnlyDictionary<string, double> oneWaySecondsByCentre)
        {
            /*
             * The explicit (vantage, node) tier against NodeId, the node every
             * ordinary channel records under. A centre dropped from the set reads
             * NodeId unknown, unless it is home, which reads the node row: the
             * active craft's own delay home and the blackout hold
             * RefreshLedgerDelays puts on it.
             *
             * MetaVantage is never written or cleared here: its vantage row of
             * zero keeps instant topics instant.
             */
            foreach (var centre in _activeVesselRowCentres.ToList())
            {
                if (!oneWaySecondsByCentre.ContainsKey(centre))
                {
                    _network.ClearDelay(centre, NodeId);
                    _activeVesselRowCentres.Remove(centre);
                }
            }

            foreach (var row in oneWaySecondsByCentre)
            {
                if (row.Key == MetaVantage)
                {
                    continue;
                }

                _network.SetDelay(row.Key, NodeId, row.Value);
                _activeVesselRowCentres.Add(row.Key);
            }
        }

        public void RegisterCommandCentreSource(ICommandCentreSource source)
        {
            _commandCentres.RegisterSource(source);
        }

        /// <summary>
        /// Registers a source of seats, the craft a session may stand aboard without the
        /// craft being a command centre. A seat is a vantage and nothing else: it is not
        /// in the roster, the home election or the picker.
        /// </summary>
        public void RegisterCommandCentreSeatSource(ICommandCentreSource source)
        {
            _commandCentres.RegisterSeatSource(source);
        }

        /// <summary>
        /// Registers a source of listeners, craft that can be sent a message and
        /// nothing else: see <see cref="CommandCentres.CommandCentreRegistry.RegisterListenerSource"/>.
        /// </summary>
        public void RegisterCommandCentreListenerSource(ICommandCentreSource source)
        {
            _commandCentres.RegisterListenerSource(source);
        }

        /// <summary>
        /// Whether a client-supplied vantage id names a place this connection may
        /// observe or dispatch from: it must name a currently-active command centre.
        /// No id is special. A connection that never chose one is at
        /// <see cref="_freshConnectionVantage"/>, which is never checked here because the
        /// client did not supply it.
        ///
        /// <para>Both places a client can name a vantage answer to this one method:
        /// the session-wide <c>set-vantage</c> message, and the per-command override
        /// on <see cref="CommandRequest{TArgs}.Vantage"/>. The per-command path went
        /// unvalidated for as long as the rule had only one spelling and one caller,
        /// which let a client name any centre it liked on a single dispatch. That
        /// override reaches an uplink handler as the <c>vantage</c> argument of
        /// <c>AddVantageCommandHandler</c>, which is where a handler records who
        /// asked for something (a SCET alarm's <c>ArmedBy</c>).</para>
        ///
        /// <para><see cref="MetaVantage"/> is deliberately not selectable here: it is
        /// a delay exemption rather than a place, so a command may be dispatched from
        /// it while a session may not sit at it. The command path adds that one
        /// allowance itself.</para>
        ///
        /// <para>ANY-THREAD read: both callers run on a Fleck socket thread, so this
        /// consults only the <see cref="_activeCentreIds"/> snapshot and never
        /// enumerates <see cref="_commandCentres"/>, whose sources throw off Unity's
        /// main thread. A centre that came or went since the last tick is judged by
        /// that tick, one sample stale.</para>
        /// </summary>
        private bool IsSelectableVantage(string centreId) =>
            _activeCentreIds.Contains(centreId) || _seatIds.Contains(centreId);

        /// <summary>
        /// Whether <paramref name="centreId"/> is an active command centre, or
        /// null while no command centre is known at all.
        ///
        /// <para>The null is the point, and it is why this is not
        /// <see cref="IsSelectableVantage"/> made public. The selectable set is
        /// empty until the first tick and at the main menu, where no game is
        /// loaded, so a bare false there says "that is not a place" when what is
        /// true is "no place is known yet". A caller that refuses on the
        /// difference would be refusing on ignorance.</para>
        ///
        /// <para>ANY-THREAD read, for the reason <see cref="IsSelectableVantage"/>
        /// gives: it consults only the <see cref="_activeCentreIds"/> snapshot,
        /// one sample stale.</para>
        /// </summary>
        public bool? IsVantageSelectable(string centreId)
        {
            var active = _activeCentreIds;
            var seats = _seatIds;
            return active.Count == 0 && seats.Count == 0 ? (bool?)null : active.Contains(centreId) || seats.Contains(centreId);
        }

        /// <summary>
        /// MAIN-THREAD capture: enumerate the active command centres and publish their
        /// ids to <see cref="_activeCentreIds"/>, ask the elected home-command claimant
        /// for <see cref="CurrentHomeCommand"/>, then settle where a connection that has
        /// not chosen a vantage stands. Called from <see cref="Tick"/> and
        /// <see cref="TickAndWait"/>, which production runs on the Unity main thread.
        /// A throwing source is reported and the previous snapshot kept, so one bad
        /// pass neither stops the tick nor empties the selectable set.
        /// </summary>
        private void CaptureCommandCentresOnMain()
        {
            try
            {
                IReadOnlyList<ICommandCentre> active;
                using (SampleTiming.Part("cc.enumerate"))
                {
                    active = _commandCentres.EnumerateActive();
                }
                var ids = new HashSet<string>(StringComparer.Ordinal);
                var groundIds = new HashSet<string>(StringComparer.Ordinal);
                var groundSites = new List<CommandCentres.GroundSite>();
                foreach (var centre in active)
                {
                    ids.Add(centre.Id);
                    if (centre.Kind == CommandCentreKind.GroundStation)
                    {
                        groundIds.Add(centre.Id);
                        groundSites.Add(new CommandCentres.GroundSite(
                            centre.Id,
                            centre.Latitude.HasValue && centre.Longitude.HasValue
                                ? new CommandCentres.SurfaceSite(centre.Latitude.Value, centre.Longitude.Value)
                                : (CommandCentres.SurfaceSite?)null));
                    }
                }

                var seatIds = new HashSet<string>(StringComparer.Ordinal);
                foreach (var seat in _commandCentres.EnumerateSeats())
                {
                    seatIds.Add(seat.Id);
                }

                _activeCentres = active;
                _activeCentreIds = ids;
                _seatIds = seatIds;
                _nextActiveCraftVantage = _commandCentres.FirstSeatId();
                _activeGroundIds = groundIds;
                _activeGroundSites = groundSites;
                _consecutiveCentreCaptureThrows = 0;
            }
            catch (Exception ex)
            {
                _consecutiveCentreCaptureThrows++;
                if (_consecutiveCentreCaptureThrows == 1 || _consecutiveCentreCaptureThrows % 300 == 0)
                {
                    LogHost("command-centre capture threw (attempt " + _consecutiveCentreCaptureThrows
                        + ", keeping the previous selectable vantages): " + SafeExceptionMessage(ex));
                }
            }

            using (SampleTiming.Part("cc.home"))
            {
                CaptureHomeCommandOnMain();
            }
            using (SampleTiming.Part("cc.settle"))
            {
                SettleFreshConnectionVantageOnMain();
            }
        }

        /// <summary>
        /// MAIN-THREAD: recompute <see cref="_freshConnectionVantage"/> from this pass's
        /// centres and home answer. A move is queued to the Courier thread, which
        /// re-points every connection that has not chosen a vantage, so a client that
        /// connected at the main menu is at home once a save loads rather than left at
        /// the nothing it subscribed under.
        ///
        /// <para>Home not being identified is logged whenever the answer changes, never
        /// per tick: that state is a correct answer on some installs, but the operator
        /// must be able to see that the ledger's place was not identified rather than
        /// find a ground station silently standing in for it.</para>
        /// </summary>
        private void SettleFreshConnectionVantageOnMain()
        {
            var home = _homeCommand;
            var ground = _activeGroundSites;
            var next = CommandCentres.FreshConnectionVantage.Choose(_activeCentreIds, ground, home, ReadSpaceCentre());

            var homeState = (home.IsIdentified ? "home " + home.CentreId : "not identified") + " @ " + next;
            if (homeState != _loggedHomeState)
            {
                _loggedHomeState = homeState;
                LogFreshConnectionVantage(home, ground.Count, next);
            }

            var freshMoved = next != _freshConnectionVantage;
            var craft = _nextActiveCraftVantage;
            var craftMoved = craft != _activeCraftVantage;
            if (!freshMoved && !craftMoved)
            {
                return;
            }

            _freshConnectionVantage = next;
            _activeCraftVantage = craft;
            EnqueueJob(new FreshConnectionVantageMovedJob(freshMoved, craftMoved));
        }

        private CommandCentres.SurfaceSite? ReadSpaceCentre()
        {
            try
            {
                return _spaceCentre();
            }
            catch (Exception ex)
            {
                LogHost("the space centre's position could not be read: " + SafeExceptionMessage(ex));
                return null;
            }
        }

        private void LogFreshConnectionVantage(HomeCommand home, int groundCount, string next)
        {
            if (home.IsIdentified && next == home.CentreId)
            {
                LogHost("home command is '" + next + "'; a connection that has not chosen a vantage starts there");
                return;
            }
            if (next == CommandCentres.FreshConnectionVantage.None) return;

            LogHost("home command " + (home.IsIdentified
                    ? "'" + home.CentreId + "' is not an active command centre"
                    : "not identified")
                + " among " + groundCount + " ground station(s); '" + next + "', the ground station nearest the space centre,"
                + " is marked home in its place, and a connection that has not chosen a vantage starts there");
        }

        /// <summary>
        /// The vantage a connection observes and dispatches from: the one it chose, or
        /// <see cref="_freshConnectionVantage"/> until it chooses one. A connection that
        /// asked to follow the active craft stands at <see cref="_activeCraftVantage"/>
        /// while there is one, and falls back to the fresh-connection vantage while not.
        /// </summary>
        private string VantageOf(ClientSession session) =>
            session.ChosenVantage
            ?? (session.FollowsActiveCraft ? _activeCraftVantage : null)
            ?? _freshConnectionVantage;

        /// <summary>
        /// Courier-thread-only: re-subscribe every topic of every connection that has
        /// not chosen a vantage, so its downlink cursors re-point at the new
        /// <see cref="_freshConnectionVantage"/>. The same unsubscribe-then-subscribe a
        /// client sends after its own set-vantage, and for the same reason: a stream is
        /// bound to the vantage it was subscribed under.
        /// </summary>
        private void ProcessFreshConnectionVantageMoved(FreshConnectionVantageMovedJob moved)
        {
            if (moved.ActiveCraft)
            {
                NoteFollowersSeatMoved();
            }
            foreach (var session in _sessions.Values)
            {
                if (session.ChosenVantage != null)
                {
                    continue;
                }

                // A follower stands at the active craft while there is one, so only a move of
                // the craft re-points it then. A connection that never asked to follow is not
                // touched by a change of craft.
                var affected = session.FollowsActiveCraft
                    ? moved.ActiveCraft || (moved.Fresh && _activeCraftVantage == null)
                    : moved.Fresh;
                if (!affected)
                {
                    continue;
                }

                ResubscribeAll(session);
            }
        }

        /// <summary>Courier-thread-only: re-subscribe every topic of one connection, so each is read from the vantage it stands at now.</summary>
        private void ResubscribeAll(ClientSession session)
        {
            foreach (var topic in session.Unsubscribers.Keys.ToArray())
            {
                Resubscribe(session, topic);
            }
        }

        /// <summary>Courier thread: binds a connection's stream again. The connection never asked to drop its rate tier, so it rides through.</summary>
        private void Resubscribe(ClientSession session, string topic)
        {
            session.RateTiers.TryGetValue(topic, out var tier);
            ProcessUnsubscribe(session, topic);
            ProcessSubscribe(session, topic);
            if (tier != null)
            {
                session.RateTiers[topic] = tier;
                RecomputeRateDemand(topic);
            }
        }

        /// <summary>
        /// Which command centre is home, as the elected <see cref="IHomeCommandProvider"/>
        /// answered at the last main-loop tick. ANY-THREAD read of a snapshot; the
        /// claimant itself is only ever asked on the main thread.
        ///
        /// <para><see cref="HomeCommand.NotIdentified"/> before the first tick, before
        /// capabilities resolve, and whenever the claimant cannot say.</para>
        /// </summary>
        public HomeCommand CurrentHomeCommand => _homeCommand;

        /// <summary>
        /// MAIN-THREAD capture of the elected home-command claimant's answer, run in the
        /// same pass as the active-centre ids. Caught separately from that capture so a
        /// throwing centre source cannot stop home being asked, nor a throwing claimant
        /// the centres. A throw keeps the previous answer, as a throwing centre source
        /// keeps the previous selectable set.
        /// </summary>
        private void CaptureHomeCommandOnMain()
        {
            try
            {
                if (!_homeReadable())
                {
                    return;
                }
                var claimant = CommandCentres.HomeCommandElection.Elected(_kernel);
                _homeCommand = claimant?.Identify(_activeCentres) ?? HomeCommand.NotIdentified;
                _consecutiveHomeCaptureThrows = 0;
            }
            catch (Exception ex)
            {
                _consecutiveHomeCaptureThrows++;
                if (_consecutiveHomeCaptureThrows == 1 || _consecutiveHomeCaptureThrows % 300 == 0)
                {
                    LogHost("home-command capture threw (attempt " + _consecutiveHomeCaptureThrows
                        + ", keeping the previous answer): " + SafeExceptionMessage(ex));
                }
            }
        }

        /// <summary>
        /// Apply a client set-vantage request: switch the connection's
        /// vantage to a command centre. The id must name a currently-active centre,
        /// else the prior vantage is kept and an error is returned. Once chosen, the
        /// connection stays there and no longer follows home. The reserved
        /// <see cref="ActiveCraftVantage"/> id is always accepted and makes the connection
        /// follow the active craft instead.
        /// </summary>
        private void HandleSetVantage(ClientSession session, SetVantage sv)
        {
            if (sv.CentreId == ActiveCraftVantage)
            {
                // Accepted whatever the game is showing: with no active craft the connection
                // stays at the fresh-connection vantage until there is one.
                session.ChosenVantage = null;
                session.FollowsActiveCraft = true;
                EnqueueJob(new FollowsActiveCraftJob(session));
                return;
            }

            if (!IsSelectableVantage(sv.CentreId))
            {
                SendUnknownVantage(session, sv.CentreId);
                return;
            }

            // Reference assignment is atomic; the Courier thread reads the new
            // vantage on subsequent subscribes/dispatches (an eventually-consistent
            // switch, matching the client re-subscribing its topics at the new vantage).
            session.FollowsActiveCraft = false;
            session.ChosenVantage = sv.CentreId;
        }

        public void SetVesselConnectivity(string vesselId, bool connected)
        {
            // Per-vessel freeze: the vessel's fleet.<id> subject
            // freezes on ITS OWN link. Expected from an UNGATED capture, every
            // vessel every tick, so an outage that starts or ends with nobody
            // subscribed is still on record for the first client to arrive; the
            // active vessel's link stays on SetConnectivitySource.
            // Courier-thread-only, like SetSubjectConnected's other caller.
            _fleetVesselsThisTick.Add(vesselId);
            _craftDeparted.Remove(FleetNodePrefix + vesselId);
            _craftReleaseFloor.Remove(FleetNodePrefix + vesselId);
            _craftKeptUntil.Remove(FleetNodePrefix + vesselId);
            _releaseWhenUnwatched.Remove(FleetNodePrefix + vesselId);
            // The tick being worked through, not the clock, which this tick has not advanced yet.
            SetSubjectConnected(FleetNodePrefix + vesselId, connected, Math.Max(_tickUt, _clock.Now()));
            SayCraftLink(vesselId, connected);
        }

        // Recorded against the CURRENTLY-registering uplink id, same mechanism
        // and lifecycle discipline as SetSignalDelaySource above: the
        // subscription-independent CONNECTED/DISCONNECTED authority the reveal
        // gate freezes on (see _commsConnected / CaptureConnectivityOnMain /
        // RefreshConnectivityFromCapability). Last registration wins.
        public void SetConnectivitySource(Func<KspSnapshot?, bool?> computeOnMainThread)
        {
            _connectivitySource = computeOnMainThread;
            _connectivitySourceOwnerId = _currentRegisteringUplinkId ?? "";
            _connectivitySourceDisabled = false;
        }

        public IChannelPublisher Publisher(string topic)
        {
            RequireChannelDeclared(topic, nameof(Publisher));
            return new ChannelPublisher(this, topic);
        }

        public IDynamicChannelSource RegisterDynamicNamespace(string prefix, ChannelDeclaration template)
        {
            if (!Enum.IsDefined(typeof(SampleKind), template.Kind))
            {
                throw new ArgumentException(UndefinedKind("namespace \"" + prefix + "\"", template.Kind), nameof(template));
            }
            if (template.HeldAtHome && template.Delay == DelayRole.TrueNow)
            {
                throw new ArgumentException(
                    "namespace \"" + prefix + "\" declares HeldAtHome and DelayRole.TrueNow, which contradict:"
                    + " a fact held at home reaches each vantage after its delay to home, and TrueNow says it reaches every vantage at once",
                    nameof(template));
            }
            if (template.Emission == null)
            {
                throw new ArgumentException(NoEmission("namespace \"" + prefix + "\""), nameof(template));
            }
            var sentAtOnce = SentAtOnceContradiction("namespace \"" + prefix + "\"", template);
            if (sentAtOnce != null)
            {
                throw new ArgumentException(sentAtOnce, nameof(template));
            }
            if (template.PerLensNode && (template.PerVesselNode || template.HeldAtHome))
            {
                throw new ArgumentException(
                    "namespace \"" + prefix + "\" declares PerLensNode with PerVesselNode or HeldAtHome, which contradict:"
                    + " a topic records on one node, and a lens's node is the place the lens stands",
                    nameof(template));
            }
            if (template.PerLensNode && template.LensSiteForKey == null)
            {
                throw new ArgumentException(
                    "namespace \"" + prefix + "\" declares PerLensNode without LensSiteForKey:"
                    + " nothing says where a lens key stands, so its topics would be delayed as the active craft's",
                    nameof(template));
            }
            if (template.HeldAtHome && template.PerVesselNode)
            {
                throw new ArgumentException(
                    "namespace \"" + prefix + "\" declares HeldAtHome and PerVesselNode, which contradict:"
                    + " a fact held at home is recorded at the home command, not on a craft's own node",
                    nameof(template));
            }
            var registrant = _currentRegisteringUplinkId ?? "";
            if (_dynamicNamespaceOwner.TryGetValue(prefix, out var holder) && holder != registrant)
            {
                throw new InvalidOperationException(
                    "namespace \"" + prefix + "\" already belongs to \"" + holder + "\"");
            }
            _dynamicNamespaces[prefix] = template;
            _dynamicNamespaceOwner[prefix] = registrant;
            if (template.PerVesselNode && !_perVesselNamespacePrefixes.Contains(prefix))
            {
                _perVesselNamespacePrefixes.Add(prefix);
            }
            if (template.PerLensNode && !_perLensNamespacePrefixes.Contains(prefix))
            {
                _perLensNamespacePrefixes.Add(prefix);
            }
            if (template.HeldAtHome && !_heldAtHomePrefixes.Contains(prefix))
            {
                _heldAtHomePrefixes.Add(prefix);
            }
            if (template.KeptAtHome && template.Delay != DelayRole.TrueNow && !template.HeldAtHome && !_keptAtHomePrefixes.Contains(prefix))
            {
                _keptAtHomePrefixes.Add(prefix);
            }
            return new DynamicChannelSource(this, prefix);
        }

        /*
         * The emitter reads a channel's policy on every sample after the first, so
         * a declaration without one would register, publish once and then take the
         * whole Uplink down with a null reference.
         */
        private static string NoEmission(string what) =>
            what + " declares no Emission: set it to an EmissionPolicy, which says when a sample goes on the wire";

        private static string UndefinedKind(string what, SampleKind kind) =>
            what + " declares sample kind " + (int)kind + ", which is not a SampleKind:"
            + " a reader could not tell whether to draw a line, a step or points between its samples";

        /// <summary>
        /// <see cref="IDynamicChannelSource.OnSubscribed"/>'s engine-side
        /// bookkeeping: see <see cref="_dynamicNamespaceSubscribeListeners"/>'s
        /// field doc comment and <see cref="NotifyDynamicNamespaceSubscribed"/>.
        /// </summary>
        private void AddDynamicNamespaceSubscribeListener(string prefix, Action<string> callback)
        {
            if (!_dynamicNamespaceSubscribeListeners.TryGetValue(prefix, out var listeners))
            {
                listeners = new List<Action<string>>();
                _dynamicNamespaceSubscribeListeners[prefix] = listeners;
            }
            listeners.Add(callback);
        }

        /// <summary>
        /// Courier-thread-only: fires every listener registered via
        /// <see cref="IDynamicChannelSource.OnSubscribed"/> for the dynamic
        /// namespace <paramref name="topic"/> falls under (a no-op if it
        /// falls under none, or none registered a listener). Called from
        /// <see cref="ProcessSubscribe"/> for every individual session
        /// subscribe: see that call site's comment for why this must not
        /// be gated on <c>_subscriptions.Subscribe</c>'s aggregate 0-&gt;1
        /// return. A throwing listener is caught and logged here (not left
        /// to the CourierLoop's outer backstop) so it can never skip the
        /// ack/bookkeeping that follows this call in ProcessSubscribe.
        /// </summary>
        private void NotifyDynamicNamespaceSubscribed(string topic)
        {
            var prefix = FindDynamicNamespaceForTopic(topic);
            if (prefix == null || !_dynamicNamespaceSubscribeListeners.TryGetValue(prefix, out var listeners))
            {
                return;
            }
            foreach (var listener in listeners)
            {
                try
                {
                    listener(topic);
                }
                catch (Exception ex)
                {
                    LogHostFault("dynamic-namespace subscribe listener for \"" + prefix + "\" threw", ex, limited: true);
                }
            }
        }

        /// <summary>
        /// Materializes <paramref name="fullTopic"/> (<c>prefix + subTopic</c>)
        /// into an ordinary declared channel, cloned from
        /// <paramref name="prefix"/>'s registered template, if it hasn't
        /// been already: idempotent, safe to call on every publish/subscribe.
        /// After this call, <paramref name="fullTopic"/> behaves exactly
        /// like any statically-declared <see cref="ChannelDeclaration"/>:
        /// its own independent <see cref="ChannelEmitter"/> state (via
        /// <c>_channelDeclarations</c>'s per-topic Emission lookup), its own
        /// birth-guard entry, its own availability tracking.
        /// </summary>
        internal void EnsureDynamicTopicDeclared(string prefix, string fullTopic)
        {
            if (_channelDeclarations.ContainsKey(fullTopic))
            {
                return;
            }

            var template = _dynamicNamespaces[prefix];
            _channelDeclarations[fullTopic] = new ChannelDeclaration
            {
                Kind = template.Kind,
                Topic = fullTopic,
                Delivery = template.Delivery,
                Emission = template.Emission,
                Delay = template.Delay,
                IsKeyframe = template.IsKeyframe,
                Requires = template.Requires,
                SentAtOnce = template.SentAtOnce,
            };
            _channelOwner[fullTopic] = _dynamicNamespaceOwner[prefix];
        }

        /// <summary>
        /// Whether the caller is on another thread while the Courier runs. The
        /// ledger and declaration maps are the Courier's alone, read mid-tick with
        /// no lock, so a write from anywhere else is handed to it as a job; the
        /// job queue keeps it ahead of anything the same caller enqueues after.
        /// Before the Courier starts, the caller is the only thread there is.
        /// </summary>
        private bool OffTheRunningCourier() =>
            _courierThread.IsAlive && Thread.CurrentThread != _courierThread;

        /// <summary>Returns the registered dynamic-namespace prefix that <paramref name="topic"/> falls under, or null.</summary>
        private string? FindDynamicNamespaceForTopic(string topic)
        {
            foreach (var prefix in _dynamicNamespaces.Keys)
            {
                if (topic.StartsWith(prefix, StringComparison.Ordinal))
                {
                    return prefix;
                }
            }
            return null;
        }

        public void AddGateEvaluator(ICommandGateEvaluator evaluator)
        {
            if (evaluator == null) throw new ArgumentNullException(nameof(evaluator));
            if (string.IsNullOrWhiteSpace(evaluator.Kind))
            {
                throw new InvalidOperationException(
                    "a gate evaluator must name the requirement Kind it answers");
            }
            if (_gateEvaluators.TryGetValue(evaluator.Kind, out var existing) && !ReferenceEquals(existing, evaluator))
            {
                // Two evaluators for one kind means two answers to the same
                // question, and which one wins would depend on Uplink
                // registration order. Refused rather than last-wins.
                throw new InvalidOperationException(
                    $"gate kind \"{evaluator.Kind}\" already has an evaluator ({existing.GetType().Name}); "
                        + $"{evaluator.GetType().Name} cannot also claim it");
            }
            _gateEvaluators[evaluator.Kind] = evaluator;
        }

        public void AddCommandRequirement(string command, CommandRequirement requirement)
        {
            if (string.IsNullOrWhiteSpace(command)) throw new ArgumentNullException(nameof(command));
            if (requirement == null) throw new ArgumentNullException(nameof(requirement));
            if (string.IsNullOrWhiteSpace(requirement.Kind))
            {
                throw new InvalidOperationException(
                    $"a requirement contributed to \"{command}\" must name the gate Kind that answers it");
            }

            // The command's OWN declaration may not have arrived yet: Uplink
            // registration order is not controllable, and a mod's Uplink may well
            // register before the one that declares the command it constrains.
            // ValidateGateDeclarations checks the pairing once, after all of them.
            if (!_contributedRequirements.TryGetValue(command, out var contributed))
            {
                contributed = new List<ContributedRequirement>();
                _contributedRequirements[command] = contributed;
            }
            contributed.Add(new ContributedRequirement(_currentRegisteringUplinkId ?? "", requirement));
        }

        /// <summary>
        /// Everything that must hold for one command: what its owning Uplink
        /// declared, then what other Uplinks contributed, in that order.
        /// </summary>
        /// <remarks>
        /// Order is the whole reason this is a concatenation rather than a set.
        /// <see cref="EvaluateGatesHere"/> returns on the first refusal, so the
        /// owner's own reason is the one an operator reads when both refuse. An
        /// abstaining requirement never ends the walk, so neither side can hide
        /// the other's advance refusal behind "no answer".
        /// </remarks>
        private CommandRequirement[] RequirementsFor(string command)
        {
            _commandDeclarations.TryGetValue(command, out var declaration);
            var declared = declaration?.Requires ?? EmptyRequirements;
            if (!_contributedRequirements.TryGetValue(command, out var contributed) || contributed.Count == 0)
            {
                return declared;
            }

            var all = new CommandRequirement[declared.Length + contributed.Count];
            Array.Copy(declared, all, declared.Length);
            for (var i = 0; i < contributed.Count; i++)
            {
                all[declared.Length + i] = contributed[i].Requirement;
            }
            return all;
        }

        private static readonly CommandRequirement[] EmptyRequirements = new CommandRequirement[0];

        /// <summary>
        /// Evaluate a command's declared requirements against what is known.
        ///
        /// <para>One evaluation, parameterised by how much of the call is
        /// supplied. An empty <paramref name="arguments"/> yields the
        /// addressability answer (static requirements decide, argument-dependent
        /// ones abstain); the full bag yields the dispatch answer. That is why
        /// there is no separate addressability path to keep in step with this
        /// one.</para>
        ///
        /// <para>Returns the first Fail or Unknown, else Abstain when any
        /// requirement lacked its arguments, else Pass. First rather than all: a
        /// caller acts on one reason, and evaluating the rest after a Fail costs
        /// live game reads for an answer nobody reads. An Abstain does not stop
        /// the walk, so a static refusal declared after an argument-dependent
        /// requirement is still said in advance.</para>
        ///
        /// <para><b>Runs where the handler runs.</b> An evaluator reads live game
        /// state, which is the same Unity main-thread constraint every command
        /// handler is under, so it is marshaled through the same pump when the
        /// engine is configured for it. Without that a gate reading
        /// <c>FlightGlobals</c> or <c>PSystemSetup</c> off the Courier thread
        /// raises Unity's cross-thread exception, which this method catches as
        /// <see cref="GateOutcome.Unknown"/>, and Unknown refuses: a gate that
        /// cannot be evaluated would have refused its command for ever, and
        /// looked deliberate doing it.</para>
        /// </summary>
        internal GateVerdict EvaluateGates(string command, IGateArguments arguments, string? vantage = null)
        {
            if (RequirementsFor(command).Length == 0) return GateVerdict.Pass();

            if (!_executeCommandsOnMainThread) return EvaluateGatesHere(command, arguments, null, vantage);

            try
            {
                return RunOnMainThread(_ => EvaluateGatesHere(command, arguments, null, vantage), null) as GateVerdict
                    ?? GateVerdict.Unknown("the gate evaluation returned nothing");
            }
            catch (Exception ex)
            {
                // The marshaling itself failed (the engine is stopping, or the
                // main-thread pump stalled). Fail-closed, same as an evaluator
                // that threw, and say which so it does not read as a refusal the
                // game made.
                return GateVerdict.Unknown(
                    "could not reach the main thread to evaluate the gate: " + SafeExceptionMessage(ex));
            }
        }

        /// <summary>
        /// <see cref="EvaluateGates"/>'s body, on whichever thread the caller has
        /// arranged to be the right one.
        /// </summary>
        private GateVerdict EvaluateGatesHere(string command, IGateArguments arguments) =>
            EvaluateGatesHere(command, arguments, null, null);

        /// <summary>
        /// <paramref name="memo"/> caches one evaluator answer per distinct
        /// requirement within A single pass over one argument bag, and is only
        /// ever supplied by <see cref="SampleCommandGates"/>. Nine of the eleven
        /// gated commands declare the same career-mode requirement, so without
        /// it a sample asks the same question of the same authority nine times
        /// per tick on the main thread. Keyed on the requirement's whole
        /// identity, never carried between passes: the point of sampling is that
        /// the answer changes.
        /// </summary>
        private GateVerdict EvaluateGatesHere(
            string command,
            IGateArguments arguments,
            Dictionary<string, GateVerdict>? memo,
            string? vantage = null) =>
            EvaluateRequirementsHere(command, RequirementsFor(command), arguments, memo, vantage);

        /// <summary>
        /// <see cref="EvaluateGatesHere(string, IGateArguments, Dictionary{string, GateVerdict}?)"/>'s
        /// walk over an explicit requirement set, so a channel's requirements
        /// are decided by exactly the rules a command's are. <paramref name="subject"/>
        /// is the command or channel the set belongs to, for the log.
        /// </summary>
        private GateVerdict EvaluateRequirementsHere(
            string subject,
            CommandRequirement[] requirements,
            IGateArguments arguments,
            Dictionary<string, GateVerdict>? memo,
            string? vantage = null)
        {
            if (requirements.Length == 0) return GateVerdict.Pass();

            var abstained = false;
            GateVerdict? advice = null;
            foreach (var requirement in requirements)
            {
                // Abstention, decided HERE and only here. An evaluator is never
                // asked a question it lacks the arguments to answer, so it never
                // has to implement this and so it cannot implement it wrongly.
                // Getting it wrong privately would publish the command as
                // permanently unaddressable, which disables the control for good
                // and looks like it is working.
                //
                // It does not stop the walk. A static requirement after this one
                // can still refuse in advance (a career mod's "use my own
                // command" contributed behind a per-item price), and an Abstain
                // returned here would hide that refusal behind "no answer".
                if (!HasAllNeeds(requirement, arguments) || (requirement.NeedsVantage && vantage == null))
                {
                    abstained = true;
                    continue;
                }

                if (!_gateEvaluators.TryGetValue(requirement.Kind ?? "", out var evaluator))
                {
                    // Unreachable once ValidateGateDeclarations has run, and
                    // deliberately Unknown rather than Pass if it ever is: an
                    // unevaluable gate must not read as no gate.
                    return GateVerdict.Unknown($"no evaluator registered for gate kind \"{requirement.Kind}\"");
                }

                // A requirement that reads arguments answers differently per item, so it is never remembered across them.
                var memoKey = memo == null || requirement.NeedsVantage || (requirement.Needs?.Length ?? 0) > 0
                    ? null
                    : RequirementKey(requirement);
                GateVerdict verdict;
                if (memoKey != null && memo!.TryGetValue(memoKey, out var remembered))
                {
                    verdict = remembered;
                }
                else
                {
                    verdict = AskEvaluator(subject, requirement, evaluator, arguments, vantage);
                    if (memoKey != null) memo![memoKey] = verdict;
                }

                if (requirement.Advisory)
                {
                    // Advice never stops a command, so an advisory requirement that fails or cannot read is skipped here.
                    if (advice == null && verdict.Outcome == GateOutcome.Fail) advice = AsAdvice(verdict);
                    continue;
                }

                if (verdict.Outcome != GateOutcome.Pass) return verdict;
            }

            if (abstained) return new GateVerdict { Outcome = GateOutcome.Abstain };
            return advice ?? GateVerdict.Pass();
        }

        /// <summary>
        /// One requirement's verdict from its evaluator, with a throw, a null
        /// and an evaluator's own abstention each read as Unknown.
        /// </summary>
        private GateVerdict AskEvaluator(
            string subject,
            CommandRequirement requirement,
            ICommandGateEvaluator evaluator,
            IGateArguments arguments,
            string? vantage)
        {
            GateVerdict verdict;
            try
            {
                if (requirement.NeedsVantage && !(evaluator is IVantageGateEvaluator))
                {
                    return GateVerdict.Unknown(
                        $"gate kind \"{requirement.Kind}\" needs the sender but its evaluator does not read one");
                }

                verdict = (requirement.NeedsVantage
                        ? ((IVantageGateEvaluator)evaluator).Evaluate(requirement, arguments, vantage!)
                        : evaluator.Evaluate(requirement, arguments))
                    ?? GateVerdict.Unknown($"gate kind \"{requirement.Kind}\" returned nothing");
            }
            catch (Exception ex)
            {
                // Unknown, never Pass, and nothing else: the same answer as
                // an evaluator that returned nothing. An evaluator only
                // reads, so a throw has changed nothing an operator needs
                // protecting from, and the read that threw (a scene with no
                // flight, say) may well answer on the next ask. This also
                // runs on the main thread when sampling, where the
                // Courier-owned availability state must not be written.
                var reason = $"gate kind \"{requirement.Kind}\" threw: {SafeExceptionMessage(ex)}";
                if (_loggedGateThrows.TryAdd(subject + "\n" + requirement.Kind, 0))
                {
                    LogHost($"\"{subject}\" {reason}");
                }
                return GateVerdict.Unknown(reason);
            }

            if (verdict.Outcome == GateOutcome.Abstain)
            {
                // The arithmetic has leaked into an evaluator. Not honoured,
                // because an evaluator that abstains when the host already
                // decided it had everything it needs is answering a different
                // question than the one asked.
                return GateVerdict.Unknown(
                    $"gate kind \"{requirement.Kind}\" abstained despite having its declared arguments; "
                        + "abstention is the host's decision, not an evaluator's");
            }

            return WithStatement(verdict, requirement.Statement);
        }

        /// <summary>
        /// An advisory requirement's Fail as the <see cref="GateOutcome.Advise"/>
        /// it is published as, keeping its code and detail.
        /// </summary>
        private static GateVerdict AsAdvice(GateVerdict verdict) => new GateVerdict
        {
            Outcome = GateOutcome.Advise,
            ErrorCode = verdict.ErrorCode,
            Breach = verdict.Breach,
            Detail = verdict.Detail,
            Missing = verdict.Missing,
            Statement = verdict.Statement,
        };

        /// <summary>
        /// <paramref name="verdict"/> carrying the refusing requirement's
        /// statement, as a copy, since an evaluator may hand out one it keeps.
        /// </summary>
        private static GateVerdict WithStatement(GateVerdict verdict, string? statement) =>
            string.IsNullOrEmpty(statement)
                || verdict.Outcome != GateOutcome.Fail
                || verdict.ErrorCode != CommandErrorCode.NotUnlocked
                ? verdict
                : new GateVerdict
                {
                    Outcome = verdict.Outcome,
                    ErrorCode = verdict.ErrorCode,
                    Breach = verdict.Breach,
                    Detail = verdict.Detail,
                    Missing = verdict.Missing,
                    Statement = statement,
                };

        /// <summary>
        /// A requirement's whole identity, for the sampler's per-pass memo. The
        /// separator is a unit separator rather than a dot or a slash because
        /// every part is free text an Uplink chose, and a separator that can
        /// appear inside a part would make two different requirements share one
        /// answer.
        /// </summary>
        private static string RequirementKey(CommandRequirement requirement) =>
            (requirement.Kind ?? "") + "\u001f" + (requirement.Facility ?? "")
                + "\u001f" + (requirement.Quantity ?? "") + "\u001f" + (requirement.Statement ?? "");

        private static bool IsGateTopic(string topic) =>
            topic == UplinkGatesTopic || topic == UplinkGatesHomeTopic || topic == UplinkGatesCraftTopic;

        private bool GateTopicsSubscribed() =>
            _subscribedTopics.ContainsKey(UplinkGatesTopic)
            || _subscribedTopics.ContainsKey(UplinkGatesHomeTopic)
            || _subscribedTopics.ContainsKey(UplinkGatesCraftTopic);

        /// <summary>The gate topic a command's verdict is published on: live for an instant command, else by the node its subject lives on.</summary>
        internal string GateTopicOf(string command)
        {
            if (!ResolveCommandDelay(command))
            {
                return UplinkGatesTopic;
            }
            return string.Equals(ResolveSubjectNode(command, null), HomeCommandNode, StringComparison.Ordinal)
                ? UplinkGatesHomeTopic
                : UplinkGatesCraftTopic;
        }

        /// <summary>The slice of the last gate sample that belongs on <paramref name="topic"/>; the channel locks ride the live topic.</summary>
        private object? GateReportFor(string topic)
        {
            if (Volatile.Read(ref _gateReportStale))
            {
                return null;
            }
            var full = Volatile.Read(ref _commandGateReport);
            return new CommandGateReport
            {
                Gates = full.Gates.Where(g => GateTopicOf(g.Command) == topic).ToList(),
                Channels = topic == UplinkGatesTopic ? full.Channels : new List<ChannelGate>(),
            };
        }

        /// <summary>
        /// Re-read every gated command's requirements with an empty argument bag
        /// and publish the answers to <c>system.uplink.gates</c>, so a control
        /// can be drawn dark before the operator presses it.
        ///
        /// <para><b>must be called from the Unity main thread</b>, once per frame
        /// from <c>GonogoAddon.Update</c> beside
        /// <see cref="RunPendingCommands"/>. This is the whole reason the channel
        /// has a sampler at all rather than doing its reads in the mapper like
        /// every other channel here: mappers run on the Courier thread, an
        /// evaluator reads live game state, and a Unity read from the wrong
        /// thread raises a cross-thread exception that
        /// <see cref="EvaluateGatesHere"/> catches as
        /// <see cref="GateOutcome.Unknown"/>. Unknown refuses, so the failure
        /// mode is every gated control published as permanently unavailable,
        /// with a reason that reads like the game's. That exact bug has already
        /// been shipped and fixed once on the dispatch path; this is the same
        /// trap one layer out, and
        /// <c>GateSamplingRunsOnTheMainThreadPumpNotTheCourierThread</c> is what
        /// stops it recurring.</para>
        ///
        /// <para>Called every frame, samples at
        /// <see cref="GateSampleIntervalSec"/>. The caller does not own the
        /// cadence: putting the throttle here rather than at the call site means
        /// a second caller cannot double the main-thread cost by accident.</para>
        ///
        /// <para>Samples only what is read: the report when
        /// <c>system.uplink.gates</c> is subscribed, and a channel's field locks
        /// when that channel is. With nothing subscribed it evaluates nothing, so
        /// the cost follows the viewers rather than the save. A subscription to
        /// either makes the next call sample regardless of the throttle.</para>
        ///
        /// <para>Never throws. A sampler that could break the frame would be a
        /// worse bargain than a stale verdict.</para>
        /// </summary>
        public void SampleCommandGates() => SampleCommandGatesAt(_gateSampleClock.Elapsed.TotalSeconds);

        /// <summary><see cref="SampleCommandGates"/> against an explicit wall-clock reading, so a test can run many passes without waiting out the throttle.</summary>
        internal void SampleCommandGatesAt(double nowSec)
        {
            var due = Interlocked.Exchange(ref _gateSampleDue, 0) == 1;

            // Only what someone is reading is sampled. The report is one topic
            // and a field lock is read only through its own channel's frames, so
            // with neither subscribed nothing here has a reader, and the cost
            // would be set by the save (its stations, strategies, tech nodes)
            // rather than by anything on screen.
            var reportWanted = GateTopicsSubscribed();
            if (!reportWanted) ForgetItemState();

            // Every frame, not every pass: an item is asked again in the frame
            // an input it reads moves, which a half-second cadence cannot do.
            var changed = reportWanted ? ReadGateInputs() : NoInputsChanged;

            // The argument-free walk costs one call per distinct requirement the
            // installed mods declare, whatever the save holds, so a pass waits for
            // the window to have room for what the last one cost rather than
            // running on the clock alone.
            if (!due && (nowSec - _lastGateSampleAtSec < GateSampleIntervalSec || WindowHeadroom(nowSec) < _passCost))
            {
                if (reportWanted && (changed.Count > 0 || _itemBacklog)) RefreshItemsBetweenPasses(changed, nowSec);
                return;
            }

            var lockChannels = _fieldRequirements.Where(c => _subscribedTopics.ContainsKey(c.Key)).ToList();
            if (!reportWanted && lockChannels.Count == 0) return;
            _lastGateSampleAtSec = nowSec;

            var gates = new List<CommandGate>();
            var channels = new List<ChannelGate>();
            var memo = new Dictionary<string, GateVerdict>(StringComparer.Ordinal);
            var itemEvaluations = 0;
            if (reportWanted && !SampleReport(gates, channels, memo, changed, nowSec, ref itemEvaluations))
            {
                MarkItemsStale();
                return;
            }

            var lockedFields = new Dictionary<string, Dictionary<string, List<MissingUnlock>>>(StringComparer.Ordinal);
            try
            {
                foreach (var channel in lockChannels)
                {
                    foreach (var field in channel.Value)
                    {
                        var verdict = EvaluateRequirementsHere(
                            channel.Key + "." + field.Key, field.Value, GateArguments.None, memo);
                        if (verdict.Outcome != GateOutcome.Fail || verdict.ErrorCode != CommandErrorCode.NotUnlocked)
                        {
                            continue;
                        }
                        if (!lockedFields.TryGetValue(channel.Key, out var fields))
                        {
                            fields = new Dictionary<string, List<MissingUnlock>>(StringComparer.Ordinal);
                            lockedFields[channel.Key] = fields;
                        }
                        fields[field.Key] = verdict.Missing ?? new List<MissingUnlock>();
                    }
                }
            }
            catch (Exception ex)
            {
                LogHost("field gate sampling threw, keeping the previous verdicts: " + SafeExceptionMessage(ex));
                return;
            }
            Volatile.Write(ref _lockedFields, lockedFields);

            // memo.Count is exactly the number of argument-free evaluator calls
            // this pass made, a repeated requirement being answered from the
            // memo without one; itemEvaluations is the per-item calls on top.
            _commandGateBudget?.Record(memo.Count + itemEvaluations, nowSec);
            _passCost = memo.Count;
            _itemMemo = memo;
            if (reportWanted)
            {
                Volatile.Write(ref _commandGateReport, new CommandGateReport { Gates = gates, Channels = channels });
                Volatile.Write(ref _gateReportStale, false);
            }
        }

        /// <summary>
        /// Republishes the last pass's report with the items that an input change
        /// (or an unfinished drain) has moved, without re-asking anything else:
        /// the command and channel verdicts keep their cadence.
        /// </summary>
        private void RefreshItemsBetweenPasses(HashSet<string> changed, double nowSec)
        {
            try
            {
                var previous = Volatile.Read(ref _commandGateReport);
                var memo = _itemMemo;
                var memoBefore = memo.Count;
                var evaluated = RefreshItems(_itemCommands.Values.ToList(), false, changed, memo, nowSec, 0, out var moved);
                if (!moved) return;

                var gates = new List<CommandGate>(previous.Gates.Count);
                foreach (var gate in previous.Gates)
                {
                    var states = _itemCommands.Values.Where(s => s.Command == gate.Command).ToList();
                    if (states.Count == 0 || states.Any(s => !s.Driven))
                    {
                        gates.Add(gate);
                        continue;
                    }
                    var sets = new List<CommandGateItemSet>();
                    foreach (var state in states)
                    {
                        var items = new List<CommandGateItem>();
                        FillItems(state, items);
                        sets.Add(new CommandGateItemSet { Argument = state.Argument, Items = items });
                    }
                    gates.Add(new CommandGate
                    {
                        Command = gate.Command,
                        Verdict = gate.Verdict,
                        ItemSets = sets,
                    });
                }
                _commandGateBudget?.Record(evaluated + (memo.Count - memoBefore), nowSec);
                Volatile.Write(ref _commandGateReport, new CommandGateReport { Gates = gates, Channels = previous.Channels });
            }
            catch (Exception ex)
            {
                LogHost("gate item refresh threw, keeping the previous verdicts: " + SafeExceptionMessage(ex));
                MarkItemsStale();
            }
        }

        /// <summary>Drops everything remembered about items, so the next time the report is watched every item is asked at once.</summary>
        private void ForgetItemState()
        {
            if (_itemCommands.Count == 0 && _gateInputLast.Count == 0 && !_itemBacklog) return;
            _itemCommands.Clear();
            _gateInputReaders.Clear();
            _gateInputLast.Clear();
            _itemMemo = new Dictionary<string, GateVerdict>(StringComparer.Ordinal);
            _itemTokensAtSec = double.NegativeInfinity;
            _itemBacklog = false;
        }

        /// <summary>Treats every input-driven item as changed, for a pass that could not finish and so cannot say what it missed.</summary>
        private void MarkItemsStale()
        {
            foreach (var state in _itemCommands.Values)
            {
                state.Fresh.Clear();
                state.NamesStale = true;
            }
            _itemBacklog = _itemCommands.Count > 0;
        }

        /// <summary>
        /// Reads every input an input-driven evaluator declared, once each however
        /// many evaluators share it, and returns the names whose reading differs
        /// from the last one. An input that cannot be read is held at one value
        /// until it can, so a fault is neither a storm of changes nor silence.
        /// </summary>
        private HashSet<string> ReadGateInputs()
        {
            if (_gateInputReaders.Count == 0) return NoInputsChanged;
            HashSet<string>? changed = null;
            foreach (var pair in _gateInputReaders)
            {
                object? value;
                try
                {
                    value = pair.Value.Read();
                }
                catch (Exception ex)
                {
                    value = InputReadFailed;
                    if (_loggedGateThrows.TryAdd("input\n" + pair.Key, 0))
                    {
                        LogHost($"gate input \"{pair.Key}\" could not be read: {SafeExceptionMessage(ex)}");
                    }
                }
                if (_gateInputLast.TryGetValue(pair.Key, out var last) && !Equals(last, value))
                {
                    (changed ??= new HashSet<string>(StringComparer.Ordinal)).Add(pair.Key);
                }
                _gateInputLast[pair.Key] = value;
            }
            return changed ?? NoInputsChanged;
        }

        /// <summary>
        /// Builds the command and channel halves of <c>system.uplink.gates</c>
        /// into <paramref name="gates"/> and <paramref name="channels"/>.
        /// </summary>
        /// <returns>False when the walk itself broke, in which case the caller keeps the previous report.</returns>
        private bool SampleReport(
            List<CommandGate> gates,
            List<ChannelGate> channels,
            Dictionary<string, GateVerdict> memo,
            HashSet<string> changed,
            double nowSec,
            ref int itemEvaluations)
        {
            var active = new List<ItemCommand>();
            var published = new List<KeyValuePair<ItemCommand, List<CommandGateItem>>>();
            try
            {
                foreach (var pair in _commandDeclarations)
                {
                    // RequirementsFor, not the declaration's own array: a command
                    // an installed mod has constrained is gated whether or not
                    // core declared anything about it, and leaving it out would
                    // publish it as having nothing to say about itself.
                    if (RequirementsFor(pair.Key).Length == 0) continue;
                    // Deliberately GateArguments.None: this is the
                    // addressability question, so an argument-dependent
                    // requirement abstains rather than guessing, and the
                    // client renders an Abstain as "no answer in advance".
                    var verdict = EvaluateGatesHere(pair.Key, GateArguments.None, memo);
                    var sets = new List<CommandGateItemSet>();
                    if (verdict.Outcome == GateOutcome.Abstain)
                    {
                        foreach (var state in ItemCommandsFor(pair.Key))
                        {
                            var items = new List<CommandGateItem>();
                            sets.Add(new CommandGateItemSet { Argument = state.Argument, Items = items });
                            active.Add(state);
                            published.Add(new KeyValuePair<ItemCommand, List<CommandGateItem>>(state, items));
                        }
                    }
                    gates.Add(new CommandGate
                    {
                        Command = pair.Key,
                        Verdict = verdict,
                        ItemSets = sets,
                    });
                }

                foreach (var gone in _itemCommands.Keys.Where(k => active.All(a => a.Key != k)).ToList())
                {
                    _itemCommands.Remove(gone);
                }
                _gateInputReaders.Clear();
                foreach (var state in active)
                {
                    foreach (var input in state.Readers)
                    {
                        if (!_gateInputReaders.ContainsKey(input.Name)) _gateInputReaders[input.Name] = input;
                    }
                }
                // Baselined before anything is asked, so a move between this
                // read and the evaluations below is not mistaken for the first.
                var moved = ReadGateInputs();
                if (moved.Count > 0)
                {
                    changed = new HashSet<string>(changed, StringComparer.Ordinal);
                    changed.UnionWith(moved);
                }
                itemEvaluations = RefreshItems(active, true, changed, memo, nowSec, Math.Max(memo.Count, _passCost), out _);
                foreach (var entry in published)
                {
                    FillItems(entry.Key, entry.Value);
                }
            }
            catch (Exception ex)
            {
                // EvaluateGatesHere already fail-softs a throwing evaluator, so
                // reaching here means the walk itself broke. Keep the previous
                // report rather than publishing a half-built one: a partial set
                // would read as "these commands are no longer gated".
                LogHost("gate sampling threw, keeping the previous verdicts: " + SafeExceptionMessage(ex));
                return false;
            }

            try
            {
                foreach (var pair in ChannelRequirementSets())
                {
                    channels.Add(new ChannelGate
                    {
                        Topic = pair.Key,
                        Verdict = EvaluateRequirementsHere(pair.Key, pair.Value, GateArguments.None, memo),
                    });
                }
                SampleSubTopicGates(channels, memo);
            }
            catch (Exception ex)
            {
                // Same reasoning as the command walk above: a half-built set
                // would read as "these channels are no longer gated".
                LogHost("channel gate sampling threw, keeping the previous verdicts: " + SafeExceptionMessage(ex));
                return false;
            }

            return true;
        }

        /// <summary>
        /// Every payload field a <see cref="SitrepRequiresAttribute"/> gates on a
        /// channel this engine declares, by wire name. A requirement whose kind
        /// no evaluator answers is left out and logged rather than refused: the
        /// marker sits on a shared contract type, and an engine without that
        /// game's evaluators simply never locks the field.
        /// </summary>
        private Dictionary<string, List<KeyValuePair<string, CommandRequirement[]>>> DiscoverFieldRequirements()
        {
            var found = new Dictionary<string, List<KeyValuePair<string, CommandRequirement[]>>>(StringComparer.Ordinal);
            foreach (var type in typeof(SitrepTopicAttribute).Assembly.GetTypes())
            {
                var topic = type.GetCustomAttribute<SitrepTopicAttribute>()?.TopicId;
                if (topic == null || !_channelDeclarations.ContainsKey(topic)) continue;
                foreach (var property in type.GetProperties(BindingFlags.Public | BindingFlags.Instance))
                {
                    var requirements = property.GetCustomAttributes<SitrepRequiresAttribute>()
                        .Select(a => a.ToRequirement())
                        .ToArray();
                    if (requirements.Length == 0) continue;
                    var unanswered = requirements.FirstOrDefault(r => !_gateEvaluators.ContainsKey(r.Kind ?? ""));
                    if (unanswered != null)
                    {
                        LogHost($"{topic}.{property.Name} requires gate kind \"{unanswered.Kind}\", which nothing evaluates here; the field is never locked");
                        continue;
                    }
                    if (!found.TryGetValue(topic, out var fields))
                    {
                        fields = new List<KeyValuePair<string, CommandRequirement[]>>();
                        found[topic] = fields;
                    }
                    fields.Add(new KeyValuePair<string, CommandRequirement[]>(WireName(property.Name), requirements));
                }
            }
            return found;
        }

        /// <summary>A contract property's name as the wire spells it: the payload dictionaries are camelCase.</summary>
        private static string WireName(string propertyName) =>
            propertyName.Length == 0 ? propertyName : char.ToLowerInvariant(propertyName[0]) + propertyName.Substring(1);

        /// <summary>
        /// <paramref name="value"/> with each field the last gate sample found
        /// locked replaced by the <see cref="LockedValue"/> naming what is
        /// missing. Only a dictionary payload, which is what every gated
        /// channel's mapper returns, has fields to replace.
        /// </summary>
        private object WithFieldLocks(string topic, object value)
        {
            if (!Volatile.Read(ref _lockedFields).TryGetValue(topic, out var locked)) return value;
            if (!(value is Dictionary<string, object?> payload)) return value;
            foreach (var field in locked)
            {
                payload[field.Key] = new LockedValue { Locked = field.Value };
            }
            return value;
        }

        /// <summary>
        /// Every channel that declares a requirement, keyed as a client
        /// matches it: a static channel by its topic, a dynamic namespace by
        /// its prefix, which covers every topic materialised under it.
        /// </summary>
        /// <summary>
        /// One entry per subscribed topic under a dynamic namespace whose
        /// requirement reads <see cref="ChannelArguments.SubTopic"/>, each
        /// evaluated with that topic's own sub-topic. Only subscribed topics:
        /// a gate is wanted where something is drawing, and a namespace like
        /// <c>scansat.coverage.</c> has a topic per body and scan type, most of
        /// which nobody asks for.
        ///
        /// <para>Reads <c>_subscribedTopics</c>, the concurrent mirror, because
        /// this runs on the main thread while the Courier subscribes.</para>
        /// </summary>
        private void SampleSubTopicGates(List<ChannelGate> channels, Dictionary<string, GateVerdict> memo)
        {
            // A snapshot: each evaluation below runs an uplink's own code, which may declare a channel while this walk is still going.
            foreach (var pair in _dynamicNamespaces.ToList())
            {
                var requires = pair.Value.Requires;
                if (requires == null || !requires.Any(NeedsOnlySubTopic)) continue;
                foreach (var topic in SubscribedNow().Topics)
                {
                    if (!topic.StartsWith(pair.Key, StringComparison.Ordinal)) continue;
                    channels.Add(new ChannelGate
                    {
                        Topic = topic,
                        Verdict = EvaluateRequirementsHere(
                            topic, requires, SubTopicBag(topic.Substring(pair.Key.Length)), memo),
                    });
                }
            }
        }

        private static GateArguments SubTopicBag(string subTopic) =>
            new GateArguments(new Dictionary<string, object> { [ChannelArguments.SubTopic] = subTopic });

        private static bool NeedsOnlySubTopic(CommandRequirement requirement) =>
            requirement.Needs != null
                && requirement.Needs.Length == 1
                && requirement.Needs[0] == ChannelArguments.SubTopic;

        /// <remarks>
        /// Built whole before the first item is handed out: callers evaluate an
        /// uplink's gate for each pair, and that code may declare a channel,
        /// which a lazy walk over the declaration maps would not survive.
        /// </remarks>
        private List<KeyValuePair<string, CommandRequirement[]>> ChannelRequirementSets()
        {
            var sets = new List<KeyValuePair<string, CommandRequirement[]>>();
            foreach (var pair in _channelDeclarations)
            {
                if (pair.Value.Requires == null || pair.Value.Requires.Length == 0) continue;
                if (FindDynamicNamespaceForTopic(pair.Key) != null) continue;
                sets.Add(new KeyValuePair<string, CommandRequirement[]>(pair.Key, pair.Value.Requires));
            }
            foreach (var pair in _dynamicNamespaces)
            {
                if (pair.Value.Requires == null || pair.Value.Requires.Length == 0) continue;
                sets.Add(new KeyValuePair<string, CommandRequirement[]>(pair.Key, pair.Value.Requires));
            }
            return sets;
        }

        /// <summary>
        /// Every item an <see cref="ICommandGateItems"/> evaluator names for one of
        /// <paramref name="command"/>'s requirements, in the order named and
        /// without repeats.
        /// </summary>
        private void NameItems(string command, string argument, out List<string> values)
        {
            values = new List<string>();
            var seen = new HashSet<string>(StringComparer.Ordinal);
            foreach (var requirement in RequirementsFor(command))
            {
                if (requirement.Needs == null || requirement.Needs.Length == 0) continue;
                if (GateItemKey.ArgumentOf(requirement.Needs) != argument) continue;
                if (!_gateEvaluators.TryGetValue(requirement.Kind ?? "", out var evaluator)) continue;
                if (!(evaluator is ICommandGateItems itemSource)) continue;
                IEnumerable<string>? named;
                try
                {
                    named = itemSource.Items(requirement);
                }
                catch (Exception ex)
                {
                    if (_loggedGateThrows.TryAdd(command + "\n" + requirement.Kind + "\nitems", 0))
                    {
                        LogHost($"command \"{command}\" gate kind \"{requirement.Kind}\" could not name its items: {SafeExceptionMessage(ex)}");
                    }
                    continue;
                }
                if (named == null) continue;
                foreach (var value in named)
                {
                    if (!string.IsNullOrEmpty(value) && seen.Add(value)) values.Add(value);
                }
            }
        }

        /// <summary>
        /// What the sampler remembers about one command's items between passes:
        /// the items named, the non-passing verdict each last drew, and, for a
        /// command whose item evaluators all declare their inputs, which of those
        /// verdicts are still current.
        /// </summary>
        private sealed class ItemCommand
        {
            public ItemCommand(string command, string argument)
            {
                Command = command;
                Argument = argument;
            }

            public string Command { get; }

            /// <summary>The argument whose value names an item. One state per command and argument, since a command's requirements may key on several.</summary>
            public string Argument { get; }

            public string Key => Command + "\n" + Argument;
            public List<string> Values { get; set; } = new List<string>();

            /// <summary>True when every evaluator that names this command's items declares its inputs, so a verdict is re-asked only when one moves.</summary>
            public bool Driven { get; set; }
            public HashSet<string> Inputs { get; } = new HashSet<string>(StringComparer.Ordinal);
            public List<GateInput> Readers { get; } = new List<GateInput>();

            public Dictionary<string, GateVerdict> Known { get; } = new Dictionary<string, GateVerdict>(StringComparer.Ordinal);

            /// <summary>Items asked since an input last moved.</summary>
            public HashSet<string> Fresh { get; } = new HashSet<string>(StringComparer.Ordinal);

            /// <summary>Items asked at all, so a newly named item is asked before any that is merely out of date.</summary>
            public HashSet<string> Asked { get; } = new HashSet<string>(StringComparer.Ordinal);

            public bool Named { get; set; }

            /// <summary>An input moved, so which items exist may have too.</summary>
            public bool NamesStale { get; set; }
            public int Cursor { get; set; }
        }

        /// <summary>
        /// The remembered items of <paramref name="command"/>, one state per
        /// argument its requirements name items by, created and classified when
        /// first seen. Empty when none of its requirements names items.
        /// </summary>
        private List<ItemCommand> ItemCommandsFor(string command)
        {
            var arguments = new List<string>();
            var driven = new Dictionary<string, bool>(StringComparer.Ordinal);
            var inputs = new Dictionary<string, List<GateInput>>(StringComparer.Ordinal);
            foreach (var requirement in RequirementsFor(command))
            {
                if (requirement.Needs == null || requirement.Needs.Length == 0) continue;
                if (!_gateEvaluators.TryGetValue(requirement.Kind ?? "", out var evaluator)) continue;
                if (!(evaluator is ICommandGateItems)) continue;
                var argument = GateItemKey.ArgumentOf(requirement.Needs);
                if (!driven.ContainsKey(argument))
                {
                    arguments.Add(argument);
                    driven[argument] = true;
                    inputs[argument] = new List<GateInput>();
                }
                var declared = (evaluator as ICommandGateInputs)?.Inputs;
                if (declared == null || declared.Count == 0)
                {
                    driven[argument] = false;
                    continue;
                }
                inputs[argument].AddRange(declared);
            }

            var states = new List<ItemCommand>();
            foreach (var argument in arguments)
            {
                var key = command + "\n" + argument;
                if (!_itemCommands.TryGetValue(key, out var state))
                {
                    state = new ItemCommand(command, argument);
                    _itemCommands[key] = state;
                }
                state.Driven = driven[argument];
                state.Inputs.Clear();
                state.Readers.Clear();
                if (state.Driven)
                {
                    foreach (var input in inputs[argument])
                    {
                        state.Inputs.Add(input.Name);
                        state.Readers.Add(input);
                    }
                }
                states.Add(state);
            }
            return states;
        }

        /// <summary>Asks the evaluators for the items worth a verdict now, and forgets everything remembered about an item no longer named.</summary>
        private void Rename(ItemCommand state)
        {
            NameItems(state.Command, state.Argument, out var values);
            state.Values = values;
            state.Named = true;
            state.NamesStale = false;
            var named = new HashSet<string>(values, StringComparer.Ordinal);
            foreach (var gone in state.Known.Keys.Where(k => !named.Contains(k)).ToList())
            {
                state.Known.Remove(gone);
            }
            state.Fresh.RemoveWhere(v => !named.Contains(v));
            state.Asked.RemoveWhere(v => !named.Contains(v));
        }

        private static void FillItems(ItemCommand state, List<CommandGateItem> into)
        {
            foreach (var value in state.Values)
            {
                if (state.Known.TryGetValue(value, out var verdict))
                {
                    into.Add(new CommandGateItem { Value = value, Verdict = verdict });
                }
            }
        }

        /// <summary>
        /// What the budget's rolling window still has room for at
        /// <paramref name="nowSec"/>, in evaluator calls, counting
        /// <paramref name="pending"/> calls made but not yet recorded.
        /// </summary>
        private double WindowHeadroom(double nowSec, int pending = 0)
        {
            var budget = _commandGateBudget;
            return budget == null ? GateEvaluationBudget : GateEvaluationBudget - budget.Rate(nowSec) - pending;
        }

        private void RefillItemTokens(double nowSec)
        {
            if (double.IsNegativeInfinity(_itemTokensAtSec))
            {
                _itemTokens = GateItemsPerPass;
            }
            else
            {
                _itemTokens = Math.Min(
                    GateItemsPerPass, _itemTokens + Math.Max(0.0, nowSec - _itemTokensAtSec) * GateItemsPerSecond);
            }
            _itemTokensAtSec = nowSec;
        }

        private void AskItem(ItemCommand state, string value, Dictionary<string, GateVerdict> memo)
        {
            var bag = GateItemKey.Arguments(state.Argument, value);
            var verdict = EvaluateGatesHere(state.Command, new GateArguments(bag), memo);
            if (verdict.Outcome == GateOutcome.Pass || verdict.Outcome == GateOutcome.Abstain)
            {
                state.Known.Remove(value);
            }
            else
            {
                state.Known[value] = verdict;
            }
            state.Fresh.Add(value);
            state.Asked.Add(value);
        }

        /// <summary>
        /// Brings every command's items up to date for this frame, each asked over
        /// the whole requirement set with that one argument supplied, exactly as a
        /// dispatch naming it would be.
        ///
        /// <para>An item of an input-driven command is asked when it has never
        /// been, or when an input its evaluators declared has moved since, and
        /// never otherwise. Items are asked while the per-second allowance holds;
        /// a change touching more than it holds carries over to the next frames,
        /// items never asked first. An item of a command whose evaluator
        /// declares no inputs is re-asked on the cadence, a window of at most
        /// <see cref="GateItemsPerPass"/> a pass, round-robin.</para>
        /// </summary>
        /// <param name="moved">Whether anything published could differ from the last report.</param>
        /// <returns>How many items were asked.</returns>
        private int RefreshItems(
            List<ItemCommand> active,
            bool cadence,
            HashSet<string> changed,
            Dictionary<string, GateVerdict> memo,
            double nowSec,
            int pending,
            out bool moved)
        {
            RefillItemTokens(nowSec);
            // Items spend only what is left of the window after the next
            // argument-free pass is set aside, so the pass is never starved by
            // an input that moves every frame and the window never overshoots.
            // The tokens held back stay in the bucket.
            var spare = Math.Max(0.0, WindowHeadroom(nowSec, pending) - _passCost);
            _itemTokenHold = Math.Max(0.0, _itemTokens - spare);
            moved = false;
            foreach (var state in active)
            {
                if (state.Driven && changed.Overlaps(state.Inputs))
                {
                    state.Fresh.Clear();
                    state.NamesStale = true;
                }
            }
            foreach (var state in active)
            {
                if (!(state.Driven ? state.NamesStale || !state.Named : cadence)) continue;
                Rename(state);
                moved = true;
            }

            var asked = 0;
            foreach (var onlyNew in new[] { true, false })
            {
                foreach (var state in active)
                {
                    if (!state.Driven) continue;
                    var count = state.Values.Count;
                    var reached = -1;
                    for (var i = 0; i < count && _itemTokens - _itemTokenHold >= 1; i++)
                    {
                        var value = state.Values[(state.Cursor + i) % count];
                        if (state.Fresh.Contains(value) || (onlyNew && state.Asked.Contains(value))) continue;
                        AskItem(state, value, memo);
                        _itemTokens -= 1;
                        asked++;
                        reached = i;
                    }
                    if (!onlyNew && reached >= 0) state.Cursor = (state.Cursor + reached + 1) % count;
                }
            }
            _itemBacklog = active.Any(s => s.Driven && s.Values.Any(v => !s.Fresh.Contains(v)));

            if (cadence)
            {
                asked += AskPolledWindow(active.Where(s => !s.Driven).ToList(), memo);
            }
            moved |= asked > 0;
            return asked;
        }

        /// <summary>
        /// One window of at most <see cref="GateItemsPerPass"/> items, across the
        /// commands whose evaluators declare no inputs. When everything fits in
        /// one window every item is re-asked every pass; otherwise the window
        /// moves on each pass so every item is reached in turn.
        /// </summary>
        private int AskPolledWindow(List<ItemCommand> polled, Dictionary<string, GateVerdict> memo)
        {
            var total = polled.Sum(s => s.Values.Count);
            var windowSize = Math.Min(Math.Min(total, GateItemsPerPass), (int)Math.Floor(Math.Max(0.0, _itemTokens - _itemTokenHold)));
            var start = windowSize >= total ? 0 : _itemCursor % total;
            _itemCursor = total == 0 ? 0 : (start + windowSize) % total;

            var position = 0;
            var asked = 0;
            foreach (var state in polled)
            {
                foreach (var value in state.Values)
                {
                    var inWindow = (position - start + total) % total < windowSize;
                    position++;
                    if (!inWindow) continue;
                    asked++;
                    AskItem(state, value, memo);
                }
            }
            _itemTokens -= asked;
            return asked;
        }

        private static bool HasAllNeeds(CommandRequirement requirement, IGateArguments arguments)
        {
            var needs = requirement.Needs;
            if (needs == null || needs.Length == 0) return true;
            foreach (var path in needs)
            {
                if (!arguments.TryGet(path, out _)) return false;
            }
            return true;
        }

        /// <summary>
        /// Every declared gate kind has an evaluator. Run once, after every
        /// Uplink has registered.
        ///
        /// <para>It cannot be a guard inside
        /// <see cref="AddCommandHandler{TArgs,TResult}"/>, which is where the
        /// missing-DECLARATION check lives, because evaluators and handlers both
        /// register during Uplink registration and Uplink order is not
        /// controllable: a command may legitimately declare a kind whose
        /// evaluator registers from a later Uplink.</para>
        ///
        /// <para>A fault is never silent. A misspelled kind, or an Uplink that
        /// declares a gate and forgets its evaluator, otherwise produces a gate
        /// that silently does not exist: nothing refused, nothing disabled,
        /// published as addressable. The Uplink that declared or contributed it
        /// is marked Unavailable with the reason in its health line, its
        /// contributions are withdrawn, and every other Uplink starts. A fault
        /// no Uplink owns still throws.</para>
        /// </summary>
        internal void ValidateGateDeclarations()
        {
            var faults = new List<KeyValuePair<string, string>>();
            foreach (var pair in _commandDeclarations)
            {
                _commandOwner.TryGetValue(pair.Key, out var commandOwner);
                var owned = new List<ContributedRequirement>();
                foreach (var requirement in pair.Value.Requires ?? EmptyRequirements)
                {
                    owned.Add(new ContributedRequirement(commandOwner ?? "", requirement));
                }
                if (_contributedRequirements.TryGetValue(pair.Key, out var contributions))
                {
                    owned.AddRange(contributions);
                }

                foreach (var entry in owned)
                {
                    var requirement = entry.Requirement;
                    var kind = requirement.Kind ?? "";
                    if (!_gateEvaluators.ContainsKey(kind))
                    {
                        faults.Add(Fault(entry.Owner, $"command \"{pair.Key}\" requires gate kind \"{kind}\""));
                    }
                }
            }

            foreach (var pair in _contributedRequirements)
            {
                // A contribution to a command nobody declares constrains
                // nothing, and reads exactly like one that is being enforced.
                // The shape of the mistake is a typo in a command id, which the
                // Uplink that made it cannot tell.
                if (_commandDeclarations.ContainsKey(pair.Key)) continue;
                foreach (var contribution in pair.Value)
                {
                    faults.Add(Fault(contribution.Owner,
                        $"a requirement was contributed to \"{pair.Key}\", which no uplink declares"));
                }
            }

            foreach (var pair in ChannelRequirementSets())
            {
                if (!_channelOwner.TryGetValue(pair.Key, out var owner)
                    && !_dynamicNamespaceOwner.TryGetValue(pair.Key, out owner))
                {
                    owner = "";
                }
                foreach (var requirement in pair.Value)
                {
                    var kind = requirement.Kind ?? "";
                    if (!_gateEvaluators.ContainsKey(kind))
                    {
                        faults.Add(Fault(owner, $"channel \"{pair.Key}\" requires gate kind \"{kind}\""));
                    }
                    // A channel is sampled with no arguments, so a requirement that
                    // needs one would abstain forever and never say anything. The
                    // one exception is a dynamic namespace reading its sub-topic,
                    // which is sampled per subscribed topic.
                    if (requirement.Needs != null && requirement.Needs.Length > 0
                        && !(_dynamicNamespaces.ContainsKey(pair.Key) && NeedsOnlySubTopic(requirement)))
                    {
                        faults.Add(Fault(owner,
                            $"channel \"{pair.Key}\" declares a requirement that needs arguments ({string.Join(", ", requirement.Needs)}), which a channel never has"));
                    }
                }
            }

            if (faults.Count == 0) return;

            // A fault belongs to the Uplink that declared or contributed the
            // requirement, and refuses that Uplink alone: one bad declaration
            // must never leave every other Uplink without a stream. A fault no
            // Uplink owns was registered straight onto the engine, which is the
            // host's own wiring and has nobody else to blame, so it still fails
            // loudly.
            var unowned = new List<string>();
            var refused = new Dictionary<string, List<string>>(StringComparer.Ordinal);
            foreach (var fault in faults)
            {
                if (string.IsNullOrEmpty(fault.Key))
                {
                    unowned.Add(fault.Value);
                    continue;
                }
                if (!refused.TryGetValue(fault.Key, out var reasons))
                {
                    reasons = new List<string>();
                    refused[fault.Key] = reasons;
                }
                reasons.Add(fault.Value);
            }

            if (unowned.Count > 0)
            {
                throw new InvalidOperationException(
                    "gate requirements that cannot be enforced: " + string.Join("; ", unowned.ToArray())
                        + ". Register an ICommandGateEvaluator for each kind, name a command that exists, "
                        + "or remove the requirement: a gate nobody can evaluate is a gate that silently "
                        + "does not exist.");
            }

            foreach (var pair in refused)
            {
                MarkUplinkUnavailable(pair.Key,
                    "gate requirements that cannot be enforced: " + string.Join("; ", pair.Value.ToArray()));
                foreach (var contributed in _contributedRequirements.Values)
                {
                    contributed.RemoveAll(c => c.Owner == pair.Key);
                }
            }
        }

        private static KeyValuePair<string, string> Fault(string? owner, string message) =>
            new KeyValuePair<string, string>(owner ?? "", message);

        /// <summary>
        /// Every non-<see cref="DelayRole.TrueNow"/> command must declare a
        /// <see cref="CommandDeclaration.Subject"/> that resolves to a channel
        /// or dynamic namespace some Uplink actually owns, checked once, after
        /// every Uplink has registered: a Subject naming an Uplink's own
        /// per-vessel dynamic namespace (<c>vessel.partActions.</c>,
        /// <c>kos.run.</c>, <c>kos.terminal.</c>) only exists once that
        /// Uplink's own <see cref="ISitrepUplink.Register"/> has run, which is
        /// why this cannot run any earlier than <see cref="RegisterUplink"/>
        /// itself does.
        ///
        /// <para>Same failure mechanism as <see cref="RegisterUplink"/>'s own
        /// HeldAtHome/TrueNow contradiction check, and for the same reason:
        /// <see cref="MarkUplinkUnavailable"/> disables just the declaring
        /// Uplink rather than throwing and aborting every Uplink's engine, so
        /// one command with a typo'd Subject never takes down commands and
        /// channels it shares nothing with. Unlike
        /// <see cref="ValidateGateDeclarations"/>'s throw, a bad Subject is
        /// never a reason to fail the whole engine to start.</para>
        ///
        /// <para>Delegates the actual resolve-or-not question to
        /// <see cref="CommandSubjectRule"/>, the same rule
        /// <c>Sitrep.Contract.TestSupport</c>'s per-Uplink assertion calls, so
        /// this engine's live registry and a devkit author's local check
        /// cannot drift apart.</para>
        /// </summary>
        private void ValidateCommandSubjects()
        {
            var violations = CommandSubjectRule.Violations(
                _commandDeclarations.Values,
                command => CommandDelayCatalog.TryGetDelay(command, out var declared) ? (DelayRole?)declared : null,
                literal => _channelDeclarations.ContainsKey(literal),
                literal => FindDynamicNamespaceForTopic(literal) != null);

            foreach (var violation in violations)
            {
                if (_commandOwner.TryGetValue(violation.Command, out var ownerId))
                {
                    MarkUplinkUnavailable(ownerId,
                        "command \"" + violation.Command + "\" declares no Subject topic that resolves to a channel or "
                        + "dynamic namespace: never falls back to the active craft, declare "
                        + "CommandDeclaration.Subject as a topic some Uplink actually publishes");
                }
            }
        }

        public void AddCommandHandler<TArgs, TResult>(string command, Func<TArgs, TResult> handler)
        {
            if (!_commandDeclarations.ContainsKey(command))
            {
                throw new InvalidOperationException(
                    $"AddCommandHandler(\"{command}\") has no matching CommandDeclaration, " +
                    "declare it in the registering uplink's Manifest.Commands first.");
            }
            // EnvelopeCodec deserializes wire command args to a GENERIC shape
            // (Dictionary<string, object?> for objects, double for numbers,
            // bool, string, List<object?> for arrays: never a typed TArgs;
            // see EnvelopeCodec's doc comment). A raw (TArgs)args! cast on
            // that generic shape throws InvalidCastException for every command
            // that takes a typed args record, which is exactly why the whole
            // command/write path was dead over the real socket. BindCommandArgs
            // converts the generic shape into the declared TArgs by reflection
            // (case-insensitive property match + primitive/enum conversion),
            // and passes already-typed args (in-process callers/tests) straight
            // through. A genuinely unconvertible value is refused as malformed
            // at dispatch, before this runs (see UnbindableArgsReason), so a bad
            // call never counts as a handler failure.
            _commandHandlers[command] = args => handler((TArgs)BindCommandArgs(args, typeof(TArgs))!);
            _commandArgTypes[command] = typeof(TArgs);
        }

        /// <summary>
        /// As <see cref="AddCommandHandler{TArgs,TResult}"/>, for the handlers whose
        /// answer depends on which command centre asked.
        ///
        /// <para>Kept in its own store rather than as a wider signature on the same
        /// one, so the hundred handlers that do not care are untouched. Args binding
        /// is identical: only the extra argument differs.</para>
        /// </summary>
        public void AddVantageCommandHandler<TArgs, TResult>(
            string command, Func<TArgs, string, TResult> handler)
        {
            if (!_commandDeclarations.ContainsKey(command))
            {
                throw new InvalidOperationException(
                    $"AddVantageCommandHandler(\"{command}\") has no matching CommandDeclaration, " +
                    "declare it in the registering uplink's Manifest.Commands first.");
            }
            _vantageCommandHandlers[command] =
                (args, vantage) => handler((TArgs)BindCommandArgs(args, typeof(TArgs))!, vantage);
            _commandArgTypes[command] = typeof(TArgs);
        }

        /// <summary>
        /// As <see cref="AddVantageCommandHandler{TArgs,TResult}"/>, for the handlers
        /// that need the sending session. Stored with the vantage handlers so every
        /// reader of that store sees it. The origin is looked up by the identity of
        /// the args object the dispatch carries, because the Courier hands a handler
        /// the args and nothing else of the request.
        /// </summary>
        public void AddSessionCommandHandler<TArgs, TResult>(
            string command, Func<TArgs, CommandOrigin, TResult> handler)
        {
            if (!_commandDeclarations.ContainsKey(command))
            {
                throw new InvalidOperationException(
                    $"AddSessionCommandHandler(\"{command}\") has no matching CommandDeclaration, " +
                    "declare it in the registering uplink's Manifest.Commands first.");
            }
            _sessionCommands.Add(command);
            _vantageCommandHandlers[command] = (args, _) => handler(
                (TArgs)BindCommandArgs(args, typeof(TArgs))!,
                args != null && _originByArgs.TryGetValue(args, out var origin) ? origin : new CommandOrigin("", ""));
            _commandArgTypes[command] = typeof(TArgs);
        }

        private readonly HashSet<string> _sessionCommands = new HashSet<string>();
        /// <summary>Who sent each session command's args, by the args object, for the 1024 commands dispatched most recently.</summary>
        private readonly IdentityRecencyMap<object, CommandOrigin> _originByArgs = new IdentityRecencyMap<object, CommandOrigin>(1024);

        /// <summary>
        /// Why <paramref name="args"/> cannot bind to the args type
        /// <paramref name="command"/>'s handler declares, or null when they bind
        /// (or the command declares no type).
        ///
        /// <para>Checked at dispatch, before gates or the Courier. A call whose
        /// args do not fit is the caller's mistake rather than the handler's, so
        /// it is refused for that call alone and the command stays available to
        /// the next well-formed one. Binding is a pure function of the args, so
        /// a call that passes here binds identically inside the handler.</para>
        /// </summary>
        private string? UnbindableArgsReason(string command, object? args)
        {
            if (!_commandArgTypes.TryGetValue(command, out var argsType))
            {
                return null;
            }
            var shape = CommandArgsShape.Violation(command, args, argsType);
            if (shape != null)
            {
                return shape;
            }
            try
            {
                BindCommandArgs(args, argsType);
                return null;
            }
            catch (Exception ex)
            {
                return $"args of \"{command}\" do not bind to {argsType.Name}: {SafeExceptionMessage(ex)}";
            }
        }

        /// <summary>
        /// Converts a command's generic wire-deserialized args (the
        /// double/bool/string/<c>Dictionary&lt;string, object?&gt;</c>/
        /// <c>List&lt;object?&gt;</c> shape <see cref="EnvelopeCodec.ParseCommandRequest"/>
        /// produces) into the declared <paramref name="targetType"/> so a typed
        /// handler receives a real <c>TArgs</c> instead of throwing
        /// <c>InvalidCastException</c> on a raw cast. Generic by design: it
        /// reflects over the target type's writable properties rather than
        /// switching per command, so a new command's arg record binds with no
        /// per-type code (the same "no per-type switch" lesson the outbound
        /// <c>JsonWriter</c> learned the hard way).
        ///
        /// <para>Rules: an <c>args</c> already assignable to the target
        /// (in-process callers/tests, or a scalar that already matches) passes
        /// straight through; <c>null</c> args return <c>null</c> (commands like
        /// <c>vessel.control.stage</c> take <c>object?</c>/null); a missing
        /// object key leaves that property at its default (so an absent nullable
        /// discriminated-union field like <see cref="Sitrep.Contract.SetTargetArgs.BodyIndex"/>
        /// stays null, never defaulted to 0); an enum binds from a numeric
        /// ordinal (the wire form) as well as a string name; a genuinely
        /// incompatible value (e.g. a number against a <c>string</c> property,
        /// or an object bag against a scalar) throws, which
        /// <see cref="UnbindableArgsReason"/> turns into a refusal of that one
        /// call.</para>
        /// </summary>
        internal static object? BindCommandArgs(object? value, Type targetType)
        {
            if (value is null)
            {
                // Reference type / Nullable<T> / object? => null is a legal
                // value. A non-nullable value type can't hold null; let the
                // downstream cast surface that (fail-softed one layer up),
                // no real command declares a non-nullable-value TArgs.
                return null;
            }

            // Already the declared type: typed in-process args, a scalar wire
            // value that matches (double->double, string->string, bool->bool),
            // or an object? passthrough. No reflection needed.
            if (targetType.IsInstanceOfType(value))
            {
                return value;
            }

            var underlying = Nullable.GetUnderlyingType(targetType);
            if (underlying != null)
            {
                return BindCommandArgs(value, underlying);
            }

            if (targetType.IsEnum)
            {
                if (value is string enumName)
                {
                    return ParseEnumByNameMetadataOnly(targetType, enumName);
                }
                // Wire form is the numeric ordinal.
                return Enum.ToObject(targetType, Convert.ToInt64(value, CultureInfo.InvariantCulture));
            }

            if (targetType == typeof(string))
            {
                // A string property only accepts a string; never a coerced
                // number/bool (that would mask a genuine client/type mismatch).
                if (value is string s)
                {
                    return s;
                }
                throw new InvalidCastException(
                    $"Cannot bind wire value of type {value.GetType().Name} to string.");
            }

            if (targetType == typeof(bool))
            {
                if (value is bool b)
                {
                    return b;
                }
                throw new InvalidCastException(
                    $"Cannot bind wire value of type {value.GetType().Name} to bool.");
            }

            if (IsConvertibleNumeric(targetType))
            {
                // Numbers arrive as double off the wire; widen/narrow to the
                // declared numeric type. A bool/string/object bag is NOT a
                // number: reject it (Convert.ChangeType would either coerce
                // surprisingly or throw; be explicit for the object-bag case).
                if (value is bool || value is string || value is IDictionary<string, object?> || value is System.Collections.IEnumerable)
                {
                    throw new InvalidCastException(
                        $"Cannot bind wire value of type {value.GetType().Name} to numeric {targetType.Name}.");
                }
                return Convert.ChangeType(value, targetType, CultureInfo.InvariantCulture);
            }

            if (value is IDictionary<string, object?> dict)
            {
                var valueType = GetStringKeyedDictionaryValueType(targetType);
                if (valueType != null)
                {
                    return BindStringKeyedDictionary(dict, valueType);
                }

                return BindObject(dict, targetType);
            }

            // Wire arrays arrive as List<object?> (never a typed List<T>): bind
            // each element to the declared element type of a List<T>/IList<T>/
            // IReadOnlyList<T>/IEnumerable<T>/T[] target. Placed AFTER the
            // string/numeric/dictionary branches so those (all also IEnumerable)
            // keep their own handling, the element-type probe returns null for
            // anything that isn't a recognised sequence target, so a genuine
            // mismatch still falls through to the throw below. Without this a
            // populated command-arg list (e.g. LaunchArgs.Crew) would throw here
            // and dead-soft the whole command over the real socket.
            var elementType = GetSequenceElementType(targetType);
            if (elementType != null && value is System.Collections.IEnumerable sequence)
            {
                var listType = typeof(List<>).MakeGenericType(elementType);
                var list = (System.Collections.IList)Activator.CreateInstance(listType)!;
                foreach (var item in sequence)
                {
                    list.Add(BindCommandArgs(item, elementType));
                }
                if (targetType.IsArray)
                {
                    var array = Array.CreateInstance(elementType, list.Count);
                    list.CopyTo(array, 0);
                    return array;
                }
                return list;
            }

            throw new InvalidCastException(
                $"Cannot bind wire value of type {value.GetType().Name} to {targetType.Name}.");
        }

        /// <summary>
        /// The element type of a supported sequence target (a
        /// <c>List&lt;T&gt;</c>, one of the read-only/collection interfaces
        /// assignable from it, or a <c>T[]</c>), or null when
        /// <paramref name="targetType"/> isn't a sequence the command binder
        /// materialises element-by-element.
        /// </summary>
        private static Type? GetSequenceElementType(Type targetType)
        {
            if (targetType.IsArray)
            {
                return targetType.GetElementType();
            }
            if (targetType.IsGenericType)
            {
                var def = targetType.GetGenericTypeDefinition();
                if (def == typeof(List<>) || def == typeof(IList<>) ||
                    def == typeof(IReadOnlyList<>) || def == typeof(ICollection<>) ||
                    def == typeof(IReadOnlyCollection<>) || def == typeof(IEnumerable<>))
                {
                    return targetType.GetGenericArguments()[0];
                }
            }
            return null;
        }

        /**
         * The value type of a <c>Dictionary&lt;string, T&gt;</c> target, or of one of
         * the dictionary interfaces assignable from it, or null for any other type.
         * A JSON object bound to such a target is a map of entries; reflecting over
         * its properties would bind none of them.
         */
        private static Type? GetStringKeyedDictionaryValueType(Type targetType)
        {
            if (!targetType.IsGenericType)
            {
                return null;
            }

            var def = targetType.GetGenericTypeDefinition();
            if (def != typeof(Dictionary<,>) && def != typeof(IDictionary<,>) && def != typeof(IReadOnlyDictionary<,>))
            {
                return null;
            }

            var args = targetType.GetGenericArguments();
            return args[0] == typeof(string) ? args[1] : null;
        }

        private static object BindStringKeyedDictionary(IDictionary<string, object?> dict, Type valueType)
        {
            var map = (System.Collections.IDictionary)Activator.CreateInstance(
                typeof(Dictionary<,>).MakeGenericType(typeof(string), valueType))!;
            foreach (var kv in dict)
            {
                map[kv.Key] = BindCommandArgs(kv.Value, valueType);
            }

            return map;
        }

        private static bool IsConvertibleNumeric(Type t) =>
            t == typeof(double) || t == typeof(float) || t == typeof(decimal) ||
            t == typeof(int) || t == typeof(long) || t == typeof(short) ||
            t == typeof(byte) || t == typeof(sbyte) || t == typeof(uint) ||
            t == typeof(ulong) || t == typeof(ushort);

        /// <summary>
        /// Case-insensitive enum-name → value using only metadata (each member's
        /// <see cref="MemberInfo.Name"/> + <see cref="FieldInfo.GetRawConstantValue"/>),
        /// never <see cref="Enum.Parse(Type,string,bool)"/>.
        ///
        /// <para>Metadata-only because it is strictly narrower work than
        /// <see cref="Enum.Parse(Type,string,bool)"/> on a hot command path:
        /// <see cref="Enum.ToObject"/> only boxes the value, where Parse
        /// constructs the enum type's custom attributes as well.</para>
        ///
        /// <para>Constructing those attributes is also the failure mode this
        /// avoids by construction. An enum carrying a codegen attribute whose
        /// assembly is absent at runtime makes Parse throw
        /// <see cref="System.IO.FileNotFoundException"/>, which dead-softs the
        /// whole command in-game rather than only in a test, and a string-form
        /// enum argument (e.g. <c>setTarget {kind:"Vessel"}</c>) is the path
        /// that reaches it. Nothing in <c>Sitrep.Contract</c> carries such an
        /// attribute today (they live in Sitrep.Contract.Codegen, and
        /// <c>Sitrep.Core.Tests.ContractEnumRenderingTests</c> asserts
        /// reflective enum parsing works on a contract enum), so this walk is
        /// not the only thing standing between a deploy and that throw. It
        /// costs nothing to keep it from being reachable at all.</para>
        /// </summary>
        private static object ParseEnumByNameMetadataOnly(Type enumType, string name)
        {
            foreach (var f in enumType.GetFields(BindingFlags.Public | BindingFlags.Static))
            {
                if (string.Equals(f.Name, name, StringComparison.OrdinalIgnoreCase))
                {
                    return Enum.ToObject(enumType, f.GetRawConstantValue()!);
                }
            }
            throw new ArgumentException($"'{name}' is not a valid {enumType.Name} value.");
        }

        /// <summary>
        /// Reflects over <paramref name="targetType"/>'s writable public
        /// properties and binds each from the matching (case-insensitive) key
        /// in <paramref name="dict"/>. A missing key leaves the property at its
        /// default: so absent optional/nullable fields stay null rather than
        /// being forced to a value. Recurses through <see cref="BindCommandArgs"/>
        /// so nested records/enums convert the same way.
        /// </summary>
        private static object BindObject(IDictionary<string, object?> dict, Type targetType)
        {
            var instance = Activator.CreateInstance(targetType);
            if (instance == null)
            {
                throw new InvalidCastException($"Cannot construct {targetType.Name} for command-arg binding.");
            }

            foreach (var prop in targetType.GetProperties(BindingFlags.Public | BindingFlags.Instance))
            {
                if (!prop.CanWrite || prop.GetIndexParameters().Length > 0)
                {
                    continue;
                }

                object? raw = null;
                var found = false;
                foreach (var kv in dict)
                {
                    if (string.Equals(kv.Key, prop.Name, StringComparison.OrdinalIgnoreCase))
                    {
                        raw = kv.Value;
                        found = true;
                        break;
                    }
                }

                if (!found)
                {
                    // Leave at default (null for reference/Nullable, 0/false for
                    // value types): an absent key is not an error.
                    continue;
                }

                try
                {
                    prop.SetValue(instance, BindCommandArgs(raw, prop.PropertyType));
                }
                catch (Exception ex) when (ex is InvalidCastException || ex is FormatException || ex is OverflowException)
                {
                    throw new InvalidCastException(
                        $"argument \"{CommandArgsShape.WireName(prop)}\": {ex.Message}", ex);
                }
            }

            return instance;
        }

        public Kernel Kernel => _kernel;

        /// <summary>
        /// Drives the capability <see cref="Kernel"/> once every uplink has
        /// registered (its capabilities/providers wired during
        /// <see cref="RegisterUplink"/>) and before <see cref="Start"/>: so a
        /// channel-source closure that resolves an elected provider via
        /// <c>Kernel.Query</c> at Tick time (the comms backend election, see
        /// <c>Sitrep.Host.Comms.CommsElection</c>) sees a resolved kernel by
        /// the first tick. Separate from <see cref="Start"/> so a headless test
        /// can register, resolve, and inspect the election without standing up
        /// the Courier thread/listener.
        ///
        /// <para>An ambiguous exclusive election no longer throws: the kernel
        /// leaves that one capability unresolved and says so in its
        /// "ambiguous" notices, and every other capability resolves. Those
        /// notices, and any "selection-failed" one, are logged here through the
        /// diagnostic sink, because an unresolved capability otherwise reads
        /// exactly like one nobody claimed. The notices stay on
        /// <see cref="Kernel.LastNotices"/> for a health check to read.</para>
        ///
        /// <para>Fail-soft: the kernel still throws for a spine-critical
        /// capability nothing can serve and for a dependency cycle between
        /// capabilities, and either would abort engine startup. Both are
        /// graph-wide by nature, so there is no single capability to isolate
        /// them to; they are caught, logged through the same sink, and leave the
        /// whole kernel unresolved rather than taking down the telemetry
        /// spine.</para>
        /// </summary>
        public ResolveResult ResolveCapabilities()
        {
            ResolveResult result;
            try
            {
                result = _kernel.Resolve(new ResolveOptions
                {
                    KernelVersion = Sitrep.Contract.ContractVersion.Major + "." + Sitrep.Contract.ContractVersion.Minor + ".0",
                });
            }
            catch (Exception ex)
            {
                LogHost("capability resolution threw, EVERY capability is unresolved: " + SafeExceptionMessage(ex));
                return new ResolveResult();
            }

            foreach (var ambiguous in result.Notices
                .Where(n => n.Kind == "ambiguous")
                .GroupBy(n => n.Capability))
            {
                LogHost("capability \"" + ambiguous.Key + "\" is AMBIGUOUS and left unresolved: providers ["
                    + string.Join(", ", ambiguous.Select(n => n.ProviderId))
                    + "] tie with no preference, sole default or unique highest priority to break it");
            }
            foreach (var failed in result.Notices.Where(n => n.Kind == "selection-failed"))
            {
                LogHost(failed.Detail);
            }
            return result;
        }

        public void SetAvailability(Availability availability)
        {
            if (_currentRegisteringUplinkId == null)
            {
                // Never silent, same rule as MarkUplinkUnavailable: availability
                // names the uplink whose Register is running, so a call from
                // anywhere else has nothing to write and does nothing at all. An
                // uplink that reported "my mod is missing" from a callback and
                // was dropped here reads on the wire exactly like a healthy one.
                LogHost("SetAvailability(" + (availability.IsAvailable ? "Available" : "Unavailable")
                    + ") called outside an uplink's Register: IGNORED. Availability is a "
                    + "registration-time verdict; report a later change from ISitrepUplink.Health.");
                return;
            }

            _availability[_currentRegisteringUplinkId] = availability;
        }

        // Courier-thread-only (see IUplinkHost.ForceKeyframe's doc
        // comment) -- every legitimate call site (a registered
        // ISnapshotSampler's Sample, or a command handler invoked via
        // InvokeCommandHandler) already runs on this thread, per
        // ProcessTick's sampler loop / ProcessDispatchCommand /
        // Courier.SetCommandHandler, so this touches _emitter's per-channel
        // state directly rather than enqueuing a job.
        public void ForceKeyframe(string topic)
        {
            RequireChannelDeclared(topic, nameof(ForceKeyframe));
            _emitter.NotifySubscribed(topic);
        }

        // Courier-thread-only (see ForceKeyframe's doc comment -- same
        // rule): the M2 subject-scoped-birth seam. VesselEpochSampler calls
        // this ALONGSIDE ForceKeyframe (never instead of it) on a genuine
        // subject switch, for every topic it owns, so a channel the NEW
        // subject has never populated goes back to "not yet a subject"
        // rather than inheriting the PREVIOUS subject's birth state -- see
        // IUplinkHost.ResetChannelBirth's doc comment for the full
        // rationale.
        public void ResetChannelBirth(IEnumerable<string> topics)
        {
            foreach (var topic in topics)
            {
                _born.Remove(topic);
            }
        }

        /// <summary>
        /// The M2 "archive-derived birth" rewind fix: recomputes <see cref="_born"/>
        /// from the archive's own post-prune state instead of blanket-clearing
        /// it (see <see cref="_born"/>'s doc comment). Must be called after
        /// <see cref="Courier.ResetTimeline"/> has already dropped every
        /// sample ahead of the new timeline, so <see cref="Courier.HasAnyArchiveTail"/>
        /// reflects what actually survived the rewind, not the abandoned
        /// timeline's peak. Born iff any sample (value or tombstone)
        /// survived: see <see cref="Archive.HasAnyTail"/>'s doc comment for
        /// why a tombstone tail must count too.
        /// </summary>
        private void RecomputeChannelBirthFromArchive()
        {
            /*
             * A topic born on the abandoned timeline stays born even when the rewind
             * pruned every sample it had: a subscriber still holds its reading until
             * the topic's first frame of the new timeline, so a null mapper result
             * must reach it as a tombstone. A revert to before a craft launched from
             * the editor first spoke is that case for every active-vessel topic.
             */
            var bornBefore = new HashSet<string>(_born, StringComparer.Ordinal);
            _born.Clear();
            foreach (var topic in _channelDeclarations.Keys)
            {
                if (bornBefore.Contains(topic) || _courier.HasAnyArchiveTail(NodeFor(topic), topic))
                {
                    _born.Add(topic);
                }
            }
        }

        private void RequireChannelDeclared(string topic, string caller)
        {
            if (!_channelDeclarations.ContainsKey(topic))
            {
                throw new InvalidOperationException(
                    $"{caller}(\"{topic}\") has no matching ChannelDeclaration, " +
                    "declare it in the registering uplink's Manifest.Channels first.");
            }
        }

        // Availability-gated dispatch (IMPORTANT-A) + Courier-thread exception fail-soft (CRITICAL-2), Courier-thread-only.

        /// <summary>Whether <paramref name="topic"/>'s owning uplink (if tracked) is currently available, an untracked topic (shouldn't happen outside tests) is treated as available.</summary>
        private bool IsChannelAvailable(string topic)
        {
            return !_channelOwner.TryGetValue(topic, out var ownerId) || IsUplinkAvailable(ownerId);
        }

        /// <summary>Whether <paramref name="command"/>'s owning uplink (if tracked) is currently available.</summary>
        /// <summary>
        /// The sentence an operator reads when a dispatch is refused at
        /// <see cref="ProcessDispatchCommand"/>'s availability exit.
        /// </summary>
        ///
        /// <remarks>
        /// Names the owning uplink whenever there is one, which is the whole
        /// operational value of the refusal: "unavailable" alone tells an
        /// operator that something is wrong and nothing about where to look,
        /// and the case that actually happens in flight (an uplink that
        /// fail-softed) is exactly the case where the owner is known. An
        /// unknown command has no owner to name and means something different,
        /// a client asking for a command this host has never heard of, so it
        /// gets its own sentence rather than a padded version of the other.
        ///
        /// It carries the uplink's own <see cref="Availability.Reason"/> rather
        /// than a cause inferred from the mechanism. This exit fires for a
        /// throwing Register, a prior runtime throw, and an uplink that
        /// legitimately declared itself unavailable because its mod is absent
        /// ("RealAntennas assembly not loaded"), which is the most common case
        /// in a normal install. Saying "has failed" would be alarming and wrong
        /// there, and the reason is already on hand, so there is nothing to
        /// guess. An empty reason falls back to restating the fact rather than
        /// inventing a cause: circular beats wrong, and a missing reason is
        /// itself worth seeing.
        ///
        /// The code on the wire stays one value for both (see IMPORTANT-A);
        /// this is prose for a human, never something a client parses.
        /// </remarks>
        /// <summary>
        /// The sentence an operator reads when a declared gate refuses.
        /// </summary>
        ///
        /// <remarks>
        /// Prose for a human. The structured form (facility, level, limit,
        /// actual) belongs on the wire beside it so a client can render the
        /// comparison in the operator's own units, which a sentence composed
        /// here cannot: this is the fallback for a refusal with no numbers, and
        /// the readable half of one that has them.
        /// </remarks>
        private static string GateRefusalReason(string command, GateVerdict verdict)
        {
            var breach = verdict.Breach;
            if (breach != null && breach.Limit.HasValue && breach.Actual.HasValue)
            {
                return $"command \"{command}\" is not permitted: {breach.Quantity} {breach.Actual.Value} "
                    + $"exceeds the {breach.Facility} limit of {breach.Limit.Value}";
            }
            if (!string.IsNullOrWhiteSpace(verdict.Detail))
            {
                return $"command \"{command}\" is not permitted: {verdict.Detail}";
            }
            return $"command \"{command}\" is not permitted";
        }

        /// <summary>
        /// The result a decided gate refusal returns, the machine-readable half
        /// of <see cref="GateRefusalReason"/>'s sentence.
        /// </summary>
        ///
        /// <remarks>
        /// The evaluator names the arm, because only it knows which authority it
        /// asked: a full pad and an un-upgraded Tracking Station are both a gate
        /// saying no, and they are not the same refusal. Both halves it produced
        /// travel with it, the comparison and the game's own words, so the same
        /// client sentence serves a declared gate and an actuator that got far
        /// enough to look.
        /// </remarks>
        private static CommandResult GateRefusalResult(GateVerdict verdict)
        {
            return new CommandResult
            {
                Success = false,
                ErrorCode = verdict.ErrorCode,
                Breach = verdict.Breach,
                Detail = string.IsNullOrWhiteSpace(verdict.Detail) ? null : verdict.Detail,
            };
        }

        private string RefusalReason(string command)
        {
            if (!_commandOwner.TryGetValue(command, out var ownerId))
                return $"command \"{command}\" is not recognised by this host";
            if (IsUplinkAvailable(ownerId) && IsCommandSuspended(command, out var failure))
                return $"command \"{command}\" is suspended for {Math.Ceiling(failure.SuspendedUntilSec - _nowRealSec()):F0} s after it failed {failure.Consecutive} times in a row: {failure.Reason}";
            var reason = _availability.TryGetValue(ownerId, out var availability) ? availability.Reason : null;
            return string.IsNullOrWhiteSpace(reason)
                ? $"command \"{command}\" is unavailable: its uplink \"{ownerId}\" is unavailable"
                : $"command \"{command}\" is unavailable: its uplink \"{ownerId}\" reports \"{reason}\"";
        }

        private bool IsCommandAvailable(string command)
        {
            if (IsCommandSuspended(command, out _)) return false;
            return !_commandOwner.TryGetValue(command, out var ownerId) || IsUplinkAvailable(ownerId);
        }

        private void ClearCommandFailureCount(string command)
        {
            if (_failedCommands.TryGetValue(command, out var failure))
            {
                failure.Consecutive = 0;
            }
        }

        private bool IsCommandSuspended(string command, out CommandFailure failure)
        {
            if (_failedCommands.TryGetValue(command, out failure!) && failure.SuspendedUntilSec > _nowRealSec())
            {
                return true;
            }
            return false;
        }

        private bool IsUplinkAvailable(string uplinkId)
        {
            return !_availability.TryGetValue(uplinkId, out var availability) || availability.IsAvailable;
        }

        /// <summary>
        /// Delivers a handler's answer, or refuses when the handler threw. A throw
        /// used to reach the client as a null result, which the client reads as
        /// success: the command that broke reported that it had worked.
        /// </summary>
        private void Deliver(DispatchCommandJob job, object? result, string? pendingId = null)
        {
            if (job.GroupMembers != null)
            {
                // Each member is listed under its own command, which is what a screen at the centre looks for.
                var id = pendingId ?? job.PendingId;
                for (var i = 0; i < job.GroupMembers.Count; i++)
                {
                    NoteOutcome(job.GroupMembers[i], result is GroupExecution execution ? execution.Results[i] : result, id);
                }
            }
            else
            {
                NoteOutcome(job, result, pendingId);
            }
            Answer(job, result);
        }

        private void NoteOutcome(DispatchCommandJob job, object? result, string? pendingId)
        {
            switch (result)
            {
                case HandlerFault fault:
                    NoteFailed(job, fault.Code, fault.Reason, pendingId);
                    break;
                case CommandResult { Success: false } refusal:
                    NoteRefused(job, refusal, pendingId);
                    break;
                default:
                    NoteLateAnswer(job, pendingId);
                    ClearNoticesOf(job.Command, job.Vantage);
                    break;
            }
        }

        /*
         * A reply that lands after the centre found it overdue is listed, so a
         * screen that was showing the command late hears it was answered. One
         * that lands on time is not: its entry leaving the queue says so.
         */
        private void NoteLateAnswer(DispatchCommandJob job, string? pendingId)
        {
            var id = pendingId ?? job.PendingId;
            if (id == null || _pending.Find(p => string.Equals(p.Id, id, StringComparison.Ordinal))?.ReplyOverdueUt == null)
            {
                return;
            }
            ListOutcome(job, pendingId, new SettledUplink { Outcome = "answered" });
        }

        /*
         * The queue publishes copies of its entries. An entry is changed in place
         * as its command goes (found overdue, planned again), and a published
         * entry that changed with it would leave the channel nothing to compare
         * the new list against, so the change would never be sent.
         */
        private static PendingUplink SnapshotOf(PendingUplink entry) => new PendingUplink
        {
            Id = entry.Id,
            ClientRequestId = entry.ClientRequestId,
            Command = entry.Command,
            Label = entry.Label,
            Topic = entry.Topic,
            Vantage = entry.Vantage,
            DispatchedAt = entry.DispatchedAt,
            OneWaySeconds = entry.OneWaySeconds,
            CommandedValue = entry.CommandedValue,
            LaneSeq = entry.LaneSeq,
            Craft = entry.Craft,
            ExpiresAtUt = entry.ExpiresAtUt,
            PredictedArrivalUt = entry.PredictedArrivalUt,
            PredictedReplyUt = entry.PredictedReplyUt,
            PredictedHeldAt = entry.PredictedHeldAt,
            Warning = entry.Warning,
            PredictedHeldUntilUt = entry.PredictedHeldUntilUt,
            PredictedHeldFromUt = entry.PredictedHeldFromUt,
            CancelDeadlineUt = entry.CancelDeadlineUt,
            ReplyOverdueUt = entry.ReplyOverdueUt,
            Attempts = entry.Attempts,
            Members = entry.Members.ToList(),
            MemberCommands = entry.MemberCommands is { Count: > 0 } members ? members.ToList() : new List<string> { entry.Command },
        };

        /// <summary>Answers the caller alone, as <see cref="Deliver"/> does, for a job that is not on the queue itself, such as a group's member.</summary>
        private static void Answer(DispatchCommandJob job, object? result)
        {
            if (result is HandlerFault fault)
            {
                job.OnRefused?.Invoke(fault.Code, fault.Reason);
            }
            else
            {
                job.OnResult(result);
            }
        }

        /// <summary>Puts a queued command the game refused on <see cref="_settled"/>, for every screen at its centre.</summary>
        private void NoteRefused(DispatchCommandJob job, CommandResult refusal, string? pendingId = null)
        {
            var code = refusal.ErrorCode;
            ListOutcome(job, pendingId, new SettledUplink
            {
                Outcome = "refused",
                Code = code?.Root.Id ?? "",
                Reason = refusal.Reason,
                Detail = refusal.Detail,
            });
        }

        /// <summary>Puts a queued command the mod answered with a fault on <see cref="_settled"/>, for every screen at its centre.</summary>
        private void NoteFailed(DispatchCommandJob job, FaultCode code, string reason, string? pendingId = null)
        {
            ListOutcome(job, pendingId, new SettledUplink
            {
                Outcome = "failed",
                Code = code.Id,
                Message = reason,
            });
        }

        /// <summary>
        /// Lists an outcome for the queue entry <paramref name="pendingId"/>, or the
        /// job's own when none is named. Called only as the answer reaches the
        /// centre, so nobody hears of it sooner than light could carry it.
        /// </summary>
        private void ListOutcome(DispatchCommandJob job, string? pendingId, SettledUplink entry)
        {
            var id = pendingId ?? job.PendingId;
            if (job.GroupMembers == null)
            {
                ReopenNotice(job, id);
                if (entry.Outcome != "answered")
                {
                    RememberNotice(job, id);
                }
            }
            // Only a command other screens saw on the queue has an outcome for them to hear.
            if (id == null)
            {
                return;
            }
            if (job.GroupMembers != null)
            {
                foreach (var member in job.GroupMembers)
                {
                    ListOutcome(member, id, new SettledUplink
                    {
                        Outcome = entry.Outcome,
                        Code = entry.Code,
                        Reason = entry.Reason,
                        Detail = entry.Detail,
                        Message = entry.Message,
                    });
                }
                return;
            }
            entry.Id = id;
            entry.ClientRequestId = job.ClientRequestId;
            entry.Command = job.Command;
            entry.Label = job.Label ?? "";
            entry.Topic = job.Topic ?? "";
            entry.Vantage = job.Vantage;
            entry.SettledAt = _tickUt;
            // A group's members share its queue id, so each is told apart by its own request id.
            _settled.RemoveAll(e => string.Equals(e.Id, entry.Id, StringComparison.Ordinal)
                && string.Equals(e.ClientRequestId, entry.ClientRequestId, StringComparison.Ordinal));
            _settled.Add(entry);
            if (job.SessionId != null)
            {
                _settledDispatcher[entry.Id] = job.SessionId;
            }
            while (_settled.Count > SettledKeepCount)
            {
                var oldest = _settled[0];
                _settled.RemoveAt(0);
                ForgetSettledDispatcher(oldest.Id);
            }
        }

        /// <summary>Drops the dispatcher of a settled queue id once none of its entries, one per group member, is still listed.</summary>
        private void ForgetSettledDispatcher(string id)
        {
            if (!_settled.Exists(e => string.Equals(e.Id, id, StringComparison.Ordinal)))
            {
                _settledDispatcher.Remove(id);
            }
        }

        private void PruneSettledUplinks(double ut)
        {
            foreach (var gone in _settled.FindAll(e => ut > e.SettledAt + SettledKeepSeconds))
            {
                _settled.Remove(gone);
                ForgetSettledDispatcher(gone.Id);
            }
        }

        /// <summary>
        /// Whether the dispatcher would recognise this command, reading the same
        /// stores its gate does.
        ///
        /// <para>Exposed because the gate and the invoke read different stores, and
        /// a test that checks registration alone passes while the gate refuses the
        /// command as unknown. That is not hypothetical: it is what the live game
        /// did. Read-only, and it asks the question the dispatcher asks rather than
        /// restating it, so the two cannot drift apart again.</para>
        /// </summary>
        internal bool RecognisesCommandForTests(string command) =>
            _commandHandlers.ContainsKey(command)
            || _vantageCommandHandlers.ContainsKey(command);

        /// <summary>
        /// The payload <paramref name="vantage"/> has been told about
        /// <paramref name="topic"/>, or null if nothing has reached it yet.
        ///
        /// <para>The engine's half of the lookup is the routing: a topic belongs
        /// to a node (<see cref="NodeFor"/>), it is observed from a vantage
        /// (<see cref="ObservationVantageFor"/>, which is what keeps an
        /// instant-class topic instant here exactly as it is for a subscriber),
        /// and the delay is measured between the two. None of that is knowable
        /// to a caller holding only a topic string. Everything after it is
        /// <see cref="Courier.ReadRawAtVantage"/>, including the cursor it moves
        /// and what that costs retention.</para>
        ///
        /// <para>The vantage a caller names is therefore where it is standing,
        /// not necessarily where the archive is read from: an instant-class
        /// topic is read from the meta vantage whoever asks, because "what does
        /// this say at that place" has one answer for a topic no distance
        /// applies to. Routing the read is what makes a threshold armed at a
        /// command centre compare the same number the operator's dashboard is
        /// showing.</para>
        ///
        /// <para><b>courier thread only.</b> The archive is the Courier's own
        /// state and nothing guards it, and neither does the delay ledger the
        /// routing pins. A main-thread caller is safe only inside
        /// <see cref="RunOnMainThread"/>, where the Courier thread is parked
        /// waiting for it. A sampled source must therefore ask this from its
        /// handle and never from its capture.</para>
        /// </summary>
        /// <summary>
        /// Whether a craft's own alarm may be judged on <paramref name="topic"/>:
        /// a channel some Uplink declares, statically or under a dynamic
        /// namespace, whose subject is aboard (<see cref="DelayRole.Delayed"/>) and
        /// whose payload is not opaque. A <see cref="DelayRole.TrueNow"/> channel
        /// is a fact on the ground, which the craft cannot know.
        /// </summary>
        public bool IsJudgeableAboard(string topic)
        {
            if (string.IsNullOrEmpty(topic) || topic.StartsWith(CraftStatePrefix, StringComparison.Ordinal))
            {
                return false;
            }
            var declaration = _channelDeclarations.TryGetValue(topic, out var held)
                ? held
                : FindDynamicNamespaceForTopic(topic) is { } prefix ? _dynamicNamespaces[prefix] : null;
            return declaration != null
                && declaration.Delay == DelayRole.Delayed
                && !declaration.OpaquePayload;
        }

        /// <summary>
        /// The newest sample recorded on an approved <paramref name="topic"/> as it
        /// stands at <paramref name="nowUt"/> with no delay: the value true aboard
        /// now, before the reveal gate holds it back from any command centre.
        /// Null for a topic not approved by <see cref="IsJudgeableAboard"/>, and
        /// for one with nothing recorded. Asked from the Courier thread, as
        /// <see cref="ReadTopicAtVantage"/> is.
        /// </summary>
        public object? ReadTopicTrueNow(string topic, double nowUt) =>
            IsJudgeableAboard(topic) ? _courier.ReadRawTrueNow(NodeFor(topic), topic, nowUt) : null;

        public object? ReadTopicAtVantage(string topic, string vantage, double nowUt)
        {
            if (string.IsNullOrEmpty(topic) || string.IsNullOrEmpty(vantage)
                || topic.StartsWith(CraftStatePrefix, StringComparison.Ordinal))
            {
                return null;
            }
            return _courier.ReadRawAtVantage(
                NodeFor(topic), topic, ObservationVantageFor(topic, vantage), nowUt,
                IsFreezeExempt(topic) ? ExemptStampFor(topic) : null);
        }

        /// <summary>
        /// Where <paramref name="topic"/> is observed from by someone standing at
        /// <paramref name="selectedVantage"/>: itself for a Delayed topic, and
        /// <see cref="MetaVantage"/> for an instant-class one.
        ///
        /// <para>Instant-class is a <c>TrueNow</c> declaration and nothing else.
        /// A freeze-exempt report (comms.link, craftstate.&lt;guid&gt;.link) is
        /// not in it: it is observed from the selected vantage like any Delayed
        /// topic, and each sample carries that vantage's own signal delay in its
        /// stamp (see <see cref="ExemptStampFor"/>). Observed from the meta
        /// vantage it would reach every centre at one instant, whichever centre
        /// was nearer the craft.</para>
        ///
        /// <para>comms.delay is not in this class. It is an ordinary Delayed
        /// readout, and the delay it reports is carried to the client by the
        /// ledger like any other. Nothing here depends on it: the ledger rows are
        /// written by the capture pass, so a subscription can be gated without
        /// the gate losing its own number.</para>
        ///
        /// <para>Shared by the subscribe path and the vantage read, so a topic
        /// cannot be instant down one path and delayed down the other.</para>
        /// </summary>
        private string ObservationVantageFor(string topic, string selectedVantage)
        {
            var isInstantClass = _channelDeclarations.TryGetValue(topic, out var declaration)
                && declaration.Delay == DelayRole.TrueNow
                && !SaysWhatTheGameFlies(topic);
            if (!isInstantClass)
            {
                return selectedVantage;
            }
            return MetaVantage;
        }

        /*
         * A connection held back from home reads the craft's topics from the meta
         * vantage, where the word that the craft is gone arrives at once. Every
         * reading that arrives there with it is withheld, see WithheldFromFollower.
         */
        private string ObservationVantageFor(string topic, ClientSession session) =>
            _craftFollowersLeft != null
            && FollowsWithoutASeat(session)
            && IsOfTheCraftFollowed(topic)
                ? MetaVantage
                : ObservationVantageFor(topic, VantageOf(session));

        /// <summary>
        /// Answer <see cref="BodyStatesAtCommand"/> from the elected propagation
        /// provider, so a planning search reads the same analytical model the rest
        /// of the mod does rather than a second copy of two-body motion.
        ///
        /// <para><b>The bound the request names, not one a default supplies.</b>
        /// Nothing here is bounded today, so the check below changes no answer;
        /// what it changes is what happens when a default moves. A caller that
        /// asked for the unbounded answer keeps getting it, and one that asked
        /// for something this command cannot express is refused rather than
        /// quietly given the other thing.</para>
        ///
        /// <para><b>No horizon is applied, deliberately.</b> An ephemeris horizon
        /// bounds how long a body's osculating elements still stand in for an
        /// integrated path; a transfer search is asking a two-body question on
        /// purpose, and mission design is done in conics. An integrating provider
        /// forwards a body solve to its conic solver for exactly this reason, and
        /// its own <c>CanPropagate</c> bounds only vessel targets, so nothing here
        /// has to opt out of a limit: there is none to opt out of.</para>
        ///
        /// <para>Batched through <see cref="IPropagationProvider.SolveMany"/>,
        /// which every provider has because it is on the interface: a grid asks
        /// about tens of instants for one body, and an integrating provider pays
        /// per pass rather than per sample.</para>
        /// </summary>
        private object? BodyStatesAt(object? args)
        {
            var bound = BindCommandArgs(args, typeof(BodyStatesRequest)) as BodyStatesRequest;
            if (bound == null)
            {
                return ToWire(BodyStatesReply.Refused("This request could not be read."));
            }

            var provider = Propagation.PropagationElection.Elected(_kernel);
            if (provider == null)
            {
                return ToWire(BodyStatesReply.Refused(
                    "Nothing is set to work out where a body is."));
            }

            if (provider is KeplerProvider { AwaitingBodies: true })
            {
                return ToWire(new BodyStatesReply
                {
                    Solved = false,
                    Refusal = "The game has not loaded its bodies yet.",
                    StillWorking = true,
                });
            }

            if (bound.Certification == PropagationCertification.CertifiedOnly)
            {
                return ToWire(AccurateBodyStates(provider, bound, UpdateWords(provider), PropagationAuthor(provider)));
            }
            if (bound.Certification != PropagationCertification.Unbounded)
            {
                /* Named rather than defaulted: the asker says which of the provider's answers it wants. */
                return ToWire(BodyStatesReply.Refused(
                    "This request named no certification. Ask for the unbounded answer."));
            }

            var uts = bound.Uts ?? new List<double>();
            var frame = PropagationFrame.CentredOn(bound.CentreBodyIndex);
            var target = PropagationTarget.Body(bound.BodyIndex);
            var solved = new StateVector[uts.Count];
            var states = new List<BodyState>(uts.Count);
            try
            {
                provider.SolveMany(target, frame, uts, solved);
                for (var i = 0; i < uts.Count; i++)
                {
                    var s = solved[i];
                    states.Add(new BodyState
                    {
                        Ut = uts[i],
                        X = s.Position.X,
                        Y = s.Position.Y,
                        Z = s.Position.Z,
                        Vx = s.Velocity.X,
                        Vy = s.Velocity.Y,
                        Vz = s.Velocity.Z,
                    });
                }
            }
            catch (NotSupportedException ex)
            {
                // The provider says it cannot reach that frame from that body. A
                // refusal rather than a throw: a search asking about a pair it
                // cannot have gets told so, and draws nothing rather than an error
                // card over a dashboard.
                return ToWire(CarryingAccurate(provider, bound, BodyStatesReply.Refused(ex.Message), UpdateWords(provider), PropagationAuthor(provider)));
            }

            WithOrientation(provider, bound.BodyIndex, states);
            return ToWire(CarryingAccurate(provider, bound, new BodyStatesReply
            {
                Solved = true,
                States = states,
                ProviderId = provider.ProviderId,
            }, UpdateWords(provider), PropagationAuthor(provider)));
        }

        /// <summary>
        /// <paramref name="analytic"/> with the provider's accurate answer for the same
        /// instants beside it when the request asked for both, so a caller that wants both
        /// sends its instants once.
        /// </summary>
        internal static BodyStatesReply CarryingAccurate(
            IPropagationProvider provider,
            BodyStatesRequest request,
            BodyStatesReply analytic,
            string? updateWords = null,
            string author = TheGame)
        {
            if (request.AlsoAccurate)
            {
                analytic.Accurate = AccurateBodyStates(provider, request, updateWords, author);
            }
            return analytic;
        }

        /// <summary>
        /// Gives each state how the body placed is turned at its instant, by the elected
        /// provider's own model, as [x, y, z, w]. Left null where the provider does not
        /// model the body's turning.
        /// </summary>
        internal static void WithOrientation(IPropagationProvider provider, int bodyIndex, List<BodyState> states)
        {
            if (!(provider is IBodyOrientationProvider oriented))
            {
                return;
            }
            foreach (var state in states)
            {
                state.Orientation = oriented.BodyOrientation(bodyIndex, state.Ut) is Rotation q
                    ? new List<double> { q.X, q.Y, q.Z, q.W }
                    : null;
            }
        }

        /// <summary>The states of a body by the elected provider's own physics, or why there are none.</summary>
        internal static BodyStatesReply AccurateBodyStates(
            IPropagationProvider provider,
            BodyStatesRequest request,
            string? updateWords = null,
            string author = TheGame)
        {
            if (!(provider is IPropagationBodyStates accurate))
            {
                return BodyStatesReply.Refused(
                    updateWords ?? Sentence(author) + " cannot say accurately where a body will be.");
            }
            var uts = request.Uts ?? new List<double>();
            var path = accurate.BodyStatesAt(request.BodyIndex, request.CentreBodyIndex, uts);
            if (!path.Solved)
            {
                return new BodyStatesReply
                {
                    Solved = false,
                    Refusal = path.Refusal ?? Sentence(author) + " gave no places for this body.",
                    StillWorking = path.StillWorking,
                    KnownFromUt = path.KnownFromUt,
                };
            }
            if (path.States.Count != uts.Count)
            {
                return BodyStatesReply.Refused(Sentence(author) + " did not place the body at every time asked.");
            }
            WithOrientation(provider, request.BodyIndex, path.States);
            return new BodyStatesReply { Solved = true, States = path.States, ProviderId = provider.ProviderId };
        }

        /// <summary>What a refusal calls the game's own two-body orbits.</summary>
        internal const string TheGame = "the game";

        /// <summary><paramref name="name"/> opening a sentence: "The game", an Uplink's name.</summary>
        internal static string Sentence(string name) =>
            name.Length == 0 ? name : char.ToUpperInvariant(name[0]) + name.Substring(1);

        /// <summary>
        /// What a sentence calls the elected provider: its Uplink's name, or its id for an
        /// Uplink that declares none, and "the game" when the provider is no registered
        /// Uplink's, which is the stock orbits.
        /// </summary>
        private string PropagationAuthor(IPropagationProvider provider)
        {
            var assembly = provider.GetType().Assembly;
            foreach (var uplink in _registeredUplinks.Values)
            {
                if (uplink.GetType().Assembly != assembly)
                {
                    continue;
                }
                return string.IsNullOrWhiteSpace(uplink.Manifest.Name) ? uplink.Manifest.Id : uplink.Manifest.Name;
            }
            return TheGame;
        }

        /// <summary>
        /// What to tell the operator when the elected provider's Uplink is too old to
        /// place the bodies accurately: that Uplink by its name and version, and that it
        /// needs updating. Null when the provider came from no registered Uplink.
        /// </summary>
        private string? UpdateWords(IPropagationProvider provider)
        {
            var assembly = provider.GetType().Assembly;
            foreach (var uplink in _registeredUplinks.Values)
            {
                if (uplink.GetType().Assembly != assembly)
                {
                    continue;
                }
                return UpdateWordsFor(uplink.Manifest);
            }
            return null;
        }

        /// <summary>"Orbits Uplink 1.0.2 cannot model this, please update.", under its id for a 1.0 Uplink that declares no name, and with no version for one that declares none.</summary>
        internal static string UpdateWordsFor(UplinkManifest manifest) =>
            (string.IsNullOrWhiteSpace(manifest.Name) ? manifest.Id : manifest.Name)
            + " Uplink "
            + (string.IsNullOrWhiteSpace(manifest.Version) ? "" : manifest.Version.Trim() + " ")
            + "cannot model this, please update.";

        /// <summary>The contract the 1.0 release shipped, the last an Uplink could be built against without declaring its name to the mod.</summary>
        private static readonly (int Major, int Minor) FirstReleaseContract = (52, 2);

        /// <summary>
        /// Answer <see cref="LastKnownPathCommand"/>: the path from the newest
        /// <c>vessel.orbit</c> sample that has reached <paramref name="vantage"/>.
        ///
        /// <para>The seed comes off the Courier and never from the live game, so the
        /// answer holds nothing that command centre has not been told. The state is
        /// taken at the sample's own instant, because the elements' epoch can be older
        /// and under n-body physics they only touch the path at the sample.</para>
        /// </summary>
        private object? LastKnownPath(object? args, string vantage)
        {
            if (!(BindCommandArgs(args, typeof(LastKnownPathRequest)) is LastKnownPathRequest bound))
            {
                return ToWire(LastKnownPathReply.Refused("This request could not be read."));
            }

            var provider = Propagation.PropagationElection.Elected(_kernel);
            if (provider == null)
            {
                return ToWire(LastKnownPathReply.Refused(
                    "Nothing is set to work out where the craft goes."));
            }

            const string topic = VesselViewProvider.OrbitTopic;
            OrbitElements? heard = null;
            int heardBody = 0;
            double? physicsStep = null;
            var observed = _courier.ObserveAtVantage(NodeFor(topic), topic, vantage, _clock.Now(), payload =>
            {
                var state = OrbitPayloadToState(payload, out var elements, out var body);
                heard = elements;
                heardBody = body;
                physicsStep = PhysicsStepOf(payload);
                return state;
            });
            if (!observed.Established || heard == null || observed.ObservedAtUt == null)
            {
                return ToWire(LastKnownPathReply.Refused(
                    observed.Reason ?? "Nothing this command centre has heard says where the craft is."));
            }

            var seededAt = observed.ObservedAtUt.Value;
            var path = FromState(
                provider,
                new PropagationSeed(
                    AtTheSameInstant(KeplerProvider.StateFrom(heard.Value, seededAt), heard.Value.Mu, physicsStep),
                    heardBody,
                    seededAt,
                    heard.Value.Mu),
                bound.ToUt,
                bound.MaxPoints,
                bound.Certification,
                PropagationAuthor(provider));
            return ToWire(path.Solved
                ? new LastKnownPathReply { Solved = true, Path = path, SeededAtUt = seededAt, Vantage = vantage }
                : new LastKnownPathReply
                {
                    Solved = false,
                    StillWorking = path.StillWorking,
                    Refusal = path.Refusal ?? "No path could be computed.",
                });
        }

        /// <summary>
        /// Answer <see cref="StatePathsCommand"/>: the path from each seed the caller
        /// gives, in the order given. The seeds are the caller's own, so the answer
        /// holds nothing about a craft the asking command centre has not chosen to ask.
        /// </summary>
        private object? StatePaths(object? args)
        {
            if (!(BindCommandArgs(args, typeof(StatePathsRequest)) is StatePathsRequest bound))
            {
                return ToWire(new StatePathsReply());
            }

            var provider = Propagation.PropagationElection.Elected(_kernel);
            return ToWire(StatePathsFrom(provider, bound, provider == null ? TheGame : PropagationAuthor(provider)));
        }

        /// <summary>
        /// The path from each of <paramref name="request"/>'s seeds, through
        /// <see cref="FromState"/>, each refused on its own when there is no provider
        /// or the seed cannot be read.
        /// </summary>
        internal static StatePathsReply StatePathsFrom(
            IPropagationProvider? provider,
            StatePathsRequest request,
            string author = TheGame)
        {
            var reply = new StatePathsReply { ProviderId = provider?.ProviderId };
            /*
             * A prediction asks for several windows of one path in one request,
             * each as its own seed, and each window is cut from the whole path.
             * The whole path is worked out once for each distinct seed and every
             * window is cut from that one, so a request of many windows costs the
             * game's frame one path, not one path a window.
             */
            var whole = new Dictionary<string, PropagatedPath>();
            foreach (var seed in request.Seeds ?? new List<StateSeed>())
            {
                if (provider == null)
                {
                    reply.Paths.Add(PropagatedPath.Refused(
                        "Nothing is set to work out where the craft goes."));
                    continue;
                }

                if (seed == null || !(seed.Mu > 0) || !(seed.ToUt > seed.Ut))
                {
                    reply.Paths.Add(PropagatedPath.Refused(
                        "This state has no body to orbit or no time to run to."));
                    continue;
                }

                var from = new PropagationSeed(
                    new StateVector(
                        new Vector3d(seed.X, seed.Y, seed.Z),
                        new Vector3d(seed.Vx, seed.Vy, seed.Vz)),
                    seed.BodyIndex,
                    seed.Ut,
                    seed.Mu);
                var centre = seed.CentreBodyIndex ?? seed.BodyIndex;
                var points = seed.MaxPoints > 0 ? seed.MaxPoints : request.MaxPoints;
                if (seed.Burn is { Count: > 0 } burn)
                {
                    reply.Paths.Add(Windowed(provider is IPropagationUnderThrust thrust
                        ? thrust.PropagateUnderThrust(from, centre, burn, seed.ToUt, points)
                        : PropagatedPath.Refused(Sentence(author) + " cannot fly a burn."), seed));
                    continue;
                }

                var spaced = seed.FromUt != null
                    || (seed.Spacing ?? PathSpacing.Unspecified) != PathSpacing.Unspecified;
                var key = WholePathKey(seed, centre, points);
                if (!whole.TryGetValue(key, out var path))
                {
                    path = spaced
                        ? SpacedPath(provider, from, seed, centre, points, request.Certification, author)
                        : ProvidersPath(provider, from, centre, seed.ToUt, points, request.Certification, author);
                    whole[key] = path;
                }
                reply.Paths.Add(Windowed(Copied(path), seed));
            }

            return reply;
        }

        /// <summary>
        /// What makes two seeds of one request the same whole path: everything
        /// but the window, each number by its bits, so a seed is answered from
        /// another only when the provider would be asked exactly the same thing.
        /// </summary>
        private static string WholePathKey(StateSeed seed, int centre, int points)
        {
            static string Bits(double value) => BitConverter.DoubleToInt64Bits(value).ToString(CultureInfo.InvariantCulture);
            return string.Join(
                "|",
                seed.BodyIndex.ToString(CultureInfo.InvariantCulture),
                centre.ToString(CultureInfo.InvariantCulture),
                points.ToString(CultureInfo.InvariantCulture),
                Bits(seed.Mu),
                Bits(seed.Ut),
                Bits(seed.ToUt),
                Bits(seed.X),
                Bits(seed.Y),
                Bits(seed.Z),
                Bits(seed.Vx),
                Bits(seed.Vy),
                Bits(seed.Vz),
                seed.FromUt is double fromUt ? Bits(fromUt) : "-",
                ((int)(seed.Spacing ?? PathSpacing.Unspecified)).ToString(CultureInfo.InvariantCulture));
        }

        /// <summary>
        /// A path of its own holding the same points as <paramref name="path"/>, so
        /// cutting a window from it leaves <paramref name="path"/> whole.
        /// </summary>
        private static PropagatedPath Copied(PropagatedPath path) => new PropagatedPath
        {
            Solved = path.Solved,
            Kind = path.Kind,
            CentreBodyIndex = path.CentreBodyIndex,
            States = path.States,
            ReachedUt = path.ReachedUt,
            Refusal = path.Refusal,
            StillWorking = path.StillWorking,
            KnownFromUt = path.KnownFromUt,
        };

        /// <summary>
        /// <paramref name="path"/> with only the points from <see cref="StateSeed.FirstPoint"/>
        /// to <see cref="StateSeed.LastPoint"/>, or of each of <see cref="StateSeed.Stretches"/>,
        /// or whole when the seed names none of them.
        /// The points kept are the very ones of the whole path, so a path read a stretch
        /// at a time is the same path.
        /// </summary>
        internal static PropagatedPath Windowed(PropagatedPath path, StateSeed seed)
        {
            if (path.Solved && seed.Stretches != null)
            {
                return InStretches(path, seed.Stretches);
            }
            if (!path.Solved || (seed.FirstPoint == null && seed.LastPoint == null))
            {
                return path;
            }
            var first = Math.Max(0, seed.FirstPoint ?? 0);
            var last = Math.Min(path.States.Count - 1, seed.LastPoint ?? int.MaxValue);
            path.States = first > last
                ? new List<BodyState>()
                : path.States.GetRange(first, last - first + 1);
            return path;
        }

        private static PropagatedPath InStretches(PropagatedPath path, List<int> ends)
        {
            var states = new List<BodyState>();
            var next = 0;
            for (var i = 0; i < ends.Count; i += 2)
            {
                if (i + 1 >= ends.Count || ends[i] < next || ends[i + 1] < ends[i])
                {
                    return PropagatedPath.Refused(
                        "The stretches of a path have to be pairs of a first and a last point, in rising order.");
                }
                var last = Math.Min(path.States.Count - 1, ends[i + 1]);
                if (ends[i] <= last)
                {
                    states.AddRange(path.States.GetRange(ends[i], last - ends[i] + 1));
                }
                next = ends[i + 1] + 1;
            }
            path.States = states;
            return path;
        }

        /// <summary>
        /// The path from <paramref name="from"/> to <paramref name="toUt"/> with the
        /// points the provider chooses, about <paramref name="centre"/>.
        /// </summary>
        private static PropagatedPath ProvidersPath(
            IPropagationProvider provider,
            PropagationSeed from,
            int centre,
            double toUt,
            int points,
            PropagationCertification certification,
            string author = TheGame) =>
            centre == from.ParentBodyIndex && !(provider is IPropagationFromStateAbout)
                ? FromState(provider, from, toUt, points, certification, author)
                : provider is IPropagationFromStateAbout about
                    ? about.PropagateFromState(from, centre, toUt, points, AcceptsAnalytic(certification) ? PropagationCertification.Unbounded : PropagationCertification.CertifiedOnly)
                    : PropagatedPath.Refused(
                        Sentence(author) + " cannot read a path about another body.");

        /// <summary>
        /// The path for a seed that says where its points start or how they are spread:
        /// the provider's states at the instants <see cref="PathInstants"/> chooses, from
        /// a provider that answers at instants. From one that does not, its own points
        /// from the last one at or before the start, so the path still covers the start.
        /// </summary>
        internal static PropagatedPath SpacedPath(
            IPropagationProvider provider,
            PropagationSeed from,
            StateSeed seed,
            int centre,
            int points,
            PropagationCertification certification,
            string author = TheGame)
        {
            var fromUt = seed.FromUt ?? seed.Ut;
            if (!(fromUt >= seed.Ut) || !(fromUt < seed.ToUt))
            {
                return PropagatedPath.Refused(
                    "The points have to start inside the path: at or after its state, and before its end.");
            }
            var count = points > 1 ? points : PropagatedPath.DefaultPoints;
            if (provider is IPropagationStatesAt at)
            {
                var uts = seed.Spacing == PathSpacing.EvenAnomaly
                    ? PathInstants.EvenInAnomaly(from.State, seed.Mu, seed.Ut, fromUt, seed.ToUt, count)
                    : PathInstants.EvenInTime(fromUt, seed.ToUt, count);
                return at.StatesAt(
                    from,
                    centre,
                    uts,
                    AcceptsAnalytic(certification) ? PropagationCertification.Unbounded : PropagationCertification.CertifiedOnly);
            }

            var own = ProvidersPath(provider, from, centre, seed.ToUt, count, certification, author);
            if (!own.Solved)
            {
                return own;
            }
            /* The point before the start is kept: a path that began at the provider's next point would leave the start itself unanswered. */
            var before = own.States.FindLastIndex(state => state.Ut <= fromUt);
            var kept = own.States.Skip(Math.Max(before, 0)).ToList();
            if (kept.Count == 0 || kept[kept.Count - 1].Ut < fromUt)
            {
                return PropagatedPath.Refused("The provider's path ends before the points were to start.");
            }
            return new PropagatedPath
            {
                Solved = true,
                Kind = own.Kind,
                CentreBodyIndex = own.CentreBodyIndex,
                States = kept,
                ReachedUt = own.ReachedUt,
            };
        }

        /// <summary>
        /// Whether a propagate-from-state ask accepts the analytic answer: only
        /// <see cref="PropagationCertification.Unbounded"/> does, so a request that names
        /// no setting, or one this build does not know, asks for the accurate answer.
        /// </summary>
        internal static bool AcceptsAnalytic(PropagationCertification certification) =>
            certification == PropagationCertification.Unbounded;

        /// <summary>
        /// The path from <paramref name="seed"/>: the elected provider's own answer, analytic
        /// or accurate as asked. A provider that cannot predict from a given state is refused,
        /// since nothing but the elected provider answers a propagation.
        /// </summary>
        internal static PropagatedPath FromState(
            IPropagationProvider elected,
            PropagationSeed seed,
            double toUt,
            int maxPoints,
            PropagationCertification certification,
            string author = TheGame)
        {
            var analytic = AcceptsAnalytic(certification);
            var asked = analytic ? PropagationCertification.Unbounded : PropagationCertification.CertifiedOnly;
            return elected is IPropagationFromState answers
                ? answers.PropagateFromState(seed, toUt, maxPoints, asked)
                : PropagatedPath.Refused(Sentence(author) + " cannot predict from a given state.");
        }

        /// <summary>
        /// A recorded <c>vessel.orbit</c> sample as a state a propagation can start from,
        /// or null when it holds no conic the two-body solve can read. The archive holds
        /// the wire form, a dictionary with its angles in degrees, and never a
        /// <see cref="VesselOrbit"/>.
        /// </summary>
        internal static StateAboutBody? OrbitPayloadToState(object? payload, out OrbitElements? elements, out int bodyIndex)
        {
            elements = null;
            bodyIndex = 0;
            if (!(payload is IDictionary<string, object?> wire)
                || WireNumber(wire, "sma") is not double sma
                || WireNumber(wire, "ecc") is not double ecc
                || WireNumber(wire, "inc") is not double inc
                || WireNumber(wire, "meanAnomalyAtEpoch") is not double meanAnomaly
                || WireNumber(wire, "epoch") is not double epoch
                || WireNumber(wire, "mu") is not double mu
                || WireNumber(wire, "referenceBodyIndex") is not double body)
            {
                return null;
            }

            var closed = sma > 0 && ecc >= 0 && ecc < 1;
            var open = sma < 0 && ecc > 1;
            if (!(closed || open) || !(mu > 0))
            {
                return null;
            }

            var read = OrbitElements.FromKspDegrees(
                sma, ecc, inc, WireNumber(wire, "lan") ?? 0.0, WireNumber(wire, "argPe") ?? 0.0, meanAnomaly, epoch, mu);
            elements = read;
            bodyIndex = (int)body;
            return new StateAboutBody(KeplerProvider.StateFrom(read, epoch), bodyIndex);
        }

        /// <summary>KSP's physics step at normal speed. A craft under physics warp steps longer, which this does not follow.</summary>
        private const double PhysicsStepSeconds = 0.02;

        /// <summary>The physics step a recorded orbit sample was read under, or null when the craft was on rails.</summary>
        internal static double? PhysicsStepOf(object? payload) =>
            payload is IDictionary<string, object?> wire
            && wire.TryGetValue("meta", out var meta)
            && meta is IDictionary<string, object?> metaWire
            && WireNumber(metaWire, "quality") == (int)Quality.Loaded
                ? PhysicsStepSeconds
                : (double?)null;

        /// <summary>
        /// A state read from a craft under physics, with its velocity brought to the
        /// instant of its position. The physics engine moves a craft with the velocity at
        /// the end of a step, so the position it reports is half a step behind that
        /// velocity. Half a step of gravity is too small to see on a conic and is enough to
        /// start an integrated path on the wrong ellipse: 0.07 m/s in low orbit, 90 m half
        /// an orbit later. Null means the craft is on rails, where the two already agree.
        /// </summary>
        internal static StateVector AtTheSameInstant(StateVector read, double mu, double? physicsStep)
        {
            if (physicsStep is not double step || !(step > 0.0))
            {
                return read;
            }
            var r = read.Position;
            var radius = r.Magnitude();
            if (!(radius > 0.0))
            {
                return read;
            }
            // Back half a step from the velocity's instant to the position's: gravity is
            // undone, so the kick points away from the body.
            var kick = mu * step / (2.0 * radius * radius * radius);
            return new StateVector(
                r,
                new Vector3d(
                    read.Velocity.X + (kick * r.X),
                    read.Velocity.Y + (kick * r.Y),
                    read.Velocity.Z + (kick * r.Z)));
        }

        private static double? WireNumber(IDictionary<string, object?> wire, string key)
        {
            if (!wire.TryGetValue(key, out var value))
            {
                return null;
            }
            switch (value)
            {
                case double d: return double.IsNaN(d) || double.IsInfinity(d) ? (double?)null : d;
                case int i: return i;
                case long l: return l;
                case float f: return f;
                default: return null;
            }
        }

        /// <summary>The last-known path reply's wire shape, named so the coverage gate can read it.</summary>
        private static Dictionary<string, object?> ToWire(LastKnownPathReply reply) =>
            new Dictionary<string, object?>
            {
                ["solved"] = reply.Solved,
                ["path"] = reply.Path == null ? null : ToWire(reply.Path),
                ["seededAtUt"] = reply.SeededAtUt,
                ["vantage"] = reply.Vantage,
                ["stillWorking"] = reply.StillWorking,
                ["refusal"] = reply.Refusal,
            };

        /// <summary>The from-state paths reply's wire shape, named so the coverage gate can read it.</summary>
        internal static Dictionary<string, object?> ToWire(StatePathsReply reply) =>
            new Dictionary<string, object?>
            {
                ["paths"] = reply.Paths.Select(ToWire).ToList<object?>(),
                ["providerId"] = reply.ProviderId,
            };

        private static Dictionary<string, object?> ToWire(PropagatedPath path) =>
            new Dictionary<string, object?>
            {
                ["solved"] = path.Solved,
                ["kind"] = (int)path.Kind,
                ["centreBodyIndex"] = path.CentreBodyIndex,
                ["states"] = new PathPoints(path.States, path.States.Select(ToWire).Cast<object?>()),
                ["reachedUt"] = path.ReachedUt,
                ["stillWorking"] = path.StillWorking,
                ["refusal"] = path.Refusal,
                ["knownFromUt"] = path.KnownFromUt,
            };

        /// <summary>
        /// The body-states reply's wire shape. A named method taking the type
        /// because that is the shape the coverage gate can read: an inline
        /// flatten inside an <c>object?</c>-returning handler is
        /// indistinguishable from no flatten at all.
        /// </summary>
        internal static Dictionary<string, object?> ToWire(BodyStatesReply reply)
        {
            var wire = new Dictionary<string, object?>
            {
                ["solved"] = reply.Solved,
                ["states"] = reply.States.Select(ToWire).ToList<object?>(),
                ["providerId"] = reply.ProviderId,
                ["stillWorking"] = reply.StillWorking,
                ["refusal"] = reply.Refusal,
                ["knownFromUt"] = reply.KnownFromUt,
            };
            if (reply.Accurate != null)
            {
                wire["accurate"] = ToWire(reply.Accurate);
            }
            return wire;
        }

        internal static Dictionary<string, object?> ToWire(BodyState state)
        {
            var wire = new Dictionary<string, object?>
            {
                ["ut"] = state.Ut,
                ["x"] = state.X,
                ["y"] = state.Y,
                ["z"] = state.Z,
                ["vx"] = state.Vx,
                ["vy"] = state.Vy,
                ["vz"] = state.Vz,
            };
            if (state.Orientation != null)
            {
                wire["orientation"] = state.Orientation.Cast<object?>().ToList();
            }
            return wire;
        }

        /// <summary>
        /// The sole call site that invokes a registered command handler, shared by
        /// the undelayed dispatch and the Courier's delayed execute callback.
        ///
        /// <para>A handler that throws (any bug in the handler; args that cannot
        /// bind were already refused at dispatch) is caught here rather than unwinding
        /// onto the Courier thread. That command alone is refused from then on,
        /// and this call answers with a <see cref="HandlerFault"/> naming it, so
        /// the caller is refused rather than told it worked. A command that became
        /// unavailable while a delayed dispatch was in flight is answered the same
        /// way, because it did not run.</para>
        /// </summary>
        internal object? InvokeCommandHandler(string command, object? args, string vantage, bool onThisThread = false)
        {
            if (!IsCommandAvailable(command))
            {
                return new HandlerFault(FaultCode.CommandUnavailable, RefusalReason(command));
            }
            onThisThread = onThisThread || _courierThreadCommands.Contains(command);

            // A vantage-aware handler is tried first, and the two stores are
            // deliberately disjoint: a command registered in both would run whichever
            // lookup came first, which is a coin-toss nobody wrote down.
            if (_vantageCommandHandlers.TryGetValue(command, out var vantageHandler))
            {
                try
                {
                    var vantageResult = GuardRefinement(command, _executeCommandsOnMainThread && !onThisThread
                        ? RunOnMainThread(a => vantageHandler(a, vantage), args)
                        : vantageHandler(args, vantage));
                    ClearCommandFailureCount(command);
                    return vantageResult;
                }
                catch (CommandFaultException fault)
                {
                    return new HandlerFault(fault.Code, fault.Message);
                }
                catch (Exception ex)
                {
                    return new HandlerFault(FaultCode.CommandUnavailable, FailSoftCommand(command, "its handler threw", ex));
                }
            }

            if (!_commandHandlers.TryGetValue(command, out var handler))
            {
                return null;
            }

            try
            {
                // Onto the Unity main thread when configured (production),
                // else inline on the Courier thread (headless). A marshaled
                // throw is captured on the main thread and re-surfaced here by
                // RunOnMainThread, so both are handled identically.
                var result = GuardRefinement(command, _executeCommandsOnMainThread && !onThisThread
                    ? RunOnMainThread(handler, args)
                    : handler(args));
                ClearCommandFailureCount(command);
                return result;
            }
            catch (CommandFaultException fault)
            {
                return new HandlerFault(fault.Code, fault.Message);
            }
            catch (Exception ex)
            {
                return new HandlerFault(FaultCode.CommandUnavailable, FailSoftCommand(command, "its handler threw", ex));
            }
        }

        /// <summary>An undelayed command that has run, answered to the screen that sent it.</summary>
        private void Carry(DispatchCommandJob job, object? result)
        {
            job.Carried = true;
            Deliver(job, result);
            job.Done?.Set();
        }

        private Func<object?, object?>? ResolveCommandHandler(string command, string vantage)
        {
            if (_vantageCommandHandlers.TryGetValue(command, out var vantageHandler))
            {
                return a => vantageHandler(a, vantage);
            }
            return _commandHandlers.TryGetValue(command, out var plain) ? plain : null;
        }

        /// <summary>
        /// Hands an undelayed command to the game's main thread without waiting
        /// for it, and answers <paramref name="complete"/> on the Courier thread
        /// once the main thread has run it. False where the command does not run
        /// on the main thread, or cannot be handed off, and then the caller runs
        /// it through <see cref="InvokeCommandHandler"/> as before.
        ///
        /// <para>The answer is the one <see cref="InvokeCommandHandler"/> gives:
        /// a throw is refused and counted toward suspending the command, a
        /// <see cref="CommandFaultException"/> is refused with its own code, and
        /// the two main-thread timeouts of <see cref="RunOnMainThread"/> are kept,
        /// timed from the hand-off. Commands handed off run on the main thread in
        /// the order they were handed off, so one screen's answers come back in
        /// the order it asked.</para>
        /// </summary>
        private bool HandToMainThread(string command, object? args, string vantage, Action<object?> complete)
        {
            /*
             * The Courier runs every job in turn, telemetry ticks among them, so
             * waiting here for the game's next frame held the whole stream, and a
             * burst of commands took one frame each.
             */
            if (!_executeCommandsOnMainThread || _engineStopping || !IsCommandAvailable(command) || _courierThreadCommands.Contains(command))
            {
                return false;
            }
            var handler = ResolveCommandHandler(command, vantage);
            if (handler == null)
            {
                return false;
            }

            var job = new MainThreadCommand(handler, args);
            var answered = 0;
            Timer? started = null;
            Timer? running = null;
            void Reply(Func<object?> outcome)
            {
                if (Interlocked.Exchange(ref answered, 1) != 0)
                {
                    return;
                }
                started?.Dispose();
                running?.Dispose();
                EnqueueJob(new CourierActionJob(() => complete(outcome())));
            }
            job.Finished = () => Reply(() => Settle(command, job));
            _mainThreadCommands.Enqueue(job);
            if (_engineStopping && job.TryAbandon())
            {
                Reply(() => Fault(command, new InvalidOperationException("ChannelEngine stopped before the command executed on the main thread.")));
                return true;
            }
            started = new Timer(_ =>
            {
                if (job.TryAbandon())
                {
                    Reply(() => new HandlerFault(
                        FaultCode.MainThreadTimeout,
                        "the game's main thread did not run the command within " + _mainThreadCommandTimeout.TotalSeconds + "s"));
                    return;
                }
                running = new Timer(__ =>
                {
                    if (job.Done.IsSet)
                    {
                        return;
                    }
                    job.Orphan();
                    Reply(() => new HandlerFault(
                        FaultCode.MainThreadTimeout,
                        "the game's main thread started the command and had not finished it after "
                        + (_mainThreadCommandTimeout.TotalSeconds + MainThreadStartedTimeoutSeconds).ToString("F0", CultureInfo.InvariantCulture)
                        + " s, so whether it ran is not known"));
                }, null, TimeSpan.FromSeconds(MainThreadStartedTimeoutSeconds), System.Threading.Timeout.InfiniteTimeSpan);
            }, null, _mainThreadCommandTimeout, System.Threading.Timeout.InfiniteTimeSpan);
            return true;
        }

        /// <summary>What a handed-off command answers once the main thread has run it, as <see cref="InvokeCommandHandler"/> would have. Runs on the Courier thread.</summary>
        private object? Settle(string command, MainThreadCommand job)
        {
            if (job.Captured != null)
            {
                return Fault(command, job.Captured.SourceException);
            }
            try
            {
                var result = GuardRefinement(command, job.Result);
                ClearCommandFailureCount(command);
                return result;
            }
            catch (Exception ex)
            {
                return Fault(command, ex);
            }
        }

        /// <summary>The refusal <see cref="InvokeCommandHandler"/> gives a handler that threw <paramref name="ex"/>.</summary>
        private HandlerFault Fault(string command, Exception ex) =>
            ex is CommandFaultException fault
                ? new HandlerFault(fault.Code, fault.Message)
                : new HandlerFault(FaultCode.CommandUnavailable, FailSoftCommand(command, "its handler threw", ex));

        /// <summary>
        /// Marshals one command handler invocation onto the main-thread queue
        /// and blocks the calling (Courier) thread until
        /// <see cref="RunPendingCommands"/> runs it on the Unity main thread,
        /// then returns its result (or re-throws its exception on the Courier
        /// thread so <see cref="InvokeCommandHandler"/>'s fail-soft catch
        /// attributes it exactly as an inline throw). Blocking-handoff by
        /// design: a command's typed <see cref="CommandResult"/> must travel
        /// back to the Courier so the existing request-id correlation and
        /// <c>CommandResponse&lt;TResult&gt;</c> return path are unchanged.
        /// No deadlock in production: <c>GonogoAddon.FixedUpdate</c> runs
        /// independently of (and does not block on) the Courier thread, so it
        /// keeps draining this queue while the Courier waits.
        /// </summary>
        /// <summary>
        /// Run <paramref name="action"/> on the Unity main thread and wait for
        /// it, for a Courier-side decision whose effect is a scene call.
        ///
        /// <para>The wait is the point. A decision reached on the Courier that
        /// was queued for the next capture would land one snapshot cadence late,
        /// and under warp a cadence is thousands of seconds of game time, which
        /// is the precision the decision was made for. Parking the Courier for
        /// one frame is the cheaper side of that trade.</para>
        ///
        /// <para>Swallows nothing: a throw from the main thread comes back here,
        /// and a shutdown in flight raises rather than blocking until the
        /// timeout. Callers on the Courier are already inside a fail-soft.</para>
        /// </summary>
        public void RunOnMainThreadAndWait(Action action)
        {
            if (action == null)
            {
                return;
            }
            RunOnMainThread(
                _ =>
                {
                    action();
                    return null;
                },
                null);
        }

        private object? RunOnMainThread(Func<object?, object?> handler, object? args)
        {
            // F2-fix (shutdown gate): once Stop() has begun, the main-thread
            // pump is gone, so enqueuing+waiting would only ever hit the
            // timeout. Fail immediately with the SAME exception
            // FailPendingMainThreadCommands surfaces, so InvokeCommandHandler's
            // fail-soft catch attributes it identically, and, crucially, a
            // command the Courier dequeues AFTER the single-pass flush can no
            // longer re-enqueue and block the Courier past Stop()'s Join.
            if (_engineStopping)
            {
                throw new InvalidOperationException("ChannelEngine stopped before the command executed on the main thread.");
            }

            var job = new MainThreadCommand(handler, args);
            _mainThreadCommands.Enqueue(job);

            // F4 (F2-fix residual): close the enqueue/flush race. The check
            // above can pass, then Stop() raise _engineStopping AND run its
            // single-pass FailPendingMainThreadCommands flush, and only THEN
            // this Enqueue land: leaving the job to sit until the timeout
            // (default a dead heat with Stop()'s 5s Join). Re-check AFTER
            // enqueuing: if shutdown has begun, mark the job abandoned so the
            // pump (should it ever resume) drops it, and fail fast with the SAME
            // exception the flush surfaces rather than blocking. We do not
            // dispose Done here: FailPendingMainThreadCommands may still dequeue
            // and Set() it; the abandoned flag routes disposal to whichever of
            // the pump/flush drains it.
            if (_engineStopping && job.TryAbandon())
            {
                throw new InvalidOperationException("ChannelEngine stopped before the command executed on the main thread.");
            }

            /*
             * A BOUNDED wait, as the pause backstop. In production the drain
             * rides Update(), which runs even when Time.timeScale == 0, so a
             * paused game does not wedge this; the timeout is the last-resort
             * guard for a scene-load stall where even Update stops pumping.
             *
             * The fault is only ever told for a job the pump can no longer run:
             * abandoning and claiming are one atomic race, so a handler the pump
             * has already started is waited out and its real result returned.
             * Answering "the game did not get to it" for a command that then
             * runs is the lie this guards against. The abandoned job's handle is
             * left for the pump to dispose when it drops it.
             *
             * A handler the pump has started is waited for no longer than
             * MainThreadStartedTimeoutSeconds. A handler that never returns, on a main
             * thread that is itself waiting or looping, would otherwise hold the
             * Courier for good, and with it every screen. The caller is told the
             * outcome is not known, which is the truth, and the handle is left
             * for the pump to dispose if the handler ever does return.
             */
            if (!job.Done.Wait(_mainThreadCommandTimeout))
            {
                if (job.TryAbandon())
                {
                    throw new CommandFaultException(
                        FaultCode.MainThreadTimeout, "the game's main thread did not run the command within " + _mainThreadCommandTimeout.TotalSeconds + "s");
                }
                if (!job.Done.Wait(TimeSpan.FromSeconds(MainThreadStartedTimeoutSeconds)))
                {
                    job.Orphan();
                    throw new CommandFaultException(
                        FaultCode.MainThreadTimeout,
                        "the game's main thread started the command and had not finished it after "
                        + (_mainThreadCommandTimeout.TotalSeconds + MainThreadStartedTimeoutSeconds).ToString("F0", CultureInfo.InvariantCulture)
                        + " s, so whether it ran is not known");
                }
            }

            try
            {
                job.Captured?.Throw();
                return job.Result;
            }
            finally
            {
                // F2-fix (Fix #3): dispose the per-command wait handle on the
                // completed path. Safe here: the pump's Set() (in
                // RunPendingCommands / FailPendingMainThreadCommands) has
                // already returned by the time Wait() unblocks, and the job is
                // off the queue, so nothing else will touch Done again.
                job.Done.Dispose();
            }
        }

        /// <summary>
        /// Drains every command execution marshaled by <see cref="RunOnMainThread"/>,
        /// running each handler on the current thread. Must be called from the
        /// Unity main thread: in production, once per <c>GonogoAddon.FixedUpdate</c>,
        /// alongside the snapshot build / <see cref="Tick"/>. Each handler's
        /// result (or its thrown exception, captured to re-surface on the
        /// Courier thread) is stored back on the job and its completion signal
        /// set, unblocking the waiting Courier thread. A no-op when nothing is
        /// queued (the common per-tick case). Never throws: a handler throw is
        /// captured, not propagated, so one bad command can't break the pump
        /// for the rest of the batch.
        /// </summary>
        public void RunPendingCommands()
        {
            while (_mainThreadCommands.TryDequeue(out var job))
            {
                // The waiter already told its caller the game did not get to this, so running it now would make that a lie.
                if (!job.TryClaim())
                {
                    job.Done.Dispose();
                    continue;
                }

                try
                {
                    job.Result = job.Handler(job.Args);
                }
                catch (Exception ex)
                {
                    job.Captured = System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(ex);
                }
                finally
                {
                    job.Done.Set();
                    if (job.Orphaned)
                    {
                        job.Done.Dispose();
                    }
                    job.Finished?.Invoke();
                }
            }
        }

        /// <summary>
        /// How long the Courier waits for a handler the game's main thread has
        /// started, after the first timeout has passed, in real seconds. Set
        /// before <see cref="Start"/>.
        /// </summary>
        internal double MainThreadStartedTimeoutSeconds { get; set; } = 30.0;

        /// <summary>
        /// Fails every command execution still blocked on the main-thread queue
        /// so the Courier thread can unblock and observe the <see cref="StopJob"/>
        /// instead of wedging until <see cref="Stop"/>'s Join times out, the
        /// main-thread pump (<c>GonogoAddon.FixedUpdate</c>) has stopped by the
        /// time <see cref="Stop"/> runs, so a command marshaled but not yet
        /// drained would otherwise never complete. Best-effort: a command
        /// enqueued in the tiny window after this drains still relies on the
        /// Join timeout as the backstop.
        /// </summary>
        private void FailPendingMainThreadCommands()
        {
            while (_mainThreadCommands.TryDequeue(out var job))
            {
                if (!job.TryClaim())
                {
                    job.Done.Dispose();
                    continue;
                }
                job.Captured = System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(
                    new InvalidOperationException("ChannelEngine stopped before the command executed on the main thread."));
                job.Done.Set();
                job.Finished?.Invoke();
            }
        }

        /// <summary>
        /// Fails the request that triggered it, counts the failure toward
        /// suspending <paramref name="command"/>, and logs why, leaving every
        /// other command its uplink owns untouched. See
        /// <see cref="_failedCommands"/> for why the scope is the command.
        /// Returns the sentence the caller that triggered it should be refused
        /// with, which names the command.
        ///
        /// <para>The exception's Message is read only through
        /// <see cref="SafeExceptionMessage"/>: it is a virtual getter that can
        /// itself throw, and a throw here would escape before the command was
        /// marked, leaving it live to throw again.</para>
        /// </summary>
        private string FailSoftCommand(string command, string what, Exception ex)
        {
            var failure = $"{what}: {SafeExceptionMessage(ex)}";
            if (!_failedCommands.TryGetValue(command, out var record))
            {
                record = new CommandFailure();
                _failedCommands[command] = record;
            }
            record.Consecutive++;
            record.Reason = failure;
            if (record.Consecutive >= CommandFailureThreshold)
            {
                record.SuspendedUntilSec = _nowRealSec() + CommandSuspensionSeconds;
                record.Consecutive = 0;
                LogHost("command \"" + command + "\" suspended for " + CommandSuspensionSeconds.ToString("F0", System.Globalization.CultureInfo.InvariantCulture) + " s after repeated failures: " + failure);
            }
            else
            {
                LogHost("command \"" + command + "\" failed: " + failure);
            }
            return $"command \"{command}\" failed: {failure}";
        }

        /// <summary>
        /// <paramref name="what"/> names which part of the channel failed, and
        /// defaults to the mapper because that is every caller but one. The
        /// delivery-time serialization guard passes its own wording instead:
        /// a payload the wire codec cannot write is not a mapper fault at all
        /// (the mapper returned a perfectly good value), and an author sent to
        /// audit a mapper that never threw is being sent to the wrong file.
        /// </summary>
        /// <summary>
        /// What an <see cref="ChannelDeclaration.OpaquePayload"/> channel's
        /// mapper is allowed to hand back, and the one place that is decided.
        ///
        /// <para>Two shapes: a single <c>byte[]</c>, and an ordered collection
        /// of them. The collection is the form to prefer and the reason the
        /// lane carries a segment table at all, because the per-frame envelope
        /// and the per-sample delivery schedule are what cost, not the bytes.
        /// A single array is accepted so a producer with genuinely one segment
        /// this frame does not have to wrap it.</para>
        ///
        /// <para><b>A null is refused rather than sent as an empty frame.</b>
        /// Zero segments is a legal frame and means "this producer had nothing
        /// to say this tick"; a null mapper result on a lane that carries bytes
        /// means the producer contradicted its own declaration, and spelling
        /// the two the same way would leave a listener unable to tell a quiet
        /// transmitter from a broken channel. So it throws, and the caller's
        /// existing fail-soft says which uplink and why, on the host log and to
        /// the subscriber. A channel that wants a real absence tombstone wants
        /// the JSON envelope, not this lane.</para>
        /// </summary>
        private static IReadOnlyList<byte[]> OpaqueSegments(string topic, object? payload)
        {
            switch (payload)
            {
                case byte[] single:
                    return new[] { single };
                case IReadOnlyList<byte[]> segments:
                    return segments;
                case IEnumerable<byte[]> segments:
                    return new List<byte[]>(segments);
                case null:
                    throw new InvalidOperationException(
                        "channel \"" + topic + "\" declares OpaquePayload and its mapper returned null. "
                        + "A frame with zero segments says \"nothing this tick\"; null says nothing at all. "
                        + "Return an empty segment list, or drop OpaquePayload and use the JSON envelope's tombstone.");
                default:
                    throw new InvalidOperationException(
                        "channel \"" + topic + "\" declares OpaquePayload, so its mapper must return byte[] "
                        + "or an ordered collection of byte[], not " + payload.GetType().FullName);
            }
        }

        private void FailSoftChannel(string topic, Exception ex, string what = "mapper threw")
        {
            // Message read defensively for the reason FailSoftCommand gives.
            var reason = $"channel \"{topic}\" {what}: {SafeExceptionMessage(ex)}";
            if (_channelOwner.TryGetValue(topic, out var ownerId))
            {
                StopRunningUplink(ownerId, reason);
                return;
            }
            // No owner to attribute it to, so MarkUplinkUnavailable's LogHost
            // call never runs: log it here instead. Console.Error alone is
            // invisible in KSP (see SetDiagnosticLog), and an unattributable
            // fail-soft is exactly the one worth not losing.
            LogHost(reason);
        }

        /// <summary>
        /// Tell the subscriber that its channel's payload could not be put on
        /// the wire, instead of leaving it acked and then starved forever.
        ///
        /// <para>Without this the failure is invisible on the only surface an
        /// Uplink author is usually watching: the app receives
        /// <c>subscribed</c> and then nothing at all, which is byte-for-byte
        /// what a channel that has simply not produced a value yet looks like.
        /// The host log does carry the fault (FailSoftChannel above marks the
        /// uplink Unavailable, and MarkUplinkUnavailable logs through
        /// LogHost/UnityEngine.Debug), but only someone who already suspects
        /// the host goes looking there.</para>
        ///
        /// <para>This is the channel-side twin of the command path's
        /// <c>result-serialization-error</c>, which has sent an
        /// <see cref="ErrorMsg"/> rather than silence since C2-4; channels
        /// were simply never given the same treatment.</para>
        ///
        /// <para>The offending CLR type is read off the payload directly
        /// rather than trusted to appear in the exception message: the
        /// unsupported-type throw does name it, but a flattener that failed
        /// for some other reason (a property getter that threw) would not, and
        /// the type is the single most useful fact for the author.
        /// <c>GetType()</c> is non-virtual, so unlike <c>ex.Message</c> it
        /// cannot be overridden to throw.</para>
        /// </summary>
        /// <summary>
        /// Answer a client that sent a binary-lane frame up the socket, which
        /// nothing accepts.
        ///
        /// <para>Refused by name, and the name distinguishes the two things it
        /// could be: a lane byte this build does not know (a client newer than
        /// the mod), or the one lane it does know arriving in the direction it
        /// does not run. Both are the client's to fix and neither is guessable
        /// from silence.</para>
        /// </summary>
        private void RefuseInboundBinaryFrame(ClientSession session, ArraySegment<byte> payload)
        {
            var lane = payload.Count >= 2 ? payload.Array![payload.Offset + 1] : (byte)0;
            var message = lane == BinaryLane.LaneStreamBinary
                ? "the stream-binary lane is server-to-client only; send bytes as a command's arguments instead"
                : "unknown binary lane 0x" + lane.ToString("X2") + "; this build accepts no inbound binary frames";
            var error = new ErrorMsg
            {
                Code = FaultCode.BinaryFrameNotAccepted,
                Message = message,
            };
            try
            {
                session.Outbox.PublishReliable(Encoding.UTF8.GetBytes(EnvelopeCodec.WriteErrorMsg(error)));
            }
            catch (Exception publishEx)
            {
                LogHost("could not deliver the inbound-binary-frame refusal: " + SafeExceptionMessage(publishEx));
            }
        }

        /// <summary>
        /// Answer a client whose envelope this build did recognise and could
        /// not read: the type was one of ours, and a required field inside it
        /// was missing or the wrong JSON type.
        ///
        /// <para>The alternative, and what happened until this existed, is the
        /// echo an unrecognised frame gets. That echo is right for a stray
        /// message and wrong here, because the server is not out of ideas: it
        /// knows the envelope and it knows the field. Worse, a command-request
        /// echoed back is byte-for-byte something the author sent, so it reads
        /// as a reply and the refusal disappears entirely.</para>
        ///
        /// <para>The <c>requestId</c> is salvaged off the raw frame where the
        /// frame carried a readable one. Without it the refusal reaches the
        /// wire and no further: the SDK's correlator drops an error with
        /// neither a requestId nor a topic, so the author's dispatch would
        /// still hang to its loss timer having been answered in full.</para>
        /// </summary>
        private void RefuseInvalidEnvelope(ClientSession session, InvalidEnvelopeException ex)
        {
            var error = new ErrorMsg
            {
                RequestId = ex.RequestId,
                Code = FaultCode.InvalidEnvelope,
                Message = $"{ex.EnvelopeType} envelope could not be read: {ex.Detail}",
            };
            try
            {
                session.Outbox.PublishReliable(Encoding.UTF8.GetBytes(EnvelopeCodec.WriteErrorMsg(error)));
            }
            catch (Exception publishEx)
            {
                LogHost("could not deliver the invalidEnvelope refusal: " + SafeExceptionMessage(publishEx));
            }
        }

        /// <summary>
        /// Refuse a frame that names an envelope type this build does not
        /// support, by that name.
        ///
        /// <para>An echo of it is byte-identical to what the client sent, so
        /// from that side it cannot be told from a frame that was accepted and
        /// did nothing. The <c>requestId</c> and <c>topic</c> salvaged off the
        /// frame go on the refusal because the SDK's correlator drops an error
        /// carrying neither, and a caller would wait out its loss timer having
        /// been answered.</para>
        /// </summary>
        private void RefuseUnknownEnvelopeType(ClientSession session, UnknownEnvelopeTypeException ex)
        {
            PublishRefusal(session, new ErrorMsg
            {
                RequestId = ex.RequestId,
                Topic = ex.Topic,
                Code = FaultCode.UnknownEnvelopeType,
                Message = $"this build does not recognise type '{ex.EnvelopeType}'",
            });
        }

        /// <summary>
        /// Refuse a frame that parsed as a type this dispatch has no case for,
        /// correlated by whatever <c>RequestId</c> or <c>Topic</c> the parsed
        /// envelope carries: nothing can know that type's shape in advance.
        /// </summary>
        private void RefuseUnhandledEnvelope(ClientSession session, object msg)
        {
            PublishRefusal(session, new ErrorMsg
            {
                RequestId = StringPropertyOf(msg, "RequestId"),
                Topic = StringPropertyOf(msg, "Topic"),
                Code = FaultCode.UnhandledEnvelope,
                Message = $"this build parsed a {msg.GetType().Name} and has nothing to do with it",
            });
        }

        private static string? StringPropertyOf(object value, string name) =>
            value.GetType().GetProperty(name)?.GetValue(value) as string;

        private void PublishRefusal(ClientSession session, ErrorMsg error)
        {
            try
            {
                session.Outbox.PublishReliable(Encoding.UTF8.GetBytes(EnvelopeCodec.WriteErrorMsg(error)));
            }
            catch (Exception publishEx)
            {
                LogHost("could not deliver the " + error.Code + " refusal: " + SafeExceptionMessage(publishEx));
            }
        }

        private void PublishPayloadSerializationError(ClientSession session, string topic, object? payload, Exception ex)
        {
            var clrType = payload == null ? "null" : payload.GetType().FullName;
            var error = new ErrorMsg
            {
                Topic = topic,
                Code = FaultCode.PayloadSerializationError,
                Message = $"channel \"{topic}\" payload of type {clrType} could not be serialized: {SafeExceptionMessage(ex)}",
            };
            try
            {
                session.Outbox.PublishReliable(Encoding.UTF8.GetBytes(EnvelopeCodec.WriteErrorMsg(error)));
            }
            catch (Exception publishEx)
            {
                // Reporting the failure must never become a second failure on
                // the Courier thread. The uplink is already marked Unavailable
                // by this point, so the log line is all that is left to do.
                LogHost("could not deliver the payload-serialization error for channel \"" + topic + "\": " + SafeExceptionMessage(publishEx));
            }
        }

        /// <summary>
        /// Answers a subscribe for a topic no uplink declares, instead of the
        /// bare <c>return</c> this used to be.
        ///
        /// <para>Silence made three unrelated causes look identical from the
        /// wire: a mistyped Topic name, an Uplink that never loaded (the
        /// discovery-time failures are logged, but an author who does not
        /// already suspect the host never looks), and a Topic that exists and
        /// simply has not published yet. An Uplink author's whole first-run
        /// check is "subscribe and see if anything comes back", so all three
        /// arrived as the same null result and the docs had to warn about
        /// it.</para>
        ///
        /// <para>The message splits the first two apart by asking whether an
        /// uplink owning the topic's leading segment is registered at all: a
        /// live uplink plus an undeclared topic is a naming mistake, and no
        /// such uplink is a load failure. Same <c>error</c> frame the command
        /// path and <see cref="PublishPayloadSerializationError"/> already use,
        /// so a client that handles one handles this.</para>
        /// </summary>
        private void PublishUnknownTopicError(ClientSession session, string topic)
        {
            var dot = topic.IndexOf('.');
            var uplinkId = dot > 0 ? topic.Substring(0, dot) : topic;
            var message = _availability.ContainsKey(uplinkId)
                ? $"no channel \"{topic}\" is declared; uplink \"{uplinkId}\" is registered, so check the topic name against its manifest and its entry on \"{UplinksTopic}\""
                : $"no channel \"{topic}\" is declared, and no uplink with id \"{uplinkId}\" is registered";

            var error = new ErrorMsg
            {
                Topic = topic,
                Code = FaultCode.UnknownTopic,
                Message = message,
            };
            try
            {
                session.Outbox.PublishReliable(Encoding.UTF8.GetBytes(EnvelopeCodec.WriteErrorMsg(error)));
            }
            catch (Exception publishEx)
            {
                LogHost("could not deliver the unknownTopic error for \"" + topic + "\": " + SafeExceptionMessage(publishEx));
            }
        }

        /// <summary>
        /// Sampler counterpart of <see cref="FailSoftChannel"/>/<see cref="FailSoftCommand"/>,
        /// the coverage-sweep fix for the sampler loop's missing owner
        /// attribution (see <see cref="ProcessTick"/>'s sampler loop). Marks
        /// the sampler's owning uplink Unavailable so it (and every other
        /// sampler/channel/command it owns) is skipped from the next tick
        /// onward, instead of the same throwing sampler recurring forever.
        /// </summary>
        private void FailSoftSampler(string ownerId, ISnapshotSampler sampler, Exception ex)
        {
            StopRunningUplink(ownerId, $"sampler \"{sampler.GetType().Name}\" threw: {SafeExceptionMessage(ex)}");
            Console.Error.WriteLine("[ChannelEngine] sampler " + sampler.GetType().Name + " threw: " + SafeExceptionMessage(ex));
        }

        /// <summary>
        /// Sampled-source counterpart of <see cref="FailSoftSampler"/>: marks
        /// the source's own <see cref="SampledSource.Disabled"/> flag and its
        /// owning uplink Unavailable (the latter via <see cref="MarkUplinkUnavailable"/>,
        /// which also disables every other sampled source of the same owner),
        /// so a throwing capture/handle stops running on both the main-loop
        /// (RunCaptures) and Courier (ProcessTick) paths from the next tick
        /// onward, together with the uplink's channels/commands/samplers.
        /// </summary>
        private void FailSoftSampledSource(SampledSource source, Exception ex)
        {
            source.Disabled = true;
            StopRunningUplink(source.OwnerId, $"sampled source threw: {SafeExceptionMessage(ex)}");
            LogHostFault("sampled source (owner \"" + source.OwnerId + "\") threw (DISABLED)", ex);
        }

        /// <summary>
        /// A CAPTURE-time throw (main-loop read that failed, e.g. a KSP/Planetarium
        /// read before the game is ready) is treated as transient: the source is
        /// not disabled and not marked Unavailable: it retries on the next tick,
        /// and a later successful capture resets the streak. This is the fix for
        /// the SCANsat "coverage never surfaces" root cause, where an early
        /// Planetarium-not-ready throw permanently disabled the sampler for the
        /// whole session. Logged on the first throw and then sparsely, so a
        /// genuinely-broken capture stays visible without flooding every tick.
        /// </summary>
        private void RetrySampledSourceAfterCaptureThrow(SampledSource source, Exception ex)
        {
            source.ConsecutiveCaptureThrows++;
            if (source.ConsecutiveCaptureThrows == 1 || source.ConsecutiveCaptureThrows % 300 == 0)
            {
                LogHost("sampled source (owner \"" + source.OwnerId + "\") capture threw (attempt "
                    + source.ConsecutiveCaptureThrows + ", will retry): " + SafeExceptionMessage(ex));
            }
        }

        /// <summary>
        /// Optional Deck-visible diagnostic sink (e.g. <c>UnityEngine.Debug.LogWarning</c>,
        /// wired from <c>GonogoAddon</c>). <see cref="Sitrep.Host"/> otherwise logs
        /// only to <c>Console.Error</c>, which KSP does not capture, so fail-softs
        /// were invisible in the live log (that invisibility hid the SCANsat root
        /// cause for the whole investigation). Set once at startup; read on the
        /// Courier thread.
        /// </summary>
        public void SetDiagnosticLog(Action<string> log, Action<string>? info = null)
        {
            _diagnosticLog = log;
            _diagnosticInfoLog = info ?? log;
        }

        /// <summary>
        /// Where <see cref="IUplinkHost.Log"/> lines go: the level, the Uplink's
        /// tag and the message. Set once at startup. With none set the line goes
        /// to <c>Console.Error</c>.
        /// </summary>
        public void SetUplinkLog(Action<UplinkLogLevel, string, string> log) => _uplinkLog = log;
        private Action<UplinkLogLevel, string, string>? _uplinkLog;

        void IUplinkHost.Log(UplinkLogLevel level, string tag, string message)
        {
            var sink = _uplinkLog;
            if (sink == null)
            {
                Console.Error.WriteLine("[" + tag + "] " + message);
                return;
            }

            try
            {
                sink(level, tag, message);
            }
            catch
            {
                // A broken log sink must never take down the caller.
            }
        }
        private Action<string>? _diagnosticLog;
        private Action<string>? _diagnosticInfoLog;

        private readonly LogLimiter _perTopicLog = new LogLimiter();

        /// <summary>
        /// Logs the first held or dropped message of a topic in full, then one
        /// line a minute for that topic saying how many more there were, so a
        /// craft that stays out of contact does not write a line per event.
        /// </summary>
        private void LogLimitedPerTopic(string kind, string topic, string message)
        {
            if (_perTopicLog.ShouldLog(kind + topic, out int heldBack))
            {
                LogHost(LogLimiter.Compose(message, heldBack));
            }
        }

        private readonly LogLimiter _faultLog = new LogLimiter();

        /// <summary>
        /// <see cref="LogHost"/> for a fault that can recur every tick: the first
        /// occurrence in full, then at most one line a minute saying how many
        /// were held back.
        /// </summary>
        private void LogHostLimited(string message, string? key = null)
        {
            if (_faultLog.ShouldLog(key ?? message, out int held))
            {
                LogHost(LogLimiter.Compose(message, held));
            }
        }

        /// <summary>Log to Console.Error (always) + the optional Deck-visible sink. Never lets a logging failure break the engine.</summary>
        private void LogHost(string message)
        {
            Console.Error.WriteLine("[ChannelEngine] " + message);
            var sink = _diagnosticLog;
            if (sink != null)
            {
                try
                {
                    sink("[ChannelEngine] " + message);
                }
                catch
                {
                    // A broken log sink must never take down the Courier thread.
                }
            }
        }

        /// <summary>An informational host line: the same destinations as <see cref="LogHost"/>, at the info level of the optional sink.</summary>
        private void LogHostInfo(string message)
        {
            Console.Error.WriteLine("[ChannelEngine] " + message);
            var sink = _diagnosticInfoLog;
            if (sink == null)
            {
                return;
            }

            try
            {
                sink("[ChannelEngine] " + message);
            }
            catch
            {
                // A broken log sink must never take down the Courier thread.
            }
        }

        /// <summary>
        /// A host line for an exception a handler threw: the one-line form every
        /// time, and the full stack trace once per calling site so the faulting
        /// caller is in the log.
        /// </summary>
        private void LogHostFault(
            string message,
            Exception ex,
            bool limited = false,
            [System.Runtime.CompilerServices.CallerFilePath] string file = "",
            [System.Runtime.CompilerServices.CallerLineNumber] int line = 0)
        {
            string text = message + ": " + ExceptionLine.Describe(ex);
            if (limited)
            {
                LogHostLimited(text, message);
            }
            else
            {
                LogHost(text);
            }

            string? trace = ExceptionLine.TraceOnce(ex, file, line);
            if (trace != null)
            {
                LogHost(trace);
            }
        }

        /// <summary>
        /// <see cref="MarkUplinkUnavailable"/> for an Uplink that was running and
        /// threw, so its roster row says it stopped while the game was running.
        /// </summary>
        private void StopRunningUplink(string uplinkId, string reason)
        {
            _stoppedWhileRunning.Add(uplinkId);
            MarkUplinkUnavailable(uplinkId, reason);
        }

        private void MarkUplinkUnavailable(string uplinkId, string reason)
        {
            _availability[uplinkId] = Availability.Unavailable(reason);
            // Never silent: a disabled/unavailable uplink must leave a trace, or
            // this whole failure class stays invisible (it hid the SCANsat root
            // cause for the entire investigation).
            LogHost("uplink \"" + uplinkId + "\" marked UNAVAILABLE: " + reason);

            // Keep the whole uplink inert together (IMPORTANT-A): once an
            // owner goes Unavailable through ANY path (a throwing Register, a
            // channel mapper/command/sampler throw), its capture-on-main
            // sources must also stop firing on the main-loop thread. The main
            // loop reads only each source's volatile Disabled flag (never the
            // _availability dictionary, which is Courier-thread-owned), so
            // this is the write that makes owner-unavailability visible there.
            foreach (var source in _sampledSources)
            {
                if (source.OwnerId == uplinkId)
                {
                    source.Disabled = true;
                }
            }

            // Same rule for the server-side signal-delay source: once its owner
            // is Unavailable, stop invoking it on the main-loop thread too (the
            // main loop reads only this volatile flag, never _availability).
            if (_signalDelaySource != null && _signalDelaySourceOwnerId == uplinkId)
            {
                _signalDelaySourceDisabled = true;
            }

            // Same rule for the connectivity source. Once disabled it stops
            // firing on the main-loop thread; RefreshConnectivityFromCapability
            // then reverts _commsConnected to CONNECTED (fail-soft) so a broken
            // comms uplink can never leave the gate frozen forever.
            if (_connectivitySource != null && _connectivitySourceOwnerId == uplinkId)
            {
                _connectivitySourceDisabled = true;
            }

            // A mode whose source never loaded would otherwise keep winning the election and hold every screen off Live.
            if (ModeBoard.Undeclare(uplinkId))
            {
                SayModesSoon();
            }
        }

        /// <summary>
        /// Reads <see cref="Exception.Message"/> defensively, it is an
        /// ordinary virtual getter, so a hostile/buggy custom exception type
        /// can legally override it to throw. Every fail-soft guard in this
        /// class reads a caught exception's Message only through here, so
        /// attribution (<see cref="MarkUplinkUnavailable"/>) can never be
        /// skipped by a poisoned Message getter.
        /// </summary>
        /// <summary>
        /// Makes the Uplink that supplied <paramref name="provider"/> unavailable when
        /// <paramref name="error"/> is a missing member or type, the failure of an
        /// Uplink built against another contract. The reason names the Uplink, the
        /// contract it declared and the one this core speaks, so the roster and the
        /// log say why. Returns whether an Uplink was made unavailable. Core's own
        /// providers are never quarantined, and an Uplink already unavailable is left
        /// as it is. Main thread, like every capture-side caller.
        /// </summary>
        public bool QuarantineProviderOwner(object provider, Exception error)
        {
            if (!UplinkBinarySkew.IsSkew(error))
            {
                return false;
            }

            var assembly = provider.GetType().Assembly;
            if (ReferenceEquals(assembly, typeof(ChannelEngine).Assembly))
            {
                return false;
            }

            foreach (var registered in _registeredUplinks)
            {
                if (!ReferenceEquals(registered.Value.GetType().Assembly, assembly))
                {
                    continue;
                }

                if (_availability.TryGetValue(registered.Key, out var current) && !current.IsAvailable)
                {
                    return false;
                }

                var built = _declaredContract.TryGetValue(registered.Key, out var declared)
                    ? $"v{declared.Major}.{declared.Minor}"
                    : "an unknown contract";
                var core = $"v{Sitrep.Contract.ContractVersion.Major}.{Sitrep.Contract.ContractVersion.Minor}";
                MarkUplinkUnavailable(
                    registered.Key,
                    $"uplink \"{registered.Key}\" was built against contract {built} and does not match core {core}: "
                    + $"{error.GetType().Name}: {SafeExceptionMessage(error)}");
                return true;
            }

            return false;
        }

        private static string SafeExceptionMessage(Exception ex)
        {
            try
            {
                return ex.Message;
            }
            catch (Exception)
            {
                return "<" + ex.GetType().Name + ".Message threw>";
            }
        }

        // Main-loop domain (called from GonogoAddon.FixedUpdate, or a test driver)

        /// <summary>
        /// Record one sample tick at <paramref name="ut"/>: runs every
        /// registered <see cref="ISnapshotSampler"/> against
        /// <paramref name="snapshot"/> (if given), then, for every registered
        /// pull-style channel whose topic has at least one subscriber, maps
        /// and change-gates a value and records it into the Courier, exactly
        /// <c>GonogoBodiesServer.Tick</c>'s single-topic behavior, generalized
        /// over every topic <see cref="AddChannelSource"/> registered.
        /// Runs every main-thread capture (the sampled sources, the command-centre
        /// ids) on the calling thread, so production calls it from the Unity main
        /// thread. Beyond those it only touches primitives/the snapshot/mapper
        /// delegates and the explicit job queue, never the Courier/clock directly
        /// (those are Courier-thread-only).
        /// </summary>
        public void Tick(double ut, KspSnapshot? snapshot)
        {
            EnqueueTick(CaptureTick(ut, snapshot, null));
        }

        /// <summary>
        /// <see cref="Tick"/> for a caller that ticks on a clock of its own, as
        /// the game does, rather than when the last tick finished. While the
        /// Courier still owes <see cref="TickBacklogLimit"/> earlier ticks the
        /// tick is declined: <paramref name="sample"/> is not called, no capture
        /// runs, and false is returned.
        ///
        /// <para>Every job shares the Courier's one queue in arrival order. Ticks
        /// offered faster than the Courier finishes them would otherwise pile up
        /// without bound, the stream would fall further behind the game with
        /// every tick, and a subscribe would wait out the whole pile before it
        /// was answered.</para>
        ///
        /// <para>The sample is taken here, after the decision, so that a declined
        /// tick is a frame nothing looked at. A sample or a capture that hands
        /// over what has gathered since the last one keeps it for the next tick
        /// taken, where one taken and then thrown away would have lost it.</para>
        /// </summary>
        public bool TryTick(Func<KspSnapshot> sample) => TryTick(sample, full: true);

        /// <summary>
        /// <see cref="TryTick(Func{KspSnapshot})"/>, where <paramref name="full"/> false
        /// lets the sample leave out a skippable snapshot group nothing due reads (see
        /// <see cref="ConfigureSkippableGroups"/> and <see cref="SamplesGroup"/>).
        /// </summary>
        public bool TryTick(Func<KspSnapshot> sample, bool full)
        {
            if (Volatile.Read(ref _ticksOutstanding) >= TickBacklogLimit)
            {
                Interlocked.Increment(ref _ticksDeclined);
                ReportStuckCourier();
                NoteTickDeclined();
                return false;
            }
            _lastTickTakenAt = _nowRealSec();
            _declinedSinceLine = 0;
            SampleTiming.Begin();
            var skipped = full ? null : GroupsToSkip(Volatile.Read(ref _gameUt));
            var started = System.Diagnostics.Stopwatch.GetTimestamp();
            KspSnapshot snapshot;
            _skippingNow = skipped;
            _sampleIsFull = full;
            _reusedNow = null;
            try
            {
                snapshot = sample();
            }
            finally
            {
                _skippingNow = null;
                _sampleIsFull = true;
            }
            var reused = TakeReused();
            var sampling = System.Diagnostics.Stopwatch.GetTimestamp() - started;
            SampleTiming.MarkSampleAlloc();
            PerfTelemetry.RecordTicks("main.sample", sampling);
            SampleTiming.Add("sample", sampling);
            _reusedForCaptures = reused;
            TickJob tick;
            try
            {
                tick = CaptureTick(snapshot.Ut, snapshot, null);
            }
            finally
            {
                _reusedForCaptures = null;
            }
            tick.SampleStopwatchTicks = sampling;
            tick.SkippedGroups = skipped;
            tick.ReusedGroups = reused;
            if (SampleTiming.Enabled)
            {
                LogHost(SampleTiming.Line(snapshot.Ut, System.Diagnostics.Stopwatch.GetTimestamp() - started)!);
            }
            EnqueueTick(tick);
            return true;
        }

        /// <summary>How long ticks may be declined in a row before a line says so, in real seconds.</summary>
        internal double DeclinedTicksLogAfterSeconds { get; set; } = 5.0;

        /// <summary>The least real time between two lines about declined ticks, in seconds.</summary>
        internal double DeclinedTicksLogEverySeconds { get; set; } = 30.0;

        // Ticking-thread-only: when a tick was last taken, and what has been declined and said since.
        private double _lastTickTakenAt = double.NaN;
        private double _declinedLineAt;
        private int _declinedSinceLine;
        private bool _declinedLineWritten;

        /// <summary>
        /// Says, at most once every <see cref="DeclinedTicksLogEverySeconds"/>,
        /// that ticks are being declined, once none has been taken for
        /// <see cref="DeclinedTicksLogAfterSeconds"/>. A tick or two declined
        /// under warp is the backlog limit at work; none taken for seconds is a
        /// Courier held inside one job, during which nothing else here logs.
        /// </summary>
        private void NoteTickDeclined()
        {
            _declinedSinceLine++;
            var now = _nowRealSec();
            // A tick is only declined behind ticks that were taken, so a time one was taken at is always on record here.
            var stalled = now - _lastTickTakenAt;
            if (!(stalled >= DeclinedTicksLogAfterSeconds)
                || (_declinedLineWritten && now - _declinedLineAt < DeclinedTicksLogEverySeconds))
            {
                return;
            }
            _declinedLineAt = now;
            _declinedLineWritten = true;
            var declined = _declinedSinceLine;
            _declinedSinceLine = 0;
            var gameUt = Volatile.Read(ref _gameUt);
            LogHost(
                "declining ticks: the Courier has not finished the " + TickBacklogLimit + " ticks it holds, and no tick has been taken for "
                + stalled.ToString("F0", CultureInfo.InvariantCulture) + " s"
                + (double.IsNaN(gameUt) ? "" : " (game UT " + gameUt.ToString("F0", CultureInfo.InvariantCulture) + ")")
                + "; " + declined + " declined since the last line. Nothing is sent to any screen until it does");
        }

        private Action<KspSnapshot>? _afterCaptures;

        /// <summary>
        /// Sets what runs on the main thread after every capture of a tick and
        /// before the tick leaves it, handed that tick's snapshot. A capture
        /// can act on the game (an alarm stopping the warp), and what the
        /// snapshot already holds was read before it did; this is the one place
        /// the snapshot may be corrected, because nothing outside the main
        /// thread holds it until the tick is queued.
        /// </summary>
        public void SetAfterCaptures(Action<KspSnapshot>? refresh) => _afterCaptures = refresh;

        /// <summary>Runs every main-thread capture a tick carries, on the calling thread, and times them.</summary>
        private TickJob CaptureTick(double ut, KspSnapshot? snapshot, ManualResetEventSlim? done)
        {
            var timing = default(CaptureTiming);
            var started = System.Diagnostics.Stopwatch.GetTimestamp();
            var mark = started;
            _commandCentres.BeginPass();
            try
            {
                return CaptureTickInPass(ut, snapshot, done, timing, started, mark);
            }
            finally
            {
                _commandCentres.EndPass();
            }
        }

        private TickJob CaptureTickInPass(double ut, KspSnapshot? snapshot, ManualResetEventSlim? done, CaptureTiming timing, long started, long mark)
        {
            CaptureCommandCentresOnMain();
            var listedCentreIds = CaptureListedCentresOnMain();
            timing.CommandCentres = Lap(ref mark);
            var captures = RunCaptures(snapshot, ref timing);
            timing.Sources = Lap(ref mark);
            if (snapshot != null)
            {
                _afterCaptures?.Invoke(snapshot);
            }
            var signalDelay = CaptureSignalDelayOnMain(snapshot);
            timing.SignalDelay = Lap(ref mark);
            var connectivity = CaptureConnectivityOnMain(snapshot);
            timing.Connectivity = Lap(ref mark);
            var pathBreak = CapturePathBreakOnMain(snapshot, ut);
            timing.PathBreak = Lap(ref mark);
            if (PerfTelemetry.Enabled)
            {
                timing.Record();
                PerfTelemetry.RecordTicks("main.capture.total", mark - started);
            }
            if (SampleTiming.Enabled)
            {
                SampleTiming.Add("cap.commandCentres", timing.CommandCentres);
                SampleTiming.Add("cap.sources", timing.Sources);
                SampleTiming.Add("cap.signalDelay", timing.SignalDelay);
                SampleTiming.Add("cap.connectivity", timing.Connectivity);
                SampleTiming.Add("cap.pathBreak", timing.PathBreak);
            }
            return new TickJob(ut, snapshot, captures, signalDelay, connectivity, pathBreak, done)
            {
                Save = _saveOnMain,
                GameLoading = _gameLoading,
                ListedCentreIds = listedCentreIds,
                CaptureStopwatchTicks = mark - started,
                CaptureTiming = timing,
            };
        }

        /// <summary>The stopwatch ticks since <paramref name="mark"/>, which moves to now.</summary>
        private static long Lap(ref long mark)
        {
            var now = System.Diagnostics.Stopwatch.GetTimestamp();
            var elapsed = now - mark;
            mark = now;
            return elapsed;
        }

        /// <summary>Real time spent in each main-thread capture of one tick, in stopwatch ticks.</summary>
        private struct CaptureTiming
        {
            public long CommandCentres;
            public long Sources;
            public long SignalDelay;
            public long Connectivity;
            public long PathBreak;
            public (long Ticks, string? Name) SlowestSource;

            public void Record()
            {
                PerfTelemetry.RecordTicks("main.commandCentres", CommandCentres);
                PerfTelemetry.RecordTicks("main.sources", Sources);
                PerfTelemetry.RecordTicks("main.signalDelay", SignalDelay);
                PerfTelemetry.RecordTicks("main.connectivity", Connectivity);
                PerfTelemetry.RecordTicks("main.pathBreak", PathBreak);
            }

            public string Describe()
            {
                return "command centres " + Ms(CommandCentres)
                    + ", sources " + Ms(Sources) + " of which " + (SlowestSource.Name ?? "none") + " " + Ms(SlowestSource.Ticks)
                    + ", signal delay " + Ms(SignalDelay)
                    + ", connectivity " + Ms(Connectivity)
                    + ", path break " + Ms(PathBreak);
            }

            private static string Ms(long ticks) =>
                (ticks * 1000.0 / System.Diagnostics.Stopwatch.Frequency).ToString("F0", CultureInfo.InvariantCulture);
        }

        private void EnqueueTick(TickJob tick)
        {
            Interlocked.Increment(ref _ticksOutstanding);
            EnqueueJob(tick);
        }

        /// <summary>
        /// Main-thread: name the save the ticks that follow belong to, such as
        /// KSP's save folder. A tick under a different save from the last one
        /// starts a new timeline, the same reset a backward jump in UT gets, and
        /// with nothing carried over, because loading another game is not a
        /// rewind of this one. Null leaves the save unknown, which never resets.
        /// </summary>
        public void NoteSave(string? save) => _saveOnMain = save;

        private volatile string? _saveOnMain;

        /// <summary>
        /// Main-thread: the game's own UT as of this frame. The engine's clock only
        /// moves on a sampled tick, which at ordinary rates is once per UT second, so
        /// a command pressed between two ticks would otherwise be stamped as sent at
        /// the earlier one and arrive that much before its signal delay.
        /// </summary>
        public void NoteGameUt(double ut) => Volatile.Write(ref _gameUt, ut);

        private double _gameUt = double.NaN;

        /*
         * The Courier's clock otherwise moves only when a tick is processed, so a
         * delivery due a millisecond after its sample is held to the next tick, a
         * whole sample interval later. The main thread offers the game's UT every
         * physics frame; the Courier thread publishes the earliest instant anything
         * is due, and a job is queued only when the offered UT has reached it. At
         * most one such job is outstanding, and it reads the newest offered UT when
         * it runs. The clock never passes the game's own UT, so the next tick's UT
         * is never behind it and no tick reads as a rewind.
         */
        private double _nextDueUt = double.PositiveInfinity;
        private double _advanceToUt = double.NaN;
        private int _advanceQueued;

        /// <summary>
        /// Main-thread: offer the game's UT as of this frame. When a delivery or a
        /// scheduled command is due by it, the Courier's clock is advanced there
        /// without a tick, so each fires within one frame of its due time and never
        /// before it. Does nothing, and queues nothing, while nothing is due.
        /// </summary>
        public void AdvanceDue(double ut)
        {
            Volatile.Write(ref _advanceToUt, ut);
            if (ut >= Volatile.Read(ref _nextDueUt) && Interlocked.Exchange(ref _advanceQueued, 1) == 0)
            {
                EnqueueJob(new AdvanceJob());
            }
        }

        private void ProcessAdvance()
        {
            _steps.Enter("clock advance");
            Volatile.Write(ref _advanceQueued, 0);
            var ut = Volatile.Read(ref _advanceToUt);
            // While the clock owes callbacks it is not moved on: what a later instant makes due fires after the tick those belong to has finished.
            if (!double.IsNaN(ut) && !_clockBehind && !LoadAwaitsItsReset())
            {
                AdvanceClock(ut);
            }
        }

        /// <summary>
        /// How long one advance of the clock may go on firing what is due, in
        /// real seconds, before the rest is left for a later job. Set before
        /// <see cref="Start"/>.
        /// </summary>
        internal double ClockAdvanceBudgetSeconds { get; set; } = 0.1;

        /// <summary>Whether the last advance left callbacks that were already due. Courier-thread-only.</summary>
        private bool _clockBehind;

        private bool _clockCatchUpQueued;
        private long _advanceDeadline;
        private int _advanceFired;
        private Func<bool>? _mayFireAnother;

        /// <summary>
        /// Advances the Courier's clock to <paramref name="ut"/> and fires what
        /// is due, for no longer than <see cref="ClockAdvanceBudgetSeconds"/>.
        /// What is still due then stays on the clock in its order, and a job
        /// queued behind whatever is already waiting carries on with it, so
        /// one advance never keeps a subscribe or the next tick waiting for
        /// longer than the budget and one callback.
        /// </summary>
        /// <param name="whole">Fire everything due however long it takes, for a caller that reads what the advance delivered as soon as it returns.</param>
        private void AdvanceClock(double ut, bool whole = false)
        {
            /*
             * Under warp one tick can skip hours of game time, and everything
             * scheduled inside the skipped stretch is due at once. A callback
             * can cost a round trip to the game's main thread, and one that
             * schedules its successor inside the stretch fires that too, so
             * the cost of a single advance grows with the size of the skip.
             * While the Courier is inside it the game declines ticks, the next
             * tick skips more, and the stream never catches up.
             */
            var started = System.Diagnostics.Stopwatch.GetTimestamp();
            _advanceDeadline = whole
                ? long.MaxValue
                : started + (long)(ClockAdvanceBudgetSeconds * System.Diagnostics.Stopwatch.Frequency);
            _advanceFired = 0;
            try
            {
                _clock.AdvanceTo(ut, _mayFireAnother ??= MayFireAnother);
            }
            finally
            {
                _clockBehind = !(_clock.NextDueUt > _clock.Now());
                if (_clockBehind)
                {
                    var ms = (System.Diagnostics.Stopwatch.GetTimestamp() - started) * 1000.0 / System.Diagnostics.Stopwatch.Frequency;
                    LogHostLimited(
                        "the clock's advance to UT " + _clock.Now().ToString("F0", CultureInfo.InvariantCulture)
                        + " stopped after " + _advanceFired + " callbacks and " + ms.ToString("F0", CultureInfo.InvariantCulture)
                        + " ms with " + _clock.DueCount + " still due, the earliest for UT "
                        + _clock.NextDueUt.ToString("F0", CultureInfo.InvariantCulture) + "; the rest follows in later jobs",
                        "clock advance cut short");
                    if (!_clockCatchUpQueued)
                    {
                        _clockCatchUpQueued = true;
                        EnqueueJob(new CourierActionJob(CatchUpClock));
                    }
                }
            }
        }

        private bool MayFireAnother()
        {
            _advanceFired++;
            return System.Diagnostics.Stopwatch.GetTimestamp() < _advanceDeadline;
        }

        /// <summary>
        /// Courier thread: carries on with what an advance left, and once
        /// nothing is left runs what was waiting for that, in the order it
        /// arrived: the rest of the tick whose advance stopped, a dispatch's
        /// look over the delivery network, then each tick that came meanwhile.
        /// </summary>
        private void CatchUpClock()
        {
            _clockCatchUpQueued = false;
            _steps.Enter("clock advance");
            AdvanceClock(_clock.Now());
            if (_clockBehind)
            {
                return;
            }
            if (_tickAwaitingClock != null)
            {
                var tick = _tickAwaitingClock;
                _tickAwaitingClock = null;
                try
                {
                    FinishTick(tick, ref _tickAwaitingTiming);
                }
                finally
                {
                    Interlocked.Decrement(ref _ticksOutstanding);
                }
            }
            if (_settleOwedAt != null)
            {
                var owed = _settleOwedAt.Value;
                _settleOwedAt = null;
                SettleAtOnce(Math.Max(owed, _clock.Now()));
            }
            while (!_clockBehind && _tickAwaitingClock == null && _ticksBehindTheClock.Count > 0)
            {
                var next = _ticksBehindTheClock.Dequeue();
                try
                {
                    ProcessTick(next);
                }
                finally
                {
                    Interlocked.Decrement(ref _ticksOutstanding);
                }
            }
        }

        /// <summary>
        /// Test-only: blocks until the Courier has finished every tick it was
        /// handed and the clock owes nothing, for a test that ticks without
        /// waiting, as the game does. Throws <see cref="TimeoutException"/>
        /// when that takes longer than <paramref name="timeout"/>.
        /// </summary>
        internal void WaitForTicksForTests(TimeSpan timeout)
        {
            var until = System.Diagnostics.Stopwatch.StartNew();
            while (true)
            {
                var settled = false;
                using var asked = new ManualResetEventSlim(false);
                EnqueueJob(new CourierActionJob(() =>
                {
                    settled = !_clockBehind && _tickAwaitingClock == null && _ticksBehindTheClock.Count == 0 && _settleOwedAt == null;
                    asked.Set();
                }));
                var left = timeout - until.Elapsed;
                if (left <= TimeSpan.Zero || !asked.Wait(left))
                {
                    throw new TimeoutException("the Courier had not finished its ticks within " + timeout.TotalSeconds.ToString(CultureInfo.InvariantCulture) + " s");
                }
                if (settled && Volatile.Read(ref _ticksOutstanding) == 0)
                {
                    return;
                }
                Thread.Yield();
            }
        }

        /// <summary>The instant a dispatch asked for the delivery network to be looked over while the clock still owed callbacks from before it. Courier-thread-only.</summary>
        private double? _settleOwedAt;

        /// <summary>
        /// The instant a command pressed now is sent: the game's UT when the host
        /// reports it, never earlier than the clock, which a backward jump or a
        /// host that reports nothing leaves as the answer.
        /// </summary>
        private double PressUt()
        {
            var clock = _clock.Now();
            var game = Volatile.Read(ref _gameUt);
            return !double.IsNaN(game) && game > clock ? game : clock;
        }

        /// <summary>The save the current timeline belongs to, as the last tick named it. Courier-thread-only.</summary>
        private string? _timelineSave;

        /// <summary>The UT of the previous tick processed. Courier-thread-only.</summary>
        private double _lastTickUt = double.NegativeInfinity;

        /// <summary>
        /// Runs every registered <see cref="AddSampledSource"/> capture on the
        /// current (main-loop) thread: this is called from <see cref="Tick"/>/
        /// <see cref="TickAndWait"/>, which in production run on the Unity main
        /// thread inside <c>GonogoAddon.FixedUpdate</c>, so the KSP/Unity reads
        /// a capture performs happen exactly where <see cref="KspSnapshot"/>
        /// itself is built. The opaque results (or a captured exception) are
        /// bundled into the <see cref="TickJob"/> and carried to the Courier
        /// thread, where <see cref="ProcessTick"/> hands each to its handle.
        /// A capture that throws is recorded (not rethrown) so the tick still
        /// proceeds and the fail-soft attribution happens Courier-side; see
        /// <see cref="ProcessTick"/>'s capture loop and <see cref="FailSoftSampledSource"/>.
        /// A source already <see cref="SampledSource.Disabled"/> (its owner
        /// went unavailable) is skipped entirely so a broken capture stops
        /// running on the main-loop thread too, not just its handle on the
        /// Courier thread.
        /// </summary>
        private CapturedSample[]? RunCaptures(KspSnapshot? snapshot, ref CaptureTiming timing)
        {
            if (_sampledSources.Count == 0)
            {
                return null;
            }

            var captured = new List<CapturedSample>(_sampledSources.Count);
            for (var i = 0; i < _sampledSources.Count; i++)
            {
                var source = _sampledSources[i];
                if (source.Disabled)
                {
                    continue;
                }

                // Fix #3: subscription-gate the capture. A source that declared
                // the topic prefixes it produces is SKIPPED entirely (no
                // main-thread work at all) on any tick where nothing under those
                // prefixes is currently subscribed. A source with no declared
                // prefixes is never gated (original always-capture behaviour).
                // Reads the Courier-maintained _subscribedTopics mirror; never
                // _subscriptions, which is Courier-thread-only.
                if (!AnyTopicPrefixSubscribed(source.TopicPrefixes))
                {
                    continue;
                }

                var started = System.Diagnostics.Stopwatch.GetTimestamp();
                try
                {
                    captured.Add(new CapturedSample(i, source.Capture(CaptureViewFor(source.OwnerId, snapshot)), null));
                }
                catch (Exception ex)
                {
                    captured.Add(new CapturedSample(i, null, ex));
                }
                var took = System.Diagnostics.Stopwatch.GetTimestamp() - started;
                if (PerfTelemetry.Enabled)
                {
                    PerfTelemetry.RecordTicks("main.capture." + source.OwnerId, took);
                }
                SampleTiming.Add("cap." + source.OwnerId, took);
                if (took > timing.SlowestSource.Ticks)
                {
                    timing.SlowestSource = (took, source.OwnerId);
                }
            }

            return captured.Count == 0 ? null : captured.ToArray();
        }

        /// <summary>
        /// Runs the registered server-side signal-delay source (see
        /// <see cref="IUplinkHost.SetSignalDelaySource"/>) on the current
        /// (main-loop) thread: exactly where <see cref="RunCaptures"/> runs the
        /// sampled-source captures, so it may read the live elected comms backend
        /// safely. Called unconditionally every tick, not subscription-gated:
        /// the reveal gate must know the delay even when no client subscribed
        /// comms.delay. The <see cref="CommsDelay"/> (or a captured throw) is
        /// carried on the <see cref="TickJob"/> to the Courier thread, where
        /// <see cref="RefreshSignalDelayFromCapability"/> applies it before the
        /// channel loop. A source whose owner already went Unavailable (its
        /// <see cref="_signalDelaySourceDisabled"/> volatile flag is set) is
        /// skipped, same as a Disabled <see cref="SampledSource"/>. A throw is
        /// recorded (not rethrown) so the fail-soft attribution happens
        /// Courier-side: see <see cref="FailSoftSignalDelaySource"/>.
        /// </summary>
        private SignalDelayCapture CaptureSignalDelayOnMain(KspSnapshot? snapshot)
        {
            var source = _signalDelaySource;
            if (source == null || _signalDelaySourceDisabled)
            {
                return default;
            }

            try
            {
                return new SignalDelayCapture(source(snapshot), null);
            }
            catch (Exception ex)
            {
                return new SignalDelayCapture(null, ex);
            }
        }

        /// <summary>
        /// Drop-event twin of <see cref="CaptureSignalDelayOnMain"/>: runs the
        /// registered path-break source (see
        /// <see cref="IUplinkHost.SetPathBreakSource"/>) on the current
        /// (main-loop) thread with this tick's UT, so it may read the elected
        /// comms backend's hop geometry and ask its router whether a hop that
        /// left the route is still carrying. Only the resulting breaks, a node
        /// id and two doubles each, cross to the Courier thread; no live handle
        /// does.
        /// </summary>
        private PathBreakCapture CapturePathBreakOnMain(KspSnapshot? snapshot, double ut)
        {
            var source = _pathBreakSource;
            if (source == null || _pathBreakSourceDisabled)
            {
                return default;
            }

            try
            {
                return new PathBreakCapture(source(snapshot, ut), null);
            }
            catch (Exception ex)
            {
                return new PathBreakCapture(null, ex);
            }
        }

        /// <summary>
        /// Freeze-on-disconnect twin of <see cref="CaptureSignalDelayOnMain"/>:
        /// runs the registered connectivity source (see
        /// <see cref="IUplinkHost.SetConnectivitySource"/>) on the current
        /// (main-loop) thread so it may read the live elected comms backend,
        /// every tick regardless of subscription. The <c>bool?</c> (or a
        /// captured throw) is carried on the <see cref="TickJob"/> to the Courier
        /// thread, where <see cref="RefreshConnectivityFromCapability"/> applies
        /// it before the channel loop and <see cref="FlushReveal"/>. A source
        /// whose owner already went Unavailable (its volatile disabled flag set)
        /// is skipped. A throw is recorded, not rethrown.
        /// </summary>
        private ConnectivityCapture CaptureConnectivityOnMain(KspSnapshot? snapshot)
        {
            var source = _connectivitySource;
            if (source == null || _connectivitySourceDisabled)
            {
                return default;
            }

            try
            {
                return new ConnectivityCapture(source(snapshot), null);
            }
            catch (Exception ex)
            {
                return new ConnectivityCapture(null, ex);
            }
        }

        /// <summary>
        /// Main-loop-thread subscription check for a <see cref="SampledSource"/>'s
        /// declared topic prefixes (Fix #3). An empty prefix set means the source
        /// opted out of gating: always "subscribed" (original always-capture
        /// behaviour). Otherwise returns true iff at least one currently-subscribed
        /// topic starts with one of the prefixes. Reads only the thread-safe
        /// <see cref="_subscribedTopics"/> mirror, never the Courier-owned
        /// <see cref="_subscriptions"/>.
        /// </summary>
        private bool AnyTopicPrefixSubscribed(string[] prefixes)
        {
            if (prefixes.Length == 0)
            {
                return true;
            }

            for (var i = 0; i < prefixes.Length; i++)
            {
                if (AnySubscribedTopicStartsWith(prefixes[i]))
                {
                    return true;
                }
            }
            return false;
        }

        /// <summary>
        /// <see cref="IUplinkHost.IsAnyTopicSubscribed"/>: the public,
        /// single-prefix form of <see cref="AnyTopicPrefixSubscribed"/>. Reads
        /// only the thread-safe <see cref="_subscribedTopics"/> mirror, so it is
        /// callable from any thread (the kOS Uplink calls it from the KSP main
        /// thread, inside kOS's <c>PRINT</c>).
        /// </summary>
        public bool IsAnyTopicSubscribed(string topicPrefix)
        {
            if (string.IsNullOrEmpty(topicPrefix))
            {
                return false;
            }

            return AnySubscribedTopicStartsWith(topicPrefix);
        }

        /// <summary>
        /// Push a payload directly to <paramref name="topic"/> (obtained via
        /// <see cref="Publisher"/>): the event-driven counterpart to
        /// <see cref="Tick"/>'s pull-style mapping. Goes through the same
        /// per-channel Decide/Record processing as a Tick-driven channel.
        /// </summary>
        internal void Publish(string topic, object? payload, double ut) => Publish(new PublishJob(topic, payload, ut));

        /// <summary>As <see cref="Publish(string, object?, double)"/>, said by the craft <paramref name="vesselId"/> over its own link: see <see cref="ICraftSaidPublisher"/>.</summary>
        internal void PublishSaidBy(string topic, string vesselId, object? payload, double ut) => Publish(new PublishJob(topic, payload, ut, vesselId));

        private void Publish(PublishJob job)
        {
            if (_handlePublishes != null && Thread.CurrentThread == _courierThread)
            {
                _handlePublishes.Add(job);
                return;
            }
            EnqueueJob(job);
        }

        internal bool IsSubscribedForTests(string topic) => _subscriptions.IsSubscribed(topic);

        /// <summary>
        /// Says a value of a TrueNow channel where no tick runs to carry it, as
        /// at the main menu: it is stamped with the clock's own moment and sent
        /// at once. It is kept whether or not anything reads the Topic, so a
        /// screen that subscribes afterwards is given it and not the value
        /// before it, and a load in progress does not hold it. Callable from any
        /// thread. Offering an unchanged value again sends nothing new.
        /// </summary>
        public void SayWithNoTick(string topic, object? payload) => EnqueueJob(new CourierActionJob(() =>
        {
            _heldUntilWorldStands.Remove(topic);
            var ut = _clock.Now();
            ProcessPublish(new PublishJob(topic, payload, ut) { WithNoTick = true }, ut);
            // What was just recorded is due at this same moment, and the clock hands over what is due only when it is advanced: a tick does that, so with none this does.
            if (!_clockBehind)
            {
                AdvanceClock(ut);
            }
        }));

        /// <summary>
        /// Courier-thread-only: the publishes sampled-source handles make while
        /// <see cref="ProcessTick"/> runs them, or null outside that phase. They
        /// are processed later in the same tick, just before the reveal flush, so
        /// a notice a handle decides from this tick's capture reaches the wire
        /// with this tick's samples. Queued as an ordinary job instead, it would
        /// be processed after this tick's clock advance and delivered only at the
        /// next one.
        /// </summary>
        private List<PublishJob>? _handlePublishes;

        /// <summary>
        /// Test-only deterministic variant of <see cref="Tick"/>: blocks until the
        /// Courier thread finishes processing this tick. Throws
        /// <see cref="TimeoutException"/> when it does not finish within
        /// <paramref name="timeout"/>, so a wedged Courier, a tick that threw
        /// before completing, or an engine that was never started fails the
        /// caller instead of reading as a tick that ran.
        /// </summary>
        internal void TickAndWait(double ut, KspSnapshot? snapshot, TimeSpan timeout)
        {
            var barrier = new ManualResetEventSlim(false);
            EnqueueTick(CaptureTick(ut, snapshot, barrier));
            if (!barrier.Wait(timeout))
            {
                throw new TimeoutException(
                    "TickAndWait(ut=" + ut.ToString("R", System.Globalization.CultureInfo.InvariantCulture)
                    + ") did not complete within " + timeout.TotalMilliseconds.ToString(System.Globalization.CultureInfo.InvariantCulture) + " ms");
            }
        }

        /// <summary>
        /// Dispatch a command by name. If the contract declares it instant
        /// (<see cref="SitrepCommandAttribute.Delay"/> is
        /// <see cref="DelayRole.TrueNow"/>: a scene
        /// change, a meta-game control, a presentation choice), the handler runs
        /// and <paramref name="onResult"/> fires on the same job-processing
        /// step, with no Courier delay at all. Otherwise it rides
        /// <see cref="Courier.DispatchCommand"/>'s normal uplink/downlink delay,
        /// resolving only once <see cref="Tick"/> advances the clock far enough.
        /// See <see cref="ResolveCommandDelay"/> for where the answer comes from.
        /// </summary>
        public void DispatchCommand(string command, object? args, string vantage, Action<object?> onResult, string label = "", string topic = "", Action<FaultCode, string>? onRefused = null, Action<double?>? onAccepted = null, Action<string>? onMalformed = null, string clientRequestId = "", string? sessionId = null, Action<double?, double?, double?, string?>? onAcceptedHeld = null) =>
            EnqueueJob(MakeDispatchJob(command, args, vantage, onResult, label, topic, onRefused, onAccepted, onMalformed, clientRequestId, sessionId, onAcceptedHeld));

        private static DispatchCommandJob MakeDispatchJob(string command, object? args, string vantage, Action<object?> onResult, string label = "", string topic = "", Action<FaultCode, string>? onRefused = null, Action<double?>? onAccepted = null, Action<string>? onMalformed = null, string clientRequestId = "", string? sessionId = null, Action<double?, double?, double?, string?>? onAcceptedHeld = null) =>
            new DispatchCommandJob(command, args, vantage, onResult, null, label, topic, onRefused, onAccepted, onMalformed, clientRequestId, sessionId) { OnAcceptedHeld = onAcceptedHeld };

        /// <summary>
        /// Test-only deterministic variant of <see cref="DispatchCommand"/>: blocks
        /// until the Courier thread has processed the dispatch (not until the
        /// command resolves, which may be delayed). Throws
        /// <see cref="TimeoutException"/> when the dispatch is not processed within
        /// <paramref name="timeout"/>.
        /// </summary>
        internal void DispatchCommandAndWait(string command, object? args, string vantage, Action<object?> onResult, TimeSpan timeout, string label = "", string topic = "", Action<FaultCode, string>? onRefused = null, Action<double?>? onAccepted = null, Action<string>? onMalformed = null, string clientRequestId = "", string? sessionId = null, Action<string>? onWarned = null, string? seenVesselId = null)
        {
            var barrier = new ManualResetEventSlim(false);
            EnqueueJob(new DispatchCommandJob(command, args, vantage, onResult, barrier, label, topic, onRefused, onAccepted, onMalformed, clientRequestId, sessionId) { OnWarned = onWarned, SeenVesselId = seenVesselId });
            if (!barrier.Wait(timeout))
            {
                throw new TimeoutException(
                    "DispatchCommandAndWait(command=\"" + command + "\", vantage=\"" + vantage + "\") was not processed within "
                    + timeout.TotalMilliseconds.ToString(System.Globalization.CultureInfo.InvariantCulture) + " ms");
            }
        }

        /// <summary>
        /// Test-only: whether any connected session still has a frame queued for
        /// its socket. A lossy-latest topic keeps only its newest frame while the
        /// pump has not drained, so a test that ticks faster than the pump runs
        /// loses the intermediate readings it then asserts on.
        /// </summary>
        internal bool AnySessionHasQueuedFrames() => _sessions.Values.Any(session => session.Outbox.HasQueuedFrames);

        /// <summary>
        /// Test-only: while held, every connection's outbox sends its reliable lane and leaves
        /// its lossy-latest frames coalescing, as a busy socket does, so a test can stage a tick
        /// that delivers two frames of one topic and read what the client is sent of them.
        /// </summary>
        internal void HoldLatestFrames(bool held)
        {
            foreach (var session in _sessions.Values)
            {
                session.Outbox.HoldLatestFrames(held);
            }
        }

        /// <summary>Test-only visibility into one topic's emission counters; see <c>GonogoBodiesServer.BodiesEmitterCounters</c>'s equivalent doc comment for why tests need this rather than inferring it from wire silence.</summary>
        internal EmissionCounters ChannelCounters(string topic) => _emitter.CountersFor(topic);

        /// <summary>
        /// Test-only: how long the <see cref="ChannelsTopic"/> roster may be
        /// served from cache. Call before <see cref="Start"/>, so the write
        /// lands under the same single-writer-before-start rule registration
        /// does and never races the Courier thread's read of it.
        ///
        /// <para>A seam rather than a slower test. The production value is a
        /// wall clock (see <see cref="ChannelCounterIntervalSec"/>) because the
        /// cost it paces is wall-clock cost, and a test that proved a counter
        /// had moved by sleeping five seconds per assertion would trade a
        /// readable suite for nothing: the throttle is not what the counters are
        /// for.</para>
        /// </summary>
        internal void SetChannelCounterIntervalForTests(double seconds) => _channelCounterIntervalSec = seconds;

        /// <summary>
        /// Test-only: the engine's real clock, in monotonic seconds, for a test
        /// that drives UT fast while controlling how much wall-clock time the
        /// ticks span. Call before <see cref="Start"/>, under the same
        /// single-writer-before-start rule as the seam above.
        /// </summary>
        internal void SetRealClockForTests(Func<double> nowRealSec) => _nowRealSec = nowRealSec;

        /// <summary>
        /// Test-only visibility into the outer (<see cref="SubscriptionRegistry"/>)
        /// gate's current subscriber count for a topic, used to prove a
        /// subscribe/unsubscribe/disconnect sequence never leaves an
        /// orphaned count behind. Deliberately not part
        /// of <see cref="IUplinkHost"/>: it wraps <c>_subscriptions</c>,
        /// which (per that field's own doc comment) must never be read
        /// off the Courier thread. Promoting it to a public
        /// <c>IUplinkHost</c> member so a main-thread caller like
        /// <c>KosTerminalManager.Poll</c> can read it directly is therefore
        /// wrong twice over: a main-thread read of Courier-owned state, and a
        /// reseed signal that only samples the aggregate once per poll.
        /// <see cref="IDynamicChannelSource.OnSubscribed"/> is the supported
        /// route for that need, a thread-safe per-subscription-transition push
        /// rather than a cross-thread pull.
        /// </summary>
        internal int SubscriberCountFor(string topic) => _subscriptions.SubscriberCount(topic);

        // Courier domain (the dedicated Courier thread)

        private void CourierLoop()
        {
            CourierSteps.Bind(_steps);
            while (true)
            {
                _jobSignal.Wait(JobPollInterval);
                _hostRecord?.Expire();
                WatchHeldForLoad();
                SayPlayingModeTimeline();
                EndEnteredModeWithLastScreen();

                while (_jobs.TryDequeue(out var job))
                {
                    BeginJob(job);
                    // Outer safety net (CRITICAL-2): the per-channel
                    // (ProcessTick's channel loop) and per-command
                    // (InvokeCommandHandler) fail-soft above already catch
                    // the specific, expected failure shapes and attribute
                    // them to the right uplink. This try/catch is the
                    // backstop for anything else that still manages to
                    // throw here (a bug in subscribe/unsubscribe/disconnect
                    // bookkeeping, say): the Courier thread must NEVER die:
                    // a dead Courier thread wedges the WHOLE engine (every
                    // subscriber, every channel, every command), permanently,
                    // which is strictly worse than dropping one bad job.
                    try
                    {
                        switch (job)
                        {
                            case StopJob:
                                return;
                            case TickJob tick:
                                try
                                {
                                    ProcessTick(tick);
                                }
                                finally
                                {
                                    Interlocked.Decrement(ref _ticksOutstanding);
                                }
                                break;
                            case AdvanceJob:
                                ProcessAdvance();
                                break;
                            case PublishJob publish:
                                ProcessPublish(publish);
                                break;
                            case CourierActionJob action:
                                action.Run();
                                break;
                            case DispatchCommandJob dispatch:
                                ProcessDispatchCommand(dispatch);
                                break;
                            case DispatchGroupJob group:
                                ProcessDispatchGroup(group);
                                break;
                            case SubscribeJob subscribe:
                                ProcessSubscribe(subscribe.Session, subscribe.Topic);
                                break;
                            case UnsubscribeJob unsubscribe:
                                ProcessUnsubscribe(unsubscribe.Session, unsubscribe.Topic);
                                break;
                            case StandingSubscriptionJob standing:
                                ProcessStandingSubscription(standing);
                                break;
                            case DisconnectJob disconnect:
                                ProcessDisconnect(disconnect.Session);
                                break;
                            case ClaimJob claim:
                                ProcessClaim(claim.Session, claim.RequestIds);
                                break;
                            case SetRateJob setRate:
                                ProcessSetRate(setRate.Session, setRate.Topic, setRate.Tier);
                                break;
                            case CapRateJob capRate:
                                ProcessCapRate(capRate.Session, capRate.Tier, capRate.SamplesPerSecond);
                                break;
                            case FreshConnectionVantageMovedJob:
                                ProcessFreshConnectionVantageMoved((FreshConnectionVantageMovedJob)job);
                                break;
                            case FollowsActiveCraftJob follows:
                                ResubscribeAll(follows.Session);
                                break;
                            case KeepJob keep:
                                keep.Kept.Keep(keep.SubTopic, keep.Payload);
                                break;
                        }
                    }
                    catch (Exception ex)
                    {
                        ReportCourierJobThrow(job, ex);
                    }
                    EndJob();
                    Volatile.Write(ref _nextDueUt, _clock.NextDueUt);
                }
            }
        }

        /// <summary>
        /// A job the Courier loop caught throwing. A dispatch is refused aloud
        /// to the request that sent it; any other job is reported throttled,
        /// since a broken tick would otherwise report once a tick.
        /// </summary>
        private void ReportCourierJobThrow(IEngineJob job, Exception ex)
        {
            if (job is DispatchCommandJob dispatch)
            {
                LogHostFault("dispatch of \"" + dispatch.Command + "\" threw", ex);
                FailDispatch(dispatch, ex);
                return;
            }
            if (job is DispatchGroupJob group)
            {
                LogHostFault("dispatch of group \"" + group.GroupId + "\" threw", ex);
                FailGroup(group, ex);
                return;
            }
            if (++_courierJobThrows == 1 || _courierJobThrows % 300 == 0)
            {
                LogHostFault("Courier job " + job.GetType().Name + " threw (" + _courierJobThrows + " so far)", ex);
            }
        }

        // Server-side reveal gate (spec §4 / §7.3 Steps 1–3), Courier-thread-only

        /// <summary>
        /// Latch the withdrawal of the active vessel's topics when a publish
        /// announces a recovery, whether or not anything subscribes to the
        /// announcement itself.
        /// </summary>
        private void NoteRecoveryAnnounced(PublishJob publish)
        {
            if (publish.Topic != Sitrep.Host.Flight.FlightTopics.EndedTopic || !IsRecoveryNews(publish.Topic, publish.Payload))
            {
                return;
            }
            _recoveryWithdrawalPending = true;
            if (_departedCraft != null)
            {
                // The craft left before its recovery was announced, so its withdrawal is on its way at the craft's delay. The ground made this one itself.
                _departedCraft = null;
                ForgetLossesOnTheirWayHome();
                ForgetTheLossFollowersWereTold();
                WithdrawTheCraftSwitchedAwayFrom(_clock.Now(), leftFlight: true);
            }
        }

        /// <summary>
        /// Records the withdrawal of an active vessel topic straight through the
        /// freeze while a recovery's scene change is pending. A recovery is a
        /// scene change: the craft is gone from the active vessel's topics
        /// whatever its link was doing, since the withdrawal is the ground's own,
        /// not the craft's to send. Returns whether the sample was handled.
        /// </summary>
        private bool TryWithdrawAfterRecovery(string topic, object? value, double ut)
        {
            if (!_recoveryWithdrawalPending || NodeFor(topic) != NodeId)
            {
                return false;
            }

            if (value != null)
            {
                if (topic == VesselViewProvider.IdentityTopic)
                {
                    _recoveryWithdrawalPending = false;
                }
                return false;
            }

            if (!_channelDeclarations.TryGetValue(topic, out var withdrawn) || withdrawn.Delay != DelayRole.Delayed)
            {
                return false;
            }

            RecordThrough(topic, value, ut, ExemptStampFor(topic));
            return true;
        }

        /*
         * Set when a recovery is announced and cleared when the next active
         * vessel's identity arrives: while set, the active vessel's Delayed
         * topics are withdrawn straight through the freeze. Courier-thread-only.
         */
        private bool _recoveryWithdrawalPending;

        /// <summary>
        /// Route one emit decision through the reveal gate, the single funnel
        /// every <see cref="Courier.Record"/> now goes through, replacing the
        /// bare Record calls in <see cref="ProcessTick"/>/<see cref="ProcessPublish"/>.
        /// Snoops <c>comms.delay</c> to keep the gate's delay value current
        /// (§7.3 Step 2). A TrueNow / zero-delay channel is recorded live,
        /// inline, exactly as before the gate existed, so with signal delay
        /// disabled (delay 0) every channel takes this path and the wire is
        /// byte-identical to the pre-gate LAN behaviour. A Delayed channel with
        /// a positive delay is buffered until <see cref="FlushReveal"/>'s
        /// horizon reaches its UT.
        /// </summary>
        /// <param name="stampedAtPublish">True for an explicit publish of a fact its producer stamped before the processing instant, which can be processed after the craft's link has gone: the freeze gate then asks whether the link was up at that instant. A tick-driven sample is taken in the tick that reads the link, so it is judged by the link as it stands.</param>
        private void Emit(string topic, object? value, double ut, bool stampedAtPublish = false)
        {
            if (topic == CommsDelayTopic)
            {
                // Redundant with RefreshSignalDelayFromCapability (which is the
                // authoritative, subscription-independent source: see its doc
                // comment): kept as a cheap belt-and-braces snoop for a
                // comms.delay value pushed through Emit outside the pull-channel
                // path. Harmless duplicate; never the sole source anymore.
                CaptureSignalDelay(value);
            }

            if (IsFreezeExempt(topic))
            {
                if (TryHoldUntimed(topic, value, ut))
                {
                    return;
                }
                // Not held through a blackout. The ledger times it, one row per
                // vantage, so it lands at each centre one of that centre's own
                // light-times after the instant it describes.
                RecordThrough(topic, value, ut, ExemptStampFor(topic));
                RecordLinkUpForOwnSeat(topic, value, ut);
                return;
            }

            if (IsRecoveryNews(topic, value) || IsRevertedEnd(topic, value))
            {
                // A recovery is done at a centre and a rewind is the game's own, so
                // the news comes from the ground and no craft link carries or
                // withholds it.
                RecordThrough(topic, value, ut, ExemptStampFor(topic));
                return;
            }

            if (TryWithdrawAfterRecovery(topic, value, ut))
            {
                return;
            }

            if (TryHoldUntimed(topic, value, ut))
            {
                return;
            }

            var delay = RevealDelayFor(topic, stampedAtPublish ? ut : (double?)null);
            if (delay <= 0.0)
            {
                RecordThrough(topic, value, ut, MeasuredStampFor(topic, ut) ?? StampForNoCraft(topic, value));
                return;
            }

            // An infinite horizon is the in-blackout case (see RevealDelayFor):
            // this sample is one the subject took while out of contact, so what
            // happens to it is the recorder's decision, not the reveal window's.
            if (double.IsInfinity(delay))
            {
                if (!IsRecordable(topic))
                {
                    // Never aboard the craft, so there is nothing to have
                    // recorded it. Dropped, and the hole stated rather than
                    // closed silently: the next sample to reach the ground
                    // carries the span back to the last one that did.
                    OpenGap(topic);
                    return;
                }

                var sampleId = _courier.ClaimSampleId(NodeFor(topic));
                var readAboardBy = RecordForOwnSeat(topic, value, ut, sampleId);
                if (IsUnpowered(NodeFor(topic)))
                {
                    // A craft with no charge records nothing, so its dark window comes back as a gap.
                    OpenGap(topic);
                    return;
                }
                if (_channelDeclarations.TryGetValue(topic, out var held) && held.Kind == SampleKind.Event)
                {
                    LogLimitedPerTopic("held ", topic, "held " + topic + " at UT " + ut.ToString("F1", System.Globalization.CultureInfo.InvariantCulture)
                        + ": " + NodeFor(topic) + " is out of contact, so it reaches no centre until a link returns");
                }
                Hold(topic, value, ut, sampleId, readAboardBy);
                return;
            }

            BufferFor(topic).Add(new BufferedReveal(ut, value, delay));
        }

        private volatile HashSet<string> _unpoweredCraft = new HashSet<string>(StringComparer.Ordinal);

        /// <inheritdoc/>
        public void SetUnpoweredCraft(IReadOnlyCollection<string> craftIds) =>
            _unpoweredCraft = new HashSet<string>(craftIds, StringComparer.Ordinal);

        /// <summary>Whether the craft <paramref name="node"/> stands for has no electric charge to run its radio.</summary>
        private bool IsUnpowered(string node) =>
            CraftIdFor(node) is string craft && _unpoweredCraft.Contains(craft);

        /// <summary>
        /// A sample the craft took while its link is down reaches no centre, but the
        /// crew aboard are not at one: the seat that commands the craft is the craft's
        /// own vantage, no distance from it, and reads what the craft says as it says
        /// it. So the sample is recorded for that vantage alone, at no delay, while
        /// the held copy still waits for a link to carry it to everyone else.
        /// </summary>
        /// <param name="sampleId">The id the held copy of the sample carries too, or null for a sample the seat alone is given.</param>
        /// <returns>The vantage it was recorded for, or null when the craft seats nobody for this topic.</returns>
        private string? RecordForOwnSeat(string topic, object? value, double ut, long? sampleId = null)
        {
            if (!IsRecordable(topic))
            {
                return null;
            }
            /*
             * The tick's snapshot names its craft before the engine notes it as the
             * loaded one, which is late for the first tick after a load or a switch.
             */
            var seat = _laneCraftThisTick != null ? "vessel:" + _laneCraftThisTick : _activeCraftLoaded ? _activeCraftId : null;
            if (seat == null
                || !(string.Equals(NodeFor(topic), NodeId, StringComparison.Ordinal) || IsLaneOfSeat(topic, seat)))
            {
                return null;
            }
            _courier.Record(
                NodeFor(topic),
                topic,
                value,
                ut,
                DeliveryFor(topic),
                IsKeyframeFor(topic, value),
                null,
                DelayStamp.DeliveredTo(seat, 0.0, seat, readAboardBy: sampleId == null ? null : seat),
                sampleId);
            return seat;
        }

        /// <summary>
        /// The crew aboard a craft are never cut off from it, so at the craft's own
        /// vantage <c>comms.link</c> reads connected whatever the link to a centre
        /// is doing. A connected sample goes to that vantage alone, recorded after
        /// the real one at the same instant so it is the newest the seat reads;
        /// every other vantage skips it and reads the outage. The sample carries
        /// <see cref="CommsLink.RouteHome"/> false, the one place the seat can read
        /// that the craft has no route to a command centre.
        /// </summary>
        private void RecordLinkUpForOwnSeat(string topic, object? value, double ut)
        {
            var linkTopic = topic == ConnectivityMetaTopic
                || (TryReadLane(topic, out _, out var kept) && kept == ConnectivityMetaTopic);
            if (!linkTopic || value is not CommsLink { Connected: false } down)
            {
                return;
            }
            RecordForOwnSeat(topic, new CommsLink { Connected = true, RouteHome = false, Meta = down.Meta }, ut);
        }

        /// <summary>
        /// The rows a Delayed fact on the active vessel's node is sent under when
        /// it describes a moment the craft could still be measured, though the
        /// craft has gone since: the rows from the last tick that measured a
        /// path. Null for everything else, which the ledger as it stands times.
        /// </summary>
        internal DelayStamp? MeasuredStampFor(string topic, double ut)
        {
            if (_lastMeasuredStamp == null
                || _unmeasuredSinceUt is not double since
                || ut > since
                || NodeFor(topic) != NodeId)
            {
                return null;
            }
            return _channelDeclarations.TryGetValue(topic, out var declaration) && declaration.Delay == DelayRole.Delayed
                ? _lastMeasuredStamp
                : null;
        }

        /// <summary>
        /// The rows an active craft's topic says it holds nothing under while the
        /// game has no active vessel: those of the craft's last measured path. The
        /// ledger reads 0 with no craft to measure, and an absence sent under that
        /// would reach a command centre ahead of the craft's own last readings.
        /// Null for a value, and while a craft is active.
        /// </summary>
        private DelayStamp? StampForNoCraft(string topic, object? value)
        {
            if (value != null || _laneCraftThisTick != null || _recoveryWithdrawalPending)
            {
                return null;
            }
            var stamp = _departedCraft?.Stamp ?? (_craftLeftFor == null ? _lastMeasuredStamp : null);
            return stamp != null
                && _channelDeclarations.TryGetValue(topic, out var declaration)
                && IsActiveCraftTopic(topic, declaration)
                    ? stamp
                    : null;
        }

        /// <summary>
        /// Remember the active vessel node's rows while its path can be
        /// measured, and the first tick it cannot. Runs after the ledger is
        /// written, so what is kept is what this tick's samples go out under.
        /// A source that gave no answer at all leaves both untouched.
        /// </summary>
        private void NoteActivePathMeasurement(TickJob tick)
        {
            var delay = tick.SignalDelay.Value;
            if (delay == null)
            {
                return;
            }

            if (delay.OneWaySeconds != null)
            {
                _lastMeasuredStamp = _network.StampFor(NodeId);
                _unmeasuredSinceUt = null;
                return;
            }

            if (_unmeasuredSinceUt == null && _lastMeasuredStamp != null)
            {
                _unmeasuredSinceUt = tick.Ut;
            }
        }

        /// <summary>
        /// Records a sample a craft said over its own link, under the delays
        /// that link last had to each centre, whatever the flown craft's link is
        /// doing. A craft no centre could hear when it said it tells the crew
        /// aboard it, and hands news said once to a relay it had a link to. With
        /// no such link it reaches no centre, and since it may never have a link
        /// again the sample is not held for it.
        /// A craft whose link this host has never measured (it carries no radio,
        /// or nothing here records craft) says it as the flown craft would.
        /// </summary>
        private void EmitSaidBy(string topic, string vesselId, object? value, double ut, bool stampedAtPublish)
        {
            if (!_craftMeasured.Contains(vesselId))
            {
                if (!SubjectConnected(NodeId) && !(stampedAtPublish && ConnectivityAt(NodeId, ut)))
                {
                    TellItsCrewAlone(topic, vesselId, value, ut);
                }
                Emit(topic, value, ut, stampedAtPublish);
                return;
            }
            var stamp = CraftSaysUnder(vesselId);
            if (stamp == null)
            {
                TellItsCrewAlone(topic, vesselId, value, ut);
                if (HandToARelay(topic, vesselId, value, ut))
                {
                    return;
                }
                LogLimitedPerTopic("dropped ", topic, "dropped " + topic + " said by " + vesselId + " at UT " + ut.ToString("F1", System.Globalization.CultureInfo.InvariantCulture)
                    + ": the craft had no route to any centre when it said it, and no relay that could carry it");
                return;
            }
            RecordThrough(topic, value, ut, stamp, vesselId);
        }

        /// <summary>
        /// Records what a craft with no route said of itself for the pilot flying it, who has no
        /// delay to it, and for no centre. A pilot whose craft is gone reads from
        /// <see cref="MetaVantage"/> until another is flown. Does nothing for any craft but the
        /// one flown last.
        /// </summary>
        private void TellItsCrewAlone(string topic, string vesselId, object? value, double ut)
        {
            if (_lastActiveVesselId == null || !SameCraft(vesselId, _lastActiveVesselId))
            {
                return;
            }
            var seat = VesselCentrePrefix + _lastActiveVesselId;
            _courier.Record(
                NodeFor(topic), topic, value, ut, DeliveryFor(topic), IsKeyframeFor(topic, value), null,
                DelayStamp.DeliveredTo(seat, 0.0, seat).AlsoDeliveredTo(MetaVantage, 0.0));
        }

        /// <summary>
        /// Whether <paramref name="topic"/> names the craft the game flies or the others it offers.
        /// Every centre is told at once, so it is read from the screen's own vantage with each sample
        /// stamped at no delay, except after the game moves to a craft that came apart from the one
        /// flown: see <see cref="_brokenFrom"/>.
        /// </summary>
        private static bool SaysWhatTheGameFlies(string topic) =>
            topic == SystemViewProvider.ActiveVesselTopic || topic == SystemViewProvider.SwitchableVesselsTopic;

        /// <summary>
        /// Courier thread, at a switch and before the last craft's measured delay is forgotten:
        /// whether the game moved to <paramref name="activeVesselId"/> because it came apart from
        /// that craft, which is news from the craft and not a choice made on the ground.
        /// </summary>
        private void NoteCameApart(TickJob tick, string activeVesselId)
        {
            var from = SystemViewProvider.TryGetCameApartFrom(tick.Snapshot);
            _brokenFrom = from != null && SameCraft(from, _lastActiveVesselId!) && _lastMeasuredStamp != null
                ? new DepartedCraft(
                    _lastActiveVesselId!,
                    InstantBefore(tick.Ut),
                    // Whoever rides the new half was there.
                    _lastMeasuredStamp.With("vessel:" + activeVesselId, 0.0))
                : null;
        }

        /// <summary>
        /// Hand one sample to the Courier, carrying whatever
        /// <see cref="Meta.GapSinceUt"/> is owed on this topic and remembering
        /// its UT as the record's new right-hand edge. The single funnel every
        /// non-replayed <see cref="Courier.Record"/> from this class goes through,
        /// so a topic cannot deliver a sample and forget it delivered one.
        /// </summary>
        private void RecordThrough(string topic, object? value, double ut, DelayStamp? sentUnder = null, string? saidBy = null)
        {
            double? gap = null;
            if (_pendingGapSinceUt.TryGetValue(topic, out var gapSince))
            {
                gap = gapSince;
                _pendingGapSinceUt.Remove(topic);
            }
            _lastRecordedUt[topic] = ut;
            if (SaysWhatTheGameFlies(topic))
            {
                sentUnder = _brokenFrom is { } broken && ut < broken.WithdrawnUt + broken.Stamp.LongestSeconds()
                    ? broken.Stamp
                    : new DelayStamp(0.0);
            }
            NoteFirstReading(topic, value, ut, sentUnder);
            KeepNewsInFlight(topic, value, ut, sentUnder, saidBy);
            _courier.Record(NodeFor(topic), topic, value, ut, DeliveryFor(topic), IsKeyframeFor(topic, value), gap, sentUnder, gapReadAt: _seatSwitchedFrom);
        }

        /// <summary>
        /// Note that <paramref name="topic"/>'s record now has a hole, running
        /// back to the last sample the ground actually received. Idempotent
        /// within one run of drops: the hole's left-hand edge does not move as it
        /// widens, only its right, and the right is whichever sample eventually
        /// carries the gap out.
        /// </summary>
        private void OpenGap(string topic)
        {
            if (_pendingGapSinceUt.ContainsKey(topic))
            {
                return;
            }
            if (_lastRecordedUt.TryGetValue(topic, out var lastUt))
            {
                _pendingGapSinceUt[topic] = lastUt;
            }
            // No entry means nothing has EVER been delivered on this topic, so
            // there is no known-good edge for a gap to run back to and the
            // client's "resyncing" (never heard from) is already the honest
            // reading. A fabricated edge would claim data was lost that the
            // ground was never going to have.
        }

        private List<BufferedReveal> BufferFor(string topic)
        {
            if (!_revealBuffer.TryGetValue(topic, out var list))
            {
                list = new List<BufferedReveal>();
                _revealBuffer[topic] = list;
            }
            return list;
        }

        /// <summary>
        /// Whether <paramref name="topic"/>'s samples are held through a loss of
        /// signal and replayed on reacquisition: see
        /// <see cref="ChannelDeclaration.Recordable"/>. An undeclared topic
        /// records, matching that property's own default, so an engine-owned or
        /// dynamically-published topic is never silently dropped by omission.
        /// </summary>
        private bool IsRecordable(string topic) =>
            !_channelDeclarations.TryGetValue(topic, out var declaration) || declaration.Recordable;

        /// <summary>
        /// Whether <paramref name="value"/> is a self-contained "keyframe"
        /// baseline for <paramref name="topic"/>'s cursor-relative diff
        /// stream: see <see cref="ChannelDeclaration.IsKeyframe"/> and
        /// <see cref="Sitrep.Core.Courier"/>'s sticky-keyframe cache. Fail-soft:
        /// an undeclared topic or a throwing predicate (uplink-authored code,
        /// same discipline as every other Decide/map call in this class) is
        /// treated as "not a keyframe": never worse than before this hook
        /// existed, and never a reason to fail the Record call it gates.
        /// </summary>
        private bool IsKeyframeFor(string topic, object? value)
        {
            if (!_channelDeclarations.TryGetValue(topic, out var declaration) || declaration.IsKeyframe == null)
            {
                return false;
            }
            try
            {
                return declaration.IsKeyframe(value);
            }
            catch (Exception ex)
            {
                LogHostLimited("IsKeyframe predicate for \"" + topic + "\" threw (treated as not-a-keyframe): " + SafeExceptionMessage(ex), "IsKeyframe:" + topic);
                return false;
            }
        }

        /// <summary>
        /// The declared <see cref="Delivery"/> lane for <paramref name="topic"/>,
        /// threaded into <see cref="Courier.Record"/> so a
        /// <see cref="Delivery.ReliableOrdered"/> channel (the kOS terminal's
        /// ordered-diff stream) forwards every recorded sample in order instead
        /// of the state-topic re-read that coalesces same-<c>ValidAt</c> frames.
        /// Fail-soft to <see cref="Delivery.LossyLatest"/> (the historical
        /// behaviour) for any topic with no declaration, every real Record
        /// call site has one (it went through <see cref="ProcessPublish"/>/a
        /// declared source), but the default keeps state topics on the exact
        /// path they used before this gate existed.
        /// </summary>
        private Delivery DeliveryFor(string topic)
        {
            return _channelDeclarations.TryGetValue(topic, out var decl)
                ? decl.Delivery
                : Delivery.LossyLatest;
        }

        /// <summary>
        /// The reveal-horizon delay (seconds) for <paramref name="topic"/>: 0
        /// for a <see cref="DelayRole.TrueNow"/> channel and for a freeze-exempt
        /// report, +Inf while the subject is dark, and 0 for an ordinary
        /// connected Delayed channel. The ledger applies the signal delay in every
        /// finite case.
        ///
        /// <para><c>comms.delay</c> carries no special case here and no longer
        /// needs one. It is an ordinary Delayed readout: what defines the delay
        /// for every other channel is the ledger (<c>INetwork.DelayTo</c>),
        /// which <see cref="CaptureSignalDelay"/> and the per-vessel/per-centre
        /// writes fill from the ungated capture pass, never from a subscription
        /// to this topic. Gating the readout therefore cannot gate the gate.</para>
        ///
        /// <para>Fail-soft: a non-finite or negative delay collapses to 0
        /// (reveal live; never worse than today).</para>
        /// </summary>
        private double RevealDelayFor(string topic, double? stampedUt = null)
        {
            if (_channelDeclarations.TryGetValue(topic, out var decl) && decl.Delay == DelayRole.TrueNow)
            {
                return 0.0;
            }

            // A freeze-exempt report is not held by this gate at all: it reports
            // the blackout, so it crosses during one, and what times it is the
            // ledger (see Emit and ExemptStampFor).
            if (IsFreezeExempt(topic))
            {
                return 0.0;
            }

            // Freeze-on-disconnect: a down control link means nothing new can
            // reach KSC, so a Delayed channel is withheld as if the reveal
            // horizon were infinitely far off, Emit buffers it (Inf is not
            // ≤ 0) and FlushReveal never matures it (Ut ≤ now − Inf is always
            // false), so it stays frozen at last-known until the link returns
            // (on reacquisition the held recording is REPLAYED, see
            // ReplayInBlackoutBacklog; it used to be dropped).
            // Critically this fires even when _signalDelaySeconds is 0 (the
            // disconnect case: no path means SignalDelay None means 0), which
            // is exactly where a gate keyed on delay MAGNITUDE alone would
            // reveal live. The freeze is per-subject: a fleet.<guid> topic
            // freezes on ITS OWN vessel's link, and every non-fleet topic plus
            // the active vessel key by "system", which for a single-vessel
            // program is the same answer a single global bool gives.
            var node = NodeFor(topic);
            if (!SubjectConnected(node) && !(stampedUt.HasValue && ConnectivityAt(node, stampedUt.Value)))
            {
                return double.PositiveInfinity;
            }

            // A subject with no delay known from anywhere is held the way a dark
            // subject's reading is, until ReleaseReadingsNowTimed finds one.
            if (!NodeDelayKnown(node))
            {
                _heldForUnknownDelay.Add(topic);
                return double.PositiveInfinity;
            }

            // Delay migrated to the ledger: a connected ordinary
            // Delayed topic records straight through the gate; the Courier/
            // Archive apply the light-time via DelayTo. The gate now only
            // FREEZES (the !_commsConnected branch above returns +Inf); it no
            // longer carries the delay magnitude for ordinary topics.
            return 0.0;
        }

        /// <summary>
        /// Update <see cref="_signalDelaySeconds"/> from a just-emitted
        /// <c>comms.delay</c> payload. <see cref="CommsDelaySource.None"/>
        /// covers two different values (see
        /// <see cref="CommsDelay.OneWaySeconds"/>): 0 for
        /// delay-disabled-but-connected, null for no measurable path. A null
        /// after a figure in the same contact leaves that figure standing. Any
        /// other null writes 0 as a placeholder, which nothing is timed by: the
        /// craft is out of contact, or there is none, or its delay is unknown
        /// (see <see cref="ActivePathUnknown"/>) and everything it says is
        /// held. An unrecognized payload leaves the previous delay
        /// untouched (fail-soft; never reveals a Delayed channel earlier than
        /// the last known-good horizon by accident).
        /// </summary>
        private void CaptureSignalDelay(object? value)
        {
            if (value is CommsDelay commsDelay)
            {
                // Snapshot the delay in force while CONNECTED, before this
                // tick's fresh read overwrites it -- see
                // _lastConnectedDelaySeconds's doc comment. This runs BEFORE
                // RefreshConnectivityFromCapability (same tick), so
                // _commsConnected here still reflects connectivity as of the
                // outgoing value about to be replaced.
                // Outside flight the connectivity read keeps its last value while the
                // delay computes a no-path 0, so the outgoing value there is not a
                // delay in contact and is never kept as one.
                var outsideFlight = _activeCraftKnown && !_activeCraftLoaded;
                if (SubjectConnected(NodeId) && !_activeVesselSwitched && !outsideFlight && !ActivePathUnknown)
                {
                    _subjectLastConnectedDelay[NodeId] = _signalDelaySeconds;
                }
                _activePathUnmeasured = commsDelay.OneWaySeconds == null;
                if (commsDelay.OneWaySeconds != null)
                {
                    _awaitingFirstMeasuredPath = false;
                    _pathMeasuredInContact = true;
                }
                var keepsLastFigure = _activePathUnmeasured && _pathMeasuredInContact && _deliveryInputs.NetworkModelled && !_noActiveVesselThisTick;
                if (keepsLastFigure)
                {
                    return;
                }
                _signalDelaySeconds = commsDelay.OneWaySeconds ?? 0.0;

                // The active craft's delay home, as the NodeId node row. Written at
                // the single _signalDelaySeconds mutation point so the pull-channel
                // fail-soft early-return cannot skip it.
                _network.SetNodeDelay(NodeId, _signalDelaySeconds);
            }
        }

        /// <summary>
        /// Authoritative, subscription-independent refresh of the reveal-gate
        /// delay (§7.3 Step 2, hardened). Runs once per tick before the channel
        /// loop and <see cref="FlushReveal"/>, evaluating the registered
        /// <c>comms.delay</c> channel source directly: the same closure that in
        /// production resolves the elected comms backend
        /// (<c>Kernel.Query&lt;ICommsBackend&gt;</c> via
        /// <see cref="Sitrep.Host.Comms.CommsElection"/>) and computes the
        /// one-way signal delay over its hop geometry
        /// (<see cref="Sitrep.Host.Comms.SignalDelay.Compute"/>). Because it is
        /// driven off the SERVER-SIDE capability and not the wire, it fires
        /// every tick regardless of whether any client has subscribed
        /// <c>comms.delay</c>. This closes the subscription-coupling hole: the
        /// old <see cref="Emit"/> snoop only updated the delay while
        /// <c>comms.delay</c> was subscribed (the channel loop is
        /// subscription-gated), so a raw client subscribing a Delayed channel
        /// but not <c>comms.delay</c> would see it revealed live/ungated.
        ///
        /// <para>Fail-soft, byte-identical to today when there is no delay
        /// authority: no registered comms.delay source, an Unavailable owning
        /// uplink, a null mapper result, or a non-CommsDelay payload all leave
        /// the last-known delay untouched, and a throwing mapper is attributed
        /// to its owning uplink (<see cref="FailSoftChannel"/>) exactly as the
        /// channel loop would; never rethrown onto the Courier thread. Config-
        /// gating / no-geometry / None / ≤0 all flow through
        /// <see cref="CommsDelay.OneWaySeconds"/> == 0 and
        /// <see cref="RevealDelayFor"/>'s ≤0 collapse to "reveal live".</para>
        /// </summary>
        private void RefreshSignalDelayFromCapability(TickJob tick)
        {
            // Path 1: the AUTHORITATIVE server-side delay source (production:
            // CommsCoreUplink.SetSignalDelaySource). Computed on the main thread
            // in CaptureSignalDelayOnMain regardless of subscription or of how
            // comms.delay is otherwise registered, this is what closes the bug
            // where a Publisher/AddSampledSource-registered comms.delay never
            // reached the gate. A main-thread throw is fail-softed here, on the
            // Courier thread (the correct thread for _availability writes).
            ApplySignalDelaySource(tick.SignalDelay);

            // Path 2: a comms.delay registered as a pull-style channel source
            // (AddChannelSource). Production does NOT use this for comms.delay,
            // but some tests / a future uplink might; kept so the refresh reads
            // the delay whatever registration mechanism comms.delay lives in.
            // Mapper runs on the Courier thread (safe only for a KSP-free
            // mapper: the reason production uses the main-thread source above).
            if (_channelSources.TryGetValue(CommsDelayTopic, out var map) && IsChannelAvailable(CommsDelayTopic))
            {
                object? value;
                try
                {
                    value = map(tick.Snapshot);
                }
                catch (Exception ex)
                {
                    FailSoftChannel(CommsDelayTopic, ex);
                    return;
                }

                CaptureSignalDelay(value);
            }
        }

        private void ApplySignalDelaySource(SignalDelayCapture capture)
        {
            if (capture.Error != null)
            {
                FailSoftSignalDelaySource(capture.Error);
                return;
            }
            if (capture.Value != null) CaptureSignalDelay(capture.Value);
        }

        /// <summary>
        /// Fail-soft for a throwing server-side signal-delay source (see
        /// <see cref="CaptureSignalDelayOnMain"/> / <see cref="SetSignalDelaySource"/>).
        /// Recoverable by design: the source is a per-tick main-thread computation
        /// over live KSP state, which legitimately hits transient nulls (scene
        /// settle, a momentarily-unloaded vessel with no CommNet control path). A
        /// throw on one tick must not permanently kill delay enforcement for the
        /// rest of the session: so this does not set
        /// <see cref="_signalDelaySourceDisabled"/> and does not mark the owning
        /// comms uplink Unavailable (which would take the whole comms uplink
        /// down). The throwing tick simply yields no update, the last-known delay
        /// is left untouched, never revealing a Delayed channel earlier than the
        /// known horizon: and the source is retried next tick. Contrast a genuine
        /// registration/Register throw, which staying-Unavailable is still correct
        /// for (see <see cref="RegisterUplink"/> / <see cref="MarkUplinkUnavailable"/>).
        /// </summary>
        private void FailSoftSignalDelaySource(Exception ex)
        {
            LogHostLimited("signal delay source (owner \"" + _signalDelaySourceOwnerId + "\") threw (recoverable, retrying next tick): " + SafeExceptionMessage(ex), "signal delay source");
        }

        /// <summary>
        /// Spend this tick's drop event on the delay ledger: everything the
        /// subject sent that had not crossed the break when it opened can never
        /// arrive, and neither can what it goes on sending down the dead route
        /// until word of the break reaches it. <see cref="INetwork.DropPath"/>
        /// is what retires both, off the break's position, which dates the
        /// subject's re-target as well as splitting the tail (see
        /// <see cref="IUplinkHost.SetPathBreakSource"/>).
        ///
        /// <para>Each break is recorded against the node it names, the active
        /// craft's or a fleet vessel's, and the Courier asks every sample about
        /// its own node, so a relay dying under a craft off screen stops that
        /// craft's telemetry and leaves every other subject's alone.</para>
        ///
        /// <para>Fail-soft in the safe direction: a source that threw raises
        /// nothing, because a break that cannot be established must behave
        /// exactly like no break, which is to deliver.</para>
        /// </summary>
        private void ApplyPathBreak(TickJob tick)
        {
            if (tick.PathBreak.Error != null)
            {
                LogHostLimited("path break source (owner \"" + _pathBreakSourceOwnerId + "\") threw (recoverable, retrying next tick): " + SafeExceptionMessage(tick.PathBreak.Error), "path break source");
                return;
            }
            var found = tick.PathBreak.Value;
            if (found == null)
            {
                return;
            }
            foreach (var broken in found)
            {
                if (string.IsNullOrEmpty(broken.Node))
                {
                    // A break that names no node cannot be placed, and one placed
                    // on the wrong node deletes telemetry that arrived.
                    continue;
                }
                _network.DropPath(broken.Node, broken.AtUt, broken.LightSecondsOut);
            }
        }

        /// <summary>
        /// Freeze-on-disconnect refresh, run once per tick before the channel
        /// loop and <see cref="FlushReveal"/> (right after
        /// <see cref="RefreshSignalDelayFromCapability"/>). Applies the
        /// main-thread connectivity capture to <see cref="_commsConnected"/>.
        /// Fail-soft: a source that threw is attributed to its owning uplink and
        /// connectivity reverts to connected (never leave the gate frozen on the
        /// strength of a source that just threw); a null result leaves the
        /// last-known connectivity untouched.
        /// </summary>
        private void RefreshConnectivityFromCapability(TickJob tick)
        {
            // Settled first, since a link that comes back replays what was recorded only once its delay is known.
            SettleWhetherActivePathIsKnown(tick, tick.Connectivity.Error != null || (tick.Connectivity.Value ?? SubjectConnected(NodeId)));
            if (tick.Connectivity.Error != null)
            {
                FailSoftConnectivitySource(tick.Connectivity.Error);
                SetCommsConnected(true, tick.Ut);
                return;
            }

            if (tick.Connectivity.Value.HasValue)
            {
                SetCommsConnected(tick.Connectivity.Value.Value, tick.Ut);
            }
        }

        /// <summary>
        /// Apply a CONNECTED/DISCONNECTED transition to the reveal gate for the
        /// active vessel. On a disconnected→connected edge the withheld window
        /// is now replayed as the craft's own recording rather than dropped: see
        /// <see cref="ReplayInBlackoutBacklog"/>. Courier-thread-only.
        /// </summary>
        private void SetCommsConnected(bool connected, double ut) =>
            // Active-vessel connectivity entry point (the "system" subject),
            // unchanged semantics: RefreshConnectivityFromCapability drives it
            // every tick. Delegates to the per-subject sink.
            SetSubjectConnected(NodeId, connected, ut);

        /// <summary>
        /// Current connectivity for a subject node (fleet.&lt;guid&gt; or
        /// "system"); a subject absent from the map reads as connected, so it is
        /// never spuriously frozen. Courier-thread-only.
        /// </summary>
        private bool SubjectConnected(string node) =>
            !_subjectConnected.TryGetValue(node, out var c) || c;

        /// <summary>
        /// Whether a delayed command from <paramref name="vantage"/> to
        /// <paramref name="node"/> may be sent. Every command path answers this one
        /// rule: a sender that knows it has no route to the subject is refused,
        /// never quoted a delay. There is no route when the subject's own link is
        /// down, or when the sending centre's pass found no path from it to the
        /// subject, whatever the subject's link home reads, or when no delay from
        /// it to the subject is known at all (see <see cref="DelayKnown"/>). The
        /// home command's ledger is never out of contact with itself, so for it
        /// only the second half can be down. Courier-thread-only.
        /// </summary>
        internal bool CanSend(string vantage, string node) =>
            _reach.Reaches(vantage, node, FleetNodePrefix, _deliveryInputs.NetworkModelled, SubjectConnected(node), HomeCentre(), CommsDirection.Forward, DelayKnown(vantage, node));

        /// <summary>
        /// Whether what <paramref name="node"/> sends reaches <paramref name="vantage"/>:
        /// the same rule as <see cref="CanSend"/> read in the direction a craft's
        /// telemetry, spans and reports travel. Courier-thread-only.
        /// </summary>
        internal bool CanHear(string vantage, string node) =>
            _reach.Reaches(vantage, node, FleetNodePrefix, _deliveryInputs.NetworkModelled, SubjectConnected(node), HomeCentre(), CommsDirection.Reverse, DelayKnown(vantage, node));

        /// <summary>
        /// Rewrite the delay ledger for this tick, after
        /// <see cref="RefreshConnectivityFromCapability"/> has settled the
        /// tick's connectivity and before the clock advance fires any delivery.
        /// A subject that is out of contact keeps the signal delay it had while it
        /// was last heard from, instead of the live 0 a lost path reports.
        ///
        /// <para>The freeze gate stops new telemetry crossing a dead link. It
        /// does nothing about telemetry that had already crossed and is still on
        /// its way, which is the Courier's business: each in-flight sample is a
        /// scheduled delivery that reads the archive at
        /// <c>fireUt - DelayTo(vantage, node)</c>. Let that delay collapse to 0
        /// at the cut and every one of those reads jumps a full signal delay
        /// forward, handing the operator the last pre-cut sample immediately and
        /// skipping the seconds of telemetry that were genuinely still in
        /// transit. Holding the delay is what makes the tail play out at the
        /// rate it was recorded and then fall silent, which is what a real
        /// broadcast does.</para>
        ///
        /// <para>Freeze-exempt topics do not read the live ledger while their
        /// subject is dark: they are sent under the rows kept from its last
        /// tick in contact, which this method also takes.</para>
        ///
        /// <para>Writes only where it has something better to say: a connected
        /// subject, or one that has never been heard from, is left exactly as
        /// <see cref="CaptureSignalDelay"/> / <see cref="SetVesselDelay"/> wrote
        /// it. That is what keeps the constructor's seed (see
        /// <c>networkDelaySeconds</c>) alive for a caller that registers no
        /// delay authority at all.</para>
        /// </summary>
        private void RefreshLedgerDelays()
        {
            if ((!SubjectConnected(NodeId) || ActivePathUnknown) && _subjectLastConnectedDelay.TryGetValue(NodeId, out var systemHeld))
            {
                _network.SetNodeDelay(NodeId, systemHeld);
            }
            foreach (var node in _vesselNodeDelay.Keys)
            {
                if (!SubjectConnected(node) && _subjectLastConnectedDelay.TryGetValue(node, out var vesselHeld))
                {
                    _network.SetNodeDelay(node, vesselHeld);
                }
            }

            TimeActiveLaneByActiveDelay();
            RememberConnectedStamp(NodeId);
            foreach (var node in _vesselNodeDelay.Keys)
            {
                RememberConnectedStamp(node);
            }
        }

        /// <summary>
        /// Keep <paramref name="node"/>'s rows while its subject is in contact.
        /// Skipped on the tick the link is found down, by which time the centre
        /// passes have already rewritten their rows for a craft with no path, so
        /// what stands is the last tick it could be heard. Skipped as well while
        /// no delay to the subject is known, when the rows say nothing.
        /// </summary>
        private void RememberConnectedStamp(string node)
        {
            if (SubjectConnected(node) && NodeDelayKnown(node))
            {
                _subjectLastConnectedStamp[node] = _network.StampFor(node);
            }
        }

        /// <summary>
        /// The delays a freeze-exempt report on <paramref name="topic"/> leaves
        /// under: the ledger as it stands while the subject is in contact, and
        /// the rows from when it was last in contact while it is dark. Each
        /// vantage's own row, so no centre is told on another centre's clock.
        /// </summary>
        private DelayStamp? ExemptStampFor(string topic)
        {
            var node = NodeFor(topic);
            if (SubjectConnected(node))
            {
                return null;
            }
            return _subjectLastConnectedStamp.TryGetValue(node, out var held) ? held : null;
        }

        /// <summary>
        /// Drop a fleet subject's recorder bookkeeping once no topic recorded on
        /// its node is subscribed any more, so a craft watched again later does
        /// not claim a gap running back to a sample its new subscriber never had.
        /// Its link and delay state stay while the craft is on the roster: a dark
        /// craft forgotten here would read as connected, and its held light-time
        /// would collapse to the 0 a lost path reports.
        /// <see cref="ReleaseSubjectsGoneFromTheRoster"/> lets those go. Called
        /// after the topic is removed from the subscribed-topics mirror.
        /// </summary>
        private void CleanUpSubjectIfGone(string topic)
        {
            var node = NodeFor(topic);
            if (node == NodeId || node == HomeCommandNode || node.StartsWith(CentreNodePrefix, StringComparison.Ordinal))
            {
                return;
            }
            if (Watched(node))
            {
                return;
            }
            ForgetRecorderState(node);
            if (_releaseWhenUnwatched.Remove(node))
            {
                FinishRelease(node);
            }
        }

        /// <summary>Whether a client is subscribed to any topic recorded on <paramref name="node"/>.</summary>
        private bool Watched(string node)
        {
            foreach (var subscribed in _subscribedTopics.Keys)
            {
                if (NodeFor(subscribed) == node)
                {
                    return true;
                }
            }
            return false;
        }

        /*
         * A craft gone from the roster, by node, against the instant the last of
         * what it sent lands at the centre farthest from it; and the departed
         * craft whose release waits for a client still subscribed to one of its
         * topics. Courier-thread-only.
         */
        private readonly Dictionary<string, double> _craftDeparted = new Dictionary<string, double>(StringComparer.Ordinal);
        private readonly HashSet<string> _releaseWhenUnwatched = new HashSet<string>(StringComparer.Ordinal);

        /// <summary>The earliest each departed craft can be let go: the last of what it sent landing everywhere.</summary>
        private readonly Dictionary<string, double> _craftReleaseFloor = new Dictionary<string, double>(StringComparer.Ordinal);

        /// <summary>A UT before which a craft is not let go whatever it sent, while something about it is still owed.</summary>
        private readonly Dictionary<string, double> _craftKeptUntil = new Dictionary<string, double>(StringComparer.Ordinal);

        /// <summary>Margin past the computed last landing before a gone craft is let go.</summary>
        private const double ReleaseMarginSeconds = 1.0;

        /// <summary>How long a gone craft whose last word waits at a relay is held before it is looked at again.</summary>
        private const double WaitingEndRecheckSeconds = 60.0;

        /// <summary>
        /// A craft has left the roster. A centre learns of that by light like
        /// anything else, so what is held for the craft stays until the last of
        /// what it sent has landed everywhere: the longest of the delays its
        /// telemetry, its state and its radio readings left under.
        /// </summary>
        private void NoteDeparted(string node)
        {
            var vesselId = node.Substring(FleetNodePrefix.Length);
            var longest = Longest(_network.StampFor(node));
            if (_craftStateStamps.TryGetValue(vesselId, out var state))
            {
                longest = Math.Max(longest, Longest(state));
            }
            if (_craftRadioStamps.TryGetValue(vesselId, out var radio))
            {
                longest = Math.Max(longest, Longest(radio));
            }
            if (_craftSightStamps.TryGetValue(vesselId, out var sight))
            {
                longest = Math.Max(longest, Longest(sight));
            }
            if (_craftReachStamps.TryGetValue(vesselId, out var reach))
            {
                longest = Math.Max(longest, Longest(reach));
            }
            var landed = Math.Max(_tickUt, _clock.Now()) + longest;
            // News a load put back left under none of those delays.
            if (LastNewsDueUt(vesselId) is double newsDue)
            {
                landed = Math.Max(landed, newsDue);
            }
            _craftReleaseFloor[node] = landed + ReleaseMarginSeconds;
            ScheduleRelease(node);
        }

        /// <summary>Moves a departed craft's release no earlier than <paramref name="untilUt"/>. A craft that has not departed is untouched.</summary>
        private void HoldDepartedUntil(string node, double untilUt)
        {
            if (!_craftReleaseFloor.TryGetValue(node, out var floor) || untilUt <= floor)
            {
                return;
            }
            _craftReleaseFloor[node] = untilUt;
            ScheduleRelease(node);
        }

        public void KeepCraftUntil(string vesselId, double untilUt)
        {
            var node = FleetNodePrefix + vesselId;
            if (double.IsNegativeInfinity(untilUt))
            {
                _craftKeptUntil.Remove(node);
            }
            else
            {
                _craftKeptUntil[node] = untilUt;
            }
            if (_craftReleaseFloor.ContainsKey(node))
            {
                ScheduleRelease(node);
            }
        }

        /// <summary>Times a departed craft's release at the later of its floor and any keep on it. A release timed before is dropped when it fires.</summary>
        private void ScheduleRelease(string node)
        {
            var due = _craftReleaseFloor[node];
            if (_craftKeptUntil.TryGetValue(node, out var kept))
            {
                due = Math.Max(due, kept);
            }
            if (_craftDeparted.TryGetValue(node, out var was) && was == due)
            {
                return;
            }
            _craftDeparted[node] = due;
            _clock.Schedule(due, () => ReleaseCraft(node, due));
        }

        /// <summary>The longest finite delay a stamp holds, 0 when it holds none.</summary>
        private static double Longest(DelayStamp stamp) => stamp.LongestSeconds();

        private static bool IsFiniteNonNegative(double seconds) =>
            !double.IsNaN(seconds) && !double.IsInfinity(seconds) && seconds >= 0.0;

        private void ReleaseCraft(string node, double releaseUt)
        {
            if (!_craftDeparted.TryGetValue(node, out var due) || due != releaseUt)
            {
                return;
            }
            if (EndIsWaiting(node.Substring(FleetNodePrefix.Length)))
            {
                // Its last word has yet to leave a relay, so when it lands is not known.
                _craftReleaseFloor[node] = Math.Max(_tickUt, releaseUt) + WaitingEndRecheckSeconds;
                ScheduleRelease(node);
                return;
            }
            _craftDeparted.Remove(node);
            _craftReleaseFloor.Remove(node);
            _craftKeptUntil.Remove(node);
            if (Watched(node))
            {
                _releaseWhenUnwatched.Add(node);
                return;
            }
            FinishRelease(node);
        }

        /// <summary>
        /// Lets go of everything still held for a gone craft: the Courier's
        /// archive and subscriptions on its node, the per-vessel topics declared
        /// for it, and their emission state; and tells each listener, so the
        /// centres stop listening for it.
        /// </summary>
        private void FinishRelease(string node)
        {
            var topics = _channelDeclarations.Keys
                .Where(topic => FindDynamicNamespaceForTopic(topic) != null && NodeFor(topic) == node)
                .ToList();
            foreach (var topic in topics)
            {
                _channelDeclarations.Remove(topic);
                _channelOwner.Remove(topic);
                _emitter.Forget(topic);
            }
            _courier.ForgetNode(node);
            _network.ForgetNode(node);
            var vesselId = node.Substring(FleetNodePrefix.Length);
            foreach (var listener in _craftReleasedListeners)
            {
                try
                {
                    listener(vesselId);
                }
                catch (Exception ex)
                {
                    LogHostFault("a craft-released listener threw", ex);
                }
            }
        }

        /// <summary>
        /// Drop every per-node and per-topic map entry this subject owns, for a
        /// craft gone from the roster whether or not anyone is still watching its
        /// topics. Says nothing about the link-down mark or the recording; those
        /// belong to the caller that knows why the subject is being let go.
        /// </summary>
        private void ForgetSubjectState(string node)
        {
            _subjectConnected.Remove(node);
            _subjectConnectivityHistory.Remove(node);
            _subjectLastConnectedDelay.Remove(node);
            _subjectLastConnectedStamp.Remove(node);
            _vesselNodeDelay.Remove(node);
            if (node.StartsWith(FleetNodePrefix, StringComparison.Ordinal))
            {
                var vesselId = node.Substring(FleetNodePrefix.Length);
                _craftLinkSaid.Remove(vesselId);
                _craftLinkSaidUnder.Remove(vesselId);
                _craftRadioStamps.Remove(vesselId);
                _craftSightStamps.Remove(vesselId);
                _craftReached.Remove(vesselId);
                lock (_craftDelays)
                {
                    _craftDelays.Remove(vesselId);
                }
                _craftReachUnquoted.Remove(vesselId);
                _craftReachSaid.Remove(vesselId);
                _craftReachStamps.Remove(vesselId);
            }
            ForgetRecorderState(node);
        }

        /// <summary>
        /// The recorder's per-topic bookkeeping for <paramref name="node"/>. Keyed
        /// by topic, and matched through <see cref="NodeFor"/> rather than a
        /// node prefix, because a craft's topics also live under the per-vessel
        /// namespaces (currency., silence.) that route to the same node.
        /// </summary>
        private void ForgetRecorderState(string node)
        {
            foreach (var recordedTopic in new List<string>(_lastRecordedUt.Keys))
            {
                if (NodeFor(recordedTopic) == node)
                {
                    _lastRecordedUt.Remove(recordedTopic);
                }
            }
            foreach (var gapTopic in new List<string>(_pendingGapSinceUt.Keys))
            {
                if (NodeFor(gapTopic) == node)
                {
                    _pendingGapSinceUt.Remove(gapTopic);
                }
            }
        }

        /// <summary>
        /// Test hook: the delay ledger's current one-way seconds for a
        /// (vantage, node) pair. Exists so a test can assert that the
        /// command-delay matrix is populated even with no client subscribed to
        /// anything, the property that makes a career outcome independent of
        /// which dashboard happens to be open. Read it only between ticks, it
        /// touches state the Courier thread otherwise owns.
        /// </summary>
        internal double LedgerDelayFor(string vantage, string node) => _network.DelayTo(vantage, node);

        /// <summary>Test hook: the delay ledger's current journey for a (vantage, node) pair, legs and all.</summary>
        internal Journey LedgerJourneyFor(string vantage, string node) => _network.JourneyTo(vantage, node);

        /// <summary>Test hook: whether any per-node freeze map still holds this subject.</summary>
        internal bool HasFreezeStateForSubject(string node) =>
            _subjectConnected.ContainsKey(node)
            || _subjectConnectivityHistory.ContainsKey(node)
            || _subjectLastConnectedDelay.ContainsKey(node);

        /// <summary>Test hook: whether this subject is currently marked out of contact.</summary>
        internal bool IsSubjectMarkedDark(string node) => _subjectDarkSinceUt.ContainsKey(node);

        /// <summary>
        /// Test hook: how many samples the recorder still holds on this subject's
        /// topics. The quantity a blackout that never ends grows without bound.
        /// </summary>
        internal int RecordedCountForSubject(string node)
        {
            var held = 0;
            foreach (var kv in _recordings)
            {
                if (NodeFor(kv.Key) == node)
                {
                    held += kv.Value.Count;
                }
            }
            return held;
        }

        /// <summary>
        /// Let go of every dark fleet subject the roster no longer names: a craft
        /// destroyed, recovered or otherwise removed from the save while out of
        /// contact.
        ///
        /// <para><b>Why it is needed.</b> A subject's link-down mark is lifted by
        /// the tick that reports it connected again, and a craft that no longer
        /// exists is never reported again at all. So the mark stays, its recording
        /// stays held behind an infinite reveal horizon waiting for a
        /// reacquisition that cannot come, and both grow by one craft per mission
        /// lost. A career that loses probes routinely accumulates them for the
        /// life of the save.</para>
        ///
        /// <para><b>What happens to the held recording: it is dropped.</b> Those
        /// samples are what the craft recorded and could not transmit; the model's
        /// whole claim is that a recording does not travel until the link is back.
        /// A destroyed craft has no transmitter and never will, so there is no
        /// instant a dump could honestly be stamped as transmitted from, and
        /// delivering it at any later moment would tell the operator things that
        /// physically never reached them. That is the failure the delay model
        /// exists to prevent, so the recording dies with the craft. What the
        /// operator keeps is everything that got out before the blackout, and the
        /// freeze-exempt contact/silence reports, which are not held here: they
        /// ride their own last-known signal delay and are already on their way.</para>
        ///
        /// <para><b>A tick that names no vessel at all is not evidence.</b> It
        /// cannot be told apart from a capture that did not run, and reading it as
        /// "the fleet is empty" would drop every dark craft's recording on one
        /// skipped tick. So the sweep needs a roster to compare against. The cost
        /// is that the last craft in a fleet, destroyed while dark, keeps its mark
        /// until another craft exists; one stale entry is the cheaper mistake.</para>
        /// </summary>
        private void ReleaseSubjectsGoneFromTheRoster()
        {
            if (_fleetVesselsThisTick.Count == 0)
            {
                return;
            }
            var known = new HashSet<string>(_subjectDarkSinceUt.Keys, StringComparer.Ordinal);
            known.UnionWith(_subjectConnected.Keys);
            known.UnionWith(_vesselNodeDelay.Keys);
            foreach (var node in known)
            {
                if (!node.StartsWith(FleetNodePrefix, StringComparison.Ordinal)
                    || _fleetVesselsThisTick.Contains(node.Substring(FleetNodePrefix.Length)))
                {
                    continue;
                }
                NoteDeparted(node);
                if (_subjectDarkSinceUt.Remove(node))
                {
                    DiscardInBlackoutBacklog(node);
                    _courier.MarkSubjectLinkUp(node);
                }
                else
                {
                    DiscardHeldAboard(node);
                    DiscardUntimed(node);
                }
                ForgetSubjectState(node);
            }
        }

        /// <summary>
        /// Drop subject <paramref name="node"/>'s in-blackout recording unsent:
        /// the counterpart of <see cref="ReplayInBlackoutBacklog"/> for a subject
        /// that will never reacquire. Takes the whole recording that method would
        /// have released, and leaves the in-flight tail in the reveal buffer to
        /// mature on its own signal delay, because that tail was already
        /// transmitted.
        /// </summary>
        private void DiscardInBlackoutBacklog(string node)
        {
            _releasing.Remove(node);
            DiscardHeldAboard(node);
            DiscardUntimed(node);
            DiscardRecordings(topic => NodeFor(topic) == node);
        }

        /// <summary>
        /// Drop what the topics <paramref name="which"/> admits have recorded and not yet
        /// handed on, and the gap each still owes.
        /// </summary>
        private void DiscardRecordings(Func<string, bool> which)
        {
            KeepRunsForSaves(_recordings, topic => !IsFreezeExempt(topic) && which(topic));
            var topics = new HashSet<string>(_recordings.Keys);
            topics.UnionWith(_pendingGapSinceUt.Keys);
            topics.UnionWith(_recordedWhileDark);
            foreach (var topic in topics)
            {
                if (IsFreezeExempt(topic) || !which(topic))
                {
                    continue;
                }
                if (_recordings.TryGetValue(topic, out var run))
                {
                    _recordedBytes -= run.Bytes;
                    _recordings.Remove(topic);
                }
                _recordedWhileDark.Remove(topic);
                // The owed gap goes with the recording it described. Left behind,
                // the next sample on this topic would claim a hole running back
                // into a craft that no longer exists.
                _pendingGapSinceUt.Remove(topic);
            }
        }

        /// <summary>
        /// Apply a CONNECTED/DISCONNECTED transition for one subject to the
        /// reveal gate. Other subjects are untouched.
        ///
        /// <para>On a disconnected→connected edge (reacquisition) that subject's
        /// withheld backlog is replayed, as a recording dumped from the craft the
        /// moment the link returns: see
        /// <see cref="ReplayInBlackoutBacklog"/>. It used to be dropped, which
        /// deleted the outage window outright.</para>
        ///
        /// <para>On a connected→disconnected edge the Courier is told the subject's
        /// link is down, so a late or reconnecting subscriber's catch-up is
        /// stamped <see cref="Staleness.LastBeforeBlackout"/> instead of
        /// <see cref="Staleness.Fresh"/>. That seam existed unused since M2; the
        /// blackout authority is the only thing that ever knew enough to drive
        /// it.</para>
        ///
        /// <para>Courier-thread-only.</para>
        /// </summary>
        private void SetSubjectConnected(string node, bool connected, double ut)
        {
            var wasConnected = SubjectConnected(node);
            _subjectConnected[node] = connected;

            if (connected != wasConnected)
            {
                if (!_subjectConnectivityHistory.TryGetValue(node, out var history))
                {
                    // Seed default-connected at -Inf so a lookup before the first
                    // real transition fails soft to CONNECTED.
                    history = new List<(double, bool)> { (double.NegativeInfinity, true) };
                    _subjectConnectivityHistory[node] = history;
                }
                history.Add((ut, connected));
            }

            // The link-down mark follows _subjectDarkSinceUt rather than the
            // _subjectConnected edge, because CleanUpSubjectIfGone forgets
            // _subjectConnected when a fleet subject's last subscriber leaves,
            // and the mark outlives it. Keyed on that edge, an outage that ends
            // after the subscriber leaves is never seen to end, so the mark
            // sticks for good, and one that carries on is seen to start again,
            // later.
            MarkSubjectLink(node, connected, ut);

            if (!connected)
            {
                _releasing.Remove(node);
            }
            if (!wasConnected && connected)
            {
                if (NodeDelayKnown(node))
                {
                    ReplayInBlackoutBacklog(node, ut);
                }
                else
                {
                    ReplayOnceTimed(node);
                }
            }
        }

        /// <summary>
        /// The active-vessel node is one subject whatever craft it shows, so a switch away
        /// from a craft that was dark would read this tick's link as that craft coming
        /// back: its recording would be dumped as the new craft's history and its
        /// loss-of-signal mark carried onto it. The active-vessel topics' own copy of that
        /// recording is dropped and the node starts the new craft connected, so a dark new
        /// craft begins its own outage. The craft left behind still holds everything else:
        /// the recording under its own name, the replies it owes, and whatever it carries
        /// for another craft.
        /// </summary>
        private void ForgetTheDarkCraftSwitchedAwayFrom(double ut)
        {
            DropTheOnScreenCopiesOfTheCraftSwitchedAwayFrom(ut);
            if (SubjectConnected(NodeId))
            {
                return;
            }
            _subjectDarkSinceUt.Remove(NodeId);
            _courier.MarkSubjectLinkUp(NodeId);
            _subjectConnected[NodeId] = true;
            if (_subjectConnectivityHistory.TryGetValue(NodeId, out var history))
            {
                history.Add((ut, true));
            }
        }

        /// <summary>The instant immediately before <paramref name="ut"/>, which no reading made at <paramref name="ut"/> shares.</summary>
        private static double InstantBefore(double ut) =>
            ut > 0.0 && !double.IsInfinity(ut)
                ? BitConverter.Int64BitsToDouble(BitConverter.DoubleToInt64Bits(ut) - 1)
                : ut - 1e-9;

        /// <summary>
        /// A craft switched to has told the ground nothing yet, whether its link is down or
        /// its signal delay has not elapsed, so what the active-vessel topics still hold
        /// belongs to the craft left behind. Each one that holds a reading is withdrawn
        /// at once, since the switch is the ground's own act and no signal carries it, so a
        /// subscriber reads no reading instead of another craft's. The new craft's own
        /// samples reach the ground after its delay, or when its link comes up. With no
        /// craft left to fly, the withdrawal travels at the departed craft's own delay
        /// (see <see cref="_departedCraft"/>), so a command centre reads the craft until
        /// the light of its last instant has arrived.
        /// A channel that declared <see cref="ChannelDeclaration.KeptAtHome"/> is left
        /// standing: its value is not about the craft on screen, and its source may
        /// publish only a change, which would never put a withdrawn value back.
        /// So is the news of a lost craft (see <see cref="IsSaidOnce(string)"/>): it
        /// names its own craft and is said once, and it can still be on its way, where
        /// a withdrawal stamped later and sent at once would overtake it.
        /// Every topic about the active craft, its link reports included, is sent
        /// again from the new craft's first sample, even one equal to the old craft's.
        /// </summary>
        private void WithdrawTheCraftSwitchedAwayFrom(double ut, bool leftFlight = false)
        {
            if (leftFlight && _departedCraft is { } destroyed && _destroyedUnderThePlayer == destroyed.VesselId)
            {
                EndTheLanesOf(destroyed, InstantBefore(ut));
            }
            foreach (var entry in _channelDeclarations.ToList())
            {
                var topic = entry.Key;
                if (ActiveLinkReports.Contains(topic))
                {
                    /*
                     * A switch leaves a link report standing, since it stands
                     * through a blackout, and has it said again: these payloads
                     * need not name their craft, so an equal one is still news of
                     * the new craft. With no craft left the report goes when the
                     * craft does, at each centre that hears of its end, where its
                     * last "connected" would otherwise stand for a craft that
                     * centre knows is gone.
                     */
                    if (leftFlight && _departedCraft is { } gone && _courier.HasAnyArchiveTail(NodeId, topic))
                    {
                        RecordThrough(topic, null, InstantBefore(ut), gone.Stamp);
                    }
                    _emitter.Rebaseline(topic);
                    continue;
                }
                if (!IsActiveCraftTopic(topic, entry.Value) || IsSaidOnce(topic))
                {
                    continue;
                }
                var presentState = entry.Value.Delivery == Delivery.LossyLatest;
                /*
                 * With no craft left, only the craft's present state goes. A
                 * reliable-ordered channel is a record of what happened, such as the
                 * crash a flight ended in, and it outlives the craft.
                 */
                if (leftFlight && !presentState)
                {
                    continue;
                }
                /*
                 * A state topic whose last recording was cleared by a timeline reset can
                 * still have the old craft's reading in the archive. An event stream has no
                 * standing reading to withdraw. Leaving flight withdraws the present state
                 * whatever the archive holds: a revert rewinds to before a craft launched
                 * from the editor had its first reading, which empties the archive while
                 * every screen still shows the craft.
                 */
                if (_lastRecordedUt.ContainsKey(topic)
                    || (presentState && (leftFlight || _courier.HasAnyArchiveTail(NodeId, topic))))
                {
                    /*
                     * The withdrawal goes in at the instant before the switch, not
                     * at it. The Courier delivers a state topic by reading the
                     * archive at the delivery's own instant, and the new craft's
                     * first readings are made at the switch's instant: a
                     * withdrawal at that same instant, which crosses at no delay,
                     * would read them and carry them to every centre at once.
                     */
                    var recordedBefore = _lastRecordedUt.TryGetValue(topic, out var lastUt) ? lastUt : (double?)null;
                    var before = InstantBefore(ut);
                    RecordThrough(topic, null, before, (leftFlight ? _departedCraft?.Stamp : _brokenFrom?.Stamp) ?? new DelayStamp(0.0));
                    if (recordedBefore.HasValue && recordedBefore.Value > before)
                    {
                        _lastRecordedUt[topic] = recordedBefore.Value;
                    }
                }
                // The emitter's last-emitted value is the old craft's whether or not it was
                // ever recorded (a dark craft's samples are held, then discarded), so an equal
                // first sample from the new craft would be suppressed.
                _emitter.Rebaseline(topic);
            }
        }

        /// <summary>
        /// A destroyed craft's own lanes say it is gone, at each centre when that
        /// centre hears of its end and never at one its end does not reach, so a
        /// screen shown the craft's lane after that reads no craft. A craft that
        /// was only left, for the Space Center or for another craft, still flies
        /// and keeps its lanes. Courier thread only.
        /// </summary>
        private void EndTheLanesOf(DepartedCraft destroyed, double endedUt)
        {
            foreach (var topic in _followsActiveCraft)
            {
                var lane = LaneTopic(destroyed.VesselId, topic);
                if (DeliveryFor(topic) != Delivery.LossyLatest || !_lanesWritten.Contains(lane))
                {
                    continue;
                }
                RecordThrough(lane, null, endedUt, destroyed.Stamp);
                _lanesStanding.Remove(lane);
                _emitter.Rebaseline(lane);
            }
        }

        /// <summary>Whether the snapshot names a game scene that is not the flight scene, the Space Center, the tracking station or an editor, where no craft is flying.</summary>
        private static bool SceneHasNoFlight(KspSnapshot? snapshot) =>
            snapshot != null
            && snapshot.Values.TryGetValue("scene", out var scene)
            && scene is string name
            && name.Length > 0
            && !string.Equals(name, "FLIGHT", StringComparison.OrdinalIgnoreCase);

        /// <summary>Whether <paramref name="topic"/> is read from the active craft, at its signal delay.</summary>
        private bool IsActiveCraftTopic(string topic, ChannelDeclaration declaration) =>
            declaration.Delay == DelayRole.Delayed
            && !IsFreezeExempt(topic)
            && !IsKeptAtHome(topic)
            && NodeFor(topic) == NodeId;

        /// <summary>
        /// Whether <paramref name="topic"/> holds no value while no craft is
        /// flying: the active craft's present state, and the statement of which
        /// craft is active.
        /// </summary>
        private bool SaysWhetherACraftIsFlying(string topic, ChannelDeclaration declaration) =>
            topic == SystemViewProvider.ActiveVesselTopic
            || (declaration.Delivery == Delivery.LossyLatest && IsActiveCraftTopic(topic, declaration));

        private bool IsKeptAtHome(string topic)
        {
            if (_keptAtHomeTopics.Contains(topic))
            {
                return true;
            }
            foreach (var prefix in _keptAtHomePrefixes)
            {
                if (topic.StartsWith(prefix, StringComparison.Ordinal))
                {
                    return true;
                }
            }
            return false;
        }

        private void MarkSubjectLink(string node, bool connected, double ut)
        {
            if (connected)
            {
                if (_subjectDarkSinceUt.Remove(node)) _courier.MarkSubjectLinkUp(node);
                return;
            }

            if (!_subjectDarkSinceUt.TryGetValue(node, out var darkSince))
            {
                darkSince = ut;
                _subjectDarkSinceUt[node] = ut;
            }
            // The Courier holds the mark against the subject, so it also
            // grades an operator who opens a dashboard mid-outage with nobody
            // else watching: their catch-up is served inside the subscribe,
            // before any later tick. Re-applied every disconnected tick at
            // the ORIGINAL loss-of-signal instant, held rather than re-read so
            // it cannot drift forward as the outage runs. Idempotent.
            _courier.MarkSubjectLinkDown(node, darkSince);
        }

        /// <summary>
        /// Subject <paramref name="node"/>'s link connected state as of
        /// <paramref name="ut"/>, the connected flag of the latest transition at
        /// or before that UT. Fail-soft to connected when the subject has no
        /// recorded history. Courier-thread-only.
        /// </summary>
        private bool ConnectivityAt(string node, double ut)
        {
            if (!_subjectConnectivityHistory.TryGetValue(node, out var history))
            {
                return true;
            }
            var connected = true;
            for (var i = 0; i < history.Count; i++)
            {
                if (history[i].Ut <= ut)
                {
                    connected = history[i].Connected;
                }
                else
                {
                    break;
                }
            }
            return connected;
        }

        /// <summary>
        /// Start handing subject <paramref name="node"/>'s in-blackout recording
        /// to the Courier, from <paramref name="reacquiredAtUt"/>: every sample
        /// its topics took while its link was down, released in lumps (see
        /// <see cref="ReleaseRecorded"/>) and not in one tick. Freeze-exempt
        /// entries were never recorded and the pre-outage in-flight tail stays in
        /// the reveal buffer to mature normally, as do other subjects' buffers
        ///.
        ///
        /// <para>A lump's flight time is the signal delay at the geometry of the
        /// moment it is released, which the Courier applies on
        /// <c>DelayTo(vantage, node)</c> at that instant: a recording does not
        /// travel until the link is back, and a lump that waits its turn leaves
        /// later and lands later. The first lump leaves at the reacquisition
        /// instant, so a recording that fits in one burst lands exactly as an
        /// unpaced dump would.</para>
        ///
        /// <para>Delivered here rather than left to mature in the reveal buffer
        /// because the buffer's per-entry horizon is a statement about one
        /// sample's own signal delay, and a release is the opposite shape: many
        /// samples, few transmissions.</para>
        /// </summary>
        private void ReplayInBlackoutBacklog(string node, double reacquiredAtUt)
        {
            /*
             * A topic that stopped changing during the outage ends its recording
             * on a Recorded sample, and would otherwise stay Recorded on every
             * centre until its next keyframe, however long that is. One forced
             * keyframe per recorded topic closes it: the next sample of each is
             * Fresh, and says the value is current now the link is back. A
             * recording handed to the network as spans has left _recordings by
             * now, so the topics are the ones noted as each sample was held.
             */
            foreach (var topic in new List<string>(_recordedWhileDark))
            {
                if (NodeFor(topic) == node)
                {
                    _recordedWhileDark.Remove(topic);
                    _emitter.NotifySubscribed(topic);
                }
            }

            if (SpanRoutingOn)
            {
                // The recording leaves as spans by the plan, and not as a dump
                // from here: a craft that has its link back still reaches a
                // centre by the hops the plan names.
                OffloadRecordings(reacquiredAtUt, node);
                GiveTheSeatItsRecording(node, reacquiredAtUt);
                return;
            }

            var heldSamples = 0;
            var heldBytes = 0L;
            var heaviest = new List<KeyValuePair<string, long>>();
            foreach (var kv in _recordings)
            {
                if (NodeFor(kv.Key) != node || kv.Value.Count == 0)
                {
                    continue;
                }
                heldSamples += kv.Value.Count;
                heldBytes += kv.Value.Bytes;
                heaviest.Add(new KeyValuePair<string, long>(kv.Key, kv.Value.Bytes));
            }
            if (heldSamples == 0)
            {
                return;
            }

            heaviest.Sort((x, y) => y.Value.CompareTo(x.Value));
            var breakdown = new System.Text.StringBuilder();
            for (var i = 0; i < heaviest.Count && i < 5; i++)
            {
                var run = _recordings[heaviest[i].Key];
                breakdown.Append(i == 0 ? "" : ", ")
                    .Append(heaviest[i].Key).Append(' ')
                    .Append(FormatBytes(heaviest[i].Value)).Append(" (")
                    .Append(run.Count).Append(" x ").Append(FormatBytes(heaviest[i].Value / run.Count)).Append(')');
            }
            LogHost(
                "recorder: " + node + " reacquired at UT " + reacquiredAtUt.ToString("F1", System.Globalization.CultureInfo.InvariantCulture)
                + ", releasing " + heldSamples + " samples, " + FormatBytes(heldBytes) + " held across " + heaviest.Count
                + " topics (" + breakdown + "); the recorder holds " + FormatBytes(_recordedBytes) + " of " + FormatBytes(_recorderBudgetBytes));

            _releasing.Add(node);
            RefillReleaseCredit();
            ReleaseRecorded(node, reacquiredAtUt);
        }

        /// <summary>
        /// Hand the Courier the next lump of every recording still being
        /// released, as far as the release's allowance reaches this tick.
        /// </summary>
        private void ContinueReleases(double ut)
        {
            if (_releasing.Count == 0)
            {
                return;
            }
            RefillReleaseCredit();
            foreach (var node in new List<string>(_releasing))
            {
                ReleaseRecorded(node, ut);
            }
        }

        private void RefillReleaseCredit()
        {
            var now = _nowReleaseSec();
            if (!double.IsNaN(_releaseCreditAtSec))
            {
                var elapsed = Math.Max(0.0, now - _releaseCreditAtSec);
                _releaseBytesCredit = Math.Min(ReleaseBurstBytes, _releaseBytesCredit + elapsed * ReleaseBytesPerSecond);
                _releaseSamplesCredit = Math.Min(ReleaseSamplesPerSecond, _releaseSamplesCredit + elapsed * ReleaseSamplesPerSecond);
            }
            _releaseCreditAtSec = now;
        }

        /// <summary>
        /// Release subject <paramref name="node"/>'s recording, oldest sample
        /// first across all its topics, until the allowance is spent: a lump per
        /// topic, each transmitted at <paramref name="ut"/>. Oldest first across
        /// topics keeps every chart on the craft filling in over the same UT
        /// range, rather than one topic arriving whole while another has not
        /// begun. A sample is always taken while any allowance remains, so a
        /// sample bigger than the allowance still goes.
        ///
        /// <para>The owed <see cref="Meta.GapSinceUt"/> rides the first sample
        /// released on its topic, which is the oldest, where the hole is.</para>
        /// </summary>
        private void ReleaseRecorded(string node, double ut)
        {
            var runs = new List<KeyValuePair<string, Recording>>();
            foreach (var kv in _recordings)
            {
                if (kv.Value.Count > 0 && NodeFor(kv.Key) == node)
                {
                    runs.Add(kv);
                }
            }

            var newestSaveUt = NewestKeptSaveUt();
            var readAboard = new Dictionary<string, List<string?>>();
            var lumps = TakeOldestFirst(runs, runs.Count, out _, (topic, sample) =>
            {
                if (!readAboard.TryGetValue(topic, out var seats))
                {
                    seats = new List<string?>();
                    readAboard[topic] = seats;
                }
                double? holeSince = seats.Count == 0 && _pendingGapSinceUt.TryGetValue(topic, out var since) ? since : (double?)null;
                KeepForSaves(TakerOf(topic), topic, null, sample, null, ut, holeSince != null, holeSince, newestSaveUt);
                seats.Add(sample.ReadAboardBy);
            });

            var releasedSamples = 0;
            foreach (var kv in lumps)
            {
                var topic = kv.Key;
                var recorded = kv.Value;
                releasedSamples += recorded.Count;

                double? gap = null;
                if (_pendingGapSinceUt.TryGetValue(topic, out var gapSince))
                {
                    gap = gapSince;
                    _pendingGapSinceUt.Remove(topic);
                }
                var lastUt = recorded[recorded.Count - 1].ValidAt;
                if (!_lastRecordedUt.TryGetValue(topic, out var knownUt) || lastUt > knownUt)
                {
                    _lastRecordedUt[topic] = lastUt;
                }

                _courier.ReplayRecorded(node, topic, recorded, ut, gap, TakerOf(topic), readAboard[topic]);
            }
            if (releasedSamples > 0)
            {
                _blackoutReplayBudget?.Record(releasedSamples, _nowReleaseSec());
            }

            var remaining = 0;
            foreach (var kv in runs)
            {
                if (kv.Value.Count == 0)
                {
                    _recordings.Remove(kv.Key);
                    continue;
                }
                remaining += kv.Value.Count;
            }
            if (remaining == 0)
            {
                _releasing.Remove(node);
                LogHost("recorder: " + node + " release finished, " + FormatBytes(_recordedBytes) + " still held for other craft");
            }
        }

        /// <summary>Hold one sample taken while the craft is out of contact, shedding the oldest held samples if that takes the recorder over its budget.</summary>
        /// <param name="readAboardBy">The craft's own seat when it read the sample as it was taken, or null when nobody aboard did.</param>
        private void Hold(string topic, object? value, double ut, long sampleId, string? readAboardBy)
        {
            _recordedWhileDark.Add(topic);
            _newsMayWait |= IsSaidOnce(topic);
            HoldIn(_recordings, topic, value, ut, sampleId, readAboardBy);
        }

        /// <summary>Hold one sample at the end of its topic's run in <paramref name="runs"/>, charged to the recorder's budget.</summary>
        private void HoldIn(Dictionary<string, Recording> runs, string topic, object? value, double ut, long sampleId, string? readAboardBy = null)
        {
            var sample = ToHold(topic, value, ut, sampleId, readAboardBy);
            if (!runs.TryGetValue(topic, out var run))
            {
                run = new Recording();
                runs[topic] = run;
            }
            var bytes = sample.Bytes;
            run.Add(sample);
            _recordedBytes += bytes;
            KeepWithinTheRecorderBudget();
        }

        /// <summary>Drops the oldest of what is kept for saves, and then of what is still held, for as long as the two together are over the recorder's budget.</summary>
        private void KeepWithinTheRecorderBudget()
        {
            MakeRoomInKept();
            if (HeldTotalBytes > _recorderBudgetBytes)
            {
                ShedOldestRecordings();
            }
        }

        /// <summary>One sample as it is held aboard, packed where it can be, with what it costs.</summary>
        private RecordedSample ToHold(string topic, object? value, double ut, long sampleId, string? readAboardBy = null)
        {
            if (_heldSampleCodec.TryPack(value, out var packed, out var unpackedLength))
            {
                return new RecordedSample(ut, null, packed, packed!.Length + 24 + RecordedSample.SlotBytes, unpackedLength * (long)WireQuartersPerPackedByte / 4, sampleId, readAboardBy: readAboardBy);
            }
            var held = HeldBytesFor(topic, value);
            return new RecordedSample(ut, value, null, held, held / HeldTreeToWireRatio, sampleId, readAboardBy: readAboardBy);
        }

        private long HeldBytesFor(string topic, object? value)
        {
            if (_heldSampleBytes.TryGetValue(topic, out var known) && known.Since < HeldSampleRemeasureEvery)
            {
                _heldSampleBytes[topic] = (known.Bytes, known.Since + 1);
                return known.Bytes;
            }
            long bytes;
            try
            {
                bytes = HeldSampleSize.Of(value) + RecordedSample.SlotBytes;
            }
            catch (Exception ex)
            {
                // A shape the walk cannot size must not take the owning uplink down
                // through the sampled source that emitted it.
                LogHost("recorder: could not size a sample of \"" + topic + "\" (charged " + FormatBytes(UnsizedSampleBytes) + "): " + SafeExceptionMessage(ex));
                bytes = UnsizedSampleBytes;
            }
            _heldSampleBytes[topic] = (bytes, 1);
            return bytes;
        }

        /// <summary>
        /// Drop the oldest held samples, across every craft, topic and place they
        /// are held (still aboard, in a span at a node, or arrived and waiting its
        /// turn), until everything held is a hundredth under the budget, so the
        /// walk happens once per hundredth of budget and not once per sample. Each
        /// topic that lost samples owes the hole as <see cref="Meta.GapSinceUt"/> on
        /// its next delivered sample, and the drop is logged with the span it took.
        /// </summary>
        private void ShedOldestRecordings()
        {
            var target = _recorderBudgetBytes - _recorderBudgetBytes / 100;
            var shedSamples = 0;
            var shedBytes = 0L;
            var fromUt = double.PositiveInfinity;
            var toUt = double.NegativeInfinity;
            var topics = new HashSet<string>();
            var nodes = new HashSet<string>();

            while (HeldTotalBytes > target)
            {
                string? oldest = null;
                var oldestIn = _recordings;
                var oldestUt = double.PositiveInfinity;
                foreach (var runs in new[] { _recordings, _untimed })
                {
                    foreach (var kv in runs)
                    {
                        if (kv.Value.Count > 0 && kv.Value.HeadUt < oldestUt)
                        {
                            oldestUt = kv.Value.HeadUt;
                            oldest = kv.Key;
                            oldestIn = runs;
                        }
                    }
                }
                (string Centre, string Topic)? oldestInbound = null;
                foreach (var kv in _inbound)
                {
                    if (kv.Value.Count > 0 && kv.Value.HeadUt < oldestUt)
                    {
                        oldestUt = kv.Value.HeadUt;
                        oldest = null;
                        oldestInbound = kv.Key;
                    }
                }
                var oldestSpanUt = _delivery.OldestHeldSpanUt();
                if (oldestSpanUt != null && oldestSpanUt.Value < oldestUt)
                {
                    var dropped = ShedOldestSpanSample();
                    if (dropped != null)
                    {
                        shedSamples++;
                        shedBytes += dropped.Value.Bytes;
                        fromUt = Math.Min(fromUt, dropped.Value.Ut);
                        toUt = Math.Max(toUt, dropped.Value.Ut);
                        topics.Add(dropped.Value.Topic);
                        nodes.Add(dropped.Value.Craft);
                        continue;
                    }
                }
                if (oldestInbound != null)
                {
                    var key = oldestInbound.Value;
                    var dropped = _inbound[key].TakeHead();
                    ReleasePayload(dropped.Payload!);
                    _holeAhead.Add(key);
                    NoteHoleStart(key, dropped.Ut);
                    NoteLostToSaves(TakerOf(key.Topic, dropped.Arrival!.Craft), key.Topic, dropped.Ut, null);
                    shedSamples++;
                    shedBytes += dropped.Payload!.Bytes;
                    fromUt = Math.Min(fromUt, dropped.Ut);
                    toUt = Math.Max(toUt, dropped.Ut);
                    topics.Add(key.Topic);
                    nodes.Add(key.Centre);
                    continue;
                }
                if (oldest == null)
                {
                    break;
                }

                var taken = oldestIn[oldest].TakeHead();
                _recordedBytes -= taken.Bytes;
                OpenGap(oldest);
                NoteLostToSaves(TakerOf(oldest), oldest, taken.Ut, _pendingGapSinceUt.TryGetValue(oldest, out var heardUt) ? heardUt : (double?)null);
                shedSamples++;
                shedBytes += taken.Bytes;
                fromUt = Math.Min(fromUt, taken.Ut);
                toUt = Math.Max(toUt, taken.Ut);
                topics.Add(oldest);
                nodes.Add(NodeFor(oldest));
            }

            foreach (var topic in topics)
            {
                if (_recordings.TryGetValue(topic, out var run) && run.Count == 0)
                {
                    _recordings.Remove(topic);
                }
                if (_untimed.TryGetValue(topic, out var waiting) && waiting.Count == 0)
                {
                    _untimed.Remove(topic);
                    _untimedReadAboard.Remove(topic);
                }
            }
            foreach (var key in new List<(string Centre, string Topic)>(_inbound.Keys))
            {
                if (_inbound[key].Count == 0)
                {
                    _inbound.Remove(key);
                }
            }

            NoteShed(shedSamples, shedBytes, fromUt, toUt, topics, nodes);
        }

        // What the budget has dropped since it last said so, so a recorder that sits at its
        // budget reports once per interval and not once per tick.
        private int _shedSamplesUnreported;
        private long _shedBytesUnreported;
        private double _shedFromUt = double.PositiveInfinity;
        private double _shedToUt = double.NegativeInfinity;
        private readonly HashSet<string> _shedTopicsUnreported = new HashSet<string>();
        private readonly HashSet<string> _shedNodesUnreported = new HashSet<string>();
        private double _shedLoggedAtSec = double.NaN;

        private const double ShedLogIntervalSec = 10.0;

        private void NoteShed(int samples, long bytes, double fromUt, double toUt, HashSet<string> topics, HashSet<string> nodes)
        {
            _shedSamplesUnreported += samples;
            _shedBytesUnreported += bytes;
            _shedFromUt = Math.Min(_shedFromUt, fromUt);
            _shedToUt = Math.Max(_shedToUt, toUt);
            _shedTopicsUnreported.UnionWith(topics);
            _shedNodesUnreported.UnionWith(nodes);

            var now = _nowRealSec();
            if (!double.IsNaN(_shedLoggedAtSec) && now - _shedLoggedAtSec < ShedLogIntervalSec)
            {
                return;
            }
            _shedLoggedAtSec = now;
            var ic = System.Globalization.CultureInfo.InvariantCulture;
            LogHost(
                "recorder: over its " + FormatBytes(_recorderBudgetBytes) + " budget, dropped the oldest " + _shedSamplesUnreported + " samples ("
                + FormatBytes(_shedBytesUnreported) + ", UT " + _shedFromUt.ToString("F1", ic) + " to " + _shedToUt.ToString("F1", ic) + ") on "
                + _shedTopicsUnreported.Count + " topics of " + string.Join(", ", _shedNodesUnreported) + "; each states the hole on its next delivered sample");
            _shedSamplesUnreported = 0;
            _shedBytesUnreported = 0;
            _shedFromUt = double.PositiveInfinity;
            _shedToUt = double.NegativeInfinity;
            _shedTopicsUnreported.Clear();
            _shedNodesUnreported.Clear();
        }

        private static string FormatBytes(long bytes) =>
            bytes >= 1L << 20
                ? (bytes / (double)(1L << 20)).ToString("F1", System.Globalization.CultureInfo.InvariantCulture) + " MB"
                : bytes >= 1L << 10
                    ? (bytes / 1024.0).ToString("F1", System.Globalization.CultureInfo.InvariantCulture) + " KB"
                    : bytes + " B";

        /// <summary>Test hook: the clock a release earns its allowance by, apart from the real clock the emitter's keyframe floor also reads.</summary>
        internal void SetReleaseClockForTests(Func<double> nowSec) => _releaseClock = nowSec;

        /// <summary>Test hook: replace the recorder's budget, in bytes.</summary>
        internal int BlackoutReplayExceedancesForTests => _blackoutReplayBudget?.ExceedanceCount ?? 0;

        internal void SetRecorderBudgetForTests(long bytes) => _recorderBudgetBytes = bytes;

        /// <summary>Test hook: the heap the recorder holds now, as <see cref="HeldSampleSize"/> counts it.</summary>
        internal long RecordedBytes => HeldTotalBytes;

        /// <summary>Test hook: how many spans of recorded telemetry wait at nodes or are on their way.</summary>
        internal int SpansInTheNetwork => _delivery?.Spans().Count ?? 0;

        /// <summary>Test hook: those spans.</summary>
        internal IEnumerable<Sitrep.Core.StoreAndForward.SpanMessage> HeldSpansForTests => _delivery.Spans().Select(held => held.Span);

        /// <summary>Test hook: the payloads that have reached <paramref name="centre"/>, or any centre when it is null, and wait to be released.</summary>
        internal IEnumerable<Sitrep.Core.StoreAndForward.SpanPayload> ArrivedForTests(string? centre = null) =>
            _inbound.Where(run => centre == null || run.Key.Centre == centre).SelectMany(run => run.Value.Samples).Select(sample => sample.Payload!);

        /// <summary>Test hook: how many held samples have been unpacked to be released.</summary>
        internal int UnpackedForTests => _heldSampleCodec.Unpacked;

        /// <summary>Test hook: how many unpacked samples are kept for a centre that still waits for them.</summary>
        internal int KeptUnpackedForTests => _unpacked.Count;

        /// <summary>Test hook: what <see cref="RecordedBytes"/> should say, added up from the samples themselves.</summary>
        internal long ReallyHeldBytesForTests =>
            _recordings.Values.Concat(_untimed.Values).Sum(run => run.Bytes) + OwedAgainBytes
            + HeldSpansForTests.SelectMany(span => span.Samples).Select(sample => sample.Payload).Concat(ArrivedForTests()).Distinct().Sum(payload => payload.Bytes);

        /// <summary>Test hook: the budget the recorder is enforcing now.</summary>
        internal long RecorderBudgetBytesNow => _recorderBudgetBytes;

        /// <summary>
        /// Prune every subject's connectivity history to the reveal window
        ///: each per-vessel history would otherwise
        /// grow unbounded under connect/disconnect churn. Called each tick after
        /// FlushReveal, where the global prune was called.
        /// </summary>
        private void PruneAllConnectivityHistory()
        {
            foreach (var node in new List<string>(_subjectConnectivityHistory.Keys))
            {
                PruneConnectivityHistory(node);
            }
        }

        /// <summary>
        /// Prune subject <paramref name="node"/>'s connectivity transitions that
        /// no buffered sample of its topics can ever query again: every entry
        /// strictly older than that subject's oldest still-buffered sample is
        /// unreachable by <see cref="ConnectivityAt"/>. Keeps the last such entry
        /// (the state at the oldest buffered UT). Bounds the history by the reveal
        /// window, never by session length.
        /// </summary>
        private void PruneConnectivityHistory(string node)
        {
            if (!_subjectConnectivityHistory.TryGetValue(node, out var history) || history.Count <= 1)
            {
                return;
            }

            var oldestBufferedUt = double.PositiveInfinity;
            foreach (var kv in _revealBuffer)
            {
                if (NodeFor(kv.Key) != node)
                {
                    continue;
                }
                foreach (var entry in kv.Value)
                {
                    if (entry.Ut < oldestBufferedUt)
                    {
                        oldestBufferedUt = entry.Ut;
                    }
                }
            }

            // Find the last transition at or before the oldest buffered UT,
            // everything strictly before it is unreachable. If nothing is
            // buffered, collapse to the current state alone.
            var keepFrom = 0;
            for (var i = 0; i < history.Count; i++)
            {
                if (history[i].Ut <= oldestBufferedUt)
                {
                    keepFrom = i;
                }
                else
                {
                    break;
                }
            }
            if (keepFrom > 0)
            {
                history.RemoveRange(0, keepFrom);
            }
        }

        /// <summary>
        /// Fail-soft for a throwing connectivity source, twin of
        /// <see cref="FailSoftSignalDelaySource"/>, and recoverable for the same
        /// reason: a per-tick main-thread read of live KSP that hits a transient
        /// null must not permanently freeze/disable comms for the session. Does
        /// not set <see cref="_connectivitySourceDisabled"/> and does not mark the
        /// owning uplink Unavailable; the caller
        /// (<see cref="RefreshConnectivityFromCapability"/>) reverts connectivity
        /// to connected for the throwing tick, and the source is retried next tick.
        /// </summary>
        private void FailSoftConnectivitySource(Exception ex)
        {
            LogHostLimited("connectivity source (owner \"" + _connectivitySourceOwnerId + "\") threw (recoverable, retrying next tick): " + SafeExceptionMessage(ex), "connectivity source");
        }

        /// <summary>
        /// Release every buffered Delayed-channel sample whose UT has reached
        /// its reveal horizon (<paramref name="now"/> − delay), recording it
        /// into the Courier so it goes on the wire. Called once per tick before
        /// the clock advance, so the Courier schedules the freed deliveries and
        /// the same <see cref="ManualClock.AdvanceTo"/> fires them. Runs
        /// independently of the channel loop, so a value that was buffered on an
        /// earlier tick (and whose change-gated channel emitted nothing since)
        /// still surfaces the moment the horizon overtakes it. The post-horizon
        /// tail stays buffered. This is the server-side twin of the SDK
        /// <c>ViewClock.confirmedEdgeUt()</c> clamp (§4.0).
        /// </summary>
        private void FlushReveal(double now)
        {
            if (_revealBuffer.Count == 0)
            {
                return;
            }

            // The pre-outage in-flight tail (finite horizon, captured while the
            // link was up) MUST still reveal as the advancing clock overtakes it,
            // that is the "last delaySeconds of pre-outage telemetry arrives,
            // THEN freezes" behaviour. Samples captured DURING the blackout are
            // not here at all: they are held in _recordings until the link
            // returns (see Hold), and the connectivity gate below is the
            // belt-and-braces guard for an entry buffered just before the cut.
            // The freeze-exempt topics are never in this buffer, see Emit.
            foreach (var topic in new List<string>(_revealBuffer.Keys))
            {
                var list = _revealBuffer[topic];
                var writeIdx = 0;
                for (var readIdx = 0; readIdx < list.Count; readIdx++)
                {
                    var entry = list[readIdx];
                    // Flap-leak fix: mature each entry against the delay that
                    // was in force when it was BUFFERED (captured on the entry),
                    // not the current delay re-read here. A later drop of the
                    // delay authority to 0 therefore cannot prematurely reveal a
                    // still-future sample.
                    var horizonReached = entry.Ut <= now - entry.Delay;
                    // Per-entry freeze gate: an entry reveals only if the link
                    // was up at its UT. A finite-horizon entry is only ever
                    // buffered while connected, so this holds for it.
                    if (horizonReached && ConnectivityAt(NodeFor(topic), entry.Ut))
                    {
                        RecordThrough(topic, entry.Value, entry.Ut);
                    }
                    else
                    {
                        list[writeIdx++] = entry;
                    }
                }

                if (writeIdx < list.Count)
                {
                    list.RemoveRange(writeIdx, list.Count - writeIdx);
                }
                if (list.Count == 0)
                {
                    _revealBuffer.Remove(topic);
                }
            }
        }

        private void ProcessTick(TickJob tick)
        {
            if (_clockBehind || _tickAwaitingClock != null)
            {
                // Counted as outstanding until it has run, so the game goes on declining ticks meanwhile.
                Interlocked.Increment(ref _ticksOutstanding);
                _ticksBehindTheClock.Enqueue(tick);
                return;
            }
            var timing = TickTiming.Start();
            _tickUt = tick.Ut;
            _network.SetCentres(_activeCentreIds);
            RefreshFallbackVantages();
            PinOwnSites();
            // Quickload / timeline-rewind detection: paired 1:1 with the
            // identical check GonogoBodiesServer/ReplayBodiesServer both used
            // to carry separately: now there is exactly one copy. Live KSP's
            // UT jumps BACKWARD on an F9 quickload; without this,
            // ManualClock.AdvanceTo's forward-only no-op leaves the courier
            // wedged on the abandoned pre-quickload timeline. The emitter is
            // reset alongside the courier (for EVERY registered channel at
            // once: ChannelEmitter.Reset already iterates every channel it
            // knows about) so the next Decide per topic is an unconditional
            // keyframe on the new timeline too.
            // A different save is a different timeline whatever its UT says, so
            // its history goes whole rather than from the tick's UT onward.
            // A game load is a new timeline whatever its save or UT says, so held
            // commands from one game never carry into another.
            // The load is taken whether or not the save changed with it, or it would start a second timeline a tick later.
            var loadMarkHeld = LoadMarkHeld();
            var gameRewound = TakeGameRewound();
            var gameLoaded = TakeGameLoaded();
            var markGaveWay = TakeLoadMarkGaveWay();
            var folderChanged = tick.Save != null && _timelineSave != null && tick.Save != _timelineSave;
            var saveChanged = gameLoaded || folderChanged;
            var ic = System.Globalization.CultureInfo.InvariantCulture;
            var why = gameLoaded
                ? "a game was loaded"
                : gameRewound
                    ? "this run's own save was loaded"
                : folderChanged
                    ? "the save changed from '" + _timelineSave + "' to '" + tick.Save + "'"
                    : "the clock went back from UT " + _clock.Now().ToString("F2", ic);
            if (tick.Save != null)
            {
                _timelineSave = tick.Save;
            }
            /*
             * AdvanceDue moves the clock to the newest UT the main thread has offered,
             * and a tick queued earlier can carry a slightly older one: the clock then
             * sits ahead of a tick that is still forward of the previous tick. Only a
             * tick behind the previous tick as well is the game's own clock going back.
             */
            var behindPreviousTick = tick.Ut < _lastTickUt;
            _lastTickUt = tick.Ut;
            var clockWentBack = tick.Ut < _clock.Now() && (behindPreviousTick || markGaveWay);
            /*
             * A marked load resets once, when its save arrives. Reset on the clock going
             * back as well and the first reset restores from whatever save was newest,
             * telling commands the loaded save carries that they will not run.
             */
            if (loadMarkHeld && !saveChanged && !gameRewound)
            {
                _lowestTickWhileMarked = Math.Min(_lowestTickWhileMarked, tick.Ut);
                clockWentBack = false;
            }
            if (clockWentBack || saveChanged || gameRewound)
            {
                var resetUt = Math.Min(tick.Ut, _lowestTickWhileMarked);
                if (gameRewound)
                {
                    var savedUt = Volatile.Read(ref _loadedGame)?.Ut ?? double.NaN;
                    if (!double.IsNaN(savedUt) && !double.IsInfinity(savedUt))
                    {
                        resetUt = Math.Min(resetUt, savedUt);
                    }
                }
                IReadOnlyList<UndoneArrival> undone = Array.Empty<UndoneArrival>();
                if (saveChanged)
                {
                    resetUt = double.NegativeInfinity;
                    _courier.ResetTimeline(double.NegativeInfinity);
                    _clock.Reset(tick.Ut);
                }
                else
                {
                    undone = _courier.ResetTimeline(resetUt);
                }
                var kept = MoveKeptTo(resetUt, saveChanged || gameRewound ? Volatile.Read(ref _loadedGame)?.Token : null, out var owedAtUt);
                OweAgain(resetUt, undone, kept, owedAtUt);
                ForgetOwnSavesAfter(resetUt);
                // The reset emptied the clock, so nothing from the old timeline is owed.
                _clockBehind = false;
                _settleOwedAt = null;
                var loadedToken = Volatile.Read(ref _loadedGame);
                if (loadedToken != null && (saveChanged || gameRewound))
                {
                    RememberOwnSave(loadedToken.Token, loadedToken.Ut);
                }
                CountTimelineReset(resetUt);
                _emitter.Reset(tick.Ut);
                Cadence.ResetTimeline();
                _lastWarmUt.Clear();
                _lastWarmAskedUt.Clear();
                _keptUnwatched.Clear();
                _nextUnwatchedTrimUt = double.NegativeInfinity;
                _nextLaneTrimUt = double.NegativeInfinity;
                ResetLensDelivery();
                // Drop every un-revealed buffered sample: they belong to the
                // abandoned pre-rewind timeline and must never surface on the
                // new one (the reveal-gate analogue of ResetTimeline dropping
                // in-flight Courier deliveries: §7.3 Step 3, on-reset flush).
                _revealBuffer.Clear();
                _recordings.Clear();
                _recordedWhileDark.Clear();
                _heldForUnknownDelay.Clear();
                _untimed.Clear();
                _untimedReadAboard.Clear();
                _uplinkDelayHistory.Clear();
                _recordedBytes = OwedAgainBytes;
                _heldSampleBytes.Clear();
                _releasing.Clear();
                ResetSpanState();
                // Including the recorder's own bookkeeping: a held recording
                // describes the abandoned timeline, and both a "last delivered
                // UT" and an owed gap are statements about a record that no
                // longer exists. Carried forward, the first post-rewind sample
                // on a topic would claim a hole back to a pre-rewind UT.
                _lastRecordedUt.Clear();
                _pendingGapSinceUt.Clear();
                _lastMeasuredStamp = null;
                _unmeasuredSinceUt = null;
                _awaitingFirstMeasuredPath = false;
                _pathMeasuredInContact = false;
                _unmeasuredInContact = false;
                _missingCentres.Clear();
                ForgetTheLossFollowersWereTold();
                foreach (var session in _sessions.Values)
                {
                    session.LaneShownThrough.Clear();
                    session.Reader.RewindTo(resetUt);
                }
                // The connectivity history's UTs belong to the abandoned
                // timeline too: collapse it to the current link state seeded at
                // -Inf so a post-rewind ConnectivityAt lookup fails soft to that
                // state rather than querying pre-rewind transitions.
                // Per-subject: collapse EVERY subject's history to its
                // current link state seeded at -Inf, dropping pre-rewind transitions.
                foreach (var subjectNode in new List<string>(_subjectConnectivityHistory.Keys))
                {
                    _subjectConnectivityHistory[subjectNode] =
                        new List<(double, bool)> { (double.NegativeInfinity, SubjectConnected(subjectNode)) };
                }
                // The pending-uplink roster belongs to the abandoned timeline
                // too, except for a command the restored network still carries:
                // ResetDelivery puts that one back and tells every other
                // request that the load undid it.
                var pendingBefore = _pending.ToList();
                var dispatchersBefore = new Dictionary<string, string>(_pendingDispatcher, StringComparer.Ordinal);
                _pending.Clear();
                _pendingDispatcher.Clear();
                // What became of a command on the abandoned timeline is no news on this one.
                _settled.Clear();
                _settledDispatcher.Clear();
                _notices.Clear();
                _clearedNotices.Clear();
                LogHost("timeline reset at UT " + resetUt.ToString("F2", ic) + ", " + why + ": " + ResetDelivery(tick.Ut, tick.Save, pendingBefore, dispatchersBefore));
                RecomputeChannelBirthFromArchive();
                _failedCommands.Clear();
                _brokenFrom = null;
                _recoveryWithdrawalPending = false;
                BroadcastTimelineReset(resetUt);
                AnnounceTimelineEpoch();
                AwaitLoadedWorld();
                SendKeptAfterTimelineReset(resetUt);
                _craftFirstReadUt = double.NaN;
                if (gameRewound && !saveChanged && loadedToken?.Token is string rewoundTo)
                {
                    SendOwedFirstReadings(rewoundTo, resetUt);
                }
                TimelineResetChangedSave = folderChanged;
                NotifyTimelineResetListeners();
                if (gameRewound)
                {
                    // A real load starts every craft's picture again, whichever save it was of.
                    _craftReadAt.Clear();
                }
                NotifyReadingsDropped(resetUt);
            }
            if (!loadMarkHeld)
            {
                _lowestTickWhileMarked = double.PositiveInfinity;
            }
            NoteTimelineOwed(loadMarkHeld && tick.GameLoading);
            AdvanceWorldWait(tick.GameLoading);

            var activeVesselId = VesselViewProvider.TryGetActiveVesselId(tick.Snapshot);
            var noActiveVessel = activeVesselId == null
                && tick.Snapshot != null
                && !tick.GameLoading
                && _worldWait != WorldWait.Loading
                && !VesselViewProvider.IsVesselPresentButUnidentified(tick.Snapshot);
            _laneCraftThisTick = activeVesselId;
            if (activeVesselId == null && !VesselViewProvider.IsVesselPresentButUnidentified(tick.Snapshot))
            {
                _craftFirstReadUt = double.NaN;
            }
            var destroyedId = VesselViewProvider.TryGetDestroyedActiveVesselId(tick.Snapshot);
            NoteDestroyedCraft(activeVesselId, destroyedId);
            if (activeVesselId != null || _lastMeasuredStamp == null)
            {
                _departedCraft = null;
            }
            NoteLaneViewCraft(tick.Snapshot, activeVesselId, noActiveVessel);
            // Leaving a destroyed craft is the player's act, and clears the screens even of centres its end never reached.
            var leftItsWreck = noActiveVessel && _destroyedUnderThePlayer != null && destroyedId == null;
            var departing = noActiveVessel && _lastActiveVesselId != null && (_craftLeftFor != _lastActiveVesselId || leftItsWreck);
            if (departing)
            {
                _craftLeftFor = _lastActiveVesselId;
                _activeVesselLeft = true;
                _brokenFrom = null;
                // No delay to a craft that is gone will ever be measured.
                DiscardUntimed(NodeId);
                var measured = _lastMeasuredStamp;
                if (destroyedId == _lastActiveVesselId)
                {
                    _destroyedUnderThePlayer = destroyedId;
                    measured = WhereItsEndIsHeard(measured ?? new DelayStamp(0.0));
                }
                var departed = measured != null && !_recoveryWithdrawalPending
                    ? new DepartedCraft(_lastActiveVesselId, InstantBefore(tick.Ut), measured)
                    : null;
                _departedCraft = departed != null && leftItsWreck && _departedCraft is { } ended && ended.VesselId == departed.VesselId
                    ? NoLaterThanItsEndIsHeard(departed, ended)
                    : departed;
                ModeBoard.SetActiveCraft(null);
            }
            if (!departing && noActiveVessel && destroyedId != null && destroyedId == _craftLeftFor)
            {
                /*
                 * The game named the wreck after it stopped naming the craft: the same
                 * end, already timed. The lanes end under the delays measured at that
                 * leaving, so a centre with no route to the craft at its end is told as
                 * an ordinary leaving tells it, where a wreck named at once would not be.
                 */
                if (_destroyedUnderThePlayer != destroyedId && _departedCraft is { } ended && ended.VesselId == destroyedId)
                {
                    EndTheLanesOf(ended, ended.WithdrawnUt);
                }
                _destroyedUnderThePlayer = destroyedId;
            }
            if (leftItsWreck || activeVesselId != null)
            {
                _destroyedUnderThePlayer = null;
            }
            if (activeVesselId != null)
            {
                _craftLeftFor = null;
                if (_lastActiveVesselId != null && _lastActiveVesselId != activeVesselId)
                {
                    _activeVesselSwitched = true;
                    NoteCameApart(tick, activeVesselId);
                    _lastMeasuredStamp = null;
                    _unmeasuredSinceUt = null;
                    _awaitingFirstMeasuredPath = true;
                    _pathMeasuredInContact = false;
                    var holes = HolesASwitchLeaves();
                    DiscardUntimed(NodeId);
                    _subjectLastConnectedDelay.Remove(NodeId);
                    _subjectLastConnectedStamp.Remove(NodeId);
                    ForgetTheDarkCraftSwitchedAwayFrom(tick.Ut);
                    foreach (var hole in holes)
                    {
                        _pendingGapSinceUt[hole.Key] = hole.Value;
                    }
                    _seatSwitchedFrom = "vessel:" + _lastActiveVesselId;
                    _courier.MarkSubjectChanged(NodeId, tick.Ut);
                    /* Once what the old craft held has been handed over under its name, and
                       before this tick's readings, which are the new craft's and must not be
                       addressed to the old one's seat */
                    NoteActiveCraft(tick.Snapshot);
                }
                _lastActiveVesselId = activeVesselId;
                ModeBoard.SetActiveCraft(activeVesselId);
            }

            NoteCraftFollowersLeft(noActiveVessel);

            if (tick.Snapshot != null)
            {
                foreach (var (ownerId, sampler) in _samplers)
                {
                    /*
                     * A sampler is third-party (uplink) code running on the
                     * Courier thread, so an unguarded throw here kills the
                     * thread: the catch below is what keeps it alive.
                     *
                     * Catching alone is not enough. Without owner attribution a
                     * Sample() that throws every tick logs forever and is
                     * re-invoked next tick regardless, so the uplink never goes
                     * Unavailable the way a throwing channel mapper or command
                     * handler makes it (see IsChannelAvailable /
                     * IsCommandAvailable). So this follows the same rule as
                     * those: skip a sampler whose owner is already Unavailable,
                     * whether from a PRIOR tick's throw or a throwing
                     * Register(), and on a throw here attribute it to the
                     * owning uplink via FailSoftSampler so it stops recurring
                     * from the NEXT tick onward.
                     */
                    if (!IsUplinkAvailable(ownerId))
                    {
                        continue;
                    }

                    try
                    {
                        SampleWithoutReused(ownerId, sampler, tick);
                    }
                    catch (Exception ex)
                    {
                        FailSoftSampler(ownerId, sampler, ex);
                    }
                }
            }
            timing.End(ref timing.Samplers);
            _steps.Enter("handles");

            // Capture-on-main / handle-on-Courier sources (see
            // IUplinkHost.AddSampledSource): the captures already ran on the
            // main-loop thread inside RunCaptures; here, on the Courier
            // thread, each captured payload is handed to its handle. Same
            // fail-soft discipline as the sampler loop above, skip a source
            // whose owner already went Unavailable, surface a capture-time
            // throw (recorded main-side) via FailSoftSampledSource, and guard
            // the handle itself so an off-thread handle throw takes only its
            // own owning uplink inert rather than the Courier thread.
            /* The roster is assembled from this tick's SetVesselConnectivity
               calls, which arrive from the handles below, so it starts empty
               here. See ReleaseSubjectsGoneFromTheRoster. */
            _fleetVesselsThisTick.Clear();
            _linksBeforeCaptures = _deliveryInputs.Links;
            var handlePublishes = new List<PublishJob>();
            _handlePublishes = handlePublishes;
            if (tick.Captures != null)
            {
                foreach (var captured in tick.Captures)
                {
                    var source = _sampledSources[captured.Index];
                    if (source.Disabled || !IsUplinkAvailable(source.OwnerId))
                    {
                        continue;
                    }

                    if (captured.Exception != null)
                    {
                        // TRANSIENT: retry next tick instead of permanent disable
                        // (see RetrySampledSourceAfterCaptureThrow: the SCANsat
                        // early-Planetarium-not-ready root cause).
                        RetrySampledSourceAfterCaptureThrow(source, captured.Exception);
                        continue;
                    }

                    // Successful capture: clear any transient-throw streak so a
                    // source that recovered (e.g. Planetarium now ready) is back to
                    // a clean state and its next throw is logged as a fresh attempt.
                    source.ConsecutiveCaptureThrows = 0;

                    _steps.BeginHandle(source.OwnerId);
                    try
                    {
                        source.Handle(captured.Value);
                    }
                    catch (Exception ex)
                    {
                        // A HANDLE throw is off-thread processing of already-captured
                        // data: far more likely a genuine fault than a not-ready
                        // transient, so it keeps the permanent fail-soft (now logged).
                        FailSoftSampledSource(source, ex);
                    }
                    var handleStep = _steps.EndHandle();
                    if (timing.EndOne(ref timing.Handles, ref timing.SlowestHandle, source.OwnerId))
                    {
                        timing.SlowestHandleStep = handleStep;
                    }
                }
            }
            _handlePublishes = null;

            foreach (var announced in handlePublishes)
            {
                NoteRecoveryAnnounced(announced);
            }

            // AUTHORITATIVE delay refresh (§7.3 Step 2): source the reveal-gate
            // delay from the server-side SignalDelay capability every tick,
            // independent of any client subscription: BEFORE the channel loop
            // (so this tick's buffering decisions use the current delay) and
            // hence before FlushReveal. See RefreshSignalDelayFromCapability.
            RefreshSignalDelayFromCapability(tick);

            // Freeze-on-disconnect (server-side enforcement): apply the
            // CONNECTED/DISCONNECTED authority BEFORE the channel loop (so this
            // tick's Emit buffering decisions see it) and before FlushReveal (so
            // a down link withholds every buffered sample, and a reacquisition
            // hands the held recording to the Courier in time for this tick's
            // clock advance to schedule it). See RefreshConnectivityFromCapability.
            RefreshConnectivityFromCapability(tick);

            // Immediately after it, because this is the first point at which the
            // tick's whole vessel catalog is known and the last before anything is
            // scheduled off it.
            ReleaseSubjectsGoneFromTheRoster();

            // The delay ledger is written LAST of the three, because holding a
            // dark subject's light-time needs this tick's connectivity, and both
            // the sampled-source handles (SetVesselDelay) and the delay refresh
            // above run before it is known. See RefreshLedgerDelays.
            RefreshLedgerDelays();
            RememberUplinkDelays(tick.Ut);
            _courier.ReissueWhereRoutesReturned(tick.Ut);
            RepointKeyRoutedStreams();
            AdvanceLensDelivery(tick.Ut);
            ReleaseReadingsNowTimed(tick.Ut);
            using (PerfTelemetry.Time("courier.craftReach"))
            {
                SayCraftReach();
            }
            NoteActivePathMeasurement(tick);
            if (_activeVesselSwitched || _activeVesselLeft)
            {
                WithdrawTheCraftSwitchedAwayFrom(tick.Ut, leftFlight: _activeVesselLeft && !_activeVesselSwitched);
            }
            _activeVesselSwitched = false;
            _activeVesselLeft = false;

            // The DROP EVENT, written after the ledger's delays and well before
            // this tick's _clock.AdvanceTo: a break has to be on the books
            // before any delivery it dooms is allowed to fire, and every
            // scheduled delivery for this tick fires inside that advance.
            ApplyPathBreak(tick);

            // Prune the pending-uplink roster BEFORE the channel loop below so
            // the UplinkPendingTopic mapper (run inside that loop) always
            // observes the current, already-pruned list: see PendingUplink's
            // prediction-only doc comment: entries age out on the PREDICTED
            // round trip (DispatchedAt + 2*OneWaySeconds), independent of
            // whether anything is subscribed.
            BringForwardWhatTravelsOnAShorterDelay(tick.Ut);
            PrunePendingUplinks(tick.Ut);
            FollowPendingPredictions(tick.Ut);
            HoldWhatNeverLeft(tick.Ut);
            timing.End(ref timing.Refresh);
            _steps.Enter("channels");

            foreach (var channelSource in _channelSources)
            {
                var topic = channelSource.Key;
                timing.EndOne(ref timing.Channels, ref timing.SlowestChannel, timing.Topic);
                timing.Topic = topic;
                // Ahead of the cadence and Decide, so the keyframe the reset forced is still owed when the world stands.
                if (_worldWait == WorldWait.Loading || _timelineOwed)
                {
                    continue;
                }
                if (!IsChannelAvailable(topic))
                {
                    // IMPORTANT-A: the owning uplink went Unavailable
                    // (registration threw, or a PRIOR tick's mapper threw
                    // below): every channel it owns goes inert together,
                    // not just the one that originally failed.
                    continue;
                }

                // Before either cadence is consulted, so a topic deferred here is still due on the next tick.
                if (tick.SkippedGroups != null && ReadsAnyOf(topic, tick.SkippedGroups))
                {
                    continue;
                }
                if (tick.ReusedGroups != null && !IsExternalChannel(topic) && DeclaredReaderOfAny(topic, tick.ReusedGroups))
                {
                    continue;
                }

                var map = channelSource.Value;
                var warm = !_subscriptions.IsSubscribed(topic);
                if (warm ? !(FirstReadingOwed(topic, tick.Ut) || WarmSampleDue(topic, tick.Ut)) : !Cadence.IsDue(topic, tick.Ut))
                {
                    continue;
                }
                if (Cadence.IsHeld(topic))
                {
                    _heldRateBudget?.Record(1, tick.Ut);
                }

                object? value;
                try
                {
                    var buildStarted = PublishStats.Enabled ? System.Diagnostics.Stopwatch.GetTimestamp() : 0;
                    var view = ChannelViewFor(topic, tick);
                    if (view != null && _unreadWhen.TryGetValue(topic, out var unread) && unread(view))
                    {
                        continue;
                    }
                    value = map(view);
                    if (value != null) value = WithFieldLocks(topic, value);
                    if (PublishStats.Enabled)
                    {
                        PublishStats.RecordBuild(topic, System.Diagnostics.Stopwatch.GetTimestamp() - buildStarted);
                    }
                }
                catch (Exception ex)
                {
                    // A channel mapper is uplink-authored code, and a throw
                    // here (an unexpected snapshot shape, say) kills the Courier
                    // thread if it escapes. Caught, it fail-softs ONLY this
                    // channel's owning uplink (see FailSoftChannel) and skips to
                    // the NEXT channel this same tick, so every other
                    // registered channel keeps ticking normally.
                    FailSoftChannel(topic, ex);
                    continue;
                }

                if (value == null)
                {
                    var hasDeclaration = _channelDeclarations.TryGetValue(topic, out var declaration);
                    // With no craft flying, a craft's topics have nothing to wait for, whether or not one has flown since the game started.
                    var absenceIsData = hasDeclaration
                        && (declaration.AbsenceIsData || (noActiveVessel && SceneHasNoFlight(tick.Snapshot) && SaysWhetherACraftIsFlying(topic, declaration)));
                    if (hasDeclaration && declaration.NullIsUnreadable)
                    {
                        // The mapper could not take a reading, which is not the
                        // same claim as the subject having no value (see
                        // ChannelDeclaration.NullIsUnreadable). Emit nothing at
                        // all, born or not: the silence is what carries the
                        // client to its `stale` arm, holding the last real
                        // observation with the UT it was made at, and a
                        // tombstone here would overwrite that with a confirmed
                        // nothing. Checked before the birth gate because this
                        // answer does not depend on whether the channel has
                        // spoken before, and it outranks AbsenceIsData, which
                        // makes the opposite claim about the same null.
                        continue;
                    }
                    if (!_born.Contains(topic) && !absenceIsData)
                    {
                        // No data yet for this topic this tick, AND it has
                        // never had a real value (e.g. main menu, before
                        // FlightGlobals is ready), not yet a subject, so
                        // there is nothing to tombstone. Skip this topic
                        // entirely, same as before this fix; other topics/
                        // the clock advance below are unaffected.
                        //
                        // Exception: a channel that opts into
                        // AbsenceIsData (see ChannelDeclaration.AbsenceIsData)
                        // is a genuinely-sometimes-empty subject (e.g.
                        // vessel.target/dock/crew) rather than "no subject
                        // yet": for those, fall through to Decide even
                        // from birth so the client learns "NO DATA" instead
                        // of hanging on "SYNCING" forever.
                        continue;
                    }
                    // else: this channel WAS born (has emitted a real value
                    // before) -- a null now is a legitimate ABSENCE
                    // transition (finding B / M2 tombstone). Fall through
                    // into Decide with the null value: it is change-gated
                    // exactly like any other value (Equals(last, null) ->
                    // change, once; null -> null -> no change, suppressed by
                    // the deadband: see ChannelEmitter.HasChangedBeyondQuantum),
                    // keyframed, delayed, and archived through the SAME path
                    // as a real sample, so late subscribers/scrubs/replays
                    // learn the absence rather than seeing a frozen ghost of
                    // the last real value.
                }
                else
                {
                    _born.Add(topic);
                }

                KeepActiveReadingInLane(topic, value, tick.Ut);

                // C2-1 (second fail-soft round): Decide is ALSO
                // uplink-authored code -- a structured payload's deadband
                // falls back to object.Equals (see
                // ChannelEmitter.HasChangedBeyondQuantum), which invokes the
                // VALUE's own Equals override. Before this fix, a throwing
                // Equals escaped this loop entirely (this call sat OUTSIDE
                // the try/catch above that only guarded map()), skipping
                // _clock.AdvanceTo below for the WHOLE tick -- wedging every
                // OTHER channel's delivery too, not just this one. Guarded
                // exactly like map(): fail-soft ONLY this channel's owning
                // uplink and move on to the next channel, same tick.
                EmissionDecision decision;
                try
                {
                    decision = _emitter.Decide(topic, value, tick.Ut);
                }
                catch (Exception ex)
                {
                    FailSoftChannel(topic, ex);
                    continue;
                }
                if (decision.ShouldEmit)
                {
                    PublishStats.RecordEmit(topic);
                    Emit(topic, decision.Value, tick.Ut);
                }
                if (warm)
                {
                    var retain = Longest(_network.StampFor(NodeFor(topic))) + 2 * WarmIntervalUt;
                    _courier.TrimTopic(NodeFor(topic), topic, tick.Ut - retain);
                }
            }

            timing.EndOne(ref timing.Channels, ref timing.SlowestChannel, timing.Topic);
            PublishGroupsDue(tick.Ut);

            foreach (var publish in handlePublishes)
            {
                ProcessPublish(publish, tick.Ut);
            }
            timing.End(ref timing.Publishes);
            _steps.Enter("reveal");

            // Release any buffered Delayed-channel samples the advancing horizon
            // has now overtaken, BEFORE AdvanceTo so the freed deliveries the
            // Courier schedules fire within this same clock advance (§7.3 Step 1/3).
            FlushReveal(tick.Ut);
            ContinueReleases(tick.Ut);
            PruneAllConnectivityHistory();
            timing.End(ref timing.Reveal);
            _steps.Enter("deliveries");

            // Before the clock moves: a command that lands during this advance is
            // run against the craft that is active now, not the one that was.
            NoteActiveCraft(tick.Snapshot);
            if (!_timelineOwed)
            {
                AdvanceClock(tick.Ut, whole: tick.Done != null);
            }
            if (_clockBehind)
            {
                Interlocked.Increment(ref _ticksOutstanding);
                _tickAwaitingClock = tick;
                _tickAwaitingTiming = timing;
                return;
            }
            FinishTick(tick, ref timing);
        }

        /*
         * A tick is everything up to the clock's advance, the advance, and what
         * follows it. When the advance stops at its budget, what follows waits
         * until the callbacks it left have fired, and a tick that arrives
         * meanwhile waits behind it, so every callback still fires before
         * anything a whole advance would have fired it before: the same game
         * time and the same order, later only by the real clock. Other jobs, a
         * subscribe among them, run in between.
         */
        private TickJob? _tickAwaitingClock;
        private TickTiming _tickAwaitingTiming;
        private readonly Queue<TickJob> _ticksBehindTheClock = new Queue<TickJob>();

        /// <summary>Courier thread: the part of a tick that follows the clock's advance, run once nothing the advance made due is left.</summary>
        private void FinishTick(TickJob tick, ref TickTiming timing)
        {
            // After the clock moves, so a screen re-pointed at a craft's lane is handed it at this tick's instant, as every other delivery of the tick is.
            MoveFollowersHomeOnceItHasHeard();
            RepointLaneViews();
            ReleaseSessionsAtGoneCentres(tick);
            TrimLanes(tick.Ut);
            TrimUnwatched(tick.Ut);
            timing.End(ref timing.Deliveries);
            _steps.Enter("store and forward");
            OffloadRecordings(tick.Ut, null);
            TickDelivery(tick.Ut);
            ContinueInbound(tick.Ut);
            TidyKeptForSaves();
            NoteNewsWaiting();
            if (!tick.GameLoading)
            {
                ReleaseHeldForLoad();
            }
            ReleaseGameStateAfterTick();
            DeliverKeptValues();
            timing.End(ref timing.StoreAndForward);
            timing.Record();
            if (SampleTiming.Enabled)
            {
                LogHost("sample-timing courier ut=" + tick.Ut.ToString("F2", CultureInfo.InvariantCulture) + " " + timing.Describe());
            }
            ReportSlowTick(tick, timing);
            ReportPublishStats();
            ReportCensus();
            // Before the barrier opens: a caller released by it offers the game's UT
            // next, and a stale due time would make that offer queue nothing.
            Volatile.Write(ref _nextDueUt, _clock.NextDueUt);
            tick.Done?.Set();
        }

        /// <summary>Log the window of per-topic publish cost that has just closed, when recording is on and the interval has elapsed.</summary>
        private void ReportCensus()
        {
            if (!Census.Enabled)
            {
                return;
            }
            var line = Census.TryTakeReport(System.Diagnostics.Stopwatch.GetTimestamp());
            if (line != null)
            {
                LogHostInfo(line);
            }
        }

        private void ReportPublishStats()
        {
            if (!PublishStats.Enabled)
            {
                return;
            }
            var lines = PublishStats.TryTakeReport(System.Diagnostics.Stopwatch.GetTimestamp(), Cadence.Describe());
            if (lines == null)
            {
                return;
            }
            foreach (var line in lines)
            {
                LogHostInfo(line);
            }
        }

        /// <summary>Courier thread: notes the job it is about to run, for <see cref="ReportStuckCourier"/>.</summary>
        private void BeginJob(IEngineJob job)
        {
            Volatile.Write(ref _jobKind, job.GetType().Name);
            Volatile.Write(ref _jobFiredAtStart, _clock.FiredCount);
            Volatile.Write(ref _jobStarted, System.Diagnostics.Stopwatch.GetTimestamp());
        }

        /// <summary>Courier thread: the job has finished. One that ran past <see cref="CourierStuckSeconds"/> is reported with how long it took.</summary>
        private void EndJob()
        {
            var started = Volatile.Read(ref _jobStarted);
            Volatile.Write(ref _jobStarted, 0);
            _steps.Clear();
            var seconds = (System.Diagnostics.Stopwatch.GetTimestamp() - started) / (double)System.Diagnostics.Stopwatch.Frequency;
            if (seconds >= CourierStuckSeconds)
            {
                LogHost("a Courier " + Volatile.Read(ref _jobKind) + " ran for " + seconds.ToString("F0", CultureInfo.InvariantCulture)
                    + " s and fired " + (_clock.FiredCount - _jobFiredAtStart) + " clock callbacks; nothing else on the stream ran meanwhile");
            }
            Volatile.Write(ref _jobKind, null);
        }

        /// <summary>
        /// Any thread, called when a tick is declined: when the Courier has been
        /// inside one job for <see cref="CourierStuckSeconds"/> or more, say which
        /// job, where in it, and how many clock callbacks it has fired, at most
        /// once per <see cref="CourierStuckReportIntervalSeconds"/>. While the
        /// Courier runs one job nothing else is answered, a new connection's
        /// subscribes included, and the declined ticks would otherwise leave the
        /// log silent.
        /// </summary>
        internal void ReportStuckCourier()
        {
            var started = Volatile.Read(ref _jobStarted);
            if (started == 0)
            {
                return;
            }
            var now = System.Diagnostics.Stopwatch.GetTimestamp();
            var frequency = (double)System.Diagnostics.Stopwatch.Frequency;
            var seconds = (now - started) / frequency;
            if (seconds < CourierStuckSeconds)
            {
                return;
            }
            var last = Interlocked.Read(ref _lastStuckReport);
            if (last != long.MinValue && (now - last) / frequency < CourierStuckReportIntervalSeconds)
            {
                return;
            }
            if (Interlocked.CompareExchange(ref _lastStuckReport, now, last) != last)
            {
                return;
            }
            var (handle, step, since) = _steps.Current;
            var where = step == null ? ""
                : ", in " + (handle == null ? "" : handle + " step ") + step
                    + " for " + ((now - since) / frequency).ToString("F0", CultureInfo.InvariantCulture) + " s";
            LogHost("the Courier has been running one " + (Volatile.Read(ref _jobKind) ?? "job") + " for "
                + seconds.ToString("F0", CultureInfo.InvariantCulture) + " s" + where
                + "; " + (_clock.FiredCount - Volatile.Read(ref _jobFiredAtStart)) + " clock callbacks fired in it, "
                + Volatile.Read(ref _ticksDeclined) + " ticks declined since the last slow-tick report");
        }

        /// <summary>A tick that takes this many real seconds, on the Courier or in its main-thread captures, is reported: see <see cref="ReportSlowTick"/>.</summary>
        internal const double SlowTickSeconds = 0.1;

        /// <summary>The least real time between two slow-tick reports.</summary>
        private const double SlowTickReportIntervalSeconds = 30;

        private long _lastSlowTickReport = long.MinValue;

        /// <summary>
        /// Say where a slow tick's time went, at most once per
        /// <see cref="SlowTickReportIntervalSeconds"/>. A tick that outlasts the
        /// interval between ticks is what makes <see cref="TryTick"/> decline
        /// them, and the stream thins with nothing else to show for it, so the
        /// report names the phase, the slowest handle and channel, and how many
        /// ticks were declined since the last one. The captures are reported
        /// beside it because they are the half of a tick the game itself waits on.
        /// </summary>
        private void ReportSlowTick(TickJob tick, TickTiming timing)
        {
            var captureSeconds = tick.CaptureStopwatchTicks / (double)System.Diagnostics.Stopwatch.Frequency;
            if (timing.TotalSeconds() < SlowTickSeconds && captureSeconds < SlowTickSeconds)
            {
                return;
            }
            var now = System.Diagnostics.Stopwatch.GetTimestamp();
            if (_lastSlowTickReport != long.MinValue
                && (now - _lastSlowTickReport) / (double)System.Diagnostics.Stopwatch.Frequency < SlowTickReportIntervalSeconds)
            {
                return;
            }
            _lastSlowTickReport = now;
            LogHost("slow tick at UT " + tick.Ut.ToString("F0", CultureInfo.InvariantCulture) + ": " + timing.Describe()
                + "; main-thread captures " + (captureSeconds * 1000).ToString("F0", CultureInfo.InvariantCulture) + " ms"
                + " (" + tick.CaptureTiming.Describe() + ")"
                + "; game sample " + (tick.SampleStopwatchTicks * 1000.0 / System.Diagnostics.Stopwatch.Frequency).ToString("F0", CultureInfo.InvariantCulture) + " ms"
                + "; " + Interlocked.Exchange(ref _ticksDeclined, 0) + " ticks declined since the last report");
        }

        /// <summary>Real time spent in each phase of one <see cref="ProcessTick"/>, in stopwatch ticks.</summary>
        private struct TickTiming
        {
            public long Samplers;
            public long Handles;
            public long Refresh;
            public long Channels;
            public long Publishes;
            public long Reveal;
            public long Deliveries;
            public long StoreAndForward;
            public (long Ticks, string? Name) SlowestHandle;

            /// <summary>The step of the slowest handle that took longest, where it named its own steps.</summary>
            public (long Ticks, string? Name) SlowestHandleStep;
            public (long Ticks, string? Name) SlowestChannel;

            /// <summary>Hands each phase of the finished tick to <see cref="PerfTelemetry"/>.</summary>
            public void Record()
            {
                if (!PerfTelemetry.Enabled)
                {
                    return;
                }
                PerfTelemetry.RecordTicks("courier.samplers", Samplers);
                PerfTelemetry.RecordTicks("courier.handles", Handles);
                PerfTelemetry.RecordTicks("courier.refresh", Refresh);
                PerfTelemetry.RecordTicks("courier.channels", Channels);
                PerfTelemetry.RecordTicks("courier.publishes", Publishes);
                PerfTelemetry.RecordTicks("courier.reveal", Reveal);
                PerfTelemetry.RecordTicks("courier.deliveries", Deliveries);
                PerfTelemetry.RecordTicks("courier.storeAndForward", StoreAndForward);
                PerfTelemetry.RecordTicks("courier.tick", System.Diagnostics.Stopwatch.GetTimestamp() - _started);
            }

            /// <summary>The channel the loop is on, charged at the next <see cref="EndOne"/>. Null before the first.</summary>
            public string? Topic;

            private long _started;
            private long _mark;

            public static TickTiming Start()
            {
                var now = System.Diagnostics.Stopwatch.GetTimestamp();
                return new TickTiming { _started = now, _mark = now };
            }

            /// <summary>Charge the time since the last mark to <paramref name="phase"/>.</summary>
            public void End(ref long phase)
            {
                var now = System.Diagnostics.Stopwatch.GetTimestamp();
                phase += now - _mark;
                _mark = now;
            }

            /// <summary>As <see cref="End"/>, for one named item of a phase, keeping the slowest. Answers whether this item is now the slowest.</summary>
            public bool EndOne(ref long phase, ref (long Ticks, string? Name) slowest, string? name)
            {
                var now = System.Diagnostics.Stopwatch.GetTimestamp();
                var spent = now - _mark;
                phase += spent;
                _mark = now;
                if (name != null && spent > slowest.Ticks)
                {
                    slowest = (spent, name);
                    return true;
                }
                return false;
            }

            public double TotalSeconds() =>
                (System.Diagnostics.Stopwatch.GetTimestamp() - _started) / (double)System.Diagnostics.Stopwatch.Frequency;

            public string Describe()
            {
                return Ms(System.Diagnostics.Stopwatch.GetTimestamp() - _started) + " ms (samplers " + Ms(Samplers)
                    + ", handles " + Ms(Handles) + Slowest(SlowestHandle) + StepOf(SlowestHandleStep)
                    + ", refresh " + Ms(Refresh)
                    + ", channels " + Ms(Channels) + Slowest(SlowestChannel)
                    + ", publishes " + Ms(Publishes)
                    + ", reveal " + Ms(Reveal)
                    + ", deliveries " + Ms(Deliveries)
                    + ", store and forward " + Ms(StoreAndForward) + ")";
            }

            private static string StepOf((long Ticks, string? Name) step) =>
                step.Name == null ? "" : " (slowest step " + step.Name + " " + Ms(step.Ticks) + ")";

            private static string Slowest((long Ticks, string? Name) slowest) =>
                slowest.Name == null ? "" : " of which " + slowest.Name + " " + Ms(slowest.Ticks);

            private static string Ms(long ticks) =>
                (ticks * 1000.0 / System.Diagnostics.Stopwatch.Frequency).ToString("F0", CultureInfo.InvariantCulture);
        }

        private void ProcessPublish(PublishJob publish) => ProcessPublish(publish, _clock.Now());

        /// <summary>
        /// Whether <paramref name="publish"/> gives a value to the present state of the craft on
        /// screen while that craft is a wreck. Its state was withdrawn when it ended, and an Uplink
        /// that goes on reading the scene would put it back. The record of how it ended still goes.
        /// </summary>
        private bool IsAReadingOfAWreck(PublishJob publish) =>
            _destroyedUnderThePlayer != null
            && publish.Payload != null
            && publish.SaidBy == null
            && _channelDeclarations.TryGetValue(publish.Topic, out var declaration)
            && declaration.Delivery == Delivery.LossyLatest
            && IsActiveCraftTopic(publish.Topic, declaration);

        /// <param name="nowUt">The UT the publish is being processed at: the clock's position for a queued publish, and the tick's own UT for one a handle made during that tick, before the clock reaches it.</param>
        private void ProcessPublish(PublishJob publish, double nowUt)
        {
            NoteRecoveryAnnounced(publish);
            if (IsAReadingOfAWreck(publish))
            {
                return;
            }
            KeepPublishedReadingInLane(publish, nowUt);
            // The mode is the dashboard's own state and is said through a load, where a reading of the game is held back.
            if (!publish.WithNoTick
                && ((!_subscriptions.IsSubscribed(publish.Topic) && (_worldWait != WorldWait.None || _timelineOwed || !KeepsUnwatched(publish.Topic, Math.Min(publish.Ut, nowUt))))
                    || (!IsModeTopic(publish.Topic) && HoldUntilWorldStands(publish))))
            {
                return;
            }

            // C1-pub: publish.Ut is caller/uplink-stamped (typically via
            // IUplinkHost.NowUt(), read at some earlier point), entirely
            // independent of the Tick-driven clock advance. If a quickload
            // rewinds _clock backward AFTER an uplink captured its "now"
            // but BEFORE it got around to calling Publish, that captured ut
            // is a ghost from the abandoned timeline -- now numerically
            // AHEAD of the rewound clock's current position. Recording it
            // as-is would insert a sample stamped ahead of "now" into the
            // (already-reset) archive: Courier.ResetTimeline's retroactive
            // prune only ever runs AT the moment of the rewind itself, so it
            // can never catch a ghost that arrives strictly afterward.
            // Clamp forward to "now" instead of recording it as stamped.
            var ut = publish.Ut > nowUt + PublishUtToleranceSeconds ? nowUt : publish.Ut;

            EmissionDecision decision;
            try
            {
                decision = _emitter.Decide(publish.Topic, publish.Payload, ut);
            }
            catch (Exception ex)
            {
                FailSoftChannel(publish.Topic, ex);
                return;
            }
            if (decision.ShouldEmit && publish.SaidBy != null)
            {
                EmitSaidBy(publish.Topic, publish.SaidBy, decision.Value, ut, stampedAtPublish: publish.Ut < nowUt);
                return;
            }
            if (decision.ShouldEmit)
            {
                // Event-driven publish rides the SAME reveal gate as a
                // Tick-driven channel. A Delayed publish is buffered and
                // released by a subsequent Tick's FlushReveal (ProcessPublish
                // carries no clock advance of its own: the horizon only moves on
                // Tick). comms.delay is one of those now, and the gate does not
                // lose its number by it: Emit snoops the value on the way past,
                // before the horizon is consulted.
                Emit(publish.Topic, decision.Value, ut, stampedAtPublish: publish.Ut < nowUt);
                HandOverIfSentAtOnce(publish.Topic, ut);
            }
        }

        /// <summary>
        /// Whether a command is held for the signal delay before it runs.
        ///
        /// <para>The contract's own <c>[SitrepCommand(Delayed = ...)]</c> is the
        /// answer, because the SDK codegen turns that same attribute into the
        /// table a client's delay UX reads: the mod and the console cannot
        /// disagree about a command when neither of them holds an opinion of its
        /// own. <see cref="CommandDeclaration.Delay"/> is consulted only for an
        /// id nothing tags, which in a shipped build is nothing at all.</para>
        ///
        /// <para>An id neither tags nor declares rides the delay, which is the
        /// same answer this made before the catalog existed and the safe
        /// direction to be wrong in: a delayed command that should have been
        /// instant arrives late, an instant one that should have been delayed
        /// has already skipped the gap.</para>
        /// </summary>
        private bool ResolveCommandDelay(string command)
        {
            DelayRole declared;
            if (CommandDelayCatalog.TryGetDelay(command, out declared))
            {
                return declared == DelayRole.Delayed;
            }

            return !_commandDeclarations.TryGetValue(command, out var declaration)
                || declaration.Delay == DelayRole.Delayed;
        }

        /// <summary>
        /// <paramref name="gate"/> as a dispatch reads it: advice is published
        /// for the operator and never stops the command, so it sends as a Pass.
        /// </summary>
        private static GateVerdict Sendable(GateVerdict gate) =>
            gate.Outcome == GateOutcome.Advise ? GateVerdict.Pass() : gate;

        /// <summary>
        /// Whether a gate verdict that blocks a command is left to the arrival
        /// check rather than refused where the command was sent.
        ///
        /// <para>A delayed command reaches its subject after the signal delay, so
        /// the state a gate read at the press may no longer hold when it lands,
        /// and the sender's view may be older still. The verdict is advice to the
        /// operator, who may send anyway, and <see cref="RunArrived"/> reads the
        /// gates again on arrival, where the game decides. A verdict of
        /// <see cref="GateOutcome.Abstain"/> is a malformed call and is still
        /// refused. An instant command has no arrival to wait for, so its gate
        /// decides at the press.</para>
        /// </summary>
        private static bool GateDecidesOnArrival(bool delayed, GateVerdict gate) =>
            delayed && (gate.Outcome == GateOutcome.Fail || gate.Outcome == GateOutcome.Unknown);

        /// <summary>
        /// The node <paramref name="job"/> addresses: its declared
        /// <see cref="CommandDeclaration.Subject"/>, with every
        /// <c>"{args.X}"</c> segment filled from <paramref name="job"/>'s own
        /// args and resolved through <see cref="NodeFor"/>, the same lookup a
        /// channel's telemetry resolves its node through. Falls back to
        /// <see cref="NodeId"/> for a command with no Subject (TrueNow, or a
        /// declaration this dispatch could not find), which is also what
        /// <see cref="NodeFor"/> resolves an unrecognised topic to. A Subject
        /// under a per-vessel namespace whose key cannot be placed resolves to
        /// <see cref="UnplacedLensNode"/>, so the command is refused rather than
        /// timed by the active craft.
        /// </summary>
        private string ResolveSubjectNode(DispatchCommandJob job) => ResolveSubjectNode(job.Command, job.Args);

        private string ResolveSubjectNode(string command, object? args)
        {
            if (!_commandDeclarations.TryGetValue(command, out var declaration)
                || string.IsNullOrEmpty(declaration.Subject))
            {
                return NodeId;
            }

            return NodeFor(FillSubjectArgs(declaration.Subject, args));
        }

        /// <summary>
        /// Replaces every <c>"{args.X}"</c> segment in <paramref name="subject"/>
        /// with the dispatch's own arg named <c>X</c> (case-insensitive property
        /// or dictionary-key lookup, via the same <see cref="GateArguments"/> a
        /// gate requirement reads its args through). A segment whose name the
        /// args do not carry fills in empty, which resolves through
        /// <see cref="NodeFor"/> exactly like any other topic this Uplink never
        /// declared: to <see cref="NodeId"/>, or to <see cref="UnplacedLensNode"/>
        /// under a per-vessel namespace, never a thrown exception on the
        /// Courier thread.
        /// </summary>
        private static string FillSubjectArgs(string subject, object? args)
        {
            var open = subject.IndexOf("{args.", StringComparison.Ordinal);
            if (open < 0)
            {
                return subject;
            }

            var arguments = new GateArguments(args);
            var result = new StringBuilder();
            var cursor = 0;
            while (open >= 0)
            {
                var close = subject.IndexOf('}', open);
                if (close < 0)
                {
                    break;
                }
                result.Append(subject, cursor, open - cursor);
                var name = subject.Substring(open + 6, close - open - 6);
                result.Append(arguments.TryGet(name, out var value)
                    ? Convert.ToString(value, CultureInfo.InvariantCulture)
                    : "");
                cursor = close + 1;
                open = subject.IndexOf("{args.", cursor, StringComparison.Ordinal);
            }
            result.Append(subject, cursor, subject.Length - cursor);
            return result.ToString();
        }

        /// <summary>
        /// The args a dispatch's gates read: the call bound to the command's
        /// declared args type, so an argument the wire omitted reads as the
        /// default the handler will act on. A gate that read the raw bag would
        /// see no <c>site</c> on a launch that leaves it out and judge nothing,
        /// while the handler launched from the default site.
        /// </summary>
        private object? GateSubject(string command, object? args)
        {
            if (args == null
                || !_commandArgTypes.TryGetValue(command, out var argsType)
                || argsType == typeof(object))
            {
                return args;
            }
            return BindCommandArgs(args, argsType) ?? args;
        }

        /// <summary>
        /// Refuses a cancel, a send again, a dismissal or a gate check whose args
        /// cannot be read, with the argument named. These are answered on the
        /// Courier thread ahead of the handler stores, so the dispatch-time
        /// check that covers every registered command never sees them.
        /// </summary>
        private bool RefuseUnreadableBuiltInArgs(DispatchCommandJob job)
        {
            Type? argsType = job.Command switch
            {
                UplinkCancelCommand => typeof(UplinkCancelRequest),
                UplinkResendCommand => typeof(UplinkResendRequest),
                UplinkDismissCommand => typeof(UplinkDismissRequest),
                GateCheckCommand => typeof(GateCheckRequest),
                _ => HostCommandArgsType(job.Command),
            };
            if (argsType == null)
            {
                return false;
            }

            string? reason = CommandArgsShape.Violation(job.Command, job.Args, argsType);
            if (reason == null)
            {
                try
                {
                    BindCommandArgs(job.Args, argsType);
                }
                catch (Exception ex)
                {
                    reason = $"args of \"{job.Command}\" do not bind to {argsType.Name}: {SafeExceptionMessage(ex)}";
                }
            }

            if (reason == null)
            {
                return false;
            }

            if (job.OnMalformed != null) job.OnMalformed(reason);
            else job.OnRefused?.Invoke(FaultCode.InvalidEnvelope, reason);
            job.Done?.Set();
            return true;
        }

        private void ProcessDispatchCommand(DispatchCommandJob job)
        {
            if (RefuseUnreadableBuiltInArgs(job))
            {
                return;
            }

            // A cancel, a send again or a dismissal acts on the store-and-forward network
            // or the queue, which live on this thread; it never runs on the game's main thread.
            if (TryHandleUplinkAction(job) || TryHandleHostCommand(job) || TryHandleModeCommand(job))
            {
                return;
            }

            // A gate check reads the scene on the game's main thread, as a command does.
            if (string.Equals(job.Command, GateCheckCommand, StringComparison.Ordinal) && HoldWhileLoading(job, listed: false))
            {
                return;
            }

            if (TryHandleGateCheck(job))
            {
                return;
            }

            // IMPORTANT-A: an unknown command AND a command whose owning
            // uplink has gone Unavailable are treated identically at the WIRE
            // level, one "unknown/unavailable command" refusal code. They are
            // told apart only in the sentence an operator reads, because the
            // two ask for different things to be looked at: a version skew
            // versus one named uplink that has failed.
            //
            // Refused rather than dropped, because silence here is
            // indistinguishable from a command still in flight from every
            // consumer's vantage. The client's loss timer would reject the
            // promise as "signal-lost" when the link was fine, and the
            // operator's queue could not call it a failure at all: this exit
            // returns BEFORE the pending bookkeeping below, so there is no queue
            // entry to classify and the path was never down. The blast radius is
            // an uplink, not a command: one throwing mapper marks its owning
            // uplink Unavailable and every command that uplink owns lands here,
            // so a whole widget fails while the board shows a healthy link.
            // BOTH stores. They are deliberately disjoint at invoke time, and this
            // gate reading only one of them refuses every vantage-aware command
            // before its handler is reached, with the same sentence a command that
            // does not exist gets. Adding a handler store means finding every
            // reader of the existing one, and this is the easiest reader to miss.
            if (!IsCommandAvailable(job.Command)
                || (!_commandHandlers.ContainsKey(job.Command)
                    && !_vantageCommandHandlers.ContainsKey(job.Command)))
            {
                job.OnRefused?.Invoke(FaultCode.CommandUnavailable, RefusalReason(job.Command));
                job.Done?.Set();
                return;
            }

            if (job.Args != null && _sessionCommands.Contains(job.Command))
            {
                _originByArgs.Set(job.Args, new CommandOrigin(job.SessionId ?? "", job.ClientRequestId ?? ""));
            }

            var unbindable = UnbindableArgsReason(job.Command, job.Args);
            if (unbindable != null)
            {
                if (job.OnMalformed != null) job.OnMalformed(unbindable);
                else job.OnRefused?.Invoke(FaultCode.InvalidEnvelope, unbindable);
                job.Done?.Set();
                return;
            }

            if (RefuseIfFromAnotherTimeline(job))
            {
                job.Done?.Set();
                return;
            }

            if (HoldWhileLoading(job, listed: true))
            {
                return;
            }

            // Declared gates, evaluated before the handler runs and before the
            // Courier is involved, from the declaration alone. No actuator
            // performs a facility check: an actuator that did would be a second
            // source of truth able to disagree with the declaration the
            // addressability set is published from.
            //
            // Inert until a command declares a requirement: Requires defaults
            // empty, so EvaluateGates returns Pass on the first check.
            var delayed = ResolveCommandDelay(job.Command);
            var gate = Sendable(EvaluateGates(job.Command, new GateArguments(GateSubject(job.Command, job.Args)), job.Vantage));
            if (GateDecidesOnArrival(delayed, gate))
            {
                gate = GateVerdict.Pass();
            }
            if (gate.Outcome == GateOutcome.Fail)
            {
                // A DECIDED refusal: the gate looked at live state and the answer
                // was no. It rides the normal result channel as a failed
                // CommandResult, so the client lands in `refused` with the
                // comparison attached.
                //
                // Deliberately NOT OnRefused, which emits a commandUnavailable error
                // frame: that lands the client in `failed`, where
                // classifyCommandRejection reports "the machinery broke, a retry
                // may work". A limit breach is neither of those things. Nothing
                // broke, and no number of retries moves a limit.
                RememberNotice(job, null);
                job.OnResult(GateRefusalResult(gate));
                job.Done?.Set();
                return;
            }
            if (gate.Outcome != GateOutcome.Pass)
            {
                // Abstain cannot mean "allow" here. It means a requirement
                // declared an argument path this call did not carry, so the gate
                // could not be evaluated on a REAL dispatch, which is a bad
                // declaration or a malformed call rather than a permission. Same
                // treatment as Unknown: refuse and say so, per fail-closed.
                //
                // These two stay on the error-frame path deliberately. Neither
                // decided anything, so neither is a refusal an operator can act
                // on: they are a bad declaration or unreadable live state, which
                // IS the machinery-broke class, and the prose naming the cause is
                // the whole value of them.
                job.OnRefused?.Invoke(FaultCode.CommandUnavailable, GateRefusalReason(job.Command, gate));
                job.Done?.Set();
                return;
            }

            if (!delayed)
            {
                // Ground infrastructure (e.g. kerbcast negotiate): bypasses
                // the Courier's light-time delay model entirely: see the
                // design doc §4.3. Routed through InvokeCommandHandler (the
                // SAME funnel the delayed path uses via
                // Courier.SetCommandHandler) so a throwing handler is
                // refused, and takes down only itself, instead of killing
                // the Courier thread.
                if (HandToWorker(job) || HandToMainThread(job.Command, job.Args, job.Vantage, handed => Carry(job, handed)))
                {
                    return;
                }
                Carry(job, InvokeCommandHandler(job.Command, job.Args, job.Vantage));
                return;
            }

            // Which node this command addresses: the command's own declared
            // Subject topic (a career order's home-command ledger, a kOS
            // command's CPU, everything else the active craft), resolved
            // through the SAME NodeFor a channel's telemetry resolves its
            // node through, so a command can never disagree with the topic it
            // names.
            var node = ResolveSubjectNode(job);

            if (RefuseIfAnotherCraftIsActive(job, node))
            {
                return;
            }

            // The seat of the craft itself is no distance from it: a continuous input from there runs at once, with or without a link.
            if (IsOwnSeat(job.Vantage, node) && IsContinuousInput(job))
            {
                if (HandToMainThread(job.Command, job.Args, job.Vantage, handed => Carry(job, handed)))
                {
                    return;
                }
                Carry(job, InvokeCommandHandler(job.Command, job.Args, job.Vantage));
                return;
            }

            // Comms-loss uplink gate: honest silence. A DELAYED command (a kOS
            // keystroke, a vessel actuation) dispatched while the link to its
            // subject is DOWN must be DROPPED (no execute, no response),
            // symmetric with the reveal gate freezing the DOWNLINK on
            // disconnect (see RevealDelayFor's !_commsConnected freeze).
            // Without this the command would ride the Courier's light-time
            // delay and reach the subject after the blackout as if it never
            // happened, the live-observed bug where keystrokes still reached
            // the CPU during signal loss. _commsConnected is Courier-thread
            // state (set by the tick job in ApplyConnectivity), read here on
            // that same thread.
            // A delayed command for a craft is held and routed rather than dropped
            // when there is no live path: store-and-forward takes it from here.
            if (TryDispatchHeld(job, node))
            {
                return;
            }

            // The live path tags the order with the active craft, so with none
            // loaded it would be tagged with the one the game left.
            if (RefuseIfNoCraftIsLoaded(job, node))
            {
                return;
            }

            // With no delay known to the subject there is no figure to time the
            // order by. Refused where it was pressed.
            if (!DelayKnown(job.Vantage, node))
            {
                RememberNotice(job, null);
                job.OnResult(CommandResult.Fail(CommandErrorCode.NoConnection, SubjectDelayUnknownDetail));
                job.Done?.Set();
                return;
            }

            // What a centre is told at the press is what its own plan says, so
            // the press reads the same whether or not the far link is really up.
            var plannedSeconds = PlannedLiveSeconds(job, node);
            var lostOnTheWay = !CanSend(job.Vantage, node);
            var sentSeconds = plannedSeconds ?? (lostOnTheWay ? SecondsIntoALostLink(job.Vantage, node) : UplinkDelayTo(job.Vantage, node));
            if (sentSeconds == null)
            {
                RememberNotice(job, null);
                job.OnResult(CommandResult.Fail(CommandErrorCode.NoConnection, SubjectDelayUnknownDetail));
                job.Done?.Set();
                return;
            }

            // Uplink signal delay: a delayed command must reach its subject at
            // t0 + the LIVE one-way signal delay, symmetric with the downlink
            // reveal gate (RevealDelayFor). Without this the Courier used its
            // fixed network hop (0 in production), so keystrokes and vessel
            // actuation reached the craft near-instantly while the downlink
            // respected the full delay. When there is no live signal delay
            // (source absent, or magnitude NaN/Inf/≤0: same cases RevealDelayFor
            // collapses to "reveal live"), pass null so the Courier keeps its
            // historical network-hop delay.
            // Command delay now rides the same per-(vantage, node) ledger as
            // telemetry: DelayTo(vantage, node) == the whole-network
            // default == the live signal delay (driven by SetDefaultDelay in
            // CaptureSignalDelay). Used for the pending-uplink prediction here
            // and, via the Courier's own DelayTo fallback below, for the actual
            // round-trip. NaN/Inf/<=0 already collapse to 0 inside SetDefaultDelay.
            var uplinkDelay = sentSeconds.Value;

            var requestId = NextRequestId();

            // Ground-side pending-uplink bookkeeping (system.uplink.pending) --
            // prediction-only, dispatch-time facts only (see PendingUplink's
            // doc comment). Only a genuinely delayed dispatch (a live signal
            // delay > 0) is worth predicting a round trip for; uplinkDelay is
            // null both when there is no live delay authority AND when it
            // resolved to <= 0 -- either way there is no meaningful "in
            // flight" window to show, so nothing is enqueued (D==0 is not
            // enqueued). Reuses the SAME requestId passed to
            // _courier.DispatchCommand below so PendingUplink.Id correlates
            // with the underlying dispatch.
            if (uplinkDelay > 0)
            {
                if (job.SessionId != null)
                {
                    _pendingDispatcher[requestId] = job.SessionId;
                }
                _pending.Add(new PendingUplink
                {
                    Id = requestId,
                    ClientRequestId = job.ClientRequestId,
                    Command = job.Command,
                    Label = job.Label ?? "",
                    Topic = job.Topic ?? "",
                    // job.Vantage is a non-nullable readonly string (see
                    // DispatchCommandJob) -- no ?? needed, and adding one here
                    // regressed Roslyn's nullable-flow confidence for the
                    // later job.Vantage read passed to
                    // _courier.DispatchCommand below (CS8604).
                    Vantage = job.Vantage,
                    DispatchedAt = PressUt(),
                    OneWaySeconds = uplinkDelay,
                    // What the command asked for, when it is a declared control
                    // channel's write half. Still a dispatch-time fact (see
                    // PendingUplink.CommandedValue): the engine is reading the
                    // args it was handed, never the craft. Null for every other
                    // command, which is most of them.
                    CommandedValue = CommandedScalar(job),
                });
                job.PendingId = requestId;

                // Told to the DISPATCHING CLIENT, correlated by the request id
                // it chose, which the pending queue above deliberately cannot
                // carry (its Id is engine-minted, because two clients can pick
                // the same request id and a broadcast channel cannot pair
                // them). Same branch and same number, so a client's loss
                // deadline and the engine's own flight time cannot disagree.
                job.OnAccepted?.Invoke(uplinkDelay);
            }

            if (lostOnTheWay)
            {
                // Sent into a link that is not there, on the centre's plan or on
                // the delay it last knew. It never arrives and nothing answers,
                // so the centre learns of the loss when the reply it predicted
                // fails to come, a round trip after the press and no sooner. A
                // zero delay is still told, so the client has a deadline to
                // settle it by.
                if (uplinkDelay <= 0)
                {
                    job.OnAccepted?.Invoke(0.0);
                }
                job.Done?.Set();
                return;
            }

            // No explicit uplinkDelaySeconds: the Courier falls back to
            // DelayTo(vantage, node) -- the same ledger delay used above -- so
            // telemetry and command delay share one per-(vantage, node) model.
            _courierJobs[requestId] = job;
            var clientRequestId = job.ClientRequestId;
            var command = job.Command;
            _courier.DispatchCommand(
                node,
                requestId,
                job.Command,
                job.Args,
                job.Vantage,
                response => AnswerLivePath(requestId, clientRequestId, command, response),
                uplinkDelaySeconds: IsOwnSite(job.Vantage, node) ? 0.0 : (double?)null,
                correlation: clientRequestId,
                label: job.Label ?? "",
                topic: job.Topic ?? "",
                craft: string.Equals(node, NodeId, StringComparison.Ordinal) ? _activeCraftId : null,
                sendOrder: ++_sendOrder,
                sentAtUt: PressUt());
            job.Carried = true;

            // The response rides the delay and lands on a later tick, which a
            // caller blocked on Done cannot produce, so Done marks the dispatch
            // as handed to the Courier rather than as answered.
            job.Done?.Set();
        }

        /// <summary>
        /// Settles a dispatch that threw on its way through the host: it is
        /// refused aloud, with what failed and whether the command had already
        /// left, and the command is refused from then on as a throwing handler
        /// leaves it. A command that never left takes its pending entry with it,
        /// since nothing is in flight for that entry to describe.
        /// </summary>
        private void FailDispatch(DispatchCommandJob job, Exception ex)
        {
            try
            {
                if (!job.Carried && job.PendingId != null)
                {
                    var id = job.PendingId;
                    _pending.RemoveAll(entry => entry.Id == id);
                    _pendingDispatcher.Remove(id);
                    _deliveryJobs.Remove(id);
                }
                if (!job.Carried)
                {
                    foreach (var id in _courierJobs.Where(entry => ReferenceEquals(entry.Value, job)).Select(entry => entry.Key).ToList())
                    {
                        _courierJobs.Remove(id);
                    }
                }
                var reason = FailSoftCommand(
                    job.Command,
                    job.Carried
                        ? "the host failed after it was sent, so it may still run"
                        : "the host failed while sending it, and it was not sent",
                    ex);
                job.OnRefused?.Invoke(FaultCode.CommandUnavailable, reason);
            }
            catch (Exception refusalEx)
            {
                LogHost("command \"" + job.Command + "\" could not be refused after its dispatch threw: " + SafeExceptionMessage(refusalEx));
            }
            finally
            {
                job.Done?.Set();
            }
        }

        /// <summary>
        /// The scalar a control-channel write carried, or null.
        /// </summary>
        ///
        /// <remarks>
        /// The command-to-value-key map is reflected once and cached: it is a
        /// fact about the contract assembly's attributes, so it cannot change
        /// while the mod is loaded, and reflecting per dispatch would put a
        /// type walk on the command path.
        /// </remarks>
        private double? CommandedScalar(DispatchCommandJob job)
        {
            _controlChannelValueKeys ??= ControlChannelDescriptor.ValueKeyByCommand();
            if (_controlChannelValueKeys.TryGetValue(job.Command, out var key))
            {
                return ControlChannelDescriptor.ScalarFrom(job.Args, key);
            }
            var setsValue = CommandAttribute(job.Command)?.SetsValue;
            if (!string.IsNullOrEmpty(setsValue))
            {
                return ControlChannelDescriptor.ScalarFrom(job.Args, char.ToLowerInvariant(setsValue![0]) + setsValue.Substring(1));
            }
            return BooleanStateFrom(job.Args);
        }

        /// <summary>
        /// The state a switch command asks for, as 1 or 0, from the boolean
        /// <c>state</c> or <c>enabled</c> its args carry, or null when they carry
        /// neither. A switch that is no control channel has no declared value key,
        /// and its press would otherwise reach another screen with no value on it.
        /// </summary>
        private static double? BooleanStateFrom(object args)
        {
            if (!(args is IDictionary<string, object> bag))
            {
                return null;
            }
            foreach (var key in new[] { "state", "enabled" })
            {
                if (bag.TryGetValue(key, out var raw) && raw is bool state)
                {
                    return state ? 1d : 0d;
                }
            }
            return null;
        }

        /// <summary>
        /// The <see cref="SitrepCommandAttribute"/> declaring <paramref name="command"/>
        /// on its args type, or null when the command has no typed args. One args
        /// type can declare several commands, so the declaration read is the one
        /// naming this command.
        /// </summary>
        private SitrepCommandAttribute? CommandAttribute(string command)
        {
            if (!_commandArgTypes.TryGetValue(command, out var argsType))
            {
                return null;
            }
            return argsType.GetCustomAttributes(typeof(SitrepCommandAttribute), false)
                .OfType<SitrepCommandAttribute>()
                .FirstOrDefault(a => string.Equals(a.CommandId, command, StringComparison.Ordinal));
        }

        private IReadOnlyDictionary<string, string> _controlChannelValueKeys;

        /// <summary>Whether <paramref name="vantage"/> is the seat of the craft <paramref name="node"/> stands for, the craft's own id.</summary>
        private bool IsOwnSeat(string vantage, string node)
        {
            var craft = CraftIdFor(node);
            return craft != null && string.Equals(vantage, craft, StringComparison.Ordinal);
        }

        /// <summary>
        /// Whether <paramref name="job"/> writes a continuous input: a throttle
        /// or a fly-by-wire axis. A switch or a mode on a control channel,
        /// lights, SAS, gear, is not one, and is sent like any other command.
        /// </summary>
        private bool IsContinuousInput(DispatchCommandJob job)
        {
            _continuousCommands ??= ControlChannelDescriptor.ContinuousCommands();
            return _continuousCommands.Contains(job.Command);
        }

        private IReadOnlyCollection<string> _continuousCommands;

        /// <summary>
        /// How long the centre predicted a report would take to come home from the
        /// craft: a command that expires or runs out there at its last moment is
        /// still owed that long before its entry and its request are let go.
        /// </summary>
        private static double ReportHomeSeconds(PendingUplink entry) =>
            entry.PredictedReplyUt != null && entry.PredictedArrivalUt != null
                ? Math.Max(0.0, entry.PredictedReplyUt.Value - entry.PredictedArrivalUt.Value)
                : entry.OneWaySeconds ?? 0.0;

        private const char RequestIdPrefix = 'c';

        private string NextRequestId() => RequestIdPrefix + Interlocked.Increment(ref _requestSeq).ToString(System.Globalization.CultureInfo.InvariantCulture);

        /// <summary>
        /// Ages out every <see cref="PendingUplink"/> whose predicted round
        /// trip (<c>DispatchedAt + 2*OneWaySeconds</c>) is now in the past,
        /// called every <see cref="ProcessTick"/>, before the channel loop, so
        /// <see cref="_pending"/> stays bounded even with zero subscribers and
        /// a subscriber always sees the current pruned list. Deliberately not
        /// tied to the real command completing/executing: see
        /// <see cref="PendingUplink"/>'s prediction-only doc comment.
        /// </summary>
        // The product of the delay modifiers last tick saw; NaN until the first tick.
        private double _delayFactorSeen = double.NaN;

        /// <summary>
        /// When the delay modifiers in force multiply to less than they did, the
        /// delay has been shortened or switched off, and every command already on
        /// its way arrives that much sooner: what each still has to travel is
        /// scaled by the same ratio, in the order the commands were sent, and the
        /// pending entry of each is brought to the new round trip. A growing delay
        /// changes nothing already sent.
        ///
        /// <para>Commands on the live path and light on a hop of the relayed path
        /// are brought forward together, in the order the commands were sent. A
        /// command held for want of a path, whether at its centre or at a relay
        /// waiting for a hop that is not yet open, stays held: the delay was
        /// removed and the path was not.</para>
        /// </summary>
        private void BringForwardWhatTravelsOnAShorterDelay(double ut)
        {
            var factor = DelayModifiers.Product;
            var seen = _delayFactorSeen;
            _delayFactorSeen = factor;
            if (double.IsNaN(seen) || !(factor < seen))
            {
                return;
            }

            var ratio = seen > 0.0 ? factor / seen : 0.0;
            _courier.BringForwardDeliveries(ratio, ut);
            var steps = _courier.PlanBringForward(ratio, ut).ToList();
            if (_delivery != null)
            {
                steps.AddRange(_delivery.PlanBringForward(ratio, ut));
            }

            // One send order across the live path and the relayed one.
            foreach (var step in steps.OrderBy(step => step.Order))
            {
                step.Apply();
                if (!step.Moved)
                {
                    continue;
                }
                var entry = _pending.Find(p => string.Equals(p.Id, step.RequestId, StringComparison.Ordinal));
                if (entry != null && entry.LaneSeq == null)
                {
                    entry.OneWaySeconds = Math.Max(0.0, (step.ConfirmUt - entry.DispatchedAt) / 2.0);
                }
            }
        }

        // Where the last command sent stands in the order everything was sent in, on the live path and the relayed one alike.
        private long _sendOrder;

        private void PrunePendingUplinks(double ut)
        {
            PruneSettledUplinks(ut);
            if (_pending.Count == 0)
            {
                return;
            }
            MarkOverdueReplies(ut);
            var overdue = _pending.FindAll(entry =>
            {
                // A held command's entry goes when its settling report reaches this
                // centre; this is only the backstop, past both its predicted reply
                // and its expiry, after which no copy of it can still run.
                if (entry.LaneSeq != null)
                {
                    return ut > Math.Max(entry.PredictedReplyUt ?? entry.DispatchedAt + (2 * (entry.OneWaySeconds ?? 0.0)), (entry.ExpiresAtUt ?? 0.0) + ReportHomeSeconds(entry)) + PendingSettleMarginSeconds;
                }
                var due = entry.PredictedReplyUt ?? entry.DispatchedAt + (2 * (entry.OneWaySeconds ?? 0.0));
                // A command on the live path goes when its reply lands (AnswerLivePath),
                // or once it is late with the link to the craft down, when no reply can
                // come; the command lifetime is the backstop.
                if (_courierJobs.ContainsKey(entry.Id))
                {
                    return ut > due + PendingSettleMarginSeconds
                        && (!SubjectConnected(NodeId) || ut > due + Sitrep.Core.StoreAndForward.DeliveryNetwork.CommandLifetimeSeconds);
                }
                // An entry off the lanes that predicts its own answer, a continuous
                // input dropped on its way, goes when that answer is overdue.
                return entry.PredictedReplyUt != null
                    ? ut > entry.PredictedReplyUt.Value + PendingSettleMarginSeconds
                    : ut > due;
            });
            foreach (var entry in overdue)
            {
                _pending.Remove(entry);
                _pendingDispatcher.Remove(entry.Id);
                if (entry.LaneSeq != null && _deliveryJobs.ContainsKey(entry.Id))
                {
                    ExpireUnreported(entry, ut);
                }
                else
                {
                    ForgetDeliveryJobs(entry);
                }
            }
        }

        /// <summary>
        /// Sets <see cref="PendingUplink.ReplyOverdueUt"/> on every entry whose reply
        /// was predicted home, with no wait for a window, and has not come a margin
        /// after that: on a lane, or on the live path. A later prediction that puts
        /// the reply in the future or behind a wait clears it, so the field only
        /// ever says what the current prediction says.
        /// </summary>
        private void MarkOverdueReplies(double ut)
        {
            foreach (var entry in _pending)
            {
                var live = entry.LaneSeq == null && _courierJobs.ContainsKey(entry.Id);
                if (entry.LaneSeq == null && !live)
                {
                    continue;
                }
                var due = live
                    ? entry.PredictedReplyUt ?? entry.DispatchedAt + (2 * (entry.OneWaySeconds ?? 0.0))
                    : entry.PredictedReplyUt;
                // A held command the centre that sent it has not seen reach anyone has no reply to be late.
                var overdue = entry.PredictedHeldAt == null
                    && !(entry.LaneSeq != null && StillHeldAtCentre(entry))
                    && due != null
                    && ut > due.Value + PendingSettleMarginSeconds;
                if (!overdue)
                {
                    entry.ReplyOverdueUt = null;
                    continue;
                }
                entry.ReplyOverdueUt ??= ut;
            }
        }

        /// <summary>
        /// The <see cref="ChannelDeclaration.ViewerFilter"/> for
        /// <c>system.uplink.pending</c>: a session receives the entries dispatched
        /// at its own vantage, and the ones it dispatched itself under another.
        /// The list is TrueNow, so an entry from another centre would tell this
        /// one what that centre had just sent before light could carry it.
        /// Courier-thread-only, like <see cref="_pending"/>.
        /// </summary>
        private object FilterPendingForViewer(object payload, ViewerContext viewer)
        {
            if (!(payload is PendingUplinkQueue queue))
            {
                return payload;
            }
            return new PendingUplinkQueue
            {
                Pending = queue.Pending.FindAll(entry =>
                    entry.Vantage == viewer.Vantage
                    || (_pendingDispatcher.TryGetValue(entry.Id, out var dispatcher) && dispatcher == viewer.SessionId)),
                Settled = queue.Settled.FindAll(entry =>
                    entry.Vantage == viewer.Vantage
                    || (_settledDispatcher.TryGetValue(entry.Id, out var dispatcher) && dispatcher == viewer.SessionId)),
                Cleared = queue.Cleared.FindAll(entry =>
                    entry.Vantage == viewer.Vantage || ClearedFor(entry, viewer.SessionId)),
            };
        }

        /// <summary>
        /// Keep <paramref name="topic"/> recorded for as long as
        /// <paramref name="holder"/> needs it, with no client session behind it.
        ///
        /// <para>Both paths that feed the archive skip a topic nothing is
        /// subscribed to (<see cref="ProcessTick"/>'s channel loop and
        /// <see cref="ProcessPublish"/>), so "subscribed" is what decides
        /// whether a topic is recorded at all, and a client subscribe is the
        /// only thing that ever said it. Something the host needs watched -- a
        /// threshold armed at a command centre, say -- has no session to ask on
        /// its behalf, and would otherwise read its own topic as permanently
        /// empty. A standing subscription is that need, stated directly.</para>
        ///
        /// <para>It holds the topic for every consumer, not for the holder: the
        /// archive is one store per (node, topic), so a topic held open here is
        /// readable at any vantage and catches a later client subscriber up on
        /// everything recorded while it was the only reason to record. The
        /// holder is a name, not a channel.</para>
        ///
        /// <para>A holder holds a topic once: repeating this call leaves the
        /// count where it is, so an arm that runs twice cannot strand a
        /// subscriber that no <see cref="CloseStandingSubscription"/> can
        /// reach. Nothing releases a standing subscription but its holder, and
        /// one left open outlives the reason it was opened for without saying
        /// so, which is why <see cref="CloseStandingSubscriptions"/> exists for
        /// a holder whose whole reason has gone away at once.</para>
        ///
        /// <para>A topic that is neither declared nor under a registered
        /// dynamic namespace is refused and reported, matching what a client
        /// subscribe to the same topic would be told.</para>
        /// </summary>
        public void OpenStandingSubscription(string topic, string holder)
        {
            RequireStandingSubscriptionArgs(topic, holder);
            EnqueueJob(new StandingSubscriptionJob(topic, holder, open: true));
        }

        /// <summary>
        /// Release <paramref name="holder"/>'s standing subscription on
        /// <paramref name="topic"/>. A no-op if it holds none: the topic stays
        /// recorded for as long as any other holder or any client still wants
        /// it, and goes quiet the moment the last one lets go.
        /// </summary>
        public void CloseStandingSubscription(string topic, string holder)
        {
            RequireStandingSubscriptionArgs(topic, holder);
            EnqueueJob(new StandingSubscriptionJob(topic, holder, open: false));
        }

        /// <summary>
        /// Release every standing subscription <paramref name="holder"/> is
        /// holding. What a holder whose reasons all die together calls, rather
        /// than remembering the topics itself to close them one by one.
        /// </summary>
        public void CloseStandingSubscriptions(string holder)
        {
            if (string.IsNullOrWhiteSpace(holder))
            {
                throw new ArgumentException("a standing subscription needs a holder", nameof(holder));
            }
            EnqueueJob(new StandingSubscriptionJob(null, holder, open: false));
        }

        private static void RequireStandingSubscriptionArgs(string topic, string holder)
        {
            if (string.IsNullOrWhiteSpace(topic))
            {
                throw new ArgumentException("a standing subscription needs a topic", nameof(topic));
            }
            if (string.IsNullOrWhiteSpace(holder))
            {
                throw new ArgumentException("a standing subscription needs a holder", nameof(holder));
            }
        }

        private void ProcessStandingSubscription(StandingSubscriptionJob job)
        {
            if (job.Open)
            {
                OpenStandingSubscriptionOnCourier(job.Topic!, job.Holder);
                return;
            }
            if (job.Topic != null)
            {
                CloseStandingSubscriptionOnCourier(job.Topic, job.Holder);
                return;
            }
            foreach (var topic in new List<string>(_standingSubscriptions.Keys))
            {
                CloseStandingSubscriptionOnCourier(topic, job.Holder);
            }
        }

        private void OpenStandingSubscriptionOnCourier(string topic, string holder)
        {
            if (!_channelDeclarations.ContainsKey(topic))
            {
                var dynamicPrefix = FindDynamicNamespaceForTopic(topic);
                if (dynamicPrefix == null)
                {
                    LogHostLimited(
                        "standing subscription on unknown topic \"" + topic
                        + "\" refused (holder \"" + holder + "\")");
                    return;
                }
                EnsureDynamicTopicDeclared(dynamicPrefix, topic);
            }

            if (!_standingSubscriptions.TryGetValue(topic, out var holders))
            {
                holders = new HashSet<string>(StringComparer.Ordinal);
                _standingSubscriptions[topic] = holders;
            }
            if (!holders.Add(holder))
            {
                return;
            }

            // The same 0 -> 1 work a client subscribe does, and for the same
            // reason: the capture gate reads the mirror, and the emitter would
            // otherwise sit on this topic until the keyframe cadence came round.
            // What is deliberately NOT done here is the per-session half --
            // no Courier stream, and no dynamic-namespace subscribe listener,
            // which announces a viewer to repaint for and there is none.
            if (_subscriptions.Subscribe(topic))
            {
                NoteTopicSubscribed(topic);
                _emitter.NotifySubscribed(topic);
            }
        }

        private void CloseStandingSubscriptionOnCourier(string topic, string holder)
        {
            if (!_standingSubscriptions.TryGetValue(topic, out var holders) || !holders.Remove(holder))
            {
                return;
            }
            if (holders.Count == 0)
            {
                _standingSubscriptions.Remove(topic);
            }
            if (_subscriptions.Unsubscribe(topic))
            {
                ForgetTopicSubscribed(topic);
            }
            CleanUpSubjectIfGone(topic);
        }

        /// <summary>
        /// <paramref name="streamData"/> without each of <paramref name="sentOnChange"/>
        /// that holds what the connection's last accepted frame of the topic held,
        /// those fields named in <see cref="StreamData.Unchanged"/>.
        /// <paramref name="onSent"/> records what this frame carries once the socket
        /// accepts it, and forgets a field it carries as null, so a value that comes
        /// back after a gap is sent again. A field is sent whole again once its last
        /// whole frame is <see cref="SentOnChangeRefreshTicks"/> old.
        /// </summary>
        private static StreamData LeaveOutUnchanged(
            ClientSession session,
            StreamData streamData,
            IDictionary<string, object?> fields,
            IReadOnlyList<string> sentOnChange,
            out Action? onSent)
        {
            var topic = streamData.Topic;
            var now = System.Diagnostics.Stopwatch.GetTimestamp();
            List<string>? leftOut = null;
            var carried = new List<KeyValuePair<string, object?>>(sentOnChange.Count);
            foreach (var field in sentOnChange)
            {
                var key = topic + "\n" + field;
                fields.TryGetValue(field, out var value);
                if (value != null
                    && session.SentOnChange.TryGetValue(key, out var sent)
                    && now - sent.SentAt < SentOnChangeRefreshTicks
                    && SameFieldValue(sent.Value, value))
                {
                    (leftOut ??= new List<string>()).Add(field);
                    continue;
                }
                carried.Add(new KeyValuePair<string, object?>(key, value));
            }

            var epoch = Volatile.Read(ref session.SentOnChangeEpoch);
            onSent = () =>
            {
                if (Volatile.Read(ref session.SentOnChangeEpoch) != epoch)
                {
                    return;
                }
                foreach (var pair in carried)
                {
                    if (pair.Value == null)
                    {
                        session.SentOnChange.TryRemove(pair.Key, out _);
                    }
                    else
                    {
                        session.SentOnChange[pair.Key] = new SentField(pair.Value, now);
                    }
                }
            };

            if (leftOut == null)
            {
                return streamData;
            }
            var kept = new Dictionary<string, object?>(fields.Count, StringComparer.Ordinal);
            foreach (var pair in fields)
            {
                if (!leftOut.Contains(pair.Key))
                {
                    kept[pair.Key] = pair.Value;
                }
            }
            return new StreamData
            {
                Topic = streamData.Topic,
                Payload = kept,
                Meta = streamData.Meta,
                Unchanged = leftOut.ToArray(),
            };
        }

        /// <summary>The payload fields each topic sends a connection only when they change.</summary>
        private readonly ConcurrentDictionary<string, IReadOnlyList<string>> _fieldsSentOnChange =
            new ConcurrentDictionary<string, IReadOnlyList<string>>(VesselViewProvider.FieldsSentOnChange, StringComparer.Ordinal);

        /// <summary>Send <paramref name="fields"/> of <paramref name="topic"/> to each connection only when they change, for subscriptions made after this call.</summary>
        internal void SendFieldsOnChange(string topic, IReadOnlyList<string> fields) => _fieldsSentOnChange[topic] = fields;

        /// <summary>
        /// The longest a field sent only on change goes without being sent whole,
        /// so a client that lost what it held (a screen rebuilt over a connection
        /// that stayed open) has it back within this long even while it holds.
        /// </summary>
        private static readonly long SentOnChangeRefreshTicks = System.Diagnostics.Stopwatch.Frequency * 5;

        /// <summary>A value a connection was last sent for a field sent only on change, and the <see cref="System.Diagnostics.Stopwatch"/> timestamp of that frame.</summary>
        private sealed class SentField
        {
            public SentField(object value, long sentAt)
            {
                Value = value;
                SentAt = sentAt;
            }

            public object Value { get; }
            public long SentAt { get; }
        }

        private static bool SameFieldValue(object sent, object value) =>
            ReferenceEquals(sent, value)
            || (sent is double[] a && value is double[] b && a.SequenceEqual(b));

        private void ProcessSubscribe(ClientSession session, string topic)
        {
            // A close on a send can queue the disconnect ahead of a subscribe the
            // read thread is still enqueuing; nothing would ever release it.
            if (!_sessions.ContainsKey(session.Connection.Id))
            {
                return;
            }
            // MEDIUM-3: gate on any DECLARED channel (_channelDeclarations),
            // not just source-backed ones (_channelSources): a
            // Publisher(topic)-only channel (event-driven, no
            // AddChannelSource mapper) is a legitimate channel too, and used
            // to be permanently unsubscribable because this check only ever
            // recognized the pull-style half of the two ways a channel can
            // be backed (see IUplinkHost.AddChannelSource vs. Publisher).
            //
            // A topic that isn't declared yet but falls under a registered
            // dynamic namespace (see RegisterDynamicNamespace) is ALSO a
            // legitimate subscribe target: materialize its declaration now
            // so a subscriber that connects before the uplink's first
            // publish to this exact sub-topic still succeeds, instead of
            // being permanently rejected for a topic that simply hasn't
            // emitted yet.
            // A craft state is the planner's input and no client's, whatever an
            // Uplink has declared over the same prefix.
            if (topic.StartsWith(CraftStatePrefix, StringComparison.Ordinal))
            {
                PublishUnknownTopicError(session, topic);
                return;
            }

            if (!_channelDeclarations.ContainsKey(topic))
            {
                var dynamicPrefix = FindDynamicNamespaceForTopic(topic);
                if (dynamicPrefix == null)
                {
                    PublishUnknownTopicError(session, topic);
                    return;
                }
                EnsureDynamicTopicDeclared(dynamicPrefix, topic);
            }

            if (session.Unsubscribers.ContainsKey(topic))
            {
                return;
            }

            // A genuine 0 -> 1 subscriber transition: force an immediate
            // keyframe on the emitter's NEXT Decide call for THIS topic so a
            // newly-joined subscriber doesn't wait out whatever fraction of
            // the keyframe cadence remains.
            if (_subscriptions.Subscribe(topic))
            {
                NoteTopicSubscribed(topic);
                _emitter.NotifySubscribed(topic);
                ForgetEngineStateOnFirstSubscriber(topic);
                TellFirstSubscriberListeners(topic);
                if (IsModeTopic(topic))
                {
                    // Said once this subscription stands, so a screen that opens at the main menu learns the mode with no tick to carry it.
                    SayModesSoon();
                }
            }

            if (_channelDeclarations[topic].SentAtOnce)
            {
                (session.Connection as IPromptSends)?.SendPromptly();
            }

            var vantage = ObservationVantageFor(topic, session);
            var delivery = _channelDeclarations[topic].Delivery;
            var opaque = _channelDeclarations[topic].OpaquePayload;
            var viewerFilter = _channelDeclarations[topic].ViewerFilter;
            var sentOnChange = !opaque && delivery != Delivery.ReliableOrdered
                && _fieldsSentOnChange.TryGetValue(topic, out var onChange)
                ? onChange
                : null;
            session.ForgetSentOnChange(topic);

            Action unsubscribe;
            try
            {
                var boundNode = NodeFor(topic);
                var boundTopic = topic;
                if (LaneViewFor(topic, vantage) is { } laneView)
                {
                    boundNode = laneView.Node;
                    boundTopic = laneView.Topic;
                    DeclareLane(boundTopic, topic);
                }
                NoteStreamBinding(session, topic, boundNode, boundTopic);
                var fromALane = !ReferenceEquals(boundTopic, topic);
                double? shownThroughBefore = fromALane && session.LaneShownThrough.TryGetValue(boundTopic, out var shown) ? shown : (double?)null;
                Action<StreamData<object?>> deliver = fromLane =>
                {
                    if (WithheldFromFollower(session, topic, boundNode, fromLane))
                    {
                        return;
                    }
                    // A lane's readings reach the screen under the topic it subscribed to.
                    var delivered = fromLane;
                    if (fromALane)
                    {
                        delivered = new StreamData<object?> { Topic = topic, Payload = fromLane.Payload, Meta = fromLane.Meta, Unchanged = fromLane.Unchanged };
                        session.LaneShownThrough[boundTopic] = session.LaneShownThrough.TryGetValue(boundTopic, out var through)
                            ? Math.Max(through, fromLane.Meta.ValidAt)
                            : fromLane.Meta.ValidAt;
                    }
                    var streamData = delivered;
                    if (viewerFilter != null && delivered.Payload != null)
                    {
                        object? visible;
                        try
                        {
                            visible = viewerFilter(delivered.Payload, new ViewerContext(VantageOf(session), session.Connection.Id));
                        }
                        catch (Exception ex)
                        {
                            FailSoftChannel(topic, ex, "viewer filter threw");
                            return;
                        }
                        if (visible == null)
                        {
                            return;
                        }
                        streamData = new StreamData<object?>
                        {
                            Topic = delivered.Topic,
                            Payload = visible,
                            Meta = delivered.Meta,
                        };
                    }

                    // C2-2(b): streamData.Payload is uplink-authored --
                    // some CLR shapes JsonWriter can never serialize (an
                    // arbitrary POCO, not a recognized numeric/string/
                    // dictionary/enumerable). This closure is invoked for
                    // EVERY delivery to this subscriber (both the
                    // synchronous subscribe-time catch-up below AND every
                    // later Courier-scheduled delivery), so guarding it here
                    // fail-softs the owning uplink on the FIRST failed
                    // serialization instead of the throw recurring silently,
                    // unattributed, on every subsequent tick.
                    Action? onSent = null;
                    if (sentOnChange != null
                        && streamData.Meta.Staleness != Staleness.Recorded
                        && streamData.Payload is IDictionary<string, object?> fields)
                    {
                        streamData = LeaveOutUnchanged(session, streamData, fields, sentOnChange, out onSent);
                    }

                    byte[] bytes;
                    var serializeStarted = PublishStats.Enabled || PerfTelemetry.Enabled ? System.Diagnostics.Stopwatch.GetTimestamp() : 0;
                    try
                    {
                        // The binary lane is DECLARED, never inferred: a
                        // channel that did not ask for it keeps the JSON
                        // envelope even when its payload happens to be a
                        // byte[], which is an ordinary thing to publish as a
                        // number array. See ChannelDeclaration.OpaquePayload.
                        bytes = opaque
                            ? BinaryFrameCodec.WriteStreamBinary(
                                new StreamBinary
                                {
                                    Topic = streamData.Topic,
                                    Meta = streamData.Meta,
                                },
                                OpaqueSegments(topic, streamData.Payload))
                            : Encoding.UTF8.GetBytes(EnvelopeCodec.WriteStreamData(streamData));
                    }
                    catch (Exception ex)
                    {
                        FailSoftChannel(topic, ex, "payload could not be serialized");
                        PublishPayloadSerializationError(session, topic, streamData.Payload, ex);
                        return;
                    }

                    if (opaque)
                    {
                        _binaryFrameBudget?.Record(1, streamData.Meta.DeliveredAt);
                    }

                    if (PublishStats.Enabled)
                    {
                        PublishStats.RecordFrame(topic, bytes.Length, System.Diagnostics.Stopwatch.GetTimestamp() - serializeStarted);
                    }
                    if (PerfTelemetry.Enabled)
                    {
                        PerfTelemetry.RecordTicks("serialise", System.Diagnostics.Stopwatch.GetTimestamp() - serializeStarted);
                        PerfTelemetry.RecordFrameBytes(topic, bytes.Length);
                    }

                    /*
                     * A withdrawal, a frame saying the Topic holds no reading, rides the
                     * same lane. Coalescing keeps the frame that was queued last, and a
                     * reading made earlier can be delivered after the withdrawal that
                     * stands later in time (the craft switched away from has readings
                     * still crossing), so a busy socket would be sent that reading and
                     * never be told the Topic was withdrawn.
                     */
                    /*
                     * A reading that states a gap rides the FIFO lane as well. The
                     * Courier counts the gap as told once it has handed this reading
                     * over and states it on no later one, so a reading that replaced
                     * this one on a busy socket would leave the screen drawing straight
                     * across the hole. The reading still queued ahead of it moves to
                     * the same lane first, which keeps the two in the order they were made.
                     */
                    /*
                     * A recorded reading of a state Topic is history, which the
                     * declared delivery does not describe: LossyLatest is about the
                     * newest reading, and a blackout dump is many readings none of
                     * which supersedes another, so none may be coalesced away. The
                     * client files each by its own time, so they go behind the live
                     * readings and not ahead of them.
                     */
                    if (delivery != Delivery.ReliableOrdered && streamData.Meta.Staleness == Staleness.Recorded)
                    {
                        session.Outbox.PublishHistory(bytes, topic);
                        return;
                    }
                    var statesAGap = streamData.Meta.GapSinceUt != null;
                    if (statesAGap)
                    {
                        session.Outbox.KeepQueuedFrame(topic);
                    }
                    if (delivery == Delivery.ReliableOrdered
                        || streamData.Payload == null
                        || statesAGap)
                    {
                        // Reliable-ordered: rides the outbox's FIFO lane, never
                        // coalesced away: see Delivery's doc comment.
                        session.Outbox.PublishReliable(bytes, topic);
                    }
                    else
                    {
                        session.Outbox.PublishTelemetry(topic, bytes, onSent);
                    }
                };
                /*
                 * A lane's frames share one queued slot under the subscribed topic, which
                 * a later frame replaces until the socket takes it. The frame still queued
                 * from the binding this replaces is already counted as shown, so the
                 * replay starts after it, and the subscribe's own newest reading would
                 * replace it. The newest reading waits behind the replay on a busy socket,
                 * where the next live reading would replace it. Both move to the lane
                 * that keeps every frame in order, so neither leaves a hole.
                 */
                if (fromALane)
                {
                    session.Outbox.KeepQueuedFrame(topic);
                }
                unsubscribe = _courier.SubscribeStream(boundNode, boundTopic, vantage, deliver, session.Reader);
                if (fromALane)
                {
                    ReplayLaneHistory(session, boundNode, boundTopic, vantage, shownThroughBefore, deliver);
                    session.Outbox.KeepQueuedFrame(topic);
                }
            }
            catch (Exception ex)
            {
                // C2-3: SubscribeStream's own synchronous catch-up delivery
                // (of an already-archived sample) runs INSIDE this call,
                // before it returns: a throw here (from anywhere in that
                // window, not just the onData closure above, which now
                // guards itself) would otherwise unwind AFTER
                // _subscriptions.Subscribe/the Courier's own subscriber-set
                // add above but BEFORE session.Unsubscribers[topic] and the
                // ack below are ever reached: an orphaned subscriber with no
                // ack and no bookkeeping for ProcessDisconnect to clean up
                // later. Roll back the registry-level subscribe so no
                // orphaned count survives, fail-soft the owning uplink,
                // and bail out WITHOUT setting Unsubscribers/sending an ack,
                // the client's subscribe simply never completes, matching
                // "unavailable channel" behavior elsewhere in this class.
                session.RoutedNodes.Remove(topic);
                session.LaneViews.Remove(topic);
                if (_subscriptions.Unsubscribe(topic))
                {
                    ForgetTopicSubscribed(topic);
                }
                FailSoftChannel(topic, ex);
                return;
            }

            session.Unsubscribers[topic] = unsubscribe;
            _liveSubscriptions[LiveSubscriptionKey(session.Connection.Id, topic)] = 0;

            // Gap A (terminal-integrity adversarial review): notify EVERY
            // individual session subscribe, not just a genuine aggregate
            // 0->1 transition (_subscriptions.Subscribe's return above) --
            // a second simultaneous viewer, or a resubscribe faster than a
            // polling consumer's own cadence, both still need to be seen as
            // distinct events by a listener like the kOS terminal's
            // full-repaint reseed. Placed AFTER the subscribe stream setup
            // succeeds (mirroring the C2-3 rollback above) so a throw
            // during SubscribeStream's synchronous catch-up still rolls
            // back cleanly without ever notifying a listener for a
            // subscribe that didn't actually complete.
            NotifyDynamicNamespaceSubscribed(topic);
            NotifyAddressedSubscribed(topic, vantage);

            var ack = new EventMsg
            {
                Topic = topic,
                Name = "subscribed",
                Meta = new Meta
                {
                    Source = NodeId,
                    Vantage = vantage,
                    ValidAt = _clock.Now(),
                    DeliveredAt = _clock.Now(),
                    Seq = ++_ackSeq,
                    Quality = Quality.OnRails,
                    Active = true,
                    Staleness = Staleness.Fresh,
                    TimelineEpoch = _courier.CurrentEpoch,
                },
                KeyframeIntervalUt = DeclarationOf(topic)?.Emission?.KeyframeIntervalUt,
            };
            session.Outbox.PublishReliable(Encoding.UTF8.GetBytes(EnvelopeCodec.WriteEventMsg(ack)));
            SendKeptOnSubscribe(session, topic);
            SendHeldDelayOnSubscribe(session, topic);
        }

        /*
         * The topics whose value is the engine's own state, read through a source
         * that ignores the tick's snapshot. Each is only built while something is
         * subscribed, so the archive holds what it was when the last subscriber
         * left. Courier-thread-only after registration.
         */
        private readonly HashSet<string> _engineStateTopics = new HashSet<string>(StringComparer.Ordinal);

        /// <summary>
        /// Drop what is archived for an engine-state topic when its first
        /// subscriber arrives, so that subscriber is handed nothing until the next
        /// tick has built the topic, and never what it said when the last
        /// subscriber left (a health that changed since, say). The gate report is
        /// sampled on the main thread and is held back until a pass has written
        /// it.
        /// </summary>
        private void ForgetEngineStateOnFirstSubscriber(string topic)
        {
            if (!_engineStateTopics.Contains(topic) && !IsEditorTopic(topic))
            {
                return;
            }
            if (IsGateTopic(topic))
            {
                Volatile.Write(ref _gateReportStale, true);
            }
            _courier.ForgetTopic(NodeFor(topic), topic);
        }

        private readonly List<Action<string>> _firstSubscriberListeners = new List<Action<string>>();

        /// <inheritdoc />
        public void OnFirstSubscriber(Action<string> callback)
        {
            lock (_firstSubscriberListeners)
            {
                _firstSubscriberListeners.Add(callback);
            }
        }

        private void TellFirstSubscriberListeners(string topic)
        {
            Action<string>[] listeners;
            lock (_firstSubscriberListeners)
            {
                listeners = _firstSubscriberListeners.ToArray();
            }

            foreach (var listener in listeners)
            {
                try
                {
                    listener(topic);
                }
                catch (Exception ex)
                {
                    LogHostFault("a first-subscriber listener threw", ex);
                }
            }
        }

        /*
         * What the editor said is one visit's craft and launch site. The archive keeps it after the last subscriber leaves, because
         * nothing is told to a topic nobody reads, so a screen opening on the next visit would be handed the last visit's craft while the
         * scene loads. The uplink tells a subscriber of the editor that is open what it holds on its next tick.
         */
        private static bool IsEditorTopic(string topic) =>
            topic == EditorViewProvider.CraftTopic
            || topic == EditorViewProvider.PartsTopic
            || topic == EditorPhysicsViewProvider.PhysicsTopic
            || topic == EditorPhysicsViewProvider.LaunchTopic;

        /// <summary>
        /// Courier-thread-only: notify every currently connected session,
        /// once per topic it is subscribed to, that the timeline was reset
        /// (quickload UT-rewind): the same <see cref="EventMsg"/> shape
        /// (<c>name: "timeline-reset"</c>) <c>GonogoBodiesServer</c>/
        /// <c>ReplayBodiesServer</c> both broadcast for their single topic,
        /// generalized to fire once per (session, subscribed topic) pair so
        /// a multi-channel client can tell exactly which of its
        /// subscriptions needs to resync/abandon its delayed view.
        /// </summary>
        private readonly object _gameStateLock = new object();

        /// <summary>What the connections were last told, or null before the game has said anything.</summary>
        private GameState? _toldGameState;

        /// <summary>A ready the game has reached and no tick has yet released, or null.</summary>
        private GameState? _waitingReady;

        private long _waitingReadyAt;

        /**
         * Says what the game is doing to every connection, from whichever thread
         * the game's event arrives on. A load starting, and the main menu
         * standing, go out at once: no tick runs in either, and the clock that
         * would carry them does not move. A ready is held back until the next tick
         * has run, so a timeline reset that tick raises reaches the connection
         * first, and a client never sees a ready game with the old timeline's
         * readings.
         */
        public void SetGameState(GamePhase phase, string scene)
        {
            NoteLoading(phase == GamePhase.Loading);
            lock (_gameStateLock)
            {
                if (phase == GamePhase.Ready)
                {
                    _waitingReady = new GameState { State = GameState.Ready, Scene = scene };
                    _waitingReadyAt = System.Diagnostics.Stopwatch.GetTimestamp();
                    return;
                }
                _waitingReady = null;
                SayGameState(new GameState { State = phase == GamePhase.Loading ? GameState.Loading : GameState.NoGame, Scene = scene });
            }
        }

        /// <summary>
        /// Releases a ready that has waited longer than <paramref name="age"/> for
        /// a tick that did not come, as in a scene whose clock does not advance.
        /// </summary>
        public void ReleaseGameStateWaitingLongerThan(TimeSpan age)
        {
            lock (_gameStateLock)
            {
                if (_waitingReady == null)
                {
                    return;
                }
                var waited = (System.Diagnostics.Stopwatch.GetTimestamp() - _waitingReadyAt) / (double)System.Diagnostics.Stopwatch.Frequency;
                if (waited >= age.TotalSeconds)
                {
                    ReleaseWaitingReady();
                }
            }
        }

        private void ReleaseGameStateAfterTick()
        {
            lock (_gameStateLock)
            {
                ReleaseWaitingReady();
            }
        }

        private void ReleaseWaitingReady()
        {
            var ready = _waitingReady;
            if (ready == null)
            {
                return;
            }
            _waitingReady = null;
            SayGameState(ready);
        }

        private void SayGameState(GameState state)
        {
            state.BootId = BootId;
            state.TimelineEpoch = _courier.CurrentEpoch;
            _toldGameState = state;
            ModeBoard.SetScene(state.State == GameState.NoGame ? "" : state.Scene);
            SayModesSoon();
            var bytes = Encoding.UTF8.GetBytes(EnvelopeCodec.WriteGameState(state));
            foreach (var session in _sessions.Values)
            {
                try
                {
                    session.Outbox.PublishReliable(bytes);
                }
                catch (Exception sendEx)
                {
                    LogHost("could not tell a connection the game state: " + SafeExceptionMessage(sendEx));
                }
            }
        }

        /// <summary>
        /// Tells every connection the new timeline's epoch. A connection subscribed
        /// to nothing gets no <c>timeline-reset</c>, so the one frame everyone gets
        /// carries it. A ready still waiting for its tick is stamped when released.
        /// </summary>
        private void AnnounceTimelineEpoch()
        {
            lock (_gameStateLock)
            {
                if (_toldGameState != null && _waitingReady == null)
                {
                    SayGameState(_toldGameState);
                }
            }
        }

        private void GreetWithGameState(ClientSession session)
        {
            lock (_gameStateLock)
            {
                if (_toldGameState != null)
                {
                    session.Outbox.PublishReliable(Encoding.UTF8.GetBytes(EnvelopeCodec.WriteGameState(_toldGameState)));
                }
            }
        }

        private void BroadcastTimelineReset(double resetUt)
        {
            foreach (var session in _sessions.Values)
            {
                foreach (var topic in session.Unsubscribers.Keys.ToArray())
                {
                    // LOW-4 (cross-lane ordering): a lossy-latest sample
                    // recorded on the OLD (now-abandoned) timeline can
                    // already be sitting in this session's outbox, written
                    // by a delivery that fired moments before this reset was
                    // detected, still waiting for the independent pump
                    // thread to drain it: and would otherwise reach the
                    // wire AFTER the timeline-reset event below, showing
                    // stale data. Clearing it here (before the reset event
                    // is queued) guarantees no pre-reset frame for this
                    // topic can drain post-reset; it's a genuine no-op if
                    // nothing was pending.
                    session.Outbox.ClearTopic(topic);
                    session.ForgetSentOnChange(topic);

                    var reset = new EventMsg
                    {
                        Topic = topic,
                        Name = "timeline-reset",
                        KeptThroughUt = double.IsInfinity(resetUt) || double.IsNaN(resetUt) ? null : resetUt,
                        Meta = new Meta
                        {
                            Source = NodeId,
                            Vantage = VantageOf(session),
                            ValidAt = _clock.Now(),
                            DeliveredAt = _clock.Now(),
                            Seq = ++_ackSeq,
                            Quality = Quality.OnRails,
                            Active = true,
                            Staleness = Staleness.Fresh,
                            // CurrentEpoch was already bumped (ResetTimeline
                            // increments it FIRST -- see its own doc comment)
                            // before this broadcast is reached, so this
                            // announces the NEW timeline's epoch, not the
                            // abandoned one.
                            TimelineEpoch = _courier.CurrentEpoch,
                        },
                    };
                    session.Outbox.PublishReliable(Encoding.UTF8.GetBytes(EnvelopeCodec.WriteEventMsg(reset)));
                }
            }
        }

        private void ProcessUnsubscribe(ClientSession session, string topic)
        {
            if (session.Unsubscribers.TryGetValue(topic, out var unsubscribe))
            {
                unsubscribe();
                session.Unsubscribers.Remove(topic);
                _liveSubscriptions.TryRemove(LiveSubscriptionKey(session.Connection.Id, topic), out _);
                session.RoutedNodes.Remove(topic);
                session.LaneViews.Remove(topic);
                if (_subscriptions.Unsubscribe(topic))
                {
                    ForgetTopicSubscribed(topic);
                }
                CleanUpSubjectIfGone(topic); // Drop a gone fleet subject's freeze maps.
                if (session.RateTiers.Remove(topic))
                {
                    LogHostInfo("rate tier on \"" + topic + "\" released by " + ShortSessionId(session.Connection) + " (unsubscribe)");
                    RecomputeRateDemand(topic);
                }
            }
        }

        /// <summary>
        /// Record the tier <paramref name="session"/> asks for on <paramref name="topic"/> and
        /// put the topic on the fastest tier any connection asks for. A topic the session has
        /// not subscribed is ignored, since the request would outlive nothing; an unknown tier
        /// is read as base.
        /// </summary>
        private void ProcessSetRate(ClientSession session, string topic, string tier)
        {
            if (!session.Unsubscribers.ContainsKey(topic))
            {
                return;
            }
            if (!Cadence.Tiers.IsKnown(tier))
            {
                LogHostLimited("set-rate on \"" + topic + "\" names unknown tier \"" + tier + "\"; read as base");
                tier = DataRateTierNames.Base;
            }
            if (tier == DataRateTierNames.Base)
            {
                if (!session.RateTiers.Remove(topic))
                {
                    return;
                }
                LogHostInfo("rate tier on \"" + topic + "\" released by " + ShortSessionId(session.Connection));
            }
            else
            {
                session.RateTiers[topic] = tier;
                LogHostInfo("rate tier on \"" + topic + "\" set to \"" + tier + "\" by " + ShortSessionId(session.Connection));
            }
            RecomputeRateDemand(topic);
        }

        /// <summary>Hold <paramref name="tier"/> to at most <paramref name="samplesPerSecond"/> while <paramref name="session"/> is connected, or withdraw its cap when that is null.</summary>
        private void ProcessCapRate(ClientSession session, string tier, double? samplesPerSecond)
        {
            if (!Cadence.Tiers.TrySetCap(session.Connection.Id, tier, samplesPerSecond, out var refusal))
            {
                LogHostLimited("cap-rate refused: " + refusal);
            }
        }

        /// <summary>Put <paramref name="topic"/> on the fastest tier any connected session asks for, or base.</summary>
        private void RecomputeRateDemand(string topic)
        {
            var fastest = DataRateTierNames.Base;
            foreach (var other in _sessions.Values)
            {
                if (other.RateTiers.TryGetValue(topic, out var tier))
                {
                    fastest = Cadence.Tiers.Faster(fastest, tier);
                }
            }
            Cadence.SetDemand(topic, fastest);
        }

        private void ProcessDisconnect(ClientSession session)
        {
            _hostRecord?.ConnectionClosed(session.Connection.Id);
            foreach (var topic in session.Unsubscribers.Keys)
            {
                if (_subscriptions.Unsubscribe(topic))
                {
                    ForgetTopicSubscribed(topic);
                }
            }
            // After all this session's topics leave the subscribed mirror, drop
            // any fleet subject whose last topic just went away.
            foreach (var topic in session.Unsubscribers.Keys)
            {
                CleanUpSubjectIfGone(topic);
            }
            foreach (var unsubscribe in session.Unsubscribers.Values)
            {
                unsubscribe();
            }
            foreach (var topic in session.Unsubscribers.Keys)
            {
                _liveSubscriptions.TryRemove(LiveSubscriptionKey(session.Connection.Id, topic), out _);
            }
            session.Unsubscribers.Clear();
            Cadence.Tiers.ClearCaps(session.Connection.Id);
            var rated = new List<string>(session.RateTiers.Keys);
            session.RateTiers.Clear();
            foreach (var topic in rated)
            {
                RecomputeRateDemand(topic);
            }
            ForgetWaitingClaims(session);
        }

        // Socket domain (Fleck's connection threads)

        private void OnClientConnected(ITransportConnection connection)
        {
            var session = new ClientSession(connection);
            _sessions[connection.Id] = session;
            EnqueueJob(new CourierActionJob(() => HostRecord.NoteConnection()));
            LogHostInfo("client " + ShortSessionId(connection) + " connected (" + _sessions.Count + " connected)");

            // Messages first: a close that came before this is raised as soon as
            // the handler attaches, and the frames buffered ahead of it have to be
            // queued before the disconnect that ends them.
            connection.MessageReceived += payload => OnMessageReceived(session, payload);
            connection.Closed += () => OnConnectionClosed(session);
            try
            {
                session.Outbox.PublishReliable(Encoding.UTF8.GetBytes(EnvelopeCodec.WriteHello(new Hello { BootId = BootId, TimelineEpoch = _courier.CurrentEpoch, ModVersion = CoreBuildInfo.Version, ContractMajor = ContractVersion.Major, ContractMinor = ContractVersion.Minor })));
                GreetWithGameState(session);
            }
            catch (Exception publishEx)
            {
                LogHost("could not greet a new connection: " + SafeExceptionMessage(publishEx));
            }
        }

        /// <summary>
        /// Builds the dispatch a <c>command-request</c> from <paramref name="session"/>
        /// stands for, with the callbacks that answer it on that session. Null when
        /// the request was refused here, for a command centre that is not active.
        /// </summary>
        private DispatchCommandJob? BuildRequestJob(ClientSession session, CommandRequest<object?> req)
        {
            // Per-call vantage override (delay-UX): a command may pin its
            // own dispatch vantage (e.g. "meta" for program-meta acts that
            // must stay instant regardless of the selected centre); empty
            // falls back to the connection's session vantage.
            //
            // An override is checked against the same rule the set-vantage
            // message answers to, plus MetaVantage, which is dispatch-only.
            // Only the override is checked: an empty field resolves to
            // the session vantage, which HandleSetVantage validated when it was
            // chosen (or the engine chose itself), and re-checking it here would
            // start refusing ordinary commands the moment the centre a session is
            // sitting at went inactive.
            var override_ = req.Vantage;
            var followsActiveCraft = override_ == ActiveCraftVantage;
            if (followsActiveCraft)
            {
                // The reserved id means where the active craft stands now, the
                // vantage a connection following it observes from.
                override_ = _activeCraftVantage;
                if (override_ == null)
                {
                    var noCraft = new ErrorMsg
                    {
                        RequestId = req.RequestId,
                        Code = FaultCode.UnknownVantage,
                        Message = "there is no active craft to dispatch from",
                    };
                    session.Outbox.PublishReliable(Encoding.UTF8.GetBytes(EnvelopeCodec.WriteErrorMsg(noCraft)));
                    return null;
                }
            }

            if (!followsActiveCraft
                && !string.IsNullOrEmpty(override_)
                && override_ != MetaVantage
                && !IsSelectableVantage(override_!))
            {
                // Refused rather than quietly demoted to the session vantage.
                // A fallback would dispatch from somewhere the client did not
                // ask for, under a delay it did not expect, and say nothing,
                // so the client would read its own response as success. It is
                // the shape buildArmArgs already refuses for alarm subjects:
                // accepted, then not the thing that was asked for. An ErrorMsg
                // carrying the RequestId lands the dispatch in `failed` with a
                // code, the same as an unavailable command, so the operator
                // learns the command did not go.
                var vantageError = new ErrorMsg
                {
                    RequestId = req.RequestId,
                    Code = FaultCode.UnknownVantage,
                    Message = $"'{req.Vantage}' is not an active command centre",
                };
                session.Outbox.PublishReliable(Encoding.UTF8.GetBytes(EnvelopeCodec.WriteErrorMsg(vantageError)));
                return null;
            }

            if (req.Vantage == MetaVantage && !MetaVantageCommands.IsApproved(req.Command, MetaDeclarationOf(req.Command)))
            {
                // The meta vantage skips every delay, so it is open only to the program
                // commands on that list and the commands an Uplink opens to it. Refused with the reason for the same cause
                // as above: a demotion to the session vantage would run it somewhere
                // the client did not ask for.
                var metaError = new ErrorMsg
                {
                    RequestId = req.RequestId,
                    Code = FaultCode.UnknownVantage,
                    Message = MetaVantageCommands.RefusalFor(req.Command),
                };
                session.Outbox.PublishReliable(Encoding.UTF8.GetBytes(EnvelopeCodec.WriteErrorMsg(metaError)));
                return null;
            }

            RegisterRoute(session, req.RequestId);
            var home = VantageOf(session);
            var job = MakeDispatchJob(
                req.Command,
                req.Args,
                string.IsNullOrEmpty(override_) ? home : override_!,
                result =>
            {
                Reply(req.RequestId, session, home, ResponseFrame(req.RequestId, req.Command, home, req.SentAt, result, session.Outbox.ReadsPackedStates), terminal: true);
            }, req.Label, req.Topic, onRefused: (code, reason) =>
            {
                // The dispatch never reached a handler (unknown
                // command, or its uplink has fail-softed). An
                // ErrorMsg rather than a CommandResponse carrying a
                // failure, because no handler ran: the same category
                // as PeerTransport's peerDisconnected, a dispatch
                // that could not be carried. It lands the client in
                // `failed` with a code, instead of `confirmed` with a
                // refusal buried in a payload, and it cancels the
                // loss timer so the promise never rejects as
                // "signal-lost" for a link that was up the whole time.
                Reply(req.RequestId, session, home, ErrorFrame(req.RequestId, code, reason), terminal: true);
            }, onAcceptedHeld: (oneWaySeconds, predictedReplyUt, expiresAtUt, warning) =>
            {
                // A held command: the reply may come long after twice the
                // one-way time, so the client sizes its loss deadline from
                // the predicted reply and the expiry instead.
                var held = new CommandAccepted
                {
                    RequestId = req.RequestId,
                    OneWaySeconds = oneWaySeconds,
                    PredictedReplyUt = predictedReplyUt,
                    ExpiresAtUt = expiresAtUt,
                    Warning = warning,
                };
                if (expiresAtUt != null)
                {
                    NoteRouteExpiry(req.RequestId, expiresAtUt.Value);
                }
                Reply(req.RequestId, session, home, Encoding.UTF8.GetBytes(EnvelopeCodec.WriteCommandAccepted(held)), terminal: false);
            }, onAccepted: oneWaySeconds =>
            {
                // The command is in flight and this is when to
                // expect an answer. Sent only on the delayed path,
                // so a client that never receives one is looking at
                // a command with no flight to wait out, not at a
                // failure.
                var accepted = new CommandAccepted
                {
                    RequestId = req.RequestId,
                    OneWaySeconds = oneWaySeconds,
                };
                if (oneWaySeconds != null)
                {
                    NoteRouteExpiry(req.RequestId, _tickUt + Math.Max(Sitrep.Core.StoreAndForward.DeliveryNetwork.CommandLifetimeSeconds, 2 * oneWaySeconds.Value));
                }
                Reply(req.RequestId, session, home, Encoding.UTF8.GetBytes(EnvelopeCodec.WriteCommandAccepted(accepted)), terminal: false);
            }, onMalformed: reason =>
            {
                // The request was carried but its args do not fit
                // the command, so it is refused as an unreadable
                // request rather than as an unavailable command:
                // nothing is wrong with the command itself.
                var error = new ErrorMsg
                {
                    RequestId = req.RequestId,
                    Code = FaultCode.InvalidEnvelope,
                    Message = "command-request envelope could not be read: " + reason,
                };
                Reply(req.RequestId, session, home, Encoding.UTF8.GetBytes(EnvelopeCodec.WriteErrorMsg(error)), terminal: true);
            }, clientRequestId: req.RequestId, sessionId: session.Connection.Id);
            job.SeenVesselId = req.SeenVesselId;
            job.SeenBootId = req.SeenBootId;
            job.SeenEpoch = req.SeenEpoch;
            return job;
        }

        private void OnMessageReceived(ClientSession session, ArraySegment<byte> payload)
        {
            // The binary lane runs SERVER -> CLIENT only. Inbound is still
            // UTF-8 JSON, and a client with bytes to send sends a command.
            //
            // The guard is here rather than absent because the decode below is
            // unconditional: a binary frame offered to it comes out as
            // replacement characters and then fails JSON parsing, so the
            // client is told its subscribe was malformed when what actually
            // happened is that this build does not accept the lane it used.
            // Naming the refusal is the difference between an author fixing it
            // in a minute and reading a decoder's mind.
            if (BinaryLane.IsBinaryFrame(payload.Array!, payload.Offset, payload.Count))
            {
                RefuseInboundBinaryFrame(session, payload);
                return;
            }

            var text = Encoding.UTF8.GetString(payload.Array!, payload.Offset, payload.Count);
            try
            {
                var msg = EnvelopeCodec.ParseClientMessage(text);
                switch (msg)
                {
                    case Subscribe sub:
                        EnqueueJob(new SubscribeJob(session, sub.Topic));
                        break;
                    case Unsubscribe unsub:
                        EnqueueJob(new UnsubscribeJob(session, unsub.Topic));
                        break;
                    case SetVantage sv:
                        HandleSetVantage(session, sv);
                        break;
                    case Ping ping:
                        // Answered here, on the socket's own thread and ahead of every queued reply: it is the connection that is being asked after, and neither a busy Courier nor a backlog of large answers may make a live one look dead.
                        session.Outbox.PublishControl(Encoding.UTF8.GetBytes(EnvelopeCodec.WritePong(new Pong { Nonce = ping.Nonce })));
                        break;
                    default:
                        /* Unreachable while ParseClientMessage returns only the
                           handled types. A fifth one added without a case
                           here would otherwise be accepted and do nothing, with
                           nothing on the wire to say so. */
                        RefuseUnhandledEnvelope(session, msg);
                        break;
                    case CommandRequest<object?> req:
                        if (BuildRequestJob(session, req) is { } requestJob)
                        {
                            EnqueueJob(requestJob);
                        }
                        break;
                    case CommandGroupRequest group:
                        HandleCommandGroup(session, group);
                        break;
                    case ClaimRequest claim:
                        EnqueueJob(new ClaimJob(session, claim.RequestIds));
                        break;
                    case SetRate setRate:
                        EnqueueJob(new SetRateJob(session, setRate.Topic, setRate.Tier));
                        break;
                    case CapRate capRate:
                        EnqueueJob(new CapRateJob(session, capRate.Tier, capRate.SamplesPerSecond));
                        break;
                }
            }
            catch (UnknownEnvelopeTypeException ex) when (ex.EnvelopeType != null)
            {
                RefuseUnknownEnvelopeType(session, ex);
            }
            catch (UnknownEnvelopeTypeException)
            {
                /* No readable type at all: echoed back unchanged. It is the
                   documented "is anything listening" probe, and a frame that
                   names nothing gives a refusal nothing to name. */
                session.Connection.TrySend(payload, SendClass.Response);
            }
            catch (InvalidEnvelopeException ex)
            {
                RefuseInvalidEnvelope(session, ex);
            }
        }

        private static string ShortSessionId(ITransportConnection connection)
        {
            var id = connection.Id;
            return id.Length > 8 ? id.Substring(0, 8) : id;
        }

        private void OnConnectionClosed(ClientSession session)
        {
            if (_sessions.TryRemove(session.Connection.Id, out _))
            {
                var vantage = session.ChosenVantage;
                LogHostInfo("client " + ShortSessionId(session.Connection) + " disconnected ("
                    + (vantage != null ? "vantage " + vantage : session.FollowsActiveCraft ? "following the active craft" : "default vantage") + ", "
                    + _sessions.Count + " still connected)");
            }

            EnqueueJob(new DisconnectJob(session));
            session.Outbox.Stop();
        }

        private void EnqueueJob(IEngineJob job)
        {
            _jobs.Enqueue(job);
            _jobSignal.Release();
        }


        private interface IEngineJob
        {
        }

        private sealed class TickJob : IEngineJob
        {
            public readonly double Ut;
            public readonly KspSnapshot? Snapshot;

            // Captured-on-main-thread payloads for every registered
            // AddSampledSource, produced by RunCaptures on the main-loop
            // thread before this job was enqueued, consumed by ProcessTick's
            // capture loop on the Courier thread. Null when no sampled source
            // is registered (or none produced a capture this tick).
            public readonly CapturedSample[]? Captures;

            // AUTHORITATIVE signal-delay computed on the main-loop thread by
            // CaptureSignalDelayOnMain (see _signalDelaySource) and applied to
            // the reveal gate in ProcessTick before the channel loop. Default
            // (both fields null) when no delay source is registered.
            public readonly SignalDelayCapture SignalDelay;

            // Freeze-on-disconnect: CONNECTED/DISCONNECTED computed on the
            // main-loop thread by CaptureConnectivityOnMain (see
            // _connectivitySource) and applied to the reveal gate in ProcessTick
            // before the channel loop. Default (Value null, Error null) when no
            // connectivity source is registered, the gate stays CONNECTED.
            public readonly ConnectivityCapture Connectivity;

            // The DROP EVENT for this tick, computed on the main-loop thread by
            // CapturePathBreakOnMain (see _pathBreakSource) and spent in
            // ProcessTick on INetwork.DropPath before the clock advances.
            // Default (Value null, Error null) when no source is registered.
            public readonly PathBreakCapture PathBreak;
            public readonly ManualResetEventSlim? Done;

            /// <summary>The save this tick belongs to, as <see cref="NoteSave"/> last named it, or null when unknown.</summary>
            public string? Save;

            /// <summary>Whether the game said it was loading a scene when this tick was captured, so its snapshot is of a world still being built.</summary>
            public bool GameLoading;

            /// <summary>Every place the game listed when this tick was captured, active or not, or null when that could not be known.</summary>
            public HashSet<string>? ListedCentreIds;

            /// <summary>Real time the main-thread captures above took, in stopwatch ticks.</summary>
            public long CaptureStopwatchTicks;

            /// <summary>Where that time went, capture by capture.</summary>
            public CaptureTiming CaptureTiming;

            /// <summary>Real time the game snapshot this tick carries took to sample, in stopwatch ticks, or zero when its caller did not say.</summary>
            public long SampleStopwatchTicks;

            /// <summary>The skippable snapshot groups this tick's sample left out, or null when it built them all. A reader of one is not built from this tick.</summary>
            public string[]? SkippedGroups;

            /// <summary>
            /// The skippable snapshot groups this tick's sample handed on from an earlier
            /// one, or null. Their declared readers are not built from this tick; anything
            /// owned outside the core is handed <see cref="WithoutReused"/> instead.
            /// </summary>
            public string[]? ReusedGroups;

            /// <summary>This tick's snapshot without <see cref="ReusedGroups"/>, made the first time something asks for it.</summary>
            public KspSnapshot? WithoutReused;
            public TickJob(double ut, KspSnapshot? snapshot, CapturedSample[]? captures, SignalDelayCapture signalDelay, ConnectivityCapture connectivity, PathBreakCapture pathBreak, ManualResetEventSlim? done)
            {
                Ut = ut;
                Snapshot = snapshot;
                Captures = captures;
                SignalDelay = signalDelay;
                Connectivity = connectivity;
                PathBreak = pathBreak;
                Done = done;
            }
        }

        /// <summary>
        /// One server-side connectivity computation carried from the main-loop
        /// thread to the Courier thread (see <see cref="CaptureConnectivityOnMain"/>).
        /// Twin of <see cref="SignalDelayCapture"/>: a non-null <see cref="Error"/>
        /// means the source threw and its owning uplink is fail-softed Courier-
        /// side; a null <see cref="Value"/> with null <see cref="Error"/> means
        /// "no source / nothing computed this tick" and leaves the last-known
        /// connectivity untouched.
        /// </summary>
        private readonly struct ConnectivityCapture
        {
            public readonly bool? Value;
            public readonly Exception? Error;
            public ConnectivityCapture(bool? value, Exception? error)
            {
                Value = value;
                Error = error;
            }
        }

        /// <summary>
        /// One server-side signal-delay computation carried from the main-loop
        /// thread to the Courier thread (see <see cref="CaptureSignalDelayOnMain"/>).
        /// At most one of <see cref="Value"/> / <see cref="Error"/> is
        /// meaningful: a non-null <see cref="Error"/> means the source threw on
        /// the main-loop thread and its owning uplink must be fail-softed
        /// Courier-side; a null <see cref="Value"/> with null <see cref="Error"/>
        /// means "no source registered / nothing computed this tick" and leaves
        /// the last-known delay untouched.
        /// </summary>
        private readonly struct SignalDelayCapture
        {
            public readonly CommsDelay? Value;
            public readonly Exception? Error;
            public SignalDelayCapture(CommsDelay? value, Exception? error)
            {
                Value = value;
                Error = error;
            }
        }

        private readonly struct PathBreakCapture
        {
            public readonly IReadOnlyList<PathBreak>? Value;
            public readonly Exception? Error;
            public PathBreakCapture(IReadOnlyList<PathBreak>? value, Exception? error)
            {
                Value = value;
                Error = error;
            }
        }

        /// <summary>
        /// One <see cref="AddSampledSource"/> capture's result carried from the
        /// main-loop thread to the Courier thread. <see cref="Index"/> keys
        /// back into <see cref="_sampledSources"/> (stable after Start).
        /// Exactly one of <see cref="Value"/> / <see cref="Exception"/> is
        /// meaningful: a non-null <see cref="Exception"/> means the capture
        /// threw on the main-loop thread and the Courier-side handle must be
        /// skipped and fail-softed.
        /// </summary>
        private readonly struct CapturedSample
        {
            public readonly int Index;
            public readonly object? Value;
            public readonly Exception? Exception;
            public CapturedSample(int index, object? value, Exception? exception)
            {
                Index = index;
                Value = value;
                Exception = exception;
            }
        }

        /// <summary>
        /// A registered capture-on-main / handle-on-Courier source (see
        /// <see cref="IUplinkHost.AddSampledSource"/>). <see cref="Disabled"/>
        /// is the single mutable-after-start field, a volatile bool so the
        /// main-loop thread (RunCaptures) and Courier thread (ProcessTick /
        /// fail-soft) can read/write it without a lock; everything else is set
        /// once at registration (before Start) and only read afterward.
        /// </summary>
        private sealed class SampledSource
        {
            public readonly string OwnerId;
            public readonly Func<KspSnapshot?, object?> Capture;
            public readonly Action<object?> Handle;

            // Channel-topic prefixes this source PRODUCES. When non-empty,
            // RunCaptures skips Capture on any tick where no subscribed topic
            // starts with one of these (see AddSampledSource's prefix overload).
            // Empty => never gated (original always-capture behaviour). Set once
            // at registration, only read afterward.
            public readonly string[] TopicPrefixes;
            public volatile bool Disabled;

            // Consecutive capture-throw streak, Courier-thread-owned (touched only
            // in ProcessTick's capture loop). A capture throw is treated as
            // TRANSIENT (retry next tick) rather than permanently disabling the
            // source: the SCANsat "coverage never surfaces" root cause was an
            // early Planetarium-not-ready capture throw permanently disabling the
            // sampler. Reset to 0 on the next successful capture.
            public int ConsecutiveCaptureThrows;

            public SampledSource(string ownerId, Func<KspSnapshot?, object?> capture, Action<object?> handle, string[] topicPrefixes)
            {
                OwnerId = ownerId;
                Capture = capture;
                Handle = handle;
                TopicPrefixes = topicPrefixes;
            }
        }

        /// <summary>
        /// One change-gated (UT, value) decision held in the reveal gate's
        /// <see cref="_revealBuffer"/> until its channel's horizon reaches
        /// <see cref="Ut"/>: see <see cref="Emit"/>/<see cref="FlushReveal"/>.
        /// </summary>
        private readonly struct BufferedReveal
        {
            public readonly double Ut;
            public readonly object? Value;

            // The effective reveal delay captured at ENQUEUE time (see Emit),
            // NOT re-read at flush. FlushReveal computes this entry's horizon as
            // (now − Delay), so each entry matures on the horizon that was in
            // force when it was buffered, and a later flap of the delay
            // authority down to 0 (comms.delay momentarily dropping to
            // CommsDelaySource.None mid-buffer, say) cannot prematurely reveal a
            // still-future buffered sample. Always > 0: a sample whose delay was
            // ≤ 0 is recorded live in Emit and never reaches the buffer.
            public readonly double Delay;
            public BufferedReveal(double ut, object? value, double delay)
            {
                Ut = ut;
                Value = value;
                Delay = delay;
            }
        }

        /// <summary>How a sample reached a command centre: the craft that sent it, the payload it came in, and the hops it made.</summary>
        private sealed class SpanArrival
        {
            public SpanArrival(string craft, Sitrep.Core.StoreAndForward.SpanPayload payload, IReadOnlyList<Sitrep.Core.StoreAndForward.SpanHop> journey)
            {
                Craft = craft;
                Payload = payload;
                Journey = journey;
            }

            /// <summary>The craft whose history the sample is.</summary>
            public string Craft { get; }

            public Sitrep.Core.StoreAndForward.SpanPayload Payload { get; }

            public IReadOnlyList<Sitrep.Core.StoreAndForward.SpanHop> Journey { get; }
        }

        /// <summary>One sample a craft took while out of contact, with the heap it was charged. Packed when it can be.</summary>
        private readonly struct RecordedSample
        {
            /// <summary>What the list slot holding the sample costs: the UT, the two references, the charge, the id and the seat.</summary>
            public const int SlotBytes = 48;

            public readonly double Ut;

            /// <summary>The sample itself, for a tree the codec cannot pack.</summary>
            public readonly object? Value;

            /// <summary>The packed sample, otherwise.</summary>
            public readonly byte[]? Packed;

            /// <summary>The heap the sample holds.</summary>
            public readonly long Bytes;

            /// <summary>What releasing the sample costs against the release's allowance: about its size on the wire.</summary>
            public readonly long ReleaseCost;

            /// <summary>The id every delivery of the sample carries and the archive keeps it under, whichever centre it reaches.</summary>
            public readonly long SampleId;

            /// <summary>How a span brought the sample to a centre, or null for a sample still held by the craft that took it.</summary>
            public readonly SpanArrival? Arrival;

            /// <summary>The payload a span delivered the sample in, which every centre it went to shares; null for a sample still held by the craft that took it.</summary>
            public Sitrep.Core.StoreAndForward.SpanPayload? Payload => Arrival?.Payload;

            /// <summary>The craft's own seat when it read the sample as it was taken, so it is not sent it again; null when nobody aboard did.</summary>
            public readonly string? ReadAboardBy;

            public RecordedSample(double ut, object? value, byte[]? packed, long bytes, long releaseCost, long sampleId, SpanArrival? arrival = null, string? readAboardBy = null)
            {
                Ut = ut;
                Value = value;
                Packed = packed;
                Bytes = bytes;
                ReleaseCost = releaseCost;
                SampleId = sampleId;
                Arrival = arrival;
                ReadAboardBy = readAboardBy;
            }
        }

        /// <summary>
        /// One topic's samples from an outage, oldest first, taken from the front.
        /// The front moves up rather than the list shifting down, so a long
        /// release does not copy the rest of the recording once per sample.
        /// </summary>
        private sealed class Recording
        {
            private readonly List<RecordedSample> _items = new List<RecordedSample>();
            private int _head;

            public int Count => _items.Count - _head;

            public long Bytes { get; private set; }

            public double HeadUt => _items[_head].Ut;

            public IEnumerable<RecordedSample> Samples => _items.Skip(_head);

            public void Add(RecordedSample sample)
            {
                _items.Add(sample);
                Bytes += sample.Bytes;
            }

            /// <summary>Adds a sample behind the ones it is not older than, keeping the run oldest first.</summary>
            public void AddSorted(RecordedSample sample)
            {
                var at = _items.Count;
                while (at > _head && _items[at - 1].Ut > sample.Ut)
                {
                    at--;
                }
                _items.Insert(at, sample);
                Bytes += sample.Bytes;
            }

            public RecordedSample TakeHead()
            {
                var sample = _items[_head];
                _items[_head] = default;
                _head++;
                Bytes -= sample.Bytes;
                if (_head >= 1024 && _head * 2 >= _items.Count)
                {
                    _items.RemoveRange(0, _head);
                    _head = 0;
                }
                return sample;
            }
        }

        /// <summary>Work another thread hands the Courier because it writes Courier-only state.</summary>
        private sealed class CourierActionJob : IEngineJob
        {
            public readonly Action Run;

            public CourierActionJob(Action run)
            {
                Run = run;
            }
        }

        private sealed class PublishJob : IEngineJob
        {
            public readonly string Topic;
            public readonly object? Payload;
            public readonly double Ut;
            public readonly string? SaidBy;
            /// <summary>Said where no tick runs; see <see cref="SayWithNoTick"/>.</summary>
            public bool WithNoTick { get; set; }
            public PublishJob(string topic, object? payload, double ut, string? saidBy = null)
            {
                Topic = topic;
                Payload = payload;
                Ut = ut;
                SaidBy = saidBy;
            }
        }

        /// <summary>
        /// What <see cref="InvokeCommandHandler"/> hands back in place of a result
        /// when the handler threw, so the dispatch can refuse rather than
        /// deliver. Never reaches a client: both paths that receive it turn it
        /// into a refusal first. A save carries it as the refusal it stands for.
        /// </summary>
        internal sealed class HandlerFault
        {
            public HandlerFault(FaultCode code, string reason)
            {
                Code = code;
                Reason = reason;
            }

            public FaultCode Code { get; }

            public string Reason { get; }
        }

        private sealed class DispatchCommandJob : IEngineJob
        {
            public readonly string Command;
            public readonly object? Args;
            public readonly string Vantage;
            public readonly string Label;
            public readonly string Topic;
            public readonly Action<object?> OnResult;
            /// <summary>
            /// Called instead of <see cref="OnResult"/> when the dispatch is
            /// refused before any handler could run, carrying the sentence an
            /// operator reads. Null for a caller that does not care (every
            /// in-process test dispatch); the socket layer always supplies one,
            /// because a client that gets neither a result nor a refusal has
            /// no way to tell the two apart from silence.
            /// </summary>
            public readonly Action<FaultCode, string>? OnRefused;
            /// <summary>
            /// Called when this dispatch is taken onto the delayed path,
            /// carrying the one-way signal delay it will travel. Fires before any
            /// handler runs and says nothing about execution, only that the
            /// command is in flight and when an answer is due.
            ///
            /// <para>Not called for a dispatch that never rides signal delay (a
            /// <c>TrueNow</c> command, or a delay resolving to zero) and not
            /// called for a refusal, which takes <see cref="OnRefused"/>. The
            /// socket layer supplies one so a client can size its loss deadline
            /// from the engine's own number instead of from the only delay it
            /// can see, which is the active craft's and is the wrong path for a
            /// command addressed anywhere else.</para>
            /// </summary>
            public readonly Action<double?>? OnAccepted;
            /// <summary>
            /// Called instead of <see cref="OnAccepted"/> when the dispatch is held
            /// for store-and-forward, with the one-way time, the predicted reply and
            /// the command's expiry. Null for a caller that only wants the one-way
            /// time, which then gets <see cref="OnAccepted"/>.
            /// </summary>
            public Action<double?, double?, double?, string?>? OnAcceptedHeld { get; set; }

            /// <summary>The vessel the operator's screen showed as active when this was pressed, or null when the request stated none.</summary>
            public string? SeenVesselId { get; set; }

            /// <summary>The run of the mod the sending screen last heard from, empty when the request stated none, or null for a dispatch that did not come off the wire.</summary>
            public string? SeenBootId { get; set; }

            /// <summary>The timeline epoch the sending screen last received. Meaningful only with <see cref="SeenBootId"/>.</summary>
            public int SeenEpoch { get; set; }

            /// <summary>Told what the acceptance warns of, for a caller that takes <see cref="OnAccepted"/> and has no frame to put a warning on.</summary>
            public Action<string>? OnWarned { get; set; }
            /// <summary>
            /// Called instead of <see cref="OnResult"/> when the dispatch's args
            /// cannot bind to the command's declared args type, carrying the
            /// sentence naming the mismatch. The command stays available. When
            /// null the sentence goes to <see cref="OnRefused"/> instead.
            /// </summary>
            public readonly Action<string>? OnMalformed;
            public readonly ManualResetEventSlim? Done;
            /// <summary>The requestId the dispatching client chose, echoed onto its <see cref="PendingUplink"/>; empty for an in-process dispatch.</summary>
            public readonly string ClientRequestId;

            /// <summary>The connection the request arrived on, or null for one the engine dispatched itself.</summary>
            public readonly string? SessionId;

            /// <summary>Whether the command has left the host's hands: run, or handed to the network that carries it.</summary>
            public bool Carried { get; set; }

            /// <summary>The id of the pending entry this dispatch put on <see cref="UplinkPendingTopic"/>, once it has put one there.</summary>
            public string? PendingId { get; set; }

            /// <summary>For the carrier of a group, the dispatch of each member in the order they run; null for a command sent alone.</summary>
            public IReadOnlyList<DispatchCommandJob>? GroupMembers { get; set; }

            public DispatchCommandJob(string command, object? args, string vantage, Action<object?> onResult, ManualResetEventSlim? done, string label = "", string topic = "", Action<FaultCode, string>? onRefused = null, Action<double?>? onAccepted = null, Action<string>? onMalformed = null, string clientRequestId = "", string? sessionId = null)
            {
                SessionId = sessionId;
                OnMalformed = onMalformed;
                Command = command;
                Args = args;
                Vantage = vantage;
                OnResult = onResult;
                OnRefused = onRefused;
                OnAccepted = onAccepted;
                Done = done;
                Label = label;
                Topic = topic;
                ClientRequestId = clientRequestId;
            }
        }

        /// <summary>The members of one <c>command-group</c>, each already built as the dispatch it would be alone.</summary>
        private sealed class DispatchGroupJob : IEngineJob
        {
            public readonly string GroupId;
            public readonly IReadOnlyList<DispatchCommandJob> Members;
            public readonly string Vantage;
            public readonly ManualResetEventSlim? Done;

            public DispatchGroupJob(string groupId, IReadOnlyList<DispatchCommandJob> members, string vantage, ManualResetEventSlim? done = null)
            {
                GroupId = groupId;
                Members = members;
                Vantage = vantage;
                Done = done;
            }
        }

        private sealed class SubscribeJob : IEngineJob
        {
            public readonly ClientSession Session;
            public readonly string Topic;
            public SubscribeJob(ClientSession session, string topic)
            {
                Session = session;
                Topic = topic;
            }
        }

        private sealed class UnsubscribeJob : IEngineJob
        {
            public readonly ClientSession Session;
            public readonly string Topic;
            public UnsubscribeJob(ClientSession session, string topic)
            {
                Session = session;
                Topic = topic;
            }
        }

        /// <summary>
        /// One standing subscription opened or closed on the Courier thread,
        /// which is the only thread allowed to touch the subscription counts.
        /// A close with a null <see cref="Topic"/> releases every topic this
        /// holder holds; an open always names one.
        /// </summary>
        private sealed class StandingSubscriptionJob : IEngineJob
        {
            public readonly string? Topic;
            public readonly string Holder;
            public readonly bool Open;
            public StandingSubscriptionJob(string? topic, string holder, bool open)
            {
                Topic = topic;
                Holder = holder;
                Open = open;
            }
        }

        /// <summary>Queued when the fresh-connection vantage moves; see <c>ProcessFreshConnectionVantageMoved</c>.</summary>
        private sealed class FreshConnectionVantageMovedJob : IEngineJob
        {
            public readonly bool Fresh;
            public readonly bool ActiveCraft;

            public FreshConnectionVantageMovedJob(bool fresh, bool activeCraft)
            {
                Fresh = fresh;
                ActiveCraft = activeCraft;
            }
        }

        /// <summary>Queued when a connection asks to follow the active craft: its own streams are bound again where it now stands, and no other connection's.</summary>
        private sealed class FollowsActiveCraftJob : IEngineJob
        {
            public readonly ClientSession Session;

            public FollowsActiveCraftJob(ClientSession session) => Session = session;
        }

        private sealed class AdvanceJob : IEngineJob
        {
        }

        private sealed class DisconnectJob : IEngineJob
        {
            public readonly ClientSession Session;
            public DisconnectJob(ClientSession session)
            {
                Session = session;
            }
        }

        private sealed class CapRateJob : IEngineJob
        {
            public readonly ClientSession Session;
            public readonly string Tier;
            public readonly double? SamplesPerSecond;

            public CapRateJob(ClientSession session, string tier, double? samplesPerSecond)
            {
                Session = session;
                Tier = tier;
                SamplesPerSecond = samplesPerSecond;
            }
        }

        private sealed class SetRateJob : IEngineJob
        {
            public readonly ClientSession Session;
            public readonly string Topic;
            public readonly string Tier;

            public SetRateJob(ClientSession session, string topic, string tier)
            {
                Session = session;
                Topic = topic;
                Tier = tier;
            }
        }

        private sealed class ClaimJob : IEngineJob
        {
            public readonly ClientSession Session;
            public readonly IReadOnlyList<string> RequestIds;

            public ClaimJob(ClientSession session, IReadOnlyList<string> requestIds)
            {
                Session = session;
                RequestIds = requestIds;
            }
        }

        private sealed class StopJob : IEngineJob
        {
        }

        /// <summary>
        /// F2 Part 1: one command handler invocation marshaled from the
        /// Courier thread onto the main-thread queue. Exactly one of
        /// <see cref="Result"/> / <see cref="Captured"/> is meaningful once
        /// <see cref="Done"/> is set, a non-null <see cref="Captured"/> means
        /// the handler threw on the main thread and the Courier thread
        /// re-throws it (preserving the original stack) so the existing
        /// fail-soft attribution runs. Not an <see cref="IEngineJob"/>: it
        /// rides its own queue (<see cref="_mainThreadCommands"/>), drained on
        /// the main thread, not the Courier's job queue.
        /// </summary>
        private sealed class MainThreadCommand
        {
            public readonly Func<object?, object?> Handler;
            public readonly object? Args;
            public object? Result;
            public System.Runtime.ExceptionServices.ExceptionDispatchInfo? Captured;
            public readonly ManualResetEventSlim Done = new ManualResetEventSlim(false);

            private const int Queued = 0;
            private const int Claimed = 1;
            private const int Abandoned = 2;

            private int _state = Queued;

            /// <summary>
            /// The pump takes the job to run it (or to fail it on shutdown).
            /// False when the waiter walked away first, and then nothing may run it.
            /// </summary>
            public bool TryClaim() => Interlocked.CompareExchange(ref _state, Claimed, Queued) == Queued;

            /// <summary>
            /// The waiter gives up on the job. False when the pump has already
            /// claimed it, and then its outcome is coming and must be waited for.
            /// </summary>
            public bool TryAbandon() => Interlocked.CompareExchange(ref _state, Abandoned, Queued) == Queued;

            private volatile bool _orphaned;

            /// <summary>Whether the waiter stopped waiting for a handler the pump had started, so nothing but the pump is left to dispose <see cref="Done"/>.</summary>
            public bool Orphaned => _orphaned;

            /// <summary>The waiter stops waiting for a handler that is running.</summary>
            public void Orphan() => _orphaned = true;

            /// <summary>Called by the pump once the job has run or been failed, for a job the Courier handed off rather than waited on.</summary>
            public Action? Finished;

            public MainThreadCommand(Func<object?, object?> handler, object? args)
            {
                Handler = handler;
                Args = args;
            }
        }

        private sealed class ClientSession
        {
            public readonly ITransportConnection Connection;
            public readonly ChannelOutbox Outbox;
            public readonly Dictionary<string, Action> Unsubscribers = new Dictionary<string, Action>();

            /// <summary>The kept topics whose value has not yet reached this connection's centre. Courier-thread only.</summary>
            public readonly HashSet<string> KeptHeldBack = new HashSet<string>(StringComparer.Ordinal);

            /// <summary>
            /// The node each lens topic's stream was bound to at subscribe, so a lens that
            /// is placed or moves afterwards can be found and re-pointed. Courier-thread only.
            /// </summary>
            public readonly Dictionary<string, string> RoutedNodes = new Dictionary<string, string>();

            /// <summary>
            /// The lane topic each active-vessel topic's stream reads, or the topic
            /// itself while no craft has been active, so a switch of active craft can
            /// find it and re-point it at the new craft's lane. Courier-thread only.
            /// </summary>
            public readonly Dictionary<string, string> LaneViews = new Dictionary<string, string>();

            /// <summary>
            /// The newest instant of each lane this connection has been shown, kept
            /// after it moves to another craft's lane, so coming back hands it the
            /// span it missed. Courier-thread only.
            /// </summary>
            public readonly Dictionary<string, double> LaneShownThrough = new Dictionary<string, double>();

            /// <summary>What this page has read at a craft's own seat, which outlives each subscription.</summary>
            public readonly StreamReader Reader = new StreamReader();

            /// <summary>
            /// The command centre this connection chose with a set-vantage message, or
            /// null until it chooses one, in which case it is at the engine's fresh-connection
            /// vantage (see <c>VantageOf</c>). Whichever applies governs both the downlink
            /// cursor read and the command dispatch vantage (<c>DelayTo(vantage, node)</c>).
            /// Written on a socket thread, read on the Courier thread.
            /// </summary>
            public volatile string? ChosenVantage;

            /// <summary>
            /// Whether this connection asked to follow the active craft (the reserved
            /// <see cref="ActiveCraftVantage"/> id) and has chosen no centre since. Written on a
            /// socket thread, read on the Courier thread.
            /// </summary>
            public volatile bool FollowsActiveCraft;

            /// <summary>The rate tier this connection asks for on each subscribed topic, base ones left out. Courier-thread-only.</summary>
            public readonly Dictionary<string, string> RateTiers = new Dictionary<string, string>(StringComparer.Ordinal);

            /// <summary>
            /// The value each field sent only on change last carried in a frame the
            /// socket accepted, and when, by topic and field, so a later frame can
            /// leave it out while it still holds. Written on the pump thread, read and
            /// cleared on the Courier thread.
            /// </summary>
            public readonly ConcurrentDictionary<string, SentField> SentOnChange = new ConcurrentDictionary<string, SentField>(StringComparer.Ordinal);

            /// <summary>Counts <see cref="ForgetSentOnChange"/> calls, so a frame already handed to the pump before one records nothing after it.</summary>
            public int SentOnChangeEpoch;

            public ClientSession(ITransportConnection connection)
            {
                Connection = connection;
                Outbox = new ChannelOutbox(connection);
            }

            /// <summary>Forget what <paramref name="topic"/>'s fields last held, so its next frame carries them all.</summary>
            public void ForgetSentOnChange(string topic)
            {
                Interlocked.Increment(ref SentOnChangeEpoch);
                var prefix = topic + "\n";
                foreach (var key in SentOnChange.Keys)
                {
                    if (key.StartsWith(prefix, StringComparison.Ordinal))
                    {
                        SentOnChange.TryRemove(key, out _);
                    }
                }
            }
        }

        private sealed class ChannelPublisher : ICraftSaidPublisher, ICraftReadingPublisher
        {
            private readonly ChannelEngine _engine;
            private readonly string _topic;

            public ChannelPublisher(ChannelEngine engine, string topic)
            {
                _engine = engine;
                _topic = topic;
            }

            public void Publish(object? payload, double ut) => _engine.Publish(_topic, payload, ut);

            public void PublishSaidBy(string vesselId, object? payload, double ut) => _engine.PublishSaidBy(_topic, vesselId, payload, ut);

            public void PublishFor(string vesselId, object? payload, double ut) => _engine.PublishForCraft(_topic, vesselId, payload, ut);
        }

        private sealed class DynamicChannelSource : IDynamicChannelSource
        {
            private readonly ChannelEngine _engine;
            private readonly string _prefix;

            public DynamicChannelSource(ChannelEngine engine, string prefix)
            {
                _engine = engine;
                _prefix = prefix;
            }

            public IChannelPublisher Publisher(string subTopic)
            {
                var fullTopic = _prefix + subTopic;
                if (_engine.OffTheRunningCourier())
                {
                    _engine.EnqueueJob(new CourierActionJob(() => _engine.EnsureDynamicTopicDeclared(_prefix, fullTopic)));
                }
                else
                {
                    _engine.EnsureDynamicTopicDeclared(_prefix, fullTopic);
                }
                return new ChannelPublisher(_engine, fullTopic);
            }

            public void OnSubscribed(Action<string> callback)
            {
                if (callback == null)
                {
                    throw new ArgumentNullException(nameof(callback));
                }
                _engine.AddDynamicNamespaceSubscribeListener(_prefix, callback);
            }
        }
    }

    /// <summary>
    /// The Courier -&gt; socket queue crossing for one connection, the
    /// engine's copy of <c>Gonogo.KSP.GonogoOutbox</c> /
    /// <c>Sitrep.Host.IntegrationTests.ReplayOutbox</c> /
    /// <c>Sitrep.Skeleton.ConnectionOutbox</c> (all <c>internal</c> to their
    /// own assemblies and so not reusable here; see those classes' doc
    /// comments for the full lossy-latest-telemetry / reliable-FIFO-response
    /// rationale, unchanged here).
    /// </summary>
    internal sealed class ChannelOutbox
    {
        private static readonly TimeSpan PollInterval = TimeSpan.FromMilliseconds(50);

        /// <summary>
        /// The size above which a reliable frame waits for an idle socket, and is
        /// sent in parts of this size to a client that joins them. A frame
        /// written whole holds back everything behind it, a pong included, for as
        /// long as it takes to write: a few tens of milliseconds at this size on
        /// a link of a megabyte or two a second.
        /// </summary>
        internal const int LargeFrameBytes = 64 * 1024;

        private readonly ITransportConnection _connection;
        private readonly bool _joinsParts;
        private readonly ConcurrentDictionary<string, QueuedFrame> _latestByTopic = new ConcurrentDictionary<string, QueuedFrame>();
        private readonly ConcurrentQueue<byte[]> _control = new ConcurrentQueue<byte[]>();
        private readonly ConcurrentQueue<ReliableFrame> _reliable = new ConcurrentQueue<ReliableFrame>();

        /* Pump-thread only: reliable frames taken off the queue and not yet sent, oldest first. */
        private readonly LinkedList<ReliableFrame> _waiting = new LinkedList<ReliableFrame>();
        private volatile int _waitingCount;

        /* Pump-thread only: bytes of reliable frames handed to the socket since a pass last found it idle. */
        private int _handedSinceIdle;

        /* Recorded frames still to send, oldest first. Guarded by _bulkLock. */
        private readonly LinkedList<KeyValuePair<string, byte[]>> _history = new LinkedList<KeyValuePair<string, byte[]>>();

        /* Reliable frames still queued, per topic. A lossy-latest frame for a topic
           waits while any is, so it never overtakes an earlier frame of its own
           topic that is held up behind a large one. */
        private readonly ConcurrentDictionary<string, int> _reliableByTopic = new ConcurrentDictionary<string, int>(StringComparer.Ordinal);
        private readonly object _bulkLock = new object();
        private readonly LinkedList<KeyValuePair<string, byte[]>> _bulk = new LinkedList<KeyValuePair<string, byte[]>>();
        private readonly SemaphoreSlim _signal = new SemaphoreSlim(0, int.MaxValue);
        private readonly Thread _pumpThread;
        private volatile bool _stopping;
        private volatile bool _held;

        /*
           Pump-thread only: the large frame being sent in parts, and how much of it
           has gone. A client joins parts in one buffer, so the parts of one frame
           go with no part of another between them: a second large frame, reliable
           or bulk, starts only once this one has finished.
        */
        private ReliableFrame? _splitting;
        private int _splitOffset;

        /* Pump-thread only: whether the frame being sent in parts came from the bulk or history lane, which reliable frames small enough to go whole do not wait for. */
        private bool _splittingBulk;

        public ChannelOutbox(ITransportConnection connection)
            : this(connection, ClientJoinsParts(connection))
        {
            ReadsPackedStates = ClientAsksFor(connection, BinaryLane.PackedStatesQuery);
        }

        /// <summary>Whether this connection was opened with <see cref="BinaryLane.PackedStatesQuery"/>=1 in its query.</summary>
        public bool ReadsPackedStates { get; }

        public ChannelOutbox(ITransportConnection connection, bool joinsParts)
        {
            _connection = connection;
            _joinsParts = joinsParts;
            if (connection is ISendDrained drained)
            {
                drained.Drained += () => _signal.Release();
            }
            _pumpThread = new Thread(PumpLoop) { IsBackground = true, Name = "Sitrep-ChannelEngine-Outbox-" + connection.Id };
            _pumpThread.Start();
        }

        /// <summary>Whether <paramref name="connection"/> was opened with <see cref="BinaryLane.FramePartsQuery"/>=1 in its query.</summary>
        internal static bool ClientJoinsParts(ITransportConnection connection) =>
            ClientAsksFor(connection, BinaryLane.FramePartsQuery);

        private static bool ClientAsksFor(ITransportConnection connection, string parameter)
        {
            var target = (connection as IRequestTarget)?.RequestTarget;
            if (string.IsNullOrEmpty(target))
            {
                return false;
            }
            var query = target!.IndexOf('?');
            if (query < 0)
            {
                return false;
            }
            foreach (var pair in target.Substring(query + 1).Split('&'))
            {
                if (pair == parameter + "=1")
                {
                    return true;
                }
            }
            return false;
        }

        /// <summary>Courier-thread-only: publish the latest serialized telemetry frame for a topic. Never blocks. Coalesces, a later call before the pump drains replaces the earlier one.</summary>
        public void PublishTelemetry(string topic, byte[] payload) => PublishTelemetry(topic, payload, null);

        /// <summary>Courier-thread-only: as <see cref="PublishTelemetry(string, byte[])"/>, and <paramref name="onSent"/> runs on the pump thread once the socket accepts this frame. It never runs for a frame a later one replaced first.</summary>
        public void PublishTelemetry(string topic, byte[] payload, Action? onSent)
        {
            _latestByTopic[topic] = new QueuedFrame(payload, onSent);
            _signal.Release();
        }

        /// <summary>
        /// Any thread: enqueue a small frame that answers the connection itself,
        /// such as a pong. It is written ahead of every queued frame the socket has
        /// not started, so a backlog of replies never makes a live connection look
        /// dead.
        /// </summary>
        public void PublishControl(byte[] payload)
        {
            _control.Enqueue(payload);
            _signal.Release();
        }

        /// <summary>Courier-thread-only: enqueue a reliable (never-dropped, never-coalesced) frame, acks, echoes, command responses, and reliable-ordered channel samples.</summary>
        public void PublishReliable(byte[] payload) => PublishReliable(payload, null);

        /// <summary>
        /// Courier-thread-only: as <see cref="PublishReliable(byte[])"/>, for a frame
        /// of <paramref name="topic"/>. A lossy-latest frame of the same topic is not
        /// sent until this one has been.
        /// </summary>
        public void PublishReliable(byte[] payload, string? topic)
        {
            if (topic != null)
            {
                CountReliable(topic);
            }
            _reliable.Enqueue(new ReliableFrame(payload, topic));
            _signal.Release();
        }

        /// <summary>
        /// Any thread: enqueue the answer to a command. It is never dropped, and it
        /// does not wait behind a large frame that is being sent in parts or
        /// waiting for one to finish.
        /// </summary>
        public void PublishAnswer(byte[] payload)
        {
            _reliable.Enqueue(new ReliableFrame(payload, null, isAnswer: true));
            _signal.Release();
        }

        /// <summary>
        /// Courier-thread-only: enqueue a recorded sample of <paramref name="topic"/>,
        /// one released after the time it describes. It is never dropped or
        /// coalesced and is sent in order, and live frames do not wait for it: each
        /// time the socket has written everything it was given, it takes the live
        /// frames first and then at most <see cref="LargeFrameBytes"/> of these.
        /// </summary>
        public void PublishHistory(byte[] payload, string topic)
        {
            lock (_bulkLock)
            {
                _history.AddLast(new KeyValuePair<string, byte[]>(topic, payload));
            }
            _signal.Release();
        }

        /// <summary>
        /// Courier-thread-only: enqueue a large frame that must arrive but may
        /// wait, such as a body's surface map. Never dropped or coalesced, sent in
        /// order, and each handed to the socket only once it has written
        /// everything before it, so a burst of them never piles up in the
        /// socket's own queue past one frame. To a client that joins parts it
        /// goes in parts, with telemetry, replies and pongs between them.
        /// </summary>
        public void PublishBulk(string topic, byte[] payload)
        {
            lock (_bulkLock)
            {
                _bulk.AddLast(new KeyValuePair<string, byte[]>(topic, payload));
            }
            _signal.Release();
        }

        /// <summary>
        /// Courier-thread-only: drop any currently-queued (not yet pumped)
        /// lossy-latest frame for <paramref name="topic"/>: the LOW-4
        /// timeline-reset fix. Called from <c>ChannelEngine.BroadcastTimelineReset</c>
        /// for every topic a session is subscribed to, right before the
        /// reset event itself is queued, so an abandoned pre-reset frame can
        /// never drain to the wire after that event. A genuine no-op if
        /// nothing was queued for the topic (the common case).
        /// </summary>
        public void ClearTopic(string topic)
        {
            _latestByTopic.TryRemove(topic, out _);
            lock (_bulkLock)
            {
                RemoveTopic(_bulk, topic);
                RemoveTopic(_history, topic);
            }
        }

        private static void RemoveTopic(LinkedList<KeyValuePair<string, byte[]>> queue, string topic)
        {
            var node = queue.First;
            while (node != null)
            {
                var next = node.Next;
                if (node.Value.Key == topic)
                {
                    queue.Remove(node);
                }
                node = next;
            }
        }

        /// <summary>
        /// Courier-thread-only: moves a queued, not yet pumped lossy-latest frame for
        /// <paramref name="topic"/> to the FIFO lane, so a frame queued after it under
        /// the same topic cannot replace it. For a topic whose next frames are not its
        /// successors, as when a stream moves to another craft or another centre's
        /// lane hands it readings it has not been shown.
        /// </summary>
        public void KeepQueuedFrame(string topic)
        {
            if (!_latestByTopic.ContainsKey(topic))
            {
                return;
            }
            /* Counted before it leaves the one queue, so the pump never finds the frame in neither and sends recorded readings ahead of it. */
            CountReliable(topic);
            if (!_latestByTopic.TryRemove(topic, out var frame))
            {
                UncountReliable(topic);
                _signal.Release();
                return;
            }
            _reliable.Enqueue(new ReliableFrame(frame.Payload, topic));
            _signal.Release();
        }

        /// <summary>Test-only: whether a lossy-latest frame is currently queued (not yet pumped) for <paramref name="topic"/>. See <see cref="ChannelEngine.AnySessionHasQueuedFrames"/>.</summary>
        internal bool HasQueuedFrame(string topic) => _latestByTopic.ContainsKey(topic);

        /// <summary>Test-only: stop handing lossy-latest frames to the socket while held, so they go on coalescing.</summary>
        internal void HoldLatestFrames(bool held)
        {
            _held = held;
            _signal.Release();
        }

        /// <summary>Test-only: whether any frame, lossy-latest or reliable, is still waiting for the pump to hand it to the socket.</summary>
        internal bool HasQueuedFrames => !_latestByTopic.IsEmpty || !_reliable.IsEmpty || _waitingCount > 0 || !_control.IsEmpty || _splitting != null || HasBulk || HasHistory;

        private bool HasBulk
        {
            get
            {
                lock (_bulkLock)
                {
                    return _bulk.Count > 0;
                }
            }
        }

        private bool HasHistory
        {
            get
            {
                lock (_bulkLock)
                {
                    return _history.Count > 0;
                }
            }
        }

        private byte[]? TakeBulk() => TakeFirst(_bulk);

        private byte[]? TakeHistory()
        {
            lock (_bulkLock)
            {
                /* The latest frames are asked first: one on its way to the reliable lane is counted there before it leaves them. */
                return _history.First is { } first && !_latestByTopic.ContainsKey(first.Value.Key) && !_reliableByTopic.ContainsKey(first.Value.Key)
                    ? TakeFirst(_history)
                    : null;
            }
        }

        private byte[]? TakeFirst(LinkedList<KeyValuePair<string, byte[]>> queue)
        {
            lock (_bulkLock)
            {
                var first = queue.First;
                if (first == null)
                {
                    return null;
                }
                queue.RemoveFirst();
                return first.Value.Value;
            }
        }

        /// <summary>
        /// Sends recorded frames, oldest first, until about one large frame's worth
        /// has gone. A frame larger than that starts going in parts to a client
        /// that joins them. Stops at a frame whose topic has a live one queued since
        /// this pass looked, which the next pass sends first.
        /// </summary>
        private void SendHistory()
        {
            var sent = 0;
            while (sent < LargeFrameBytes && TakeHistory() is { } frame)
            {
                if (_joinsParts && frame.Length > LargeFrameBytes)
                {
                    SplitAside(frame);
                    return;
                }
                _connection.TrySend(new ArraySegment<byte>(frame), SendClass.Response);
                sent += frame.Length;
            }
        }

        private void SplitAside(byte[] frame)
        {
            _splitting = new ReliableFrame(frame, null);
            _splitOffset = 0;
            _splittingBulk = true;
        }

        private bool SocketIsBusy => !_stopping && _connection.IsBusy;

        /// <summary>
        /// Whether reliable frames now wait for the socket to drain. Handed over
        /// while it writes, a steady run of them would keep it writing and the
        /// latest frames would never get a turn, so past one large frame's worth
        /// they hold until it has.
        /// </summary>
        private bool LatestFramesAreOwedATurn =>
            _handedSinceIdle >= LargeFrameBytes && !_latestByTopic.IsEmpty && SocketIsBusy;

        private void PumpLoop()
        {
            while (true)
            {
                _signal.Wait(PollInterval);

                if (_stopping && _reliable.IsEmpty && _waitingCount == 0 && _control.IsEmpty && _splitting == null && _latestByTopic.IsEmpty && !HasBulk && !HasHistory)
                {
                    return;
                }

                while (_control.TryDequeue(out var controlMsg))
                {
                    _connection.TrySend(new ArraySegment<byte>(controlMsg), SendClass.Control);
                }

                var idle = !SocketIsBusy;
                if (idle)
                {
                    _handedSinceIdle = 0;
                }
                SendReliable();

                /*
                 * While the socket is still writing what it was given, the latest
                 * frames stay here and go on coalescing. A pass that found it idle
                 * sends them behind the reliable frames it has just handed over, so
                 * those cannot hold them back for ever.
                 */
                if (!idle)
                {
                    continue;
                }

                foreach (var topic in _stopping || !_held ? _latestByTopic.Keys.ToArray() : Array.Empty<string>())
                {
                    if (_reliableByTopic.ContainsKey(topic))
                    {
                        continue;
                    }
                    if (!_latestByTopic.TryRemove(topic, out var frame))
                    {
                        continue;
                    }
                    if (_connection.TrySend(new ArraySegment<byte>(frame.Payload), SendClass.Telemetry))
                    {
                        frame.OnSent?.Invoke();
                    }
                }

                /* One part per pass, behind the telemetry this pass sent, so the two take turns. */
                if (_splitting != null)
                {
                    SendNextPart();
                    continue;
                }

                SendHistory();
                if (_splitting != null)
                {
                    _signal.Release();
                    continue;
                }

                /* One large frame per pass, and only to a socket that had written everything it was given. */
                var bulk = TakeBulk();
                if (bulk == null)
                {
                    continue;
                }
                if (_joinsParts && bulk.Length > LargeFrameBytes)
                {
                    SplitAside(bulk);
                }
                else
                {
                    _connection.TrySend(new ArraySegment<byte>(bulk), SendClass.Response);
                }
                _signal.Release();
            }
        }

        /// <summary>
        /// Hands reliable frames to the socket in order. A small frame goes at
        /// once. A large one waits until the socket has written everything before
        /// it, then goes whole, or in parts to a client that joins them. While a
        /// large frame is going in parts, or waiting for a bulk frame to finish,
        /// command answers and the frames of other topics go ahead of it. The
        /// frames of its own topic wait, and so does everything behind a frame that
        /// is neither a topic's nor an answer.
        /// </summary>
        private void SendReliable()
        {
            while (_reliable.TryPeek(out var queued))
            {
                _waiting.AddLast(queued);
                _waitingCount = _waiting.Count;
                _reliable.TryDequeue(out _);
            }

            if (_stopping)
            {
                while (_splitting != null)
                {
                    SendNextPart();
                }
            }

            while (_splitting == null && !LatestFramesAreOwedATurn && _waiting.First is { } head)
            {
                var next = head.Value;
                var large = next.Payload.Length > LargeFrameBytes;
                if (large && SocketIsBusy)
                {
                    return;
                }
                StopWaiting(head);
                if (large && _joinsParts)
                {
                    _splitting = next;
                    _splitOffset = 0;
                    _splittingBulk = false;
                    break;
                }
                Send(next);
                if (large)
                {
                    return;
                }
            }

            if (_splitting != null)
            {
                SendAheadOfTheSplit(_splitting);
            }
        }

        private void SendAheadOfTheSplit(ReliableFrame splitting)
        {
            var heldTopics = new HashSet<string>(StringComparer.Ordinal);
            var onlyAnswers = false;
            if (!_splittingBulk)
            {
                if (splitting.Topic != null)
                {
                    heldTopics.Add(splitting.Topic);
                }
                else
                {
                    onlyAnswers = !splitting.IsAnswer;
                }
            }

            LinkedListNode<ReliableFrame>? after;
            for (var node = _waiting.First; node != null && !LatestFramesAreOwedATurn; node = after)
            {
                after = node.Next;
                var frame = node.Value;
                var large = frame.Payload.Length > LargeFrameBytes;
                if (frame.IsAnswer)
                {
                    if (!large)
                    {
                        StopWaiting(node);
                        Send(frame);
                    }
                    continue;
                }
                if (frame.Topic == null)
                {
                    onlyAnswers = true;
                    continue;
                }
                if (onlyAnswers)
                {
                    continue;
                }
                if (large || heldTopics.Contains(frame.Topic))
                {
                    heldTopics.Add(frame.Topic);
                    continue;
                }
                StopWaiting(node);
                Send(frame);
            }
        }

        private void StopWaiting(LinkedListNode<ReliableFrame> node)
        {
            _waiting.Remove(node);
            _waitingCount = _waiting.Count;
        }

        private void Send(ReliableFrame frame)
        {
            _connection.TrySend(new ArraySegment<byte>(frame.Payload), SendClass.Response);
            _handedSinceIdle += frame.Payload.Length;
            Sent(frame);
        }

        private void SendNextPart()
        {
            var frame = _splitting!;
            var count = Math.Min(LargeFrameBytes, frame.Payload.Length - _splitOffset);
            var final = _splitOffset + count == frame.Payload.Length;
            _connection.TrySend(new ArraySegment<byte>(BinaryFrameCodec.WriteFramePart(frame.Payload, _splitOffset, count, final)), SendClass.Response);
            _splitOffset += count;
            if (final)
            {
                _splitting = null;
                Sent(frame);
            }
        }

        private void Sent(ReliableFrame frame)
        {
            if (frame.Topic != null)
            {
                UncountReliable(frame.Topic);
            }
        }

        private void CountReliable(string topic) => _reliableByTopic.AddOrUpdate(topic, 1, (_, count) => count + 1);

        private void UncountReliable(string topic)
        {
            while (_reliableByTopic.TryGetValue(topic, out var count))
            {
                if (count <= 1
                    ? ((ICollection<KeyValuePair<string, int>>)_reliableByTopic).Remove(new KeyValuePair<string, int>(topic, count))
                    : _reliableByTopic.TryUpdate(topic, count - 1, count))
                {
                    return;
                }
            }
        }

        /// <summary>Signals the pump thread to drain and exit, non-blocking, safe from any thread.</summary>
        public void Stop()
        {
            _stopping = true;
            _signal.Release();
        }

        private sealed class ReliableFrame
        {
            public ReliableFrame(byte[] payload, string? topic, bool isAnswer = false)
            {
                Payload = payload;
                Topic = topic;
                IsAnswer = isAnswer;
            }

            public bool IsAnswer { get; }

            public byte[] Payload { get; }
            public string? Topic { get; }
        }

        private sealed class QueuedFrame
        {
            public QueuedFrame(byte[] payload, Action? onSent)
            {
                Payload = payload;
                OnSent = onSent;
            }

            public byte[] Payload { get; }
            public Action? OnSent { get; }
        }
    }
}
