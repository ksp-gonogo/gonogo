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
    /// A page opened while the light of an event is still on its way is shown the
    /// event, whether or not anything was reading the Topic when it happened: what
    /// a craft published before then is kept until every centre has received it.
    /// </summary>
    public class UnreadPublishKeptTests
    {
        private const double Delay = 1200.0;
        private static readonly TimeSpan Timeout = TestBudgets.Op;

        private static async Task<List<string?>> SaidAsync(ChannelEngine engine, TestClient client, string topic) =>
            (await DrainAllStreamDataAsync(engine, client))
                .Where(frame => frame.Topic == topic && frame.Payload != null)
                .Select(frame => frame.Payload as string)
                .ToList();

        private static void Tick(ChannelEngine engine, double from, double to, double delay, double step = 10.0)
        {
            for (var ut = from; ut <= to; ut += step)
            {
                TickAndWaitForOutboxes(engine, ut, UnreadPublishUplink.Snapshot(delay), Timeout);
            }
        }

        [Fact]
        public async Task AReaderWhoArrivesAfterTheEventIsStillShownItWhenItsLightArrives()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var uplink = new UnreadPublishUplink();
            engine.RegisterUplink(uplink);
            engine.Start();
            try
            {
                Tick(engine, 10, 100, Delay);
                uplink.Delayed!.Publish("flying", 100);
                Tick(engine, 110, 500, Delay);
                uplink.Delayed!.Publish("crashed", 500);
                Tick(engine, 510, 900, Delay);

                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, UnreadPublishUplink.DelayedTopic, Timeout);

                Assert.Empty(await SaidAsync(engine, client, UnreadPublishUplink.DelayedTopic));
                Tick(engine, 910, 1290, Delay);
                Assert.Empty(await SaidAsync(engine, client, UnreadPublishUplink.DelayedTopic));
                Tick(engine, 1300, 1690, Delay);
                Assert.Equal(new[] { "flying" }, await SaidAsync(engine, client, UnreadPublishUplink.DelayedTopic));
                Tick(engine, 1700, 1710, Delay);
                Assert.Equal(new[] { "crashed" }, await SaidAsync(engine, client, UnreadPublishUplink.DelayedTopic));
            }
            finally
            {
                engine.Stop();
            }
        }

        [Theory]
        [InlineData(UnreadPublishUplink.DelayedTopic)]
        [InlineData(UnreadPublishUplink.BuiltTopic)]
        public async Task WhatIsStillCrossingIsKeptWhenTheCraftFlownNextIsMuchCloser(string topic)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var uplink = new UnreadPublishUplink();
            engine.RegisterUplink(uplink);
            engine.Start();
            try
            {
                Tick(engine, 10, 90, Delay);
                foreach (var ut in new[] { 100.0, 200.0, 300.0, 400.0, 500.0 })
                {
                    uplink.Say("far " + ut, ut);
                    Tick(engine, ut, ut + 90, Delay);
                }
                foreach (var ut in new[] { 600.0, 650.0, 700.0, 750.0 })
                {
                    uplink.Say("near " + ut, ut);
                    Tick(engine, ut, ut + 40, 1.0);
                }

                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, topic, Timeout);
                await SaidAsync(engine, client, topic);
                Tick(engine, 800, 1710, 1.0);

                var said = await SaidAsync(engine, client, topic);
                Assert.Superset(new HashSet<string?> { "far 100", "far 200", "far 300", "far 400", "far 500" }, new HashSet<string?>(said));
            }
            finally
            {
                engine.Stop();
            }
        }
    }

    /// <summary>A Delayed Topic said by publisher, a Delayed Topic built each tick, and a signal delay the test sets.</summary>
    internal sealed class UnreadPublishUplink : ISitrepUplink
    {
        public const string DelayedTopic = "unread.delayed";
        public const string BuiltTopic = "unread.built";
        private const string DelayKey = "delay";
        private string? _said;

        public IChannelPublisher? Delayed { get; private set; }

        public UplinkHealth Health() => UplinkHealth.Healthy;

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "unread-publish-test",
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration> { Channel(DelayedTopic), Channel(BuiltTopic) },
        };

        private static ChannelDeclaration Channel(string topic) => new ChannelDeclaration
        {
            Kind = SampleKind.Discrete,
            Topic = topic,
            Delivery = Delivery.LossyLatest,
            Delay = DelayRole.Delayed,
            Emission = new EmissionPolicy(keyframeIntervalUt: 100000, quantum: EmissionQuantum.Absolute(0)),
        };

        public static KspSnapshot Snapshot(double delay) =>
            new KspSnapshot { Values = new Dictionary<string, object?> { [DelayKey] = delay } };

        public void Say(string value, double ut)
        {
            _said = value;
            Delayed!.Publish(value, ut);
        }

        public void Register(IUplinkHost host)
        {
            Delayed = host.Publisher(DelayedTopic);
            host.AddChannelSource(BuiltTopic, _ => _said);
            host.SetConnectivitySource(_ => true);
            host.SetSignalDelaySource(snapshot =>
                snapshot != null && snapshot.Values.TryGetValue(DelayKey, out var delay)
                    ? new CommsDelay { OneWaySeconds = Convert.ToDouble(delay), Source = CommsDelaySource.SignalDelay }
                    : null);
        }
    }
}
