using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using CommNet;
using Gonogo.KSP.CurrencyDelay;
using Gonogo.KSP.SilenceTracking;
using Sitrep.Contract;
using Sitrep.Host.Comms;
using Xunit;

namespace Gonogo.KSP.Tests.Comms
{
    /// <summary>
    /// A craft the game is not simulating, whose own link the game worked out when
    /// the scene loaded and has not touched since. What home reads of it (its
    /// delay, its route, whether the ground hears it, and the silence tracker's
    /// contact) follows the live network and not that link.
    ///
    /// <para>The Space Centre, the Tracking Station and a flight with another
    /// craft all leave this craft in the same state, unloaded with a link of its
    /// own that no longer changes, so each of them is the scene these run in.</para>
    /// </summary>
    [Collection(CommsCoreUplinkStatics.Name)]
    public class UnloadedCraftIsHeardAgainTests
    {
        private const double C = SignalDelay.SpeedOfLightMetersPerSecond;
        private const double DarkUt = 1_000.0;
        private const double DeadlineAfterOnset = 100.0;

        /// <summary>A new craft for each test, since the shared reader keeps the last route it solved for a craft.</summary>
        private readonly Guid CraftId = Guid.NewGuid();

        private static SignalDelayConfig DelayOn() => new SignalDelayConfig { Enabled = true, LightSpeedScale = 1.0 };

        /// <summary>The game's live network, and the shared reader routing over it, put back as they were afterwards.</summary>
        private sealed class LiveNetwork : IDisposable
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

            internal static void Join(CommNode a, CommNode b)
            {
                var link = new CommLink { a = a, b = b, strengthAR = 1.0, strengthBR = 1.0, strengthRR = 1.0 };
                a.Add(b, link);
                b.Add(a, link);
            }

            internal static void Cut(CommNode a, CommNode b)
            {
                a.Remove(b);
                b.Remove(a);
            }

            public void Dispose()
            {
                FleetLinkReader.Shared.Backend = _backend;
                Instance.SetValue(null, null);
            }
        }

        private sealed class StillNetwork : CommNetwork
        {
            public override void Rebuild() => isDirty = false;
        }

        /// <summary>The stock router, counting how often it is asked. Nothing else of a backend is read here.</summary>
        private sealed class CountingBackend : ICommsBackend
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

        /// <summary>An unloaded craft at <paramref name="node"/> whose own link reads as it did when the scene loaded.</summary>
        private static Vessel Unloaded(Guid id, CommNode node, CommNetVessel ownLink)
        {
            typeof(CommNetVessel).GetField("comm", BindingFlags.NonPublic | BindingFlags.Instance)!.SetValue(ownLink, node);
            return UnityStandIns.Craft(id, ownLink);
        }

        private static SilenceTracker Tracker() =>
            new SilenceTracker((_, onsetUt) => new SilenceDeadline(onsetUt + DeadlineAfterOnset, SilenceDeadlineBasis.PolicyCeiling));

        private static SilenceState Captured(SilenceTracker tracker, Vessel craft, double ut)
        {
            new SilenceForecasts().CaptureSilence(tracker, new List<Vessel> { craft }, ut);
            return tracker.TryGetState(craft.id.ToString())!.State;
        }

        [Theory]
        [InlineData(DarkUt + 50.0)]
        [InlineData(DarkUt + DeadlineAfterOnset + 50.0)]
        public void ACraftDarkWhenTheSceneLoadedIsHeardAtHomeOnceTheKscReachesIt(double backUt)
        {
            using var ksp = new UnityStandIns(DarkUt, DelayOn());
            using var net = new LiveNetwork();
            var ksc = net.Add(0.0, isHome: true);
            var node = net.Add(2.0 * C);
            var craft = Unloaded(CraftId, node, UnityStandIns.Link(connected: false));
            var tracker = Tracker();

            Assert.Equal(new[] { CraftId.ToString() }, FleetCommsReader.OffTheGround(new[] { craft }, DelayOn()));
            Assert.Null(FleetCommsReader.ReadVessel(craft, DelayOn()).OneWaySeconds);
            Assert.Equal(SilenceState.Silent, Captured(tracker, craft, DarkUt));

            LiveNetwork.Join(node, ksc);
            ksp.Ut = backUt;

            Assert.Empty(FleetCommsReader.OffTheGround(new[] { craft }, DelayOn()));
            var (seconds, connected) = FleetCommsReader.ReadVessel(craft, DelayOn());
            Assert.Equal(2.0, seconds!.Value, 6);
            Assert.True(connected);
            Assert.Equal(2.0, FleetCommsReader.ReadVesselJourney(craft, DelayOn())!.TotalSeconds, 6);
            Assert.Single(FleetCommsReader.ReadVesselRoute(craft, DelayOn())!);
            Assert.False(KscLightTime.ForVessel(craft, DelayOn()).IsUnroutable);
            Assert.Equal(SilenceState.Nominal, Captured(tracker, craft, backUt));
        }

        [Fact]
        public void ACraftThatWasUpWhenTheSceneLoadedAndHasLostItsLinkDoesNotReachTheGround()
        {
            using var ksp = new UnityStandIns(DarkUt, DelayOn());
            using var net = new LiveNetwork();
            net.Add(0.0, isHome: true);
            var craft = Unloaded(CraftId, net.Add(2.0 * C), UnityStandIns.Link(true, UnityStandIns.Hop(2.0 * C, endsAtHome: true)));

            foreach (var ut in new[] { DarkUt, DarkUt + 50.0, DarkUt + 5_000.0 })
            {
                ksp.Ut = ut;
                Assert.False(FleetCommsReader.ReachesGround(craft, DelayOn()));
                Assert.Null(FleetCommsReader.ReadVessel(craft, DelayOn()).OneWaySeconds);
                Assert.Null(FleetCommsReader.ReadVesselRoute(craft, DelayOn()));
                Assert.True(KscLightTime.ForVessel(craft, DelayOn()).IsUnroutable);
            }
        }

        [Fact]
        public void ACraftWithNoChargeDoesNotReachTheGroundWhateverLinksItsNodeHas()
        {
            using var ksp = new UnityStandIns(DarkUt, DelayOn());
            using var net = new LiveNetwork();
            var ksc = net.Add(0.0, isHome: true);
            var node = net.Add(2.0 * C);
            LiveNetwork.Join(node, ksc);
            var craft = Unloaded(CraftId, node, UnityStandIns.Link(connected: false));
            using var flat = new NoCharge(craft, node);

            Assert.False(FleetCommsReader.ReachesGround(craft, DelayOn()));
            Assert.Null(FleetCommsReader.ReadVessel(craft, DelayOn()).OneWaySeconds);
            Assert.Equal(SilenceState.Silent, Captured(Tracker(), craft, DarkUt));
        }

        [Fact]
        public void ACraftWhoseOnlyRelayHasNoChargeDoesNotReachTheGround()
        {
            using var ksp = new UnityStandIns(DarkUt, DelayOn());
            using var net = new LiveNetwork();
            var ksc = net.Add(0.0, isHome: true);
            var relayNode = net.Add(1.0 * C);
            var node = net.Add(2.0 * C);
            LiveNetwork.Join(relayNode, ksc);
            LiveNetwork.Join(node, relayNode);
            var relay = Unloaded(Guid.NewGuid(), relayNode, UnityStandIns.Link(connected: false));
            var craft = Unloaded(CraftId, node, UnityStandIns.Link(connected: false));

            Assert.True(FleetCommsReader.ReachesGround(craft, DelayOn()));

            using var flat = new NoCharge(relay, relayNode);
            ksp.Ut = DarkUt + 10.0;

            Assert.False(FleetCommsReader.ReachesGround(craft, DelayOn()));
            Assert.Null(FleetCommsReader.ReadVessel(craft, DelayOn()).OneWaySeconds);
        }

        /// <summary>Marks one craft as out of charge in the shared power book, which has no game here to read one from.</summary>
        private sealed class NoCharge : IDisposable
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

        [Fact]
        public void ALoadedCraftIsReadByItsOwnLink()
        {
            using var ksp = new UnityStandIns(DarkUt, DelayOn());
            using var net = new LiveNetwork();
            var ksc = net.Add(0.0, isHome: true);
            var node = net.Add(2.0 * C);
            LiveNetwork.Join(node, ksc);
            var craft = Unloaded(CraftId, node, UnityStandIns.Link(true, UnityStandIns.Hop(3.0 * C, endsAtHome: true)));
            craft.loaded = true;

            Assert.Equal(3.0, FleetCommsReader.ReadVessel(craft, DelayOn()).OneWaySeconds!.Value, 6);
            Assert.Equal(0, net.Solves);
        }

        [Fact]
        public void TheRouteEndsAtTheNearestGroundStationThatReachesTheCraft()
        {
            using var ksp = new UnityStandIns(DarkUt, DelayOn());
            using var net = new LiveNetwork();
            var far = net.Add(-5.0 * C, isHome: true);
            var near = net.Add(0.0, isHome: true);
            var node = net.Add(2.0 * C);
            LiveNetwork.Join(node, far);
            LiveNetwork.Join(node, near);
            var craft = Unloaded(CraftId, node, UnityStandIns.Link(connected: false));

            Assert.Equal(2.0, FleetCommsReader.ReadVessel(craft, DelayOn()).OneWaySeconds!.Value, 6);

            LiveNetwork.Cut(node, near);
            ksp.Ut = DarkUt + 10.0;

            Assert.Equal(7.0, FleetCommsReader.ReadVessel(craft, DelayOn()).OneWaySeconds!.Value, 6);
        }

        /// <summary>Every reader of a tick shares one solve per craft, and the ticks inside the window that follows add none.</summary>
        [Fact]
        public void SixtyUnloadedCraftCostOneSolveEachHoweverManyReadersAsk()
        {
            using var ksp = new UnityStandIns(DarkUt, DelayOn());
            using var net = new LiveNetwork();
            var ksc = net.Add(0.0, isHome: true);
            var fleet = Enumerable.Range(1, 60).Select(i =>
            {
                var node = net.Add(i * 1_000.0);
                LiveNetwork.Join(node, ksc);
                return Unloaded(Guid.NewGuid(), node, UnityStandIns.Link(connected: false));
            }).ToList();

            for (var tick = 0; tick < 20; tick++)
            {
                var ut = DarkUt + tick * 0.2;
                ksp.Ut = ut;
                foreach (var craft in fleet)
                {
                    FleetLinkReader.Shared.Read(craft, DelayOn(), ut);
                    FleetCommsReader.ReadVessel(craft, DelayOn());
                    FleetCommsReader.ReadVesselJourney(craft, DelayOn());
                    FleetCommsReader.ReadVesselRoute(craft, DelayOn());
                }
                FleetCommsReader.OffTheGround(fleet, DelayOn());
                new SilenceForecasts().CaptureSilence(Tracker(), fleet, ut);
            }

            Assert.Equal(60, net.Solves);
        }
    }
}
