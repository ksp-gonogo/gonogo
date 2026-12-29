using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Host.CommandCentres;
using Sitrep.Host.Recovery;
using Xunit;
using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A recovery is made at the command centre, so its summary is known there at
    /// once, however far away the craft was. What the craft sent still arrives
    /// with its delay.
    /// </summary>
    public class RecoveryIsKnownAtHomeTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;
        private static readonly TimeSpan Quiet = TestBudgets.Quiet;
        private const double Delay = 30.0;
        private const double Start = 1000.0;
        private const double RecoveredAt = 1060.0;
        private const string Reading = "recovery-home-test.reading";

        [Fact]
        public async Task TheSummaryArrivesAtOnceAndTheCraftsReadingsDoNot()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var craft = new Craft();
            engine.RegisterUplink(craft);
            engine.Start();
            try
            {
                await using var screen = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                foreach (var topic in new[] { Reading, RecoveryTopics.LastSummaryTopic, RecoveryTopics.HasRecentTopic })
                {
                    await SubscribeAsync(screen, topic, Timeout);
                }
                for (var ut = Start; ut <= RecoveredAt; ut += 1.0)
                {
                    TickAndWaitForOutboxes(engine, ut, Snapshot(ut), Timeout);
                }
                await DrainAllStreamDataAsync(screen, Quiet);

                craft.Summary!.Publish(new Dictionary<string, object?> { ["vesselName"] = "Probe" }, RecoveredAt);
                craft.Recent!.Publish(new Dictionary<string, object?> { ["recent"] = true }, RecoveredAt);
                for (var ut = RecoveredAt + 1.0; ut <= RecoveredAt + 3.0; ut += 1.0)
                {
                    TickAndWaitForOutboxes(engine, ut, Snapshot(ut), Timeout);
                }
                var seen = await DrainAllStreamDataAsync(screen, Quiet);

                foreach (var topic in new[] { RecoveryTopics.LastSummaryTopic, RecoveryTopics.HasRecentTopic })
                {
                    var news = Assert.Single(seen, f => f.Topic == topic && f.Payload != null);
                    Assert.True(news.Meta.DeliveredAt - news.Meta.ValidAt < 1.5, topic + " arrived at " + news.Meta.DeliveredAt);
                }
                Assert.All(
                    seen.Where(f => f.Topic == Reading),
                    f => Assert.True(f.Meta.DeliveredAt - f.Meta.ValidAt >= Delay - 0.01, "a reading arrived early"));
                Assert.Contains(seen, f => f.Topic == Reading);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task ASecondCommandCentreStillWaitsItsDelayFromHome()
        {
            const double fromHome = 10.0;
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var craft = new Craft();
            engine.RegisterUplink(craft);
            engine.RegisterCommandCentreSource(new Centres());
            engine.Start();
            try
            {
                engine.SetHomeCommandDelays(new Dictionary<string, double> { [Centres.Far] = fromHome });
                TickAndWaitForOutboxes(engine, Start, Snapshot(Start), Timeout);
                await using var far = await Open(engine, Centres.Far);
                Tick(engine, Start + 1.0, RecoveredAt);
                await DrainAllStreamDataAsync(far, Quiet);

                craft.Recover(RecoveredAt);
                Tick(engine, RecoveredAt + 1.0, RecoveredAt + fromHome - 2.0);
                Assert.DoesNotContain(await DrainAllStreamDataAsync(far, Quiet), IsNews);

                Tick(engine, RecoveredAt + fromHome - 1.0, RecoveredAt + fromHome + 3.0);
                var news = (await DrainAllStreamDataAsync(far, Quiet)).Where(IsNews).ToList();
                Assert.Equal(2, news.Count);
                Assert.All(news, f => Assert.True(f.Meta.DeliveredAt - f.Meta.ValidAt >= fromHome - 0.01, f.Topic + " arrived early"));
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task ASummaryFromTheAbandonedTimelineDoesNotComeBack()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var craft = new Craft();
            engine.RegisterUplink(craft);
            engine.Start();
            try
            {
                TickAndWaitForOutboxes(engine, Start, Snapshot(Start), Timeout);
                await using var open = await Open(engine);
                Tick(engine, Start + 1.0, RecoveredAt);
                craft.Recover(RecoveredAt);
                Tick(engine, RecoveredAt + 1.0, RecoveredAt + 3.0);
                Assert.Contains(await DrainAllStreamDataAsync(open, Quiet), IsNews);

                const double loaded = 1030.0;
                Tick(engine, loaded, loaded + 10.0);
                Assert.DoesNotContain(await DrainAllStreamDataAsync(open, Quiet), IsNews);
                await using var late = await Open(engine);
                Tick(engine, loaded + 11.0, loaded + 13.0);
                Assert.DoesNotContain(await DrainAllStreamDataAsync(late, Quiet), IsNews);
            }
            finally
            {
                engine.Stop();
            }
        }

        private static bool IsNews(StreamData<object?> frame) =>
            frame.Payload != null
            && (frame.Topic == RecoveryTopics.LastSummaryTopic || frame.Topic == RecoveryTopics.HasRecentTopic);

        private static void Tick(ChannelEngine engine, double from, double to)
        {
            for (var ut = from; ut <= to; ut += 1.0)
            {
                TickAndWaitForOutboxes(engine, ut, Snapshot(ut), Timeout);
            }
        }

        private static async Task<TestClient> Open(ChannelEngine engine, string? vantage = null)
        {
            var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
            if (vantage != null)
            {
                await client.SendAsync(EnvelopeCodec.WriteSetVantage(new SetVantage { CentreId = vantage }));
            }
            foreach (var topic in new[] { Reading, RecoveryTopics.LastSummaryTopic, RecoveryTopics.HasRecentTopic })
            {
                await client.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = topic }));
            }
            return client;
        }

        private sealed class Centres : ICommandCentreSource
        {
            public const string Far = "ground:far";

            public string ProviderId => "recovery-home-test-centres";

            public IEnumerable<ICommandCentre> Enumerate() => new ICommandCentre[] { new Centre() };

            private sealed class Centre : ICommandCentre
            {
                public string Id => Far;
                public string DisplayName => Far;
                public CommandCentreKind Kind => CommandCentreKind.GroundStation;
                public int? BodyIndex => null;
                public double? Latitude => null;
                public double? Longitude => null;
                public bool IsActiveNow() => true;
            }
        }

        private static KspSnapshot Snapshot(double ut) => new KspSnapshot
        {
            Ut = ut,
            Values = new Dictionary<string, object?> { ["reading"] = ut },
        };

        private sealed class Craft : ISitrepUplink
        {
            public void Recover(double ut)
            {
                Summary!.Publish(new Dictionary<string, object?> { ["vesselName"] = "Probe" }, ut);
                Recent!.Publish(new Dictionary<string, object?> { ["recent"] = true }, ut);
            }

            public IChannelPublisher? Summary { get; private set; }
            public IChannelPublisher? Recent { get; private set; }

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "recovery-home-test",
                Version = "1.0.0",
                Channels = RecoveryChannels.Declarations().Append(new ChannelDeclaration
                {
                    Kind = SampleKind.Continuous,
                    Topic = Reading,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.Delayed,
                }).ToList(),
            };

            public void Register(IUplinkHost host)
            {
                Summary = host.Publisher(RecoveryTopics.LastSummaryTopic);
                Recent = host.Publisher(RecoveryTopics.HasRecentTopic);
                host.AddChannelSource(Reading, s => s != null && s.Values.TryGetValue("reading", out var v) ? v : null);
                host.SetSignalDelaySource(_ => new CommsDelay { OneWaySeconds = Delay, Source = CommsDelaySource.SignalDelay });
            }
        }
    }
}
