using System;
using System.Linq;
using CommNet;
using Sitrep.Contract;
using Sitrep.Host.Comms;
using Xunit;

namespace Gonogo.KSP.Tests.Comms
{
    /// <summary>
    /// A relay with no electric charge on the strongest route home. The game goes
    /// on routing through it, so a craft that another relay or a direct link still
    /// serves is read over that one, loaded or not, and a craft with no other way
    /// home has no link.
    ///
    /// <para>No assertion here formats a <see cref="CommNode"/>: a node enumerates
    /// its links, which point back at it, so xUnit's formatter stack-overflows.</para>
    /// </summary>
    [Collection(CommsCoreUplinkStatics.Name)]
    public class ADeadRelayHidesNoOtherRouteTests
    {
        private const double C = SignalDelay.SpeedOfLightMetersPerSecond;
        private const double Ut = 1_000.0;

        private static SignalDelayConfig DelayOn() => new SignalDelayConfig { Enabled = true, LightSpeedScale = 1.0 };

        /// <summary>A craft two light-seconds from the only ground station, with its strongest route through a relay halfway.</summary>
        private sealed class Scene : IDisposable
        {
            private readonly UnityStandIns _ksp = new UnityStandIns(Ut, DelayOn());

            internal LiveNetwork Net { get; } = new LiveNetwork();
            internal CommNode Ksc { get; }
            internal CommNode Relay { get; }
            internal CommNode Node { get; }
            internal Vessel RelayCraft { get; }
            internal Vessel Craft { get; }

            internal Scene(bool loaded)
            {
                Ksc = Net.Add(0.0, isHome: true);
                Relay = Net.Add(1.0 * C);
                Node = Net.Add(2.0 * C);
                LiveNetwork.Join(Node, Relay);
                LiveNetwork.Join(Relay, Ksc);
                RelayCraft = LiveNetwork.Unloaded(Guid.NewGuid(), Relay, UnityStandIns.Link(connected: false));
                Craft = LiveNetwork.Unloaded(
                    Guid.NewGuid(),
                    Node,
                    UnityStandIns.Link(true, new CommLink { a = Node, b = Relay }, new CommLink { a = Relay, b = Ksc }));
                Craft.loaded = loaded;
            }

            /// <summary>A second relay, off to the far side of the craft, on a weaker route than the first.</summary>
            internal CommNode SecondRelay()
            {
                var second = Net.Add(3.0 * C);
                LiveNetwork.Join(Node, second, 0.5);
                LiveNetwork.Join(second, Ksc, 0.5);
                return second;
            }

            public void Dispose()
            {
                Net.Dispose();
                _ksp.Dispose();
            }
        }

        private static void AssertHeardAfter(double seconds, int hops, Vessel craft)
        {
            Assert.True(FleetLinkReader.Shared.Read(craft, DelayOn(), Ut));
            Assert.True(FleetCommsReader.ReachesGround(craft, DelayOn()));
            var (oneWay, connected) = FleetCommsReader.ReadVessel(craft, DelayOn());
            Assert.True(connected);
            Assert.Equal(seconds, oneWay!.Value, 6);
            Assert.Equal(seconds, FleetCommsReader.ReadVesselJourney(craft, DelayOn())!.TotalSeconds, 6);
            Assert.Equal(hops, FleetCommsReader.ReadVesselRoute(craft, DelayOn())!.Count);
            if (craft.loaded)
            {
                Assert.Equal(seconds, CommNetBackend.PathInUse(craft)!.Sum(link => (link.a.precisePosition - link.b.precisePosition).magnitude) / C, 6);
            }
        }

        private static void AssertNoRoute(Vessel craft)
        {
            // Past the wait that holds a craft just loaded as unread
            FleetLinkReader.Shared.Read(craft, DelayOn(), Ut);
            Assert.False(FleetLinkReader.Shared.Read(craft, DelayOn(), Ut + ConnectivitySettle.WindowSeconds));
            Assert.False(FleetCommsReader.ReachesGround(craft, DelayOn()));
            var (oneWay, connected) = FleetCommsReader.ReadVessel(craft, DelayOn());
            Assert.False(connected);
            Assert.Null(oneWay);
            Assert.Null(FleetCommsReader.ReadVesselRoute(craft, DelayOn()));
            Assert.True(CommNetBackend.PathInUse(craft)!.Any() == false, "a path is still in use");
        }

        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public void ASecondRelayCarriesTheCraftWhenTheStrongestHasNoCharge(bool loaded)
        {
            using var scene = new Scene(loaded);
            scene.SecondRelay();
            using var flat = new NoCharge(scene.RelayCraft, scene.Relay);

            AssertHeardAfter(4.0, 2, scene.Craft);
        }

        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public void ADirectLinkCarriesTheCraftWhenTheRelayHasNoCharge(bool loaded)
        {
            using var scene = new Scene(loaded);
            LiveNetwork.Join(scene.Node, scene.Ksc, 0.2);
            using var flat = new NoCharge(scene.RelayCraft, scene.Relay);

            AssertHeardAfter(2.0, 1, scene.Craft);
        }

        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public void WithNoOtherWayHomeThereIsNoRoute(bool loaded)
        {
            using var scene = new Scene(loaded);
            using var flat = new NoCharge(scene.RelayCraft, scene.Relay);

            AssertNoRoute(scene.Craft);
        }

        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public void ACraftWithNoChargeOfItsOwnHasNoLinkHoweverManyRoutesThereAre(bool loaded)
        {
            using var scene = new Scene(loaded);
            scene.SecondRelay();
            LiveNetwork.Join(scene.Node, scene.Ksc, 0.2);
            using var flat = new NoCharge(scene.Craft, scene.Node);

            AssertNoRoute(scene.Craft);
        }

        [Fact]
        public void ALoadedCraftWhoseOwnPathIsSoundIsNotRoutedAgain()
        {
            using var scene = new Scene(loaded: true);
            var second = scene.SecondRelay();
            var secondCraft = LiveNetwork.Unloaded(Guid.NewGuid(), second, UnityStandIns.Link(connected: false));
            using var flat = new NoCharge(secondCraft, second);

            AssertHeardAfter(2.0, 2, scene.Craft);
            Assert.Equal(0, scene.Net.Solves);
        }

        [Fact]
        public void EveryReaderOfALoadedCraftSharesTheOneSolveAroundADeadRelay()
        {
            using var scene = new Scene(loaded: true);
            scene.SecondRelay();
            using var flat = new NoCharge(scene.RelayCraft, scene.Relay);

            for (var tick = 0; tick < 10; tick++)
            {
                AssertHeardAfter(4.0, 2, scene.Craft);
            }

            Assert.Equal(1, scene.Net.Solves);
        }

        [Fact]
        public void TheLinkOnScreenIsUpAtTheStrengthOfTheRouteInUse()
        {
            using var scene = new Scene(loaded: true);
            scene.SecondRelay();
            using var flat = new NoCharge(scene.RelayCraft, scene.Relay);

            var (connected, strength) = CommNetBackend.LinkOf(scene.Craft, scene.Craft.connection);

            Assert.True(connected);
            Assert.Equal(0.25, strength, 12);
        }

        [Fact]
        public void TheLinkOnScreenIsDownWithNoOtherWayHome()
        {
            using var scene = new Scene(loaded: true);
            using var flat = new NoCharge(scene.RelayCraft, scene.Relay);

            Assert.False(CommNetBackend.LinkOf(scene.Craft, scene.Craft.connection).Connected);
        }

        [Fact]
        public void AGroundStationIsNeverSkipped()
        {
            using var scene = new Scene(loaded: false);
            using var flat = new NoCharge(scene.RelayCraft, scene.Ksc);

            AssertHeardAfter(2.0, 2, scene.Craft);
        }

        [Fact]
        public void NothingRoutesToACraftWithNoCharge()
        {
            using var scene = new Scene(loaded: false);
            using var flat = new NoCharge(scene.RelayCraft, scene.Relay);

            Assert.True(new CommNetBackend().RouteBetween(CommsNodeHandle.Of(scene.Ksc), CommsNodeHandle.Of(scene.Relay)) == null, "a craft with no charge was routed to");
        }
    }
}
