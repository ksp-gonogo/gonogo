using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using CommNet;
using Sitrep.Contract;
using Sitrep.Host.Comms;
using UnityEngine;

namespace Gonogo.KSP
{
    /// <summary>
    /// A craft's link home, read once for every consumer: the delivery ledger
    /// through <see cref="FleetChannels"/>, the <c>system.vessels</c> roster, and
    /// through <see cref="FleetCommsReader"/> the craft's delay, its route and
    /// whether the ground hears it.
    ///
    /// <para>A loaded craft reports its own live connection, unless its path
    /// crosses a craft with no electric charge: the game routes through one, so the
    /// craft is then routed again around it. A craft that is not
    /// loaded is not asked what it last computed, because the game computes that
    /// once when the craft's module starts and again only when it is focused on a
    /// map: a route is solved afresh over the live graph to each home node, with
    /// the active backend's router, so a craft the graph reaches reads connected
    /// whatever its own cache says. A solve that ran and found no route is
    /// disconnected; a craft with no connection object, no active backend, or a
    /// solve that could not be asked has no reading (null). A craft with no
    /// electric charge is disconnected whatever the network says (see
    /// <see cref="CraftPower"/>).</para>
    ///
    /// <para>A craft the game has just loaded reads disconnected until its network
    /// is solved, which is no reading either: see <see cref="ConnectivitySettle"/>.</para>
    ///
    /// <para>Main thread only.</para>
    /// </summary>
    internal sealed class FleetLinkReader
    {
        internal static readonly FleetLinkReader Shared = new FleetLinkReader();

        private static readonly PerfBudget SolveBudget = new PerfBudget(
            "FleetLinkReader route solves", threshold: 400, windowSec: 1.0, unit: "solves");

        private readonly FleetLinkCache _cache = new FleetLinkCache(windowSeconds: 5.0);
        private readonly ConnectivitySettles _settles = new ConnectivitySettles();
        private readonly Dictionary<string, string> _traced = new Dictionary<string, string>(StringComparer.Ordinal);

        /// <summary>The elected backend, resolved on each solve; null before the election.</summary>
        internal Func<ICommsBackend?> Backend { get; set; } = () => null;

        /// <summary>Where the link trace lines go, as a tag and a message; KSP.log unless replaced.</summary>
        internal Action<string, string> Log { get; set; } = GonogoLog.Info;

        internal bool? Read(Vessel? vessel, SignalDelayConfig? config, double ut)
        {
            try
            {
                if (vessel == null)
                {
                    return null;
                }
                if (config != null && config.CutForNoCommsModel)
                {
                    return true;
                }
                var conn = vessel.connection;
                if (conn == null)
                {
                    return null;
                }
                var powered = CraftPowerBook.Shared.Powered(vessel);
                if (vessel.loaded)
                {
                    var crosses = CommNetBackend.CrossesUnpowered(conn.ControlPath);
                    var linked = crosses ? SolvedHome(vessel)?.Connected == true : conn.IsConnected;
                    var unsolved = _settles.For(vessel.id).IsUnknown(vessel, ut, linked);
                    TraceLoaded(vessel, conn.IsConnected, crosses, linked, unsolved, powered);
                    return CraftPower.Link(unsolved ? (bool?)null : linked, powered);
                }
                if (Solve(vessel, conn) is not { } solve)
                {
                    return null;
                }
                Trace(vessel, vessel.id.ToString(), solve);
                return CraftPower.Link(solve.Connected, powered);
            }
            catch (Exception ex)
            {
                GonogoLog.WarnLimited("FleetLinkReader failed (no reading)", ex);
                return null;
            }
        }

        /// <summary>Forgets every craft not in <paramref name="present"/>.</summary>
        internal void KeepOnly(ICollection<Guid> present) => _settles.KeepOnly(present);

        /// <summary>
        /// The route home solved for a craft that is not loaded, or for a loaded one
        /// whose own path crosses a craft with no electric charge; a solve that found
        /// no home included. A loaded craft with no charge of its own has no route,
        /// and none is solved. Null where the craft's own link is the one to read: it
        /// is loaded with a sound path, or no solve could be asked.
        /// </summary>
        internal FleetLinkReading.LinkSolve? SolvedHome(Vessel vessel)
        {
            if (vessel.connection is not { } conn)
            {
                return null;
            }
            if (vessel.loaded)
            {
                if (!CommNetBackend.CrossesUnpowered(conn.ControlPath))
                {
                    return null;
                }
                if (CraftPowerBook.Shared.Powered(vessel) == false)
                {
                    return new FleetLinkReading.LinkSolve(false, null, null);
                }
            }
            return Solve(vessel, conn) is { Connected: not null } solve ? solve : (FleetLinkReading.LinkSolve?)null;
        }

        /// <summary>
        /// The craft's route home, solved at most once per craft in the cache's window.
        /// Timed by the game's clock and never by a caller's, since callers on one tick
        /// hold times a little apart and the cache solves again for an earlier one.
        /// </summary>
        private FleetLinkReading.LinkSolve? Solve(Vessel vessel, CommNetVessel conn)
        {
            var comm = conn.Comm;
            var backend = Backend();
            if (comm == null || backend == null)
            {
                return null;
            }
            var ut = Planetarium.GetUniversalTime();
            return _cache.Get(vessel.id.ToString(), ut, () =>
                FleetLinkReading.SolveUnloaded(HomeNodesNearestTo(comm), home =>
                {
                    SolveBudget.Record(1, ut);
                    var hops = backend.RouteBetween(CommsNodeHandle.Of(comm), home);
                    return CrossesUnpowered(hops) ? null : hops;
                }));
        }

        /// <summary>Whether a route from the backend uses a craft with no charge, which a backend that routes without regard to power can return.</summary>
        private static bool CrossesUnpowered(IReadOnlyList<CommsRouteHop>? hops)
        {
            if (hops == null)
            {
                return false;
            }
            foreach (var hop in hops)
            {
                if (CraftPowerBook.Shared.IsUnpowered(hop.FromHandle?.As<CommNode>()) || CraftPowerBook.Shared.IsUnpowered(hop.ToHandle?.As<CommNode>()))
                {
                    return true;
                }
            }
            return false;
        }

        /// <summary>
        /// Every home node, the nearest to <paramref name="craft"/> first. The solve
        /// stops at the first that routes, so this keeps a craft in sight of one
        /// ground station from being timed the long way round to another.
        /// </summary>
        private static List<CommsNodeHandle> HomeNodesNearestTo(CommNode craft)
        {
            var found = new List<(double Distance, CommsNodeHandle Handle)>();
            var net = CommNetNetwork.Instance?.CommNet;
            if (net == null)
            {
                return new List<CommsNodeHandle>();
            }
            for (var i = 0; i < net.Count; i++)
            {
                var node = net[i];
                if (node != null && node.isHome && CommsNodeHandle.Of(node) is { } handle)
                {
                    found.Add(((node.precisePosition - craft.precisePosition).sqrMagnitude, handle));
                }
            }
            return found.OrderBy(home => home.Distance).Select(home => home.Handle).ToList();
        }

        /// <summary>Writes what the game says of a loaded craft's link, only when it changes.</summary>
        private void TraceLoaded(Vessel vessel, bool connected, bool crosses, bool linked, bool unsolved, bool? powered)
        {
            var id = vessel.id.ToString();
            var state = "connected=" + connected + " crossesUnpowered=" + crosses + " linked=" + linked + " unsolved=" + unsolved + " powered=" + (powered?.ToString() ?? "unknown");
            var key = "loaded:" + id;
            if (_traced.TryGetValue(key, out var said) && said == state)
            {
                return;
            }
            _traced[key] = state;
            Log("link trace", vessel.vesselName + " " + id.Substring(0, Math.Min(8, id.Length)) + " (loaded): " + state);
        }

        /// <summary>
        /// Says, when a craft that is not loaded changes what its solve finds, what
        /// the solve found: the home it reached over how many hops and how far, or
        /// that it found no route and what antennas the craft carries. Never per tick.
        /// </summary>
        private void Trace(Vessel vessel, string id, FleetLinkReading.LinkSolve solve)
        {
            var home = solve.Home?.As<CommNode>();
            var state = solve.Connected switch
            {
                true => "route to " + (home?.displayName ?? "a home node"),
                false => "no route",
                _ => "no reading",
            };
            if (_traced.TryGetValue(id, out var said) && said == state)
            {
                return;
            }
            _traced[id] = state;

            var line = new StringBuilder().Append(vessel.vesselName).Append(' ').Append(id.Substring(0, Math.Min(8, id.Length))).Append(" (unloaded): ");
            if (solve.Connected == true && solve.Hops != null)
            {
                var metres = 0.0;
                foreach (var hop in solve.Hops)
                {
                    metres += hop.DistanceMeters;
                }
                line.Append(state).Append(" over ").Append(solve.Hops.Count).Append(" hops, ").Append((metres / 1000.0).ToString("F1")).Append(" km");
            }
            else
            {
                line.Append(state).Append("; its own state reads connected=").Append(vessel.connection?.IsConnected).Append("; antennas: ").Append(AntennasOf(vessel));
            }
            Log("link trace", line.ToString());
        }

        private static string AntennasOf(Vessel vessel)
        {
            var parts = vessel.protoVessel?.protoPartSnapshots;
            if (parts == null)
            {
                return "unreadable";
            }
            var found = new List<string>();
            foreach (var part in parts)
            {
                foreach (var module in part.modules)
                {
                    var name = module.moduleName;
                    if (!IsAntennaModule(name))
                    {
                        continue;
                    }
                    var condition = module.moduleValues.HasValue("Condition") ? module.moduleValues.GetValue("Condition") : "no condition";
                    found.Add(part.partInfo?.title + " (" + name + ", " + condition + ", " + DeployStateOf(part) + ")");
                }
            }
            return (found.Count == 0 ? "none" : string.Join("; ", found)) + "; electric charge " + ElectricChargeOf(parts).ToString("F1");
        }

        /// <summary>Whether a module name is a transmitter or an antenna of any comms mod, leaving out the deploy module that only moves one.</summary>
        private static bool IsAntennaModule(string name) =>
            name == "ModuleDataTransmitter" || (name.Contains("Antenna") && name != "ModuleDeployableAntenna");

        /// <summary>Whether the part's own deployable antenna module reads extended, as a comms mod counts an unloaded antenna: a part with no such module is always deployed.</summary>
        private static string DeployStateOf(ProtoPartSnapshot part)
        {
            var deploy = part.FindModule("ModuleDeployableAntenna");
            if (deploy == null)
            {
                return "not deployable, counts as deployed";
            }
            var state = deploy.moduleValues.HasValue("deployState") ? deploy.moduleValues.GetValue("deployState") : "no deployState";
            return state == "EXTENDED" ? "deployed" : "deployState " + state + ", counts as inactive";
        }

        private static double ElectricChargeOf(List<ProtoPartSnapshot> parts)
        {
            var total = 0.0;
            foreach (var part in parts)
            {
                foreach (var resource in part.resources)
                {
                    if (resource.resourceName == "ElectricCharge")
                    {
                        total += resource.amount;
                    }
                }
            }
            return total;
        }
    }
}
