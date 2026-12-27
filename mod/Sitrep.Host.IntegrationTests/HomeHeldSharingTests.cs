using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Core;
using Sitrep.Host;
using Xunit;
using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// The readings kept for a centre far from home hold one copy of what did not
    /// move between them. Nothing of that happens to a craft's own topic, or while
    /// every centre is near.
    /// </summary>
    public class HomeHeldSharingTests
    {
        private const string Home = "ground:Cape";
        private const string Craft = "vessel:G";

        [Fact]
        public async Task ReadingsKeptForAFarCentreShareWhatDidNotMove()
        {
            var ran = await RunAsync(light: 600, HomeLedgerTestUplink.LedgerTopic, ChannelEngine.HomeCommandNode);

            var payloads = ran.Kept.Select(sample => (Dictionary<string, object?>)sample.Value!).ToList();
            Assert.True(payloads.Count > 50, payloads.Count + " readings kept");
            Assert.Single(payloads.Select(payload => payload["contracts"]).Distinct(ReferenceEqualityComparer.Instance));
            Assert.Equal(payloads.Count, payloads.Select(payload => payload["funds"]).Distinct().Count());
            Assert.All(payloads, payload => Assert.DoesNotContain(payload, ran.Offered, ReferenceEqualityComparer.Instance));
            Assert.True(ran.Compared > ran.ComparedByAPlainEmitter);
        }

        [Theory]
        [InlineData(0)]
        [InlineData(59)]
        public async Task WithNoFarCentreTheProducersOwnPayloadIsKeptAndNothingMoreIsCompared(double light)
        {
            var ran = await RunAsync(light, HomeLedgerTestUplink.LedgerTopic, ChannelEngine.HomeCommandNode);

            Assert.NotEmpty(ran.Kept);
            Assert.All(ran.Kept, sample => Assert.Contains(sample.Value, ran.Offered, ReferenceEqualityComparer.Instance));
            Assert.True(ran.ComparedByAPlainEmitter > 0);
            Assert.Equal(ran.ComparedByAPlainEmitter, ran.Compared);
        }

        [Fact]
        public async Task ACraftsOwnTopicIsLeftAsItWasEvenWithAFarCentre()
        {
            var ran = await RunAsync(light: 600, HomeLedgerTestUplink.CraftTopic, ChannelEngine.NodeId);

            Assert.NotEmpty(ran.Kept);
            Assert.All(ran.Kept, sample => Assert.Contains(sample.Value, ran.Offered, ReferenceEqualityComparer.Instance));
            Assert.Equal(ran.ComparedByAPlainEmitter, ran.Compared);
        }

        private sealed class Ran
        {
            public IReadOnlyList<ArchiveSample> Kept = Array.Empty<ArchiveSample>();
            public List<object?> Offered = new List<object?>();
            public int Compared;
            public int ComparedByAPlainEmitter;
        }

        private static async Task<Ran> RunAsync(double light, string topic, string node)
        {
            var ran = new Ran();
            var count = new int[1];
            using (var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0))
            {
                engine.RegisterUplink(new HomeLedgerTestUplink());
                engine.Start();
                try
                {
                    void Tick(double ut)
                    {
                        var payload = Payload(ut, count);
                        ran.Offered.Add(payload);
                        engine.SetHomeCommandDelays(new Dictionary<string, double> { [Home] = 0.0, [Craft] = light });
                        var key = topic == HomeLedgerTestUplink.LedgerTopic ? "ledger" : "craft";
                        engine.TickAndWait(ut, new KspSnapshot { Ut = ut, Values = new Dictionary<string, object?> { [key] = payload } }, TestBudgets.Op);
                    }

                    await using var home = await TestClient.ConnectAsync(engine.BoundPort, TestBudgets.Op);
                    await home.SendAsync(EnvelopeCodec.WriteSetVantage(new SetVantage { CentreId = Home }));
                    await SubscribeAsync(home, topic, TestBudgets.Op);
                    count[0] = 0;
                    for (var ut = 0.0; ut <= 900; ut += 10)
                    {
                        Tick(ut);
                    }
                    await DrainAllStreamDataAsync(home, TestBudgets.Quiet);
                    ran.Compared = count[0];

                    const BindingFlags hidden = BindingFlags.NonPublic | BindingFlags.Instance;
                    var courier = typeof(ChannelEngine).GetField("_courier", hidden)!.GetValue(engine)!;
                    ran.Kept = ((Archive)courier.GetType().GetMethod("ArchiveFor", hidden)!.Invoke(courier, new object[] { node })!).Samples(topic);
                }
                finally
                {
                    engine.Stop();
                }
            }

            count[0] = 0;
            var plain = new ChannelEmitter(new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)));
            for (var ut = 0.0; ut <= 900; ut += 10)
            {
                plain.Decide(topic, Payload(ut, count), ut);
            }
            ran.ComparedByAPlainEmitter = count[0];
            return ran;
        }

        private static Dictionary<string, object?> Payload(double ut, int[] count) => new Dictionary<string, object?>
        {
            ["counted"] = new CountedBreach(count),
            ["funds"] = ut,
            ["contracts"] = new List<object?> { new Dictionary<string, object?> { ["title"] = "Orbit the Mun" } },
        };

        /// <summary>Counts each time it is compared.</summary>
        private sealed class CountedBreach : LimitBreach
        {
            private readonly int[] _count;

            public CountedBreach(int[] count) => _count = count;

            public override bool Equals(object? obj)
            {
                _count[0]++;
                return obj is CountedBreach;
            }

            public override int GetHashCode() => 0;
        }
    }
}
