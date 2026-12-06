using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using Sitrep.Core;
using Sitrep.Core.StoreAndForward;
using Sitrep.Host.Comms;
using Sitrep.Propagation.Contacts;
using Xunit;
using Xunit.Abstractions;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// What handing a dark craft's recording across fourteen command centres
    /// costs, one clock callback at a time. The recording goes to a relay as
    /// one span for each topic and centre, all landing there at one instant,
    /// and each centre that receives it archives it again from its oldest
    /// sample.
    /// </summary>
    public class SpanHandoverCostTests
    {
        private const int Topics = 13;
        private const int SamplesPerTopic = 600;
        private const int ReplayedSamples = 14400;
        private const int ReplayLump = 256;
        private const double HandOverUt = 10.0;
        private const double RelayWindowUt = 1000.0;
        private const string Craft = "vessel:craft";
        private const string Relay = "vessel:relay";

        private static readonly string[] Centres = Enumerable.Range(0, 14).Select(i => "ground:" + i.ToString("D2")).ToArray();

        private readonly ITestOutputHelper _output;

        public SpanHandoverCostTests(ITestOutputHelper output) => _output = output;

        private sealed class Links : IDeliveryLinks
        {
            public LiveLinkGraph Graph = LiveLinkGraph.Empty;
            public int Asked;

            public double? LivePath(string from, string to)
            {
                Asked++;
                return Graph.LivePath(from, to);
            }

            public double? LiveLink(string from, string to)
            {
                Asked++;
                return Graph.LiveLink(from, to);
            }
        }

        private sealed class Routes : IDeliveryRoutes, ISenderPlans
        {
            private readonly PlanRoutes _inner;
            public int Asked;

            public Routes(ContactPlan plan) => _inner = new PlanRoutes(plan);

            public bool Reckons => true;

            public IDeliveryRoutes? PlanOf(string centre) => this;

            public IReadOnlyList<PlannedHop>? Route(string from, string to, double readyUt, double deadlineUt, bool turnsOnTheWay = false)
            {
                Asked++;
                return _inner.Route(from, to, readyUt, deadlineUt, turnsOnTheWay);
            }
        }

        private static ContactPlan Plan()
        {
            PairPlan Pair(string a, string b, double opensUt) => new PairPlan(
                a, b, 100000, new[] { new ContactWindow(opensUt, null) }, 0.0, 1000.0,
                Enumerable.Repeat(PairPlan.SpeedOfLight, 101).ToArray());
            var pairs = new List<PairPlan> { Pair(Craft, Relay, 0.0) };
            pairs.AddRange(Centres.Select(centre => Pair(Relay, centre, RelayWindowUt)));
            return new ContactPlan(0.0, 100000, 1000.0, pairs, 0, 0);
        }

        [Fact]
        public void EachSpanLandingAtARelayCostsTheSameHoweverMuchTheRelayAlreadyHolds()
        {
            var clock = new ManualClock();
            var links = new Links { Graph = new LiveLinkGraph(new[] { (Craft, Relay, 1.0) }) };
            var routes = new Routes(Plan());
            var delivered = new List<(string Centre, string Topic, double AtUt, int Samples)>();
            var network = new DeliveryNetwork(
                clock, links, routes, (command, ut) => null, report => { }, beliefs: routes,
                deliverSpan: (span, at) => delivered.Add((span.Centre, span.Topic, at, span.Samples.Count)));

            clock.AdvanceTo(HandOverUt);
            for (var topic = 0; topic < Topics; topic++)
            {
                var payloads = Enumerable.Range(0, SamplesPerTopic)
                    .Select(i => new SpanSample(i * 0.01, new SpanPayload { Bytes = 100, ReleaseCost = 10, Carriers = Centres.Length }))
                    .ToList();
                foreach (var centre in Centres)
                {
                    var span = new SpanMessage { Craft = Craft, Centre = centre, Topic = "topic." + topic };
                    span.Samples.AddRange(payloads);
                    network.AddSpan(Craft, span);
                }
            }

            var landings = new List<(int Routes, int Links, double Milliseconds)>();
            while (clock.NextDueUt <= HandOverUt + 1.0)
            {
                var routesBefore = routes.Asked;
                var linksBefore = links.Asked;
                var watch = Stopwatch.StartNew();
                clock.AdvanceTo(HandOverUt + 1.0, () => false);
                landings.Add((routes.Asked - routesBefore, links.Asked - linksBefore, watch.Elapsed.TotalMilliseconds));
            }

            _output.WriteLine(
                landings.Count + " landings: " + landings.Sum(l => l.Routes) + " route searches (most in one " + landings.Max(l => l.Routes)
                + "), " + landings.Sum(l => l.Links) + " link questions (most in one " + landings.Max(l => l.Links) + "), "
                + landings.Sum(l => l.Milliseconds).ToString("F1") + " ms, " + landings.Average(l => l.Milliseconds).ToString("F3") + " ms each");
            Assert.Equal(Topics * Centres.Length, landings.Count);
            Assert.True(landings.Max(l => l.Routes) <= 1, "a landing searched " + landings.Max(l => l.Routes) + " routes");
            Assert.True(landings.Max(l => l.Links) <= 3, "a landing asked about " + landings.Max(l => l.Links) + " links");

            links.Graph = new LiveLinkGraph(new[] { (Craft, Relay, 1.0) }.Concat(Centres.Select(centre => (Relay, centre, 1.0))));
            clock.AdvanceTo(RelayWindowUt + 5.0);
            network.Tick(RelayWindowUt + 5.0);

            Assert.Equal(Topics * Centres.Length, delivered.Count);
            Assert.All(delivered, d => Assert.Equal((RelayWindowUt + 1.0, SamplesPerTopic), (d.AtUt, d.Samples)));
        }

        /// <summary>
        /// The times are printed and not asserted, since they depend on the
        /// machine. What is asserted is the order the archive keeps: by instant,
        /// and the copies of one instant in the order they arrived.
        /// </summary>
        [Fact]
        public void ALongRecordingArchivedForEachCentreInTurnStaysInOrder()
        {
            var archive = new Archive();
            var perCallback = new List<double>();
            foreach (var centre in Centres)
            {
                var watch = Stopwatch.StartNew();
                for (var i = 0; i < ReplayedSamples; i++)
                {
                    archive.Record("topic", centre, i, 0, DelayStamp.DeliveredTo(centre, ReplayedSamples - i));
                }
                perCallback.Add(watch.Elapsed.TotalMilliseconds * ReplayLump / ReplayedSamples);
            }

            _output.WriteLine(
                "a callback archiving " + ReplayLump + " of " + ReplayedSamples + " samples: " + perCallback.First().ToString("F3")
                + " ms for the first centre, " + perCallback.Last().ToString("F3") + " ms for the last, "
                + perCallback.Average().ToString("F3") + " ms on average");
            var kept = archive.Samples("topic");
            Assert.Equal(ReplayedSamples * Centres.Length, kept.Count);
            for (var i = 0; i < kept.Count; i++)
            {
                Assert.Equal(((double)(i / Centres.Length), Centres[i % Centres.Length]), (kept[i].ValidAt, (string)kept[i].Value!));
            }
        }
    }
}
