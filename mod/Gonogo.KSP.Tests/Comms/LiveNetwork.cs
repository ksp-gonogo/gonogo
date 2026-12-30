using System;
using System.Collections.Generic;
using System.Reflection;
using CommNet;
using Sitrep.Contract;

namespace Gonogo.KSP.Tests.Comms
{
    /// <summary>The game's live network, and the shared reader routing over it, put back as they were afterwards.</summary>
    internal sealed class LiveNetwork : IDisposable
    {
        private static readonly PropertyInfo Instance = typeof(CommNetNetwork).GetProperty(nameof(CommNetNetwork.Instance))!;

        private readonly CommNetwork _net = new StillNetwork();
        private readonly Func<ICommsBackend?> _backend = FleetLinkReader.Shared.Backend;
        private readonly CountingBackend _routes = new CountingBackend();

        internal LiveNetwork()
        {
            var holder = UnityStandIns.Alive<CommNetNetwork>();
            typeof(CommNetNetwork).GetField("commNet", BindingFlags.NonPublic | BindingFlags.Instance)!.SetValue(holder, _net);
            Instance.SetValue(null, holder);
            FleetLinkReader.Shared.Backend = () => _routes;
        }

        internal int Solves => _routes.Solves;

        internal CommNode Add(double x, bool isHome = false)
        {
            var node = new CommNode { precisePosition = new Vector3d(x, 0.0, 0.0), isHome = isHome };
            node.SetNet(_net);
            Nodes.Add(node);
            return node;
        }

        private List<CommNode> Nodes =>
            (List<CommNode>)typeof(CommNetwork).GetField("nodes", BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.FlattenHierarchy)!.GetValue(_net)!;

        internal static void Join(CommNode a, CommNode b, double strength = 1.0)
        {
            var link = new CommLink { a = a, b = b, strengthAR = strength, strengthBR = strength, strengthRR = strength };
            a.Add(b, link);
            b.Add(a, link);
        }

        internal static void Cut(CommNode a, CommNode b)
        {
            a.Remove(b);
            b.Remove(a);
        }

        /// <summary>An unloaded craft at <paramref name="node"/> whose own link reads as it did when the scene loaded.</summary>
        internal static Vessel Unloaded(Guid id, CommNode node, CommNetVessel ownLink)
        {
            typeof(CommNetVessel).GetField("comm", BindingFlags.NonPublic | BindingFlags.Instance)!.SetValue(ownLink, node);
            return UnityStandIns.Craft(id, ownLink);
        }

        public void Dispose()
        {
            FleetLinkReader.Shared.Backend = _backend;
            Instance.SetValue(null, null);
        }
    }

    internal sealed class StillNetwork : CommNetwork
    {
        public override void Rebuild() => isDirty = false;
    }

    /// <summary>The stock router, counting how often it is asked. Nothing else of a backend is read here.</summary>
    internal sealed class CountingBackend : ICommsBackend
    {
        private readonly CommNetBackend _stock = new CommNetBackend();

        internal int Solves { get; private set; }

        public string ProviderId => "test-counting";

        public IReadOnlyList<CommsRouteHop>? RouteBetween(CommsNodeHandle? from, CommsNodeHandle? to)
        {
            Solves++;
            return _stock.RouteBetween(from, to);
        }

        public bool? StillCarriesTo(object? vessel, string nodeId) => throw new NotSupportedException();
        public CommsConnectivity Connectivity() => throw new NotSupportedException();
        public CommsSignal Signal() => throw new NotSupportedException();
        public CommsControl ControlState() => throw new NotSupportedException();
        public CommsPath Path(object? vessel) => throw new NotSupportedException();
        public CommsNetwork Network(object? vessel) => throw new NotSupportedException();
        public ICommsReachModel ReachModel(CommsNodeHandle? from, CommsNodeHandle? to) => throw new NotSupportedException();
        public CommsNodeHandle? ControlPathTerminus(object? vessel) => throw new NotSupportedException();
        public ICommsOcclusionModel OcclusionModel() => throw new NotSupportedException();
        public ICommsDegradeModel DegradeModel() => throw new NotSupportedException();
    }

    /// <summary>Marks one craft as out of charge in the shared power book, which has no game here to read one from.</summary>
    internal sealed class NoCharge : IDisposable
    {
        private readonly Guid _id;
        private readonly CommNode _node;

        internal NoCharge(Vessel craft, CommNode node)
        {
            _id = craft.id;
            _node = node;
            // The first read finds there is no engine to ask and leaves the book as it stands from then on.
            CraftPowerBook.Shared.Powered(craft);
            Powered[_id] = false;
            Nodes.Add(node);
        }

        private static Dictionary<Guid, bool?> Powered => Field<Dictionary<Guid, bool?>>("_powered");

        private static HashSet<CommNode> Nodes => Field<HashSet<CommNode>>("_unpoweredNodes");

        private static T Field<T>(string name) =>
            (T)typeof(CraftPowerBook).GetField(name, BindingFlags.NonPublic | BindingFlags.Instance)!.GetValue(CraftPowerBook.Shared)!;

        public void Dispose()
        {
            Powered.Remove(_id);
            Nodes.Remove(_node);
        }
    }
}
