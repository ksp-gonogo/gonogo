using System;
using System.Collections.Generic;
using System.Linq;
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
            var craft = LiveNetwork.Unloaded(CraftId, node, UnityStandIns.Link(connected: false));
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
            var craft = LiveNetwork.Unloaded(CraftId, net.Add(2.0 * C), UnityStandIns.Link(true, UnityStandIns.Hop(2.0 * C, endsAtHome: true)));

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
            var craft = LiveNetwork.Unloaded(CraftId, node, UnityStandIns.Link(connected: false));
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
            var relay = LiveNetwork.Unloaded(Guid.NewGuid(), relayNode, UnityStandIns.Link(connected: false));
            var craft = LiveNetwork.Unloaded(CraftId, node, UnityStandIns.Link(connected: false));

            Assert.True(FleetCommsReader.ReachesGround(craft, DelayOn()));

            using var flat = new NoCharge(relay, relayNode);
            ksp.Ut = DarkUt + 10.0;

            Assert.False(FleetCommsReader.ReachesGround(craft, DelayOn()));
            Assert.Null(FleetCommsReader.ReadVessel(craft, DelayOn()).OneWaySeconds);
        }

        [Fact]
        public void ALoadedCraftIsReadByItsOwnLink()
        {
            using var ksp = new UnityStandIns(DarkUt, DelayOn());
            using var net = new LiveNetwork();
            var ksc = net.Add(0.0, isHome: true);
            var node = net.Add(2.0 * C);
            LiveNetwork.Join(node, ksc);
            var craft = LiveNetwork.Unloaded(CraftId, node, UnityStandIns.Link(true, UnityStandIns.Hop(3.0 * C, endsAtHome: true)));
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
            var craft = LiveNetwork.Unloaded(CraftId, node, UnityStandIns.Link(connected: false));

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
                return LiveNetwork.Unloaded(Guid.NewGuid(), node, UnityStandIns.Link(connected: false));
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
