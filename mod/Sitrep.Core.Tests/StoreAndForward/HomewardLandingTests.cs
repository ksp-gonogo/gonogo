using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Core.StoreAndForward;
using Xunit;

namespace Sitrep.Core.Tests.StoreAndForward
{
    /// <summary>
    /// What a craft sends home while it has a route lands one light-time later,
    /// whatever happens to the craft once it has left.
    /// </summary>
    public class HomewardLandingTests
    {
        private const string Ksc = "ground:ksc";
        private const string Probe = "vessel:probe";
        private static readonly LaneKey Lane = new LaneKey(1, Ksc, Probe);

        private sealed class Links : IDeliveryLinks, IReceiveCheck
        {
            private readonly Dictionary<(string, string), double> _links = new Dictionary<(string, string), double>();

            public HashSet<string> Gone { get; } = new HashSet<string>();

            public void Up(string a, string b, double light)
            {
                _links[(a, b)] = light;
                _links[(b, a)] = light;
            }

            public void Down(string a, string b)
            {
                _links.Remove((a, b));
                _links.Remove((b, a));
            }

            public double? LiveLink(string from, string to) => _links.TryGetValue((from, to), out var light) ? light : (double?)null;

            public double? LivePath(string from, string to) => LiveLink(from, to);

            public bool PeerCanReceive(string from, string to) => true;

            public bool StillThere(string node) => !Gone.Contains(node);
        }

        private sealed class Plan : IDeliveryRoutes
        {
            public IReadOnlyList<PlannedHop>? Route(string from, string to, double readyUt, double deadlineUt, bool turnsOnTheWay = false) =>
                new[] { new PlannedHop(to, readyUt, readyUt + 10.0) };
        }

        private sealed class Beliefs : ISenderPlans
        {
            public bool Reckons => true;

            public IDeliveryRoutes? PlanOf(string centre) => new Plan();
        }

        /// <summary>A command sent at 0 over a 10 second link runs at 10, and its reply leaves then.</summary>
        private sealed class Rig
        {
            public readonly Links Links = new Links();
            public readonly List<ReportMessage> Reports = new List<ReportMessage>();
            public readonly ManualClock Clock = new ManualClock();
            public readonly DeliveryNetwork Network;

            /// <summary>What becomes of the craft as it runs the command, before its reply can leave.</summary>
            public Action? AsItRuns { get; set; }

            public Rig()
            {
                Network = new DeliveryNetwork(Clock, Links, new Plan(), (c, ut) =>
                {
                    AsItRuns?.Invoke();
                    return "done";
                }, Reports.Add, beliefs: new Beliefs());
                Links.Up(Ksc, Probe, light: 10.0);
                Network.SendCommand(Lane, "c", null, "system", null, 0.0, null);
            }

            public IEnumerable<ReportMessage> Replies => Reports.Where(r => r.Kind == JourneyKind.Reply);

            public void RunTo(double end)
            {
                for (var ut = Math.Floor(Clock.Now()) + 1.0; ut <= end + 1e-9; ut += 1.0)
                {
                    Clock.AdvanceTo(ut);
                    Network.Tick(ut);
                }
            }
        }

        [Fact]
        public void AReplyLandsOnTimeThoughTheCraftGoesOutOfContactAfterItLeft()
        {
            var rig = new Rig();
            rig.RunTo(11.0);
            rig.Links.Down(Ksc, Probe);

            rig.RunTo(20.0);

            var reply = Assert.Single(rig.Replies);
            Assert.Equal(20.0, reply.LandedUt);
            rig.Links.Up(Ksc, Probe, light: 10.0);
            rig.RunTo(900.0);
            Assert.Single(rig.Replies);
        }

        [Fact]
        public void AReplyLandsOnTimeThoughTheCraftIsDestroyedAfterItLeft()
        {
            var rig = new Rig();
            rig.RunTo(11.0);
            rig.Links.Down(Ksc, Probe);
            rig.Links.Gone.Add(Probe);
            rig.Network.DiscardHeldAt(Probe);

            rig.RunTo(900.0);

            var reply = Assert.Single(rig.Replies);
            Assert.Equal(20.0, reply.LandedUt);
        }

        [Fact]
        public void AReplyWithNoRouteWaitsAboardForOne()
        {
            var rig = new Rig();
            rig.AsItRuns = () => rig.Links.Down(Ksc, Probe);

            rig.RunTo(100.0);
            Assert.Empty(rig.Replies);

            rig.Links.Up(Ksc, Probe, light: 10.0);
            rig.RunTo(900.0);
            Assert.Single(rig.Replies);
        }

        [Fact]
        public void AReplyIsNotTakenByANodeThatHasGone()
        {
            var rig = new Rig();
            rig.RunTo(11.0);
            rig.Links.Down(Ksc, Probe);
            rig.Links.Gone.Add(Ksc);

            rig.RunTo(100.0);

            Assert.Empty(rig.Replies);
        }
    }
}
