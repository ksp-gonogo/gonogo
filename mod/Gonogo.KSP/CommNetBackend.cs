using System;
using System.Collections.Generic;
using System.Reflection;
using CommNet;
using Gonogo.KSP.CommandCentres;
using Sitrep.Contract;
using Sitrep.Host.CommandCentres;
using UnityEngine;

namespace Gonogo.KSP
{
    /// <summary>
    /// The stock-CommNet <see cref="ICommsBackend"/>: the always-present
    /// vanilla backend the exclusive <c>"comms"</c> capability falls back to
    /// (comms-uplink-design.md §2.2). Reads the same stock object graph
    /// (<c>Vessel.connection</c> / <see cref="CommNet.CommPath"/> /
    /// <see cref="CommNet.CommNode"/>) that RealAntennas layers onto: so
    /// connectivity/strength/control-state and hop geometry come from stock
    /// members regardless of which backend won the election (§4.3).
    ///
    /// <para><b>threading:</b> every accessor here reads live KSP state, so it
    /// must be called only on the Unity main thread, the comms core
    /// registration calls it exclusively from its capture-on-main sampler
    /// (<see cref="CommsCoreUplink"/>). It is a stateless view over
    /// <see cref="ActiveVesselScope.Current"/>, not a cached snapshot.</para>
    /// </summary>
    public sealed class CommNetBackend : CommsBackendBase, ICommsPathStrength, ICommsGroundStations, ICommsEditorLinks, ICommsStockModel
    {
        public const string Id = "commnet";

        private readonly StockHomeNodeSource _homes = new StockHomeNodeSource();

        /// <summary>
        /// Every stock home node (the space centre, the extra ground stations and
        /// any mod's sites, which subclass <c>CommNetHome</c>) with the body it
        /// stands on and its latitude and longitude. Each station is keyed by the
        /// id <see cref="NodeId"/> gives its CommNet node, so a marker joins onto
        /// the route that ends there. A station with no CommNet node yet (a save
        /// that has CommNet off) is keyed by its centre name.
        /// </summary>
        public IReadOnlyList<CommsGroundStation> GroundStations()
        {
            var stations = new List<CommsGroundStation>();
            foreach (var centre in _homes.Enumerate())
            {
                var node = (centre as KspCommandCentre)?.Node;
                var bodies = FlightGlobals.Bodies;
                var bodyName = centre.BodyIndex is int index && bodies != null && index >= 0 && index < bodies.Count
                    ? bodies[index].name
                    : null;
                stations.Add(new CommsGroundStation
                {
                    Id = BareGroundId(centre.Id),
                    Name = centre.DisplayName,
                    BodyName = bodyName,
                    Latitude = bodyName != null ? centre.Latitude : null,
                    Longitude = bodyName != null ? centre.Longitude : null,
                    Altitude = bodyName != null ? (centre as KspCommandCentre)?.StockSurface?.Altitude : null,
                });
            }
            return stations;
        }

        /// <summary>
        /// How far a craft built from <paramref name="antennas"/> would reach each
        /// stock home node: its antennas summed as the game sums a vessel's
        /// (<see cref="CommNetAntennaPower"/>), then the game's own range model
        /// asked for the pair through <see cref="CommNetReach"/>, exactly as
        /// <see cref="ReachModel"/> does for a live pair. Null before the range
        /// model has stood up (main menu).
        /// </summary>
        public CommsEditorLinks? EditorLinks(IReadOnlyList<EditorAntenna> antennas, bool hasRelayEnabler)
        {
            var rangeModel = CommNetScenario.RangeModel;
            var parameters = HighLogic.CurrentGame?.Parameters?.CustomParams<CommNetParams>();
            if (rangeModel == null || parameters == null)
            {
                return null;
            }

            var sum = CommNetAntennaPower.Combine(antennas, hasRelayEnabler, parameters.rangeModifier);
            var nodes = new List<CommsEditorLinkNode>();
            foreach (var centre in _homes.Enumerate())
            {
                var node = (centre as KspCommandCentre)?.Node;
                var reach = node == null
                    ? CommsReachModels.Unknown
                    : CommNetReach.ModelFor(
                        null,
                        node.GetType(),
                        sum.Relay,
                        sum.Transmit,
                        node.antennaRelay?.power ?? 0.0,
                        node.antennaTransmit?.power ?? 0.0,
                        node.distanceOffset,
                        rangeModel.GetMaximumRange);
                var stationRelay = node?.antennaRelay?.power ?? 0.0;
                var stationTransmit = node?.antennaTransmit?.power ?? 0.0;
                double? Range(double a, double b) => node != null && a > 0.0 && b > 0.0 ? rangeModel.GetMaximumRange(a, b) : (double?)null;
                nodes.Add(new CommsEditorLinkNode
                {
                    Id = BareGroundId(centre.Id),
                    Name = centre.DisplayName,
                    ReachMeters = reach.MaxRangeMeters,
                    RelayRelayRange = Range(sum.Relay, stationRelay),
                    CraftRelayStationTransmitRange = Range(sum.Relay, stationTransmit),
                    StationRelayCraftTransmitRange = Range(stationRelay, sum.Transmit),
                });
            }

            return new CommsEditorLinks
            {
                Nodes = nodes,
                Craft = CommNetSavedCraft.EditorLinks(sum, SavedCraft(parameters.rangeModifier), rangeModel.GetMaximumRange),
                RelayCurve = sum.RelayCurve,
                TransmitCurve = sum.TransmitCurve,
            };
        }

        private object? _savedCraftOf;
        private int _savedCraftCount = -1;
        private double _savedCraftModifier;
        private List<CommNetSavedCraft.Craft> _savedCraft = new List<CommNetSavedCraft.Craft>();

        /// <summary>
        /// The save's other craft with their antennas summed, in the vehicle editor
        /// only, where the game builds none of them. Read once for a save's stored
        /// craft and kept, since nothing flies in the editor. Main thread.
        /// <internal>
        /// The walk is the game's own for a craft that is not loaded
        /// (CommNetVessel.UpdateComm): the stored parts last first, each prefab
        /// part's modules last first, an antenna counted where its
        /// CanCommUnloaded says so with its CommPowerUnloaded, and a relay enabler
        /// where its CanRelayUnloaded says so.
        /// </internal>
        /// </summary>
        private List<CommNetSavedCraft.Craft> SavedCraft(double rangeModifier)
        {
            var state = HighLogic.LoadedSceneIsEditor ? HighLogic.CurrentGame?.flightState : null;
            var saved = state?.protoVessels;
            if (saved == null)
            {
                return new List<CommNetSavedCraft.Craft>();
            }

            if (ReferenceEquals(_savedCraftOf, state) && _savedCraftCount == saved.Count && _savedCraftModifier == rangeModifier)
            {
                return _savedCraft;
            }

            var read = new List<CommNetSavedCraft.Craft>();
            foreach (var craft in saved)
            {
                if (craft?.protoPartSnapshots == null)
                {
                    continue;
                }

                var antennas = new List<EditorAntenna>();
                var relayEnabler = false;
                try
                {
                    for (var p = craft.protoPartSnapshots.Count - 1; p >= 0; p--)
                    {
                        var stored = craft.protoPartSnapshots[p];
                        var modules = stored?.partInfo?.partPrefab?.Modules;
                        if (stored == null || modules == null)
                        {
                            continue;
                        }

                        for (var m = modules.Count - 1; m >= 0; m--)
                        {
                            var module = modules[m];
                            if (module is ICommAntenna antenna)
                            {
                                var snapshot = stored.FindModule(module, m);
                                if (antenna.CanCommUnloaded(snapshot))
                                {
                                    antennas.Add(new EditorAntenna
                                    {
                                        Power = antenna.CommPowerUnloaded(snapshot),
                                        Relay = antenna.CommType == AntennaType.RELAY,
                                        Combinable = antenna.CommCombinable,
                                        CombinableExponent = antenna.CommCombinableExponent,
                                        RangeCurve = Keys(antenna.CommRangeCurve),
                                    });
                                }

                                continue;
                            }

                            if (module is IRelayEnabler enabler && enabler.CanRelayUnloaded(stored.FindModule(module, m)))
                            {
                                relayEnabler = true;
                            }
                        }
                    }
                }
                catch (Exception ex)
                {
                    GonogoLog.WarnLimited("CommNetBackend.SavedCraft could not read a saved craft's antennas (leaving it out)", ex);
                    continue;
                }

                if (antennas.Count > 0)
                {
                    read.Add(new CommNetSavedCraft.Craft
                    {
                        Id = "vessel:" + craft.vesselID,
                        Name = craft.vesselName ?? "",
                        Sum = CommNetAntennaPower.Combine(antennas, relayEnabler, rangeModifier),
                    });
                }
            }

            _savedCraftOf = state;
            _savedCraftCount = saved.Count;
            _savedCraftModifier = rangeModifier;
            _savedCraft = read;
            return read;
        }

        public override string ProviderId => Id;

        /// <summary>
        /// The reported vessel's stock CommNet connection, or null when there is
        /// no live comms to read, no vessel, not in flight, or the vessel KSP is
        /// flying is transiently unloaded (scene load/settle). That vessel has no
        /// valid CommNet control graph while it settles: its <c>connection</c>/<c>ControlPath</c>/
        /// <see cref="CommNet.CommNode"/> getters can dereference torn-down state
        /// and throw an NRE deep inside stock code (the "Vessel ... has been
        /// unloaded" transient).
        ///
        /// <para>The craft a kerbal on EVA left is read loaded or not. Past physics
        /// range it is on rails for as long as the EVA lasts, and stock goes on solving
        /// its link from the part snapshots as it does for every craft on rails, which
        /// <see cref="ControlPath"/> and the fleet's own reads already rely on. A null
        /// here would publish the craft as out of contact and freeze every delayed
        /// channel for the rest of the walk.</para>
        ///
        /// <para>This gate is a guard, not a swallow, and that distinction is
        /// the whole of it. Declining to touch a torn graph yields a graceful
        /// "disconnected / no delay" result, which is also the correct
        /// real-world meaning: no live link, no hop geometry, no computable
        /// delay. What used to sit behind it was a per-method try/catch that
        /// turned a read which did throw into the same authoritative
        /// <c>connected:false</c>, and that is a freeze lever rather than a
        /// reading: see <see cref="CommsBackendBase"/>'s error contract, which
        /// this backend now inherits, and which lets a throw propagate to the
        /// engine's own fail-soft instead.</para>
        /// </summary>
        private static CommNetVessel? Connection()
        {
            var vessel = ActiveVesselScope.Current;
            if (vessel == null || !vessel.loaded)
            {
                return null;
            }
            return vessel.connection;
        }

        // ── What CommsBackendBase cannot read for itself ────────────────────

        /// <summary>
        /// The craft this backend answers for, from
        /// <see cref="ActiveVesselScope.Current"/> rather than from
        /// <c>FlightGlobals.ActiveVessel</c>: during an EVA KSP's own answer is
        /// the kerbal, whose connection is the suit's.
        /// </summary>
        protected override CommsSubject Subject()
        {
            var vessel = ActiveVesselScope.Current;
            return vessel == null
                ? CommsSubject.None
                : new CommsSubject(vessel.id.ToString());
        }

        /// <summary>
        /// Stock's three live readings off the link, or null when there is no
        /// live comms graph to touch (see <see cref="Connection"/>).
        /// </summary>
        protected override CommsLinkState? LinkState()
        {
            var conn = Connection();
            if (conn == null)
            {
                return null;
            }
            var (connected, strength) = LinkOf(ActiveVesselScope.Current!, conn);
            return new CommsLinkState(connected, ControlLevelGrade.Of(conn.GetControlLevel()), strength, SignalQuantity.RangeFraction);
        }

        /// <summary>
        /// Whether the craft has a link and how strong it is: the game's own
        /// reading, or that of the route around a craft with no electric charge
        /// when the game's path crosses one.
        /// </summary>
        internal static (bool Connected, double Strength) LinkOf(Vessel vessel, CommNetVessel conn)
        {
            if (!CrossesUnpowered(conn.ControlPath))
            {
                return (conn.IsConnected, conn.SignalStrength);
            }
            var around = LinksAroundUnpowered(vessel);
            if (around.Count == 0)
            {
                return (false, conn.SignalStrength);
            }
            var strength = 1.0;
            var start = around[0].a;
            foreach (var link in around)
            {
                strength *= Math.Min(link.a.TryGetValue(link.b, out var live) ? live.GetSignalStrength(start) : 0.0, 1.0);
            }
            return (true, strength);
        }

        /// <summary>
        /// The craft's own control path as the game holds it, or the route around a
        /// craft with no electric charge when it crosses one, which is empty when
        /// there is none. Null for a craft with no path.
        /// </summary>
        internal static IEnumerable<CommLink>? PathInUse(Vessel? craft)
        {
            var path = craft?.connection?.ControlPath;
            return craft != null && CrossesUnpowered(path) ? LinksAroundUnpowered(craft) : path;
        }

        /// <summary>
        /// The links of the route home that <see cref="FleetLinkReader.SolvedHome"/>
        /// has for the craft, from the craft outwards. Empty when it has none.
        /// </summary>
        private static List<CommLink> LinksAroundUnpowered(Vessel vessel)
        {
            var links = new List<CommLink>();
            if (FleetLinkReader.Shared.SolvedHome(vessel)?.Hops is not { } hops)
            {
                return links;
            }
            foreach (var hop in hops)
            {
                if (hop.FromHandle?.As<CommNode>() is { } a && hop.ToHandle?.As<CommNode>() is { } b)
                {
                    links.Add(new CommLink { a = a, b = b });
                }
            }
            return links;
        }

        /// <summary>
        /// Stock's <c>ControlPath</c> as KSP-free link views.
        ///
        /// <para>A link with a torn-down endpoint is skipped rather than
        /// contributing a degenerate view. That is the same rule
        /// <see cref="RouteHops"/> applies and for the same reason: a zero
        /// -length hop would shorten the route rather than fail it, and a view
        /// built from a null node would carry an empty id that de-duplicates
        /// against every other broken node in the graph.</para>
        /// </summary>
        protected override IReadOnlyList<CommsLinkView>? ControlPath(object? vessel)
        {
            var path = PathInUse(vessel as Vessel);
            if (path == null)
            {
                return null;
            }

            var links = new List<CommsLinkView>();
            foreach (var link in path)
            {
                if (link?.a == null || link.b == null)
                {
                    continue;
                }
                links.Add(new CommsLinkView(View(link.a), View(link.b), link));
            }
            return links;
        }

        /// <summary>
        /// One node as the base's view of it. The position converts from KSP's
        /// <c>Vector3d</c> to the contract's, which is what keeps the shared hop
        /// arithmetic compilable with no KSP reference assemblies; both ends of
        /// a link come from <c>precisePosition</c>, so they share a frame and
        /// the difference is meaningful.
        /// </summary>
        private static CommsNodeView View(CommNode node)
        {
            var p = node.precisePosition;
            return new CommsNodeView(
                CommsNodeHandle.Of(node),
                NodeId(node),
                NodeDisplayName(node),
                node.isHome,
                node.isControlSource,
                new Sitrep.Contract.Vector3d(p.x, p.y, p.z));
        }

        /// <summary>
        /// The strongest route between two CommNet nodes under the game's own
        /// rule: the greatest product of per-link signal strength, over links
        /// whose strength is above zero. It runs from any node, so a ground
        /// station start needs no special casing, and it leaves the game's nodes
        /// and links as it found them. Null when nothing joins the two.
        ///
        /// <para>A craft with no electric charge is passed over (see
        /// <see cref="CraftPowerBook"/>), where the game would route through it, so
        /// the route is the strongest of those that work. Nothing routes to or from
        /// one.</para>
        ///
        /// <para>The game's <c>CommNetwork.FindPath</c> is not called. Its range
        /// curve returns a strength a rounding step above 1 for craft close
        /// together, and two nodes joined by such a link each take the other as
        /// their parent, so its walk back from the far end never finishes and the
        /// game freezes. A strength above 1 counts as 1 here.</para>
        ///
        /// <para>A network marked dirty is rebuilt first, as the game's search
        /// does, so a telemetry read can drive a rebuild of stock's graph.</para>
        ///
        /// <para>Fail-soft: a torn-down node mid-solve yields null, the correct
        /// "no route" meaning, rather than an exception that would take comms
        /// down for the session.</para>
        /// </summary>
        public override IReadOnlyList<CommsRouteHop>? RouteBetween(CommsNodeHandle? from, CommsNodeHandle? to)
        {
            try
            {
                if (from?.As<CommNode>() is not CommNode start || to?.As<CommNode>() is not CommNode end || ReferenceEquals(start, end))
                {
                    return null;
                }

                var net = start.Net;
                if (net == null)
                {
                    return null;
                }

                if (net.IsDirty)
                {
                    net.Rebuild();
                }

                var path = StrongestPath(start, end);
                return path == null ? null : RouteHops(path);
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("CommNetBackend.RouteBetween failed (treating as no route)", ex);
                return null;
            }
        }

        private sealed class Reached
        {
            internal double Strength;
            internal CommNode? Parent;
            internal CommLink? Link;
            internal bool Settled;
        }

        /// <summary>
        /// The links of the strongest route from <paramref name="start"/> to
        /// <paramref name="end"/>, in that order, or null when there is none. Of
        /// two routes of equal strength, the one found first is kept.
        /// </summary>
        private static CommPath? StrongestPath(CommNode start, CommNode end)
        {
            if (CraftPowerBook.Shared.IsUnpowered(start))
            {
                return null;
            }
            var reached = new Dictionary<CommNode, Reached> { [start] = new Reached { Strength = 1.0 } };
            var open = new List<CommNode> { start };
            while (open.Count > 0)
            {
                var best = 0;
                for (var i = 1; i < open.Count; i++)
                {
                    if (reached[open[i]].Strength > reached[open[best]].Strength)
                    {
                        best = i;
                    }
                }
                var node = open[best];
                open.RemoveAt(best);
                var here = reached[node];
                here.Settled = true;
                if (ReferenceEquals(node, end))
                {
                    break;
                }

                foreach (var pair in node)
                {
                    var strength = pair.Value.GetSignalStrength(start);
                    // Written this way round so that NaN is skipped too
                    if (!(strength > 0.0) || CraftPowerBook.Shared.IsUnpowered(pair.Key))
                    {
                        continue;
                    }
                    var through = here.Strength * Math.Min(strength, 1.0);
                    if (reached.TryGetValue(pair.Key, out var next) && (next.Settled || !(through > next.Strength)))
                    {
                        continue;
                    }
                    if (next == null)
                    {
                        reached[pair.Key] = next = new Reached();
                        open.Add(pair.Key);
                    }
                    next.Strength = through;
                    next.Parent = node;
                    next.Link = pair.Value;
                }
            }

            if (!reached.TryGetValue(end, out var last) || !last.Settled)
            {
                return null;
            }

            var path = new CommPath();
            var at = end;
            for (var steps = 0; !ReferenceEquals(at, start); steps++)
            {
                var step = reached[at];
                if (steps >= reached.Count || step.Parent == null || step.Link == null)
                {
                    return null;
                }
                var hop = new CommLink();
                hop.Set(step.Parent, at, step.Link.signalStrength, step.Link.GetSignalStrength(start));
                path.Insert(0, hop);
                at = step.Parent;
            }
            return path;
        }

        /// <summary>
        /// Whether any node on a path the game solved is the radio of a craft with
        /// no electric charge. Stock routes through such a craft, but it can
        /// neither send nor relay, so the path does not work;
        /// <see cref="FleetLinkReader.SolvedHome"/> has the one that does.
        /// </summary>
        internal static bool CrossesUnpowered(IEnumerable<CommLink>? path)
        {
            if (path == null)
            {
                return false;
            }
            foreach (var link in path)
            {
                if (link != null && (CraftPowerBook.Shared.IsUnpowered(link.a) || CraftPowerBook.Shared.IsUnpowered(link.b)))
                {
                    return true;
                }
            }
            return false;
        }

        /// <summary>Where the node is, in the game's world axes, as the game last placed it, or null for a node that has no position.</summary>
        internal static Sitrep.Contract.Vector3d? WorldPosition(CommNode node)
        {
            var p = node.precisePosition;
            return double.IsNaN(p.x) || double.IsNaN(p.y) || double.IsNaN(p.z) ? (Sitrep.Contract.Vector3d?)null : new Sitrep.Contract.Vector3d(p.x, p.y, p.z);
        }

        /// <summary>
        /// A solved path's links as measured hops. Links with a torn-down
        /// endpoint are skipped rather than contributing a zero-length hop,
        /// which would shorten the route rather than fail it.
        /// </summary>
        private static List<CommsRouteHop> RouteHops(CommPath path)
        {
            var hops = new List<CommsRouteHop>();
            foreach (var link in path)
            {
                if (link?.a == null || link.b == null)
                {
                    continue;
                }
                hops.Add(new CommsRouteHop(
                    (link.a.precisePosition - link.b.precisePosition).magnitude,
                    link.b.isHome || link.a.isHome,
                    CommsNodeHandle.Of(link.a),
                    CommsNodeHandle.Of(link.b),
                    CommsDirection.Both,
                    CommsDirection.None,
                    WorldPosition(link.a),
                    WorldPosition(link.b)));
            }
            return hops;
        }

        /// <summary>
        /// Stock's reach rule for a pair of nodes, from the live range model and
        /// the two nodes' own antenna powers (see <see cref="CommNetReach"/> for
        /// the rule and where it was read from).
        ///
        /// <para><c>CommNetScenario.RangeModel</c> is asked rather than
        /// re-derived: stock ships more than one and a career can be running
        /// either, so this reports the rule in force instead of a guess at
        /// it.</para>
        ///
        /// <para>Fail-soft to <see cref="CommsReachModels.Unknown"/>, whose
        /// maximum is absent, for a node that is not a stock one, a range
        /// model the scenario has not stood up yet (main menu), or a read that
        /// threw on torn-down state. Absent, not zero: a zero would assert that
        /// nothing reaches and darken every prediction on the strength of a
        /// failed read, where absent leaves the consumer predicting exactly what
        /// it could before.</para>
        /// </summary>
        public override ICommsReachModel ReachModel(CommsNodeHandle? from, CommsNodeHandle? to)
        {
            try
            {
                if (from?.As<CommNode>() is not CommNode start || to?.As<CommNode>() is not CommNode end)
                {
                    return CommsReachModels.Unknown;
                }

                var rangeModel = CommNetScenario.RangeModel;
                if (rangeModel == null)
                {
                    return CommsReachModels.Unknown;
                }

                return CommNetReach.ModelFor(
                    start.GetType(),
                    end.GetType(),
                    start.antennaRelay?.power ?? 0.0,
                    start.antennaTransmit?.power ?? 0.0,
                    end.antennaRelay?.power ?? 0.0,
                    end.antennaTransmit?.power ?? 0.0,
                    start.distanceOffset + end.distanceOffset,
                    rangeModel.GetMaximumRange);
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("CommNetBackend.ReachModel failed (declaring no reach rule)", ex);
                return CommsReachModels.Unknown;
            }
        }

        /// <summary>
        /// Stock's own grading of the live link (see <see cref="CommNetDegrade"/>
        /// for the rule and for why it is not shared with the RealAntennas
        /// backend that computes the same expression over a different quantity).
        /// A tick with no readable link is unrated rather than rated unusable.
        /// </summary>
        public override ICommsDegradeModel DegradeModel() => CommNetDegrade.From(LinkState());

        /// <summary>
        /// Stock's strength for a pair at a separation: how far inside its
        /// longest range the pair is, through the range curve
        /// (<see cref="RangeCurveStrength"/>). The longest range is the one
        /// <see cref="ReachModel"/> states, so a pair reads as having some
        /// strength exactly where it reads as in reach. Null for a pair with
        /// no stated reach.
        /// </summary>
        public IContactLinkStrength? LinkStrength(CommsNodeHandle? from, CommsNodeHandle? to, double ut) =>
            CommNetStrength.For(ReachModel(from, to).MaxRangeMeters);

        /// <summary>The product of the hops, as stock's own <c>CommPath.signalStrength</c> is.</summary>
        public double Combine(IReadOnlyList<double> hopStrengths) => CommNetStrength.Product(hopStrengths);

        /// <summary>
        /// Stock's occlusion geometry, built from the live difficulty settings
        /// (see <see cref="CommNetOcclusion"/> for the rule itself). The two
        /// multipliers are per-save and player-settable, so they are read here
        /// rather than baked in; a game that hasn't loaded its parameters yet
        /// (main menu) falls back to the stock defaults instead of throwing,
        /// which is also what the game would apply.
        /// </summary>
        public override ICommsOcclusionModel OcclusionModel()
        {
            try
            {
                var parameters = HighLogic.CurrentGame?.Parameters?.CustomParams<CommNetParams>();
                if (parameters == null)
                {
                    return CommNetOcclusion.StockDefaults();
                }
                return CommNetOcclusion.Model(parameters.occlusionMultiplierVac, parameters.occlusionMultiplierAtm);
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("CommNetBackend.OcclusionModel read failed (using stock defaults)", ex);
                return CommNetOcclusion.StockDefaults();
            }
        }

        /// <summary>
        /// The game's own link model for its network now: each node's antenna
        /// powers, range curves and distance offset read off its <see cref="CommNode"/>,
        /// each pair's longest ranges from <c>CommNetScenario.RangeModel</c> (the live
        /// one, never re-derived), the signal multiplier the game puts on a pair
        /// (<c>GetSignalStrengthMultiplier</c>, which is the plasma blackout's), and
        /// each body's own occluder, and each node's links in the order its
        /// dictionary holds them, which is the order the game's route search takes
        /// them in. Null before the range model has stood up, or where any body's
        /// occluder cannot be read, because a body left out would read as clear.
        /// </summary>
        public CommsStockModel? StockModel()
        {
            var rangeModel = CommNetScenario.RangeModel;
            if (rangeModel == null || CommNetNetwork.Instance?.CommNet == null)
            {
                return null;
            }

            var occluders = StockOccluders();
            if (occluders == null)
            {
                return null;
            }

            var nodes = new List<StockNodeFacts>();
            foreach (var centre in _homes.Enumerate())
            {
                if ((centre as KspCommandCentre)?.Node is CommNode home)
                {
                    nodes.Add(StockNode(centre.Id, true, home));
                }
            }

            var vessels = FlightGlobals.Vessels;
            if (vessels != null)
            {
                foreach (var vessel in vessels)
                {
                    if (vessel?.connection?.Comm is CommNode node)
                    {
                        nodes.Add(StockNode("vessel:" + vessel.id, false, node));
                    }
                }
            }

            var ids = new Dictionary<object, string>();
            foreach (var facts in nodes)
            {
                ids[facts.Source!] = facts.Id;
            }

            // In the vehicle editor the game has built no craft, so the save's are listed from their stored parts, with no node behind them.
            var rangeModifier = HighLogic.CurrentGame?.Parameters?.CustomParams<CommNetParams>()?.rangeModifier;
            if (rangeModifier != null)
            {
                foreach (var craft in SavedCraft(rangeModifier.Value))
                {
                    if (!ids.ContainsValue(craft.Id))
                    {
                        nodes.Add(CommNetSavedCraft.Node(craft));
                    }
                }
            }

            foreach (var facts in nodes)
            {
                if (facts.Source != null && CommNetStockModel.TryLinkOrder(
                    DictionaryPlaces.Read(facts.Source),
                    key => ids.TryGetValue(key, out var id) ? id : null,
                    out var order,
                    out var free))
                {
                    facts.LinkOrder = order;
                    facts.FreePlaces = free;
                }
            }

            return CommNetStockModel.Build(
                nodes,
                rangeModel.GetMaximumRange,
                (a, b) => CommNetSavedCraft.Multiplier(a, b, (x, y) => SignalMultiplier(x.Id, (CommNode)x.Source!, y.Id, (CommNode)y.Source!)),
                occluders,
                Planetarium.GetUniversalTime());
        }

        /// <summary>
        /// The scale the game puts on a pair's signal, read the way
        /// <c>CommNetwork.TryConnect</c> reads it. The game links a pair only where
        /// that product is above 0, so a pair it holds a link for while the product
        /// reads 0 here is two readings of one figure that disagree, and it is
        /// reported with what each side says of itself.
        /// </summary>
        private static double SignalMultiplier(string aId, CommNode a, string bId, CommNode b)
        {
            var fromA = a.GetSignalStrengthMultiplier(b);
            var fromB = b.GetSignalStrengthMultiplier(a);
            if (fromA * fromB == 0.0 && a.TryGetValue(b, out var link) && link != null)
            {
                GonogoLog.WarnLimited(
                    "CommNetBackend.StockModel: the game holds a link whose signal multiplier reads 0: "
                    + aId + " (" + fromA.ToString("R", System.Globalization.CultureInfo.InvariantCulture) + ", " + Radio(a) + ") to "
                    + bId + " (" + fromB.ToString("R", System.Globalization.CultureInfo.InvariantCulture) + ", " + Radio(b) + "), link strengths RR "
                    + link.strengthRR.ToString("R", System.Globalization.CultureInfo.InvariantCulture) + " AR "
                    + link.strengthAR.ToString("R", System.Globalization.CultureInfo.InvariantCulture) + " BR "
                    + link.strengthBR.ToString("R", System.Globalization.CultureInfo.InvariantCulture) + ", warp "
                    + TimeWarp.CurrentRate.ToString("R", System.Globalization.CultureInfo.InvariantCulture),
                    key: aId + "|" + bId);
            }

            return fromA * fromB;
        }

        /// <summary>What a node's craft says of its own radio, for the report above: a home says nothing.</summary>
        private static string Radio(CommNode node)
        {
            var vessel = ResolveOwningVessel(node);
            var connection = vessel?.connection;
            return connection == null
                ? "no craft"
                : "canComm " + connection.CanComm + " inPlasma " + connection.InPlasma + " loaded " + vessel!.loaded + " packed " + vessel.packed;
        }

        private static StockNodeFacts StockNode(string id, bool home, CommNode node) => new StockNodeFacts
        {
            Id = id,
            IsHome = home,
            RelayPower = node.antennaRelay?.power ?? 0.0,
            TransmitPower = node.antennaTransmit?.power ?? 0.0,
            DistanceOffset = node.distanceOffset,
            RelayCurve = Keys(node.antennaRelay?.rangeCurve),
            TransmitCurve = Keys(node.antennaTransmit?.rangeCurve),
            Source = node,
        };

        internal static IReadOnlyList<CommsStockCurveKey>? Keys(DoubleCurve? curve)
        {
            if (curve?.keys == null)
            {
                return null;
            }

            var keys = new List<CommsStockCurveKey>(curve.keys.Count);
            foreach (var key in curve.keys)
            {
                keys.Add(new CommsStockCurveKey { Time = key.time, Value = key.value, InTangent = key.inTangent, OutTangent = key.outTangent });
            }

            return keys;
        }

        private static readonly FieldInfo? BodyOccluderField = typeof(CommNetBody).GetField("occluder", BindingFlags.NonPublic | BindingFlags.Instance);

        private static readonly FieldInfo? RadiusXRecipField = typeof(CommNet.Occluders.OccluderHorizonCulling).GetField("radiusXRecip", BindingFlags.NonPublic | BindingFlags.Instance);

        private static readonly FieldInfo? RadiusYRecipField = typeof(CommNet.Occluders.OccluderHorizonCulling).GetField("radiusYRecip", BindingFlags.NonPublic | BindingFlags.Instance);

        private static readonly FieldInfo? RadiusZRecipField = typeof(CommNet.Occluders.OccluderHorizonCulling).GetField("radiusZRecip", BindingFlags.NonPublic | BindingFlags.Instance);

        /// <summary>
        /// Each body's occluder as the game built it: the semi-axes are the
        /// reciprocals it keeps (0 for one it keeps none of, which the game skips).
        /// Null where a body has an occluder of another kind or the fields are gone,
        /// which a different game build could do.
        /// </summary>
        private static List<CommsStockOccluder>? StockOccluders()
        {
            var occluders = new List<CommsStockOccluder>();
            var bodies = FlightGlobals.Bodies;
            if (bodies == null || BodyOccluderField == null || RadiusXRecipField == null || RadiusYRecipField == null || RadiusZRecipField == null)
            {
                return null;
            }

            try
            {
                for (var i = 0; i < bodies.Count; i++)
                {
                    var commBody = bodies[i] == null ? null : bodies[i].GetComponent<CommNetBody>();
                    if (commBody == null)
                    {
                        continue;
                    }

                    if (!(BodyOccluderField.GetValue(commBody) is CommNet.Occluders.OccluderHorizonCulling occluder))
                    {
                        return null;
                    }

                    occluders.Add(new CommsStockOccluder
                    {
                        BodyIndex = i,
                        RadiusX = SemiAxis(RadiusXRecipField.GetValue(occluder)),
                        RadiusY = SemiAxis(RadiusYRecipField.GetValue(occluder)),
                        RadiusZ = SemiAxis(RadiusZRecipField.GetValue(occluder)),
                    });
                }
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("CommNetBackend.StockModel could not read the body occluders (publishing no stock model)", ex);
                return null;
            }

            return occluders;
        }

        private static double SemiAxis(object? reciprocal) =>
            reciprocal is double recip && recip != 0.0 ? 1.0 / recip : 0.0;

        /// <summary>A command centre's id without its <c>ground:</c> prefix: the one name a station has in the station list, the editor links, the stock model and the contact plan.</summary>
        private static string BareGroundId(string centreId) => HomeCentreIds.Bare(centreId);

        /// <summary>
        /// A node's unique join key, the same id space
        /// <see cref="CommsHop.From"/>/<see cref="CommsHop.To"/> use. A vessel
        /// node resolves to its owning vessel's persistent id: two craft can
        /// share a player-chosen name, which made the display name unsafe as a
        /// graph or roster key and silently merged them into one node. A ground
        /// station keeps its own name, which is already unique per station and
        /// is what stops a handoff between two stations reading as one station
        /// at a changed range (see <see cref="CommsHop"/>); home-ness rides
        /// <c>FromIsHome</c>/<c>ToIsHome</c> and
        /// <see cref="CommsNetworkNode.Kind"/> rather than the id, so no
        /// consumer needs the literal "home". That literal survives only as the
        /// last fallback for a station with no name at all.
        /// <see cref="NodeDisplayName"/> carries the label.
        /// </summary>
        internal static string NodeId(CommNode node)
        {
            if (node == null)
            {
                return "unknown";
            }
            var vessel = ResolveOwningVessel(node);
            if (vessel != null)
            {
                return vessel.id.ToString();
            }
            if (node.isHome)
            {
                return HomeCentreIds.HomeNodeId(node.name, node.displayName);
            }
            if (!string.IsNullOrEmpty(node.displayName))
            {
                return node.displayName;
            }
            if (!string.IsNullOrEmpty(node.name))
            {
                return node.name;
            }
            return node.isHome ? "home" : "node";
        }

        /// <summary>The human label for <paramref name="node"/>, independent of
        /// its (now unique) <see cref="NodeId"/>.</summary>
        private static string NodeDisplayName(CommNode node)
        {
            if (node == null)
            {
                return "unknown";
            }
            if (!string.IsNullOrEmpty(node.displayName))
            {
                return node.displayName;
            }
            if (!string.IsNullOrEmpty(node.name))
            {
                return node.name;
            }
            return node.isHome ? "home" : "node";
        }

        /// <summary>
        /// The <see cref="Vessel"/> that owns <paramref name="node"/>, found by
        /// reference-comparing it against every known vessel's own CommNet node
        /// (<c>Vessel.connection.Comm</c>): stock <see cref="CommNode"/> carries
        /// no back-reference to its owning vessel, so this is the only way to
        /// recover it. Null for a non-vessel node (a ground station) or one
        /// whose owning vessel has no live connection this tick.
        /// </summary>
        private static Vessel? ResolveOwningVessel(CommNode node)
        {
            var vessels = FlightGlobals.Vessels;
            if (vessels == null)
            {
                return null;
            }
            foreach (var candidate in vessels)
            {
                var conn = candidate?.connection;
                if (conn != null && ReferenceEquals(conn.Comm, node))
                {
                    return candidate;
                }
            }
            return null;
        }

    }
}
