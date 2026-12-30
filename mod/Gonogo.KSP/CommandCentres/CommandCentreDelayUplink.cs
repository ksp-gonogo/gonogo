using System;
using System.Collections.Generic;
using System.Linq;
using CommNet;
using Sitrep.Contract;
using Sitrep.Host;
using Sitrep.Host.CommandCentres;
using Sitrep.Host.Comms;
using UnityEngine;

namespace Gonogo.KSP.CommandCentres
{
    // The FindClosestControlSource multi-source tie-break is still a Deck
    // live-confirm item, to be validated in-scene before multi-authority
    // selection is trusted.

    /// <summary>
    /// Populates the per-(authority, subject) command-delay matrix each tick and
    /// publishes <c>commandCentre.roster</c>. Owns the command-centre
    /// sources + registry; the same registry instance is registered on the
    /// ChannelEngine (by the addon) so set-vantage validation and this delay pass
    /// see the same centres.
    ///
    /// <para>Two sampled sources, deliberately: the matrix pass writes engine
    /// state that command dispatch and currency spends read, so it runs
    /// ungated; the roster is an ordinary published channel and stays
    /// subscription-gated. See <see cref="Register"/>.</para>
    /// </summary>
    public sealed class CommandCentreDelayUplink : ISitrepUplink, IUplinkCapabilityDeclarer
    {
        public const string RosterTopic = "commandCentre.roster";
        public const string SeparationTopic = "commandCentre.separation";
        public const string UnreachableTopic = "commandCentre.unreachable";

        public const string ActiveVesselDelayTopic = "commandCentre.activeVesselDelay";

        /// <summary>
        /// Soft cap on graph solves per pass. Every row but home's and every
        /// centre-to-centre row runs a Dijkstra over the whole node list, in the
        /// elected backend's own router, unlike the home rows, which only read a
        /// path the game has already solved. The count is centres x
        /// (vessels + centres), so it grows with the fleet as well as with the
        /// number of authorities: this is the number worth watching if the
        /// capture ever starts costing frame time.
        /// </summary>
        private static readonly PerfBudget PathSolveBudget = new PerfBudget(
            "CommandCentreDelayUplink routed path solves", threshold: 2000, windowSec: 1.0, unit: "solves");

        private readonly CommandCentreRegistry _registry;
        private readonly Func<HomeCommand> _home;
        private readonly ChannelEngine? _lensEngine;
        private readonly Action<string>? _lensSitesLog;
        private IUplinkHost? _host;

        /// <param name="registry">The same registry the engine enumerates for set-vantage validation.</param>
        /// <param name="home">
        /// The elected home-command claimant's answer as the engine captured it this tick.
        /// Null answers not identified, which is what a test that models no claimant wants.
        /// </param>
        /// <param name="lensEngine">The engine that delivers knowledge to camera lenses; null declares no <c>lensSites</c> capability.</param>
        public CommandCentreDelayUplink(CommandCentreRegistry registry, Func<HomeCommand>? home = null, ChannelEngine? lensEngine = null, Action<string>? lensSitesLog = null)
        {
            _lensSitesLog = lensSitesLog;
            _registry = registry;
            _home = home ?? (() => HomeCommand.NotIdentified);
            _lensEngine = lensEngine;
        }

        public void DeclareCapabilities(Kernel kernel)
        {
            if (_lensEngine == null)
            {
                return;
            }
            var sites = new LensSitesSource(_lensEngine, NamedGroundStations, _lensSitesLog);
            kernel.RegisterCapability(new CapabilityDescriptor
            {
                Id = LensSitesCapability.Id,
                Exclusive = true,
                SpineCritical = false,
                Vanilla = _ => sites,
            });
        }

        private IEnumerable<NamedGroundStation> NamedGroundStations() =>
            _registry.EnumerateActive()
                .Where(c => c.Kind == CommandCentreKind.GroundStation)
                .Select(c => new NamedGroundStation(c.Id, (c as KspCommandCentre)?.NodeName, c.BodyIndex, c.Latitude, c.Longitude));

        /// <summary>
        /// Degraded while the registry is dropping a centre for an id another centre
        /// already claimed, with one fact per collision naming the id and both
        /// sources. Every roster entry and delay row this uplink builds comes off
        /// that enumeration, so a dropped centre is a hole in both.
        /// </summary>
        public UplinkHealth Health()
        {
            var collisions = _registry.Collisions;
            if (collisions.Count == 0)
            {
                return UplinkHealth.Healthy;
            }

            return UplinkHealth.Degraded(
                collisions.Count == 1
                    ? "1 command centre dropped: its id is already claimed"
                    : collisions.Count + " command centres dropped: their ids are already claimed",
                collisions
                    .Select(c => new UplinkHealthFact(
                        c.Id,
                        "kept from " + c.KeptProviderId + ", dropped from " + c.DroppedProviderId))
                    .ToList());
        }

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "command-centre-delay",
            Bundled = true,
            Version = "1.0.0",
            // No channels. The roster, what has left it, the separations and
            // each centre's delay to the active craft are each centre's own,
            // sent by the contact plan source from what that centre has heard.
            // This Uplink writes the delay ledger the engine times traffic by.
            Channels = new List<ChannelDeclaration>(),
        };

        /// <summary>
        /// Registers the delay matrix pass, ungated. Its output is not a topic:
        /// it is the (vantage, node) delay ledger the engine consults when it
        /// schedules a command, and centre-to-centre rows price currency
        /// spends. Riding it on a topic-prefix gate, as it used to, made every
        /// one of those numbers depend on whether some browser tab happened to
        /// be subscribed to a <c>fleet.*</c> topic.
        ///
        /// <para>The cost is real and accepted: the routed solves counted by
        /// <see cref="PathSolveBudget"/> run every tick.</para>
        /// </summary>
        public void Register(IUplinkHost host)
        {
            _host = host;
            host.AddSampledSource(CaptureLedgerOnMain, ApplyLedgerOnCourier);
        }

        /// <summary>
        /// MAIN-THREAD capture: enumerate the active centres and compute a delay
        /// row for each against every fleet subject and against every other
        /// centre. Both subject namespaces are captured here because both are KSP
        /// reads (a graph solve), and KSP reads only happen on this thread.
        /// </summary>
        internal object? CaptureLedgerOnMain(KspSnapshot? snapshot)
        {
            var vessels = FlightGlobals.Vessels;
            if (vessels == null)
            {
                return null;
            }

            var centres = _registry.EnumerateActive();
            var seats = _registry.EnumerateSeats();
            var listeners = _registry.EnumerateListeners();
            var config = CommsCoreUplink.SignalDelayConfig;
            // Resolved ONCE per pass, not per row: the election does not change
            // mid-capture, and every routed row below is solved by this backend's
            // own router rather than by stock's (see FleetCommsReader.ReadNodePath).
            var kernel = _host?.Kernel;
            var backend = kernel != null ? CommsElection.Elected(kernel) : null;

            var solves = new SolveCounter();
            var activeGuid = ActiveVesselGuid(snapshot);
            var activeRoutes = new Dictionary<string, IReadOnlyList<CommsHop>>();
            var activePlaced = new Dictionary<string, PlacedRoute>();
            var craftRoutes = CraftRoutesDue(vessels, activeGuid);
            // The positions are read now, in this frame, so the route is stamped with now: the snapshot's UT is the start of the tick and the craft has moved since.
            var routedAt = Planetarium.GetUniversalTime();
            var nameOf = RouteNames(centres);
            var capture = BuildLedger(
                centres,
                _home(),
                vessels.Where(v => v != null).Select(v => v.id.ToString()).ToList(),
                activeGuid,
                (centre, guid, isHome) => RouteDelay(
                    backend, centre, isHome, guid, config, vessels, solves,
                    guid == activeGuid ? activeRoutes : null, nameOf,
                    guid == activeGuid ? activePlaced : craftRoutes != null && craftRoutes.TryGetValue(guid, out var placedOf) ? placedOf : null,
                    routedAt),
                (from, to) => RouteCentreDelay(backend, from, to, config, solves),
                centre => SecondsToHome(centre, config),
                centre => ReachesGround(centre, vessels, config),
                seats,
                listeners);
            capture.Ut = snapshot != null ? snapshot.Ut : 0.0;
            capture.ActiveRoutes = activeRoutes;
            capture.ActivePlacedRoutes = activePlaced;
            capture.OffTheGround = FleetCommsReader.OffTheGround(vessels, config);
            AddHomeRoute(activeRoutes, activePlaced, routedAt, centres, _home(), vessels, activeGuid, config, nameOf);
            if (craftRoutes != null)
            {
                AddHomeRoutes(craftRoutes, routedAt, HomeCentreId(centres, _home()), vessels, config, nameOf);
                capture.CraftRoutes = craftRoutes.ToDictionary(craft => craft.Key, craft => (IReadOnlyDictionary<string, PlacedRoute>)craft.Value);
            }

            PathSolveBudget.Record(solves.Count, capture.Ut);
            return capture;
        }

        /// <summary>How long, in UT seconds, the route of a craft that is not the active one stands before it is read again, as its link does.</summary>
        private const double CraftRouteIntervalUt = CommsLinkLaneScope.KeyframeUt;

        private double _craftRoutesReadUt = double.NaN;

        /// <summary>
        /// Main thread: an empty set of routes for each craft whose routes are due,
        /// which this pass's own solves fill, or null when none is. None is while
        /// the vessel list cannot be read or the game's links are still coming up,
        /// when a craft would be found with no route it has not lost.
        /// </summary>
        private Dictionary<string, Dictionary<string, PlacedRoute>>? CraftRoutesDue(IList<Vessel> vessels, string? activeGuid)
        {
            var ut = Planetarium.GetUniversalTime();
            if ((ut >= _craftRoutesReadUt && ut - _craftRoutesReadUt < CraftRouteIntervalUt)
                || !OtherCraft.CanBeRead(out _)
                || KspLinkSettle.IsSettling())
            {
                return null;
            }
            _craftRoutesReadUt = ut;
            return vessels
                .Where(vessel => vessel != null && vessel.id.ToString() != activeGuid && CraftLanePolicy.Current.Reports(vessel.vesselType.ToString()))
                .ToDictionary(vessel => vessel.id.ToString(), _ => new Dictionary<string, PlacedRoute>());
        }

        /// <summary>Adds each craft's route to the home centre, which the ledger times by the craft's own path and solves no route for.</summary>
        private static void AddHomeRoutes(
            Dictionary<string, Dictionary<string, PlacedRoute>> craftRoutes,
            double routedAt,
            string? homeId,
            IList<Vessel> vessels,
            SignalDelayConfig? config,
            Func<CommsNodeHandle?, (string Id, bool IsHome)?> nameOf)
        {
            if (homeId == null)
            {
                return;
            }
            foreach (var vessel in vessels)
            {
                if (vessel == null || !craftRoutes.TryGetValue(vessel.id.ToString(), out var routes))
                {
                    continue;
                }
                var placed = ActiveRoute.Placed(
                    FleetCommsReader.ReadVesselRoute(vessel, config), nameOf, (handle, world) => PlaceInPlan(handle, world, routedAt), routedAt);
                if (placed != null)
                {
                    routes[homeId] = placed;
                }
            }
        }

        /// <summary>
        /// Every row of the ledger for one pass, from the centres, the home
        /// claimant's answer and the routes the game measures.
        ///
        /// <para>The home centre here is the one the roster marks home: the
        /// claimant's answer, or the ground station standing in for it when
        /// the claimant cannot say. Either way it is timed by the craft's own
        /// path to the ground, whichever station that path ends at, because
        /// every ground station is the home centre's own antenna. A stand-in
        /// timed as an ordinary station was quoted the route to that one
        /// station's own dish, by way of a far relay whenever the craft was
        /// talking to a different station.</para>
        /// </summary>
        /// <param name="routeToCraft">The route from a centre to a craft's guid, told whether the centre is home: its one-way seconds and the directions it carries, or null when nothing routes.</param>
        /// <param name="routeBetweenCentres">One-way seconds between two centres, or null when nothing routes.</param>
        /// <param name="secondsToHome">A non-ground centre's path home, or null when it has none to measure.</param>
        /// <param name="reachesGround">Whether a crewed centre's route ends at a ground station, or null for any other kind.</param>
        internal static LedgerCapture BuildLedger(
            IReadOnlyList<ICommandCentre> centres,
            HomeCommand home,
            IReadOnlyList<string> subjectGuids,
            string? activeGuid,
            Func<ICommandCentre, string, bool, CentreRoute?> routeToCraft,
            Func<ICommandCentre, ICommandCentre, double?> routeBetweenCentres,
            Func<ICommandCentre, double?> secondsToHome,
            Func<ICommandCentre, bool?> reachesGround,
            IReadOnlyList<ICommandCentre>? seats = null,
            IReadOnlyList<ICommandCentre>? listeners = null)
        {
            var homeId = HomeCentreId(centres, home);
            /*
             * A seat is timed like a centre everywhere a centre is an ORIGIN, and
             * nowhere it is a destination. The home election and the roster above
             * and below read `centres` alone, so a seat is never home and never listed.
             */
            var origins = seats == null || seats.Count == 0 ? centres : centres.Concat(seats).ToList();
            var rows = new List<AuthorityRow>();
            void Row(string vantage, string node, double seconds) =>
                rows.Add(new AuthorityRow { Vantage = vantage, Node = node, Seconds = seconds });

            // The active craft's row is the same route as its fleet row, so a pair already
            // solved for the fleet is read back rather than solved a second time.
            var routed = new Dictionary<(string CentreId, string Guid), CentreRoute?>();
            CentreRoute? Solved(ICommandCentre centre, string guid)
            {
                if (!routed.TryGetValue((centre.Id, guid), out var route))
                {
                    route = routeToCraft(centre, guid, homeId != null && centre.Id == homeId);
                    routed[(centre.Id, guid)] = route;
                }
                return route;
            }
            double? Routed(ICommandCentre centre, string guid) => Solved(centre, guid)?.Seconds;
            CommsDirection Carries(ICommandCentre centre, string guid) => Solved(centre, guid)?.Carries ?? CommsDirection.Both;

            var pass = new AuthorityMatrixPass();
            pass.Populate(origins, subjectGuids, Routed, Row);
            pass.PopulateActiveVessel(
                origins,
                activeGuid,
                homeId,
                Routed,
                (vantage, seconds) => Row(vantage, ChannelEngine.NodeId, seconds));
            pass.PopulateCentrePairs(centres, routeBetweenCentres, Row, seats, listeners);
            pass.PopulateHomeCommand(
                origins,
                homeId,
                secondsToHome,
                (vantage, seconds) => Row(vantage, ChannelEngine.HomeCommandNode, seconds));

            return new LedgerCapture
            {
                Rows = rows,
                Carried = pass.Carried(origins, homeId, subjectGuids, activeGuid, Routed, Carries, reachesGround),
            };
        }

        /// <summary>COURIER-THREAD handle: write the explicit-pair delays into the engine's ledger.</summary>
        internal void ApplyLedgerOnCourier(object? captured)
        {
            if (captured is not LedgerCapture cap)
            {
                return;
            }

            // Handed over as sets on every pass, empty included, so a centre that
            // stopped being the active craft or lost its route to a craft loses its row.
            var activeVesselRows = new Dictionary<string, double>();
            var homeRows = new Dictionary<string, double>();
            var fleetRows = new List<(string CentreId, string VesselId, double OneWaySeconds)>();
            var centreRoutes = new Dictionary<string, List<string>>();
            foreach (var row in cap.Rows)
            {
                if (row.Node == ChannelEngine.HomeCommandNode)
                {
                    homeRows[row.Vantage] = row.Seconds;
                    continue;
                }

                if (row.Node == ChannelEngine.NodeId)
                {
                    activeVesselRows[row.Vantage] = row.Seconds;
                    continue;
                }

                // The row's node is already namespaced ("fleet.<guid>" or
                // "centre.<id>") and both host hooks re-derive it from the bare
                // subject id, so strip the prefix back off to pick the hook.
                if (row.Node.StartsWith(ChannelEngine.CentreNodePrefix))
                {
                    var destination = row.Node.Substring(ChannelEngine.CentreNodePrefix.Length);
                    _host?.SetCentreDelay(row.Vantage, destination, row.Seconds);
                    if (!centreRoutes.TryGetValue(row.Vantage, out var reached))
                    {
                        reached = new List<string>();
                        centreRoutes[row.Vantage] = reached;
                    }
                    reached.Add(destination);
                    continue;
                }

                var guid = row.Node.StartsWith(ChannelEngine.FleetNodePrefix)
                    ? row.Node.Substring(ChannelEngine.FleetNodePrefix.Length)
                    : row.Node;
                fleetRows.Add((row.Vantage, guid, row.Seconds));
            }

            _host?.SetActiveVesselDelays(activeVesselRows);
            _host?.SetHomeCommandDelays(homeRows);
            (_host as IPlacedRouteHost)?.SetActivePlacedRoutes(cap.ActivePlacedRoutes);
            (_host as IActiveRouteHost)?.SetActiveVesselRoutes(cap.ActiveRoutes);
            if (cap.CraftRoutes != null)
            {
                (_host as ICraftRouteHost)?.SetCraftRoutes(cap.CraftRoutes);
            }
            var reach = _host as ICommandReachWriter;
            reach?.SetAuthorityDelays(fleetRows);
            reach?.SetCarried(cap.Carried);
            reach?.SetOffTheGround(cap.OffTheGround);
            (_host as ICentreRouteWriter)?.SetCentreRoutes(
                centreRoutes.ToDictionary(r => r.Key, r => (IReadOnlyCollection<string>)r.Value));
        }

        /// <summary>
        /// The craft this tick's ordinary channels describe: the snapshot's own active
        /// vessel, the subject <see cref="VesselEpochSampler"/> watches for a switch. Read
        /// live from <see cref="ActiveVesselScope"/> only when the tick carries no snapshot.
        /// </summary>
        private static string? ActiveVesselGuid(KspSnapshot? snapshot) =>
            snapshot != null
                ? VesselViewProvider.TryGetLinkedVesselId(snapshot)
                : ActiveVesselScope.Current?.id.ToString();

        /// <summary>Main thread: every active centre as a roster entry, home marked. What the contact plan source makes each centre's own roster from.</summary>
        internal List<CommandCentreEntry> RosterNow()
        {
            var roster = ToRoster(_registry.EnumerateActive(), _home());
            roster.AddRange(ToListenerRoster(_registry.EnumerateListeners()));
            return roster;
        }

        /// <summary>
        /// The craft that can be sent a message and nothing else, as roster entries: not active,
        /// not commandable, never home, so no picker offers one and no command is sent from it.
        /// </summary>
        internal static List<CommandCentreEntry> ToListenerRoster(IEnumerable<ICommandCentre> listeners) =>
            listeners.Select(listener =>
            {
                var entry = ToRosterEntry(listener, null, false);
                entry.Active = false;
                entry.Commandable = false;
                return entry;
            }).ToList();

        /// <summary>
        /// One-way seconds from a centre to a subject vessel. The home command, as the
        /// elected claimant names it, reuses the subject's own routed signal delay via
        /// <see cref="FleetCommsReader.ReadVessel"/>, so the explicit (home, fleet.&lt;guid&gt;)
        /// row equals the per-vessel node-default (home parity): the vessel's solved path
        /// home is the path to that centre, and re-solving it here could only introduce a
        /// discrepancy. Any other centre, and every centre when no home is identified,
        /// solves the graph between its own node and the subject's.
        ///
        /// <para>Still null-not-zero when nothing routes. The straight-line
        /// distance this branch used to fall back to was wrong in a way that
        /// mattered: commands ride the relay network, so a pair with no route has
        /// no delay to quote, and the chord invented one anyway, which made an
        /// unroutable subject look reachable and timed. Nothing is lost by
        /// refusing to guess, because off the network there is no way to send or
        /// receive the command at all. The matrix pass reads null as "write no
        /// row for this pair".</para>
        /// </summary>
        private static CentreRoute? RouteDelay(
            ICommsBackend? backend,
            ICommandCentre centre,
            bool centreIsHome,
            string guid,
            SignalDelayConfig? config,
            IList<Vessel> vessels,
            SolveCounter solves,
            Dictionary<string, IReadOnlyList<CommsHop>>? routesOut = null,
            Func<CommsNodeHandle?, (string Id, bool IsHome)?>? nameOf = null,
            Dictionary<string, PlacedRoute>? placedOut = null,
            double routedAt = 0.0)
        {
            var vessel = vessels.FirstOrDefault(v => v != null && v.id.ToString() == guid);
            if (vessel == null)
            {
                return null;
            }

            if (centreIsHome)
            {
                var (oneWay, _) = FleetCommsReader.ReadVessel(vessel, config);
                return oneWay == null ? (CentreRoute?)null : new CentreRoute(oneWay.Value, HomeCarries(backend, vessel, config, solves));
            }

            var from = (centre as KspCommandCentre)?.Node;
            var to = vessel.connection?.Comm;
            if (from == null || to == null)
            {
                return null;
            }

            solves.Count++;
            var (seconds, route) = FleetCommsReader.ReadNodeRoute(backend, from, to, config);
            if ((routesOut != null || placedOut != null) && nameOf != null && seconds != null)
            {
                // Solved from the centre out to the craft, and shown as the samples travel it.
                var placed = ActiveRoute.Placed(route, nameOf, (handle, world) => PlaceInPlan(handle, world, routedAt), routedAt)?.Reversed();
                if (placed != null)
                {
                    if (routesOut != null)
                    {
                        routesOut[centre.Id] = placed.Hops;
                    }
                    if (placedOut != null)
                    {
                        placedOut[centre.Id] = placed;
                    }
                }
            }
            return seconds == null
                ? (CentreRoute?)null
                : new CentreRoute(seconds.Value, route == null ? CommsDirection.Both : RouteDirection.Of(route));
        }

        /// <summary>
        /// The directions a craft's own route to the ground carries, read from the
        /// ground station that route ends at, as the home centre sees them: a
        /// command travels the route in reverse. Both where the backend cannot name
        /// the end of the route, since the craft's own link home is what already
        /// answers for it.
        /// </summary>
        private static CommsDirection HomeCarries(ICommsBackend? backend, Vessel vessel, SignalDelayConfig? config, SolveCounter solves)
        {
            if (FleetLinkReader.Shared.SolvedHome(vessel) is { } solved)
            {
                return solved.Hops == null ? CommsDirection.Both : RouteDirection.Flip(RouteDirection.Of(solved.Hops));
            }

            var from = vessel.connection?.Comm;
            var end = backend?.ControlPathTerminus(vessel)?.As<CommNode>();
            if (from == null || end == null)
            {
                return CommsDirection.Both;
            }

            solves.Count++;
            var (seconds, route) = FleetCommsReader.ReadNodeRoute(backend, from, end, config);
            return seconds == null || route == null ? CommsDirection.Both : RouteDirection.Flip(RouteDirection.Of(route));
        }

        /// <summary>
        /// The home centre is timed by the active craft's own path home,
        /// so that path's hops are the route its samples take there. A craft
        /// with no hop to show leaves the home centre out, and the centre is
        /// then sent the path its own plan has: with no route stated by the
        /// game, the plan is the only belief there is to state.
        /// </summary>
        private static void AddHomeRoute(
            Dictionary<string, IReadOnlyList<CommsHop>> routes,
            Dictionary<string, PlacedRoute> placedRoutes,
            double routedAt,
            IReadOnlyList<ICommandCentre> centres,
            HomeCommand home,
            IList<Vessel> vessels,
            string? activeGuid,
            SignalDelayConfig? config,
            Func<CommsNodeHandle?, (string Id, bool IsHome)?> nameOf)
        {
            var homeId = HomeCentreId(centres, home);
            var vessel = activeGuid == null ? null : vessels.FirstOrDefault(v => v != null && v.id.ToString() == activeGuid);
            if (homeId == null || vessel == null)
            {
                return;
            }

            var placed = ActiveRoute.Placed(FleetCommsReader.ReadVesselRoute(vessel, config), nameOf, (handle, world) => PlaceInPlan(handle, world, routedAt), routedAt);
            if (placed != null)
            {
                routes[homeId] = placed.Hops;
                placedRoutes[homeId] = placed;
            }
        }

        /// <summary>A route end's position at <paramref name="ut"/> in the contact plan's axes, or null where the plan's frame has not been fitted or the end has none.</summary>
        private static Sitrep.Contract.Vector3d? PlaceInPlan(CommsNodeHandle? handle, Sitrep.Contract.Vector3d? world, double ut) =>
            PlanFrame.Place?.Invoke(handle?.As<CommNode>(), world, ut);

        /// <summary>
        /// What a route's nodes are called, as <c>comms.path</c> names them: a
        /// craft by its guid, and a ground station by the name its command centre
        /// goes by, which is the one the contact plans use. The game's own name for
        /// a station can be an unresolved localisation key.
        /// </summary>
        private static Func<CommsNodeHandle?, (string Id, bool IsHome)?> RouteNames(IReadOnlyList<ICommandCentre> centres)
        {
            var nodes = new List<KeyValuePair<CommNode, ICommandCentre>>();
            foreach (var centre in centres)
            {
                if (centre is KspCommandCentre ksp && ksp.Node != null)
                {
                    nodes.Add(new KeyValuePair<CommNode, ICommandCentre>(ksp.Node, centre));
                }
            }

            var stations = HomeCentreIds.HopIds(nodes);
            return handle =>
            {
                if (!(handle?.As<CommNode>() is CommNode node))
                {
                    return null;
                }
                return stations.TryGetValue(node, out var name) ? (name, true) : (CommNetBackend.NodeId(node), node.isHome);
            };
        }

        /// <summary>
        /// A non-ground centre's path home, for the home-command ledger row. A crewed
        /// vessel is measured by <see cref="CurrencyDelay.KscLightTime.SecondsToHome"/>,
        /// the definition a currency award from that vessel is timed by, so the award
        /// reaching the ledger and the new total coming back are the same seconds.
        /// Any other kind has no path home to measure and gets no row.
        /// </summary>
        private static double? SecondsToHome(ICommandCentre centre, SignalDelayConfig? config)
        {
            if (centre.Kind != CommandCentreKind.CrewedVessel
                || !centre.Id.StartsWith(CrewedVesselIdPrefix, StringComparison.Ordinal))
            {
                return null;
            }

            return CurrencyDelay.KscLightTime.SecondsToHome(centre.Id.Substring(CrewedVesselIdPrefix.Length), config);
        }

        private const string CrewedVesselIdPrefix = "vessel:";

        /// <summary>
        /// Whether a crewed-vessel centre's route ends at a ground station. Null for
        /// any other kind, and for a craft the roster does not hold, neither of
        /// which has a route of its own to read.
        /// </summary>
        private static bool? ReachesGround(ICommandCentre centre, IList<Vessel> vessels, SignalDelayConfig? config)
        {
            if (centre.Kind != CommandCentreKind.CrewedVessel
                || !centre.Id.StartsWith(CrewedVesselIdPrefix, StringComparison.Ordinal))
            {
                return null;
            }

            var guid = centre.Id.Substring(CrewedVesselIdPrefix.Length);
            var vessel = vessels.FirstOrDefault(v => v != null && v.id.ToString() == guid);
            return vessel == null ? null : FleetCommsReader.ReachesGround(vessel, config);
        }

        /// <summary>
        /// The centre the roster marks home: the claimant's answer, or the ground
        /// station standing in for it. Null when neither exists.
        /// </summary>
        internal static string? HomeCentreId(IReadOnlyList<ICommandCentre> centres, HomeCommand home)
        {
            var id = FreshConnectionVantage.Choose(
                centres.Select(c => c.Id).ToList(),
                centres.Where(c => c.Kind == CommandCentreKind.GroundStation).Select(GroundSiteOf),
                home,
                SpaceCentreSite.Current());
            return id == FreshConnectionVantage.None ? null : id;
        }

        internal static GroundSite GroundSiteOf(ICommandCentre centre) =>
            new GroundSite(
                centre.Id,
                centre.Latitude.HasValue && centre.Longitude.HasValue
                    ? new SurfaceSite(centre.Latitude.Value, centre.Longitude.Value)
                    : (SurfaceSite?)null);

        /// <summary>
        /// One-way seconds between two command centres, over the route the
        /// elected backend finds between their nodes. A centre with no node
        /// cannot be routed to or from at all, which is the same "unroutable" the
        /// roster already publishes for it.
        /// </summary>
        private static double? RouteCentreDelay(
            ICommsBackend? backend,
            ICommandCentre from,
            ICommandCentre to,
            SignalDelayConfig? config,
            SolveCounter solves)
        {
            var fromNode = (from as KspCommandCentre)?.Node;
            var toNode = (to as KspCommandCentre)?.Node;
            if (fromNode == null || toNode == null)
            {
                return null;
            }

            solves.Count++;
            return FleetCommsReader.ReadNodePath(backend, fromNode, toNode, config);
        }

        /// <summary>
        /// The active centres as roster entries, with <see cref="CommandCentreEntry.IsHome"/>
        /// set on the centre <see cref="FreshConnectionVantage.Choose"/> answers: the one the
        /// claimant named, or, when it named no active centre, the ground station standing in
        /// for it, which also carries <see cref="CommandCentreEntry.IsHomeFallback"/>.
        /// </summary>
        internal static List<CommandCentreEntry> ToRoster(IEnumerable<ICommandCentre> centres, HomeCommand home)
        {
            var list = centres.ToList();
            var homeId = HomeCentreId(list, home);
            var isFallback = homeId != null
                && !(home.IsIdentified && homeId == home.CentreId);
            return list.Select(c => ToRosterEntry(c, homeId, isFallback)).ToList();
        }

        private static CommandCentreEntry ToRosterEntry(ICommandCentre centre, string? homeId, bool homeIsFallback)
        {
            var ksp = centre as KspCommandCentre;
            var isHome = homeId != null && centre.Id == homeId;
            return new CommandCentreEntry
            {
                Id = centre.Id,
                DisplayName = centre.DisplayName,
                Kind = centre.Kind.ToString(),
                BodyIndex = centre.BodyIndex,
                Active = centre.IsActiveNow(),
                IsHome = isHome,
                IsHomeFallback = isHome && homeIsFallback,
                // Copied, never derived here. Whether a centre is surface-anchored is
                // known only to the source that produced it, and a null is the
                // contract's "not applicable" rather than "not computed": see
                // SurfaceCoordinates and CommandCentreEntry.Latitude.
                Latitude = centre.Latitude,
                Longitude = centre.Longitude,
                // Only one honest value now. A centre with no CommNode cannot be
                // routed to, so it reports that rather than a quality of estimate.
                DelayQuality = ksp?.Node != null ? "routed" : "unroutable",
            };
        }

        /// <summary>Counts the Dijkstra solves a capture pass ran, for <see cref="PathSolveBudget"/>.</summary>
        private sealed class SolveCounter
        {
            public int Count;
        }

        /// <summary>A centre's route to a craft: its one-way seconds and the directions it carries a signal in, from the centre toward the craft.</summary>
        internal readonly struct CentreRoute
        {
            public CentreRoute(double seconds, CommsDirection carries)
            {
                Seconds = seconds;
                Carries = carries;
            }

            public double Seconds { get; }

            public CommsDirection Carries { get; }

            public static implicit operator CentreRoute(double seconds) => new CentreRoute(seconds, CommsDirection.Both);
        }

        internal sealed class AuthorityRow
        {
            public string Vantage = "";
            public string Node = "";
            public double Seconds;
        }

        internal sealed class LedgerCapture
        {
            public List<AuthorityRow> Rows = new List<AuthorityRow>();
            public IReadOnlyDictionary<string, IReadOnlyDictionary<string, CommsDirection>> Carried =
                new Dictionary<string, IReadOnlyDictionary<string, CommsDirection>>();
            public IReadOnlyDictionary<string, IReadOnlyList<CommsHop>> ActiveRoutes =
                new Dictionary<string, IReadOnlyList<CommsHop>>();
            public IReadOnlyDictionary<string, PlacedRoute> ActivePlacedRoutes =
                new Dictionary<string, PlacedRoute>();
            /// <summary>Every other craft's routes, by guid and then centre, or null on a pass that read none.</summary>
            public IReadOnlyDictionary<string, IReadOnlyDictionary<string, PlacedRoute>>? CraftRoutes;
            public IReadOnlyCollection<string> OffTheGround = new List<string>();
            public double Ut;
        }

    }
}
