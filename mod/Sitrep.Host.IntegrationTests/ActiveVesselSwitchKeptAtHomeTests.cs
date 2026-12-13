using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Host;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A value the home command holds, such as the coverage of a mapped body, is
    /// not the active craft's present state, so changing craft leaves it standing.
    /// Its source publishes only a change, so a withdrawal would never be undone.
    /// </summary>
    public class ActiveVesselSwitchKeptAtHomeTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;
        private static readonly TimeSpan Quiet = TestBudgets.Quiet;
        private const string Craft = "aaaaaaaa-0000-0000-0000-000000000000";
        private const string Kerbal = "bbbbbbbb-0000-0000-0000-000000000000";
        private const string Prefix = "kepttest.coverage.";
        private const string Topic = Prefix + "Kerbin.1";

        private sealed class KeptAtHomeUplink : ISitrepUplink
        {
            public IDynamicChannelSource? Source;

            public UplinkManifest Manifest { get; } = new UplinkManifest { Id = "kepttest" };

            public void Register(IUplinkHost host)
            {
                Source = host.RegisterDynamicNamespace(Prefix, new ChannelDeclaration
                {
                    Kind = SampleKind.Continuous,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.Delayed,
                    KeptAtHome = true,
                });
            }

            public UplinkHealth Health() => UplinkHealth.Healthy;
        }

        private static KspSnapshot Snap(double ut, string vessel)
        {
            var snapshot = BlackoutRecorderTestUplink.Snapshot(ut, true, 0.0, null);
            snapshot.Values["vessel"] = new Dictionary<string, object?>
            {
                ["identity"] = new Dictionary<string, object?> { ["id"] = vessel, ["name"] = vessel },
            };
            return snapshot;
        }

        [Fact]
        public async Task BoardingBackFromAnEvaLeavesAKeptValueStanding()
        {
            var kept = new KeptAtHomeUplink();
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new BlackoutRecorderTestUplink());
            engine.RegisterUplink(kept);
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, Topic, Timeout);

                engine.TickAndWait(0.0, Snap(0.0, Craft), Timeout);
                kept.Source!.Publisher("Kerbin.1").Publish(0.0, 0.0);
                foreach (var ut in new[] { 1.0, 2.0 })
                {
                    engine.TickAndWait(ut, Snap(ut, Craft), Timeout);
                }
                Assert.Contains(await DrainAllStreamDataAsync(client, Quiet), f => f.Topic == Topic && f.Payload != null);

                foreach (var (ut, vessel) in new[] { (3.0, Kerbal), (4.0, Kerbal), (5.0, Craft), (6.0, Craft) })
                {
                    engine.TickAndWait(ut, Snap(ut, vessel), Timeout);
                }

                var after = (await DrainAllStreamDataAsync(client, Quiet)).Where(f => f.Topic == Topic).ToList();
                Assert.DoesNotContain(after, f => f.Payload == null);
            }
            finally
            {
                engine.Stop();
            }
        }
    }
}
