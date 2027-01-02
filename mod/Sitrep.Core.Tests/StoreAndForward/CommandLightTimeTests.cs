using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Core.StoreAndForward;
using Xunit;

namespace Sitrep.Core.Tests.StoreAndForward
{
    /// <summary>
    /// A command takes effect no earlier than light can carry it from its command
    /// centre to where the craft really is, along a route that is really there.
    /// What the centre believes about the delay decides when it sends and what it
    /// is told, and nothing about when the command lands.
    /// </summary>
    public class CommandLightTimeTests
    {
        private const string Ksc = "ground:ksc";
        private const string Probe = "vessel:probe";
        private const string Relay = "vessel:relay";
        private const double Believed = 8.0;
        private static readonly LaneKey Lane = new LaneKey(1, Ksc, Probe);

        private sealed class Links : IDeliveryLinks, ILightScale
        {
            public Func<double>? Direct { get; set; }

            public Func<double>? RelayToProbe { get; set; }

            public double LightFactor { get; set; } = 1.0;

            public double? LiveLink(string from, string to)
            {
                var ends = new[] { from, to };
                if (ends.Contains(Relay))
                {
                    return ends.Contains(Ksc) ? 2.0 : RelayToProbe?.Invoke();
                }
                return Direct?.Invoke();
            }

            public double? LivePath(string from, string to) => LiveLink(from, to);
        }

        private sealed class Plan : IDeliveryRoutes, ISenderPlans
        {
            public bool ByRelay { get; set; }

            public bool Reckons => true;

            public IDeliveryRoutes PlanOf(string centre) => this;

            public IReadOnlyList<PlannedHop> Route(string from, string to, double readyUt, double deadlineUt, bool turnsOnTheWay = false) =>
                ByRelay && from == Ksc
                    // A second's wait at the relay, so the message goes hop by hop.
                    ? new[] { new PlannedHop(Relay, readyUt, readyUt + 2.0), new PlannedHop(to, readyUt + 3.0, readyUt + 3.0 + Believed) }
                    : new[] { new PlannedHop(to, readyUt, readyUt + Believed) };
        }

        private sealed class Rig
        {
            public readonly Links Links = new Links();
            public readonly Plan Plan = new Plan();
            public readonly ManualClock Clock = new ManualClock();
            public readonly List<double> Ran = new List<double>();
            public readonly List<ReportMessage> Reports = new List<ReportMessage>();
            public readonly DeliveryNetwork Network;

            public Rig() => Network = NewNetwork();

            public DeliveryNetwork NewNetwork() =>
                new DeliveryNetwork(Clock, Links, Plan, (_, ut) => { Ran.Add(ut); return "done"; }, Reports.Add, beliefs: Plan);

            public CommandMessage Send() => Network.SendCommand(Lane, "abort", null, "system", null, Clock.Now(), null);

            public void RunTo(double end, double step = 0.1, DeliveryNetwork? network = null)
            {
                for (var ut = Clock.Now() + step; ut <= end + 1e-9; ut += step)
                {
                    Clock.AdvanceTo(ut);
                    (network ?? Network).Tick(ut);
                }
            }
        }

        [Fact]
        public void ACommandToARecedingCraftLandsWhenItsLightCatchesItUp()
        {
            var rig = new Rig();
            rig.Links.Direct = () => 10.0 + (0.5 * rig.Clock.Now());

            rig.Send();
            rig.RunTo(19.0);
            Assert.Empty(rig.Ran);

            rig.RunTo(60.0);
            Assert.InRange(Assert.Single(rig.Ran), 20.0 - 1e-3, 20.1);
            Assert.DoesNotContain(rig.Reports, r => r.Kind == JourneyKind.LostOnLanding);
        }

        [Fact]
        public void ACommandARelaySendsToARecedingCraftLandsWhenItsLightCatchesItUp()
        {
            var rig = new Rig { Plan = { ByRelay = true } };
            rig.Links.RelayToProbe = () => 10.0 + (0.5 * (rig.Clock.Now() - 2.0));

            rig.Send();
            rig.RunTo(21.0);
            Assert.Empty(rig.Ran);

            rig.RunTo(60.0);
            Assert.InRange(Assert.Single(rig.Ran), 22.0 - 1e-3, 22.1);
        }

        [Fact]
        public void ACancelToARecedingCraftLandsWhenItsLightCatchesItUp()
        {
            var rig = new Rig();
            rig.Links.Direct = () => 10.0 + (0.5 * rig.Clock.Now());

            rig.Send();
            rig.RunTo(1.0);
            rig.Network.Cancel(Lane, 1, andBehind: false, nowUt: 1.0);
            rig.RunTo(80.0);

            // Sent at 1, when the craft is 10.5 away: the light catches it 21 later.
            var late = Assert.Single(rig.Reports, r => r.Kind == JourneyKind.CancelLate);
            Assert.InRange(late.AtUt, 22.0 - 1e-3, 22.1);
        }

        [Fact]
        public void ACommandSentWithNoRouteIsLostThoughTheLinkIsBackBeforeItWouldLand()
        {
            var rig = new Rig();
            rig.Send();
            rig.RunTo(3.0);
            rig.Links.Direct = () => 13.0;

            rig.RunTo(15.9);
            Assert.Empty(rig.Ran);

            rig.RunTo(200.0);
            var lost = Assert.Single(rig.Reports, r => r.Kind == JourneyKind.LostOnLanding);
            Assert.Equal(2 * Believed, lost.AtUt, 6);
            Assert.True(Assert.Single(rig.Ran) >= lost.AtUt + 13.0, "it ran sooner than a copy sent again could reach the craft");
        }

        [Fact]
        public void AHopSentWithNoLinkIsLostThoughTheLinkIsBackBeforeItWouldLand()
        {
            var rig = new Rig { Plan = { ByRelay = true } };
            var network = new DeliveryNetwork(
                rig.Clock, new NoRelayLinkUntil(rig.Clock, 1.0), rig.Plan, (_, ut) => { rig.Ran.Add(ut); return null; }, rig.Reports.Add, beliefs: rig.Plan);

            network.SendCommand(Lane, "abort", null, "system", null, 0.0, null);
            rig.RunTo(3.9, network: network);

            Assert.DoesNotContain(network.HeldMessages(), h => h.Node == Relay);
            rig.RunTo(4.1, network: network);
            Assert.Contains(rig.Reports, r => r.Kind == JourneyKind.LostOnLanding);
        }

        private sealed class NoRelayLinkUntil : IDeliveryLinks
        {
            private readonly IClock _clock;
            private readonly double _ut;

            public NoRelayLinkUntil(IClock clock, double ut) => (_clock, _ut) = (clock, ut);

            public double? LiveLink(string from, string to) => _clock.Now() >= _ut ? 2.0 : (double?)null;

            public double? LivePath(string from, string to) => LiveLink(from, to);
        }

        [Fact]
        public void ACommandSentWithNoRouteIsStillLostAfterALoad()
        {
            var rig = new Rig();
            rig.Send();
            rig.RunTo(3.0);
            var saved = rig.Network.Snapshot();
            rig.Network.Reset();
            var loaded = rig.NewNetwork();
            loaded.Restore(saved, epoch: 2);
            rig.Links.Direct = () => 13.0;

            rig.RunTo(15.9, network: loaded);

            Assert.Empty(rig.Ran);
        }

        [Fact]
        public void ACommandToARecedingCraftStillLandsOnItsLightAfterALoad()
        {
            var rig = new Rig { Links = { LightFactor = 0.25 } };
            rig.Links.Direct = () => 10.0 + (0.5 * rig.Clock.Now());
            rig.Send();
            rig.RunTo(3.0);
            var saved = rig.Network.Snapshot();
            rig.Network.Reset();
            var loaded = rig.NewNetwork();
            rig.Links.LightFactor = 1.0;
            loaded.Restore(saved, epoch: 2);
            rig.Links.LightFactor = 0.25;

            rig.RunTo(60.0, network: loaded);

            Assert.InRange(Assert.Single(rig.Ran), 20.0 - 1e-3, 20.1);
        }

        [Fact]
        public void ALightSlowedInTheSettingsLeavesACommandAlreadySentAsItWas()
        {
            var rig = new Rig();
            rig.Links.Direct = () => 10.0 * rig.Links.LightFactor;

            rig.Send();
            rig.RunTo(4.0);
            rig.Links.LightFactor = 3.0;
            rig.RunTo(40.0);

            Assert.Equal(10.0, Assert.Single(rig.Ran), 6);
        }

        [Fact]
        public void ACommandBroughtForwardByAShorterDelayStillCatchesARecedingCraft()
        {
            var rig = new Rig();
            rig.Links.Direct = () => (10.0 + rig.Clock.Now() / 2.0) * rig.Links.LightFactor;

            rig.Send();
            rig.RunTo(4.0);
            rig.Links.LightFactor = 0.5;
            foreach (var step in rig.Network.PlanBringForward(0.5, rig.Clock.Now()))
            {
                step.Apply();
            }
            rig.RunTo(40.0);

            // Six seconds were left of the ten and became three, then the light makes up the distance gone since: 7 + (d(t) - 5), d = 5 + t / 4.
            Assert.InRange(Assert.Single(rig.Ran), 28.0 / 3.0 - 1e-3, 28.0 / 3.0 + 0.1);
        }
    }
}
