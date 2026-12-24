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
    /// A signal already sent is on its way whether or not a screen is open. A
    /// screen that opens after a craft was destroyed, and before the light of it
    /// arrives, is sent everything still crossing, each reading at its own delay.
    /// </summary>
    public class LateJoinInFlightTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;
        private static readonly TimeSpan Quiet = TestBudgets.Quiet;
        private const string Craft = "aaaaaaaa-0000-0000-0000-000000000000";
        private const double Delay = 1200.0;
        private const double Start = 10_000.0;
        private const double Impact = Start + 600.0;
        private const double LinkLoss = Start + 303.0;
        private const double LinkRegained = LinkLoss + 4.0;

        private const string LinkTopic = "comms.link";
        private const string BuiltTopic = "late-join.built";
        private const string SaidTopic = "late-join.said";
        private const string CrashTopic = "late-join.crash";
        private const string GroundTopic = "late-join.ground";
        private const string FleetPrefix = "late-join.craft.";
        private const string FleetTopic = FleetPrefix + Craft + ".link";

        [Theory]
        [InlineData(BuiltTopic)]
        [InlineData(SaidTopic)]
        [InlineData(FleetTopic)]
        public async Task AScreenOpenedAfterTheImpactIsSentTheFallStillOnItsWay(string topic)
        {
            var frames = await JoinAfterTheImpact(topic);

            Assert.True(frames.Count > 0, "nothing sent before the screen opened reached it on " + topic);
            Assert.All(frames, f => Assert.True(
                f.Meta.DeliveredAt - f.Meta.ValidAt >= Delay - 0.01,
                topic + " made at " + f.Meta.ValidAt + " arrived early, at " + f.Meta.DeliveredAt));
            Assert.InRange(frames.Min(f => f.Meta.ValidAt), Start, Start + 30.0);
            Assert.InRange(frames.Max(f => f.Meta.ValidAt), Impact - 30.0, Impact);
        }

        [Fact]
        public async Task TheCraftsLinkArrivesWithTheInstantsItWasLostAndRegained()
        {
            var links = await JoinAfterTheImpact(LinkTopic);

            Assert.All(links, f => Assert.True(f.Meta.DeliveredAt - f.Meta.ValidAt >= Delay - 0.01));
            Assert.Equal(Start, links.Min(f => f.Meta.ValidAt), 3);
            Assert.Contains(links, f => f.Meta.ValidAt == LinkLoss);
            Assert.Contains(links, f => f.Meta.ValidAt == LinkRegained);
        }

        [Fact]
        public async Task TheCrashItselfArrivesOnceAtItsOwnDelay()
        {
            var crash = Assert.Single(await JoinAfterTheImpact(CrashTopic));
            Assert.Equal(Impact, crash.Meta.ValidAt, 3);
            Assert.Equal(Impact + Delay, crash.Meta.DeliveredAt, 3);
        }

        [Fact]
        public async Task AnEventThatHadArrivedBeforeAnyScreenOpenedIsNotShownAsNews()
        {
            Assert.Empty(await JoinAfterTheImpact(CrashTopic, joinAt: Impact + Delay + 60.0, until: Impact + Delay + 120.0));
        }

        [Theory]
        [InlineData(SaidTopic)]
        [InlineData(BuiltTopic)]
        [InlineData(CrashTopic)]
        public async Task WhatACraftSentIsStillOnItsWayAfterTheNextCraftFlownIsMuchCloser(string topic)
        {
            var frames = await JoinAfterTheImpact(topic, nextDelay: 1.0);

            Assert.All(frames, f => Assert.True(f.Meta.DeliveredAt - f.Meta.ValidAt >= Delay - 0.01));
            Assert.InRange(frames.Max(f => f.Meta.ValidAt), Impact - 30.0, Impact);
            if (topic != CrashTopic)
            {
                Assert.InRange(frames.Min(f => f.Meta.ValidAt), Start, Start + 30.0);
            }
            else
            {
                Assert.Single(frames);
            }
        }

        /// <summary>Farther than the history a lane keeps for a returning screen, so only the signals' own delay keeps them.</summary>
        [Fact]
        public async Task ACraftsLaneKeepsWhatIsStillOnItsWayWhenItsDelayFalls()
        {
            var farDelay = CraftLanePolicy.Current.HistoryUt + 1400.0;
            var lane = ChannelEngine.CraftLanePrefix + Craft + "." + LinkTopic;
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var uplink = new FallingCraftUplink { OwnDelay = farDelay };
            engine.RegisterUplink(uplink);
            engine.Start();
            try
            {
                for (var ut = Start; ut <= Impact; ut += 1.0)
                {
                    engine.SetVesselDelay(Craft, farDelay);
                    engine.TickAndWait(ut, Snapshot(ut), Timeout);
                    uplink.Say(ut);
                }
                var joinAt = Impact + farDelay - 700.0;
                for (var ut = Impact + 1.0; ut <= joinAt; ut += 10.0)
                {
                    engine.SetVesselDelay(Craft, 1.0);
                    engine.TickAndWait(ut, Snapshot(ut), Timeout);
                }

                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, lane, Timeout);
                for (var ut = joinAt; ut <= Impact + farDelay + 20.0; ut += 5.0)
                {
                    TickAndWaitForOutboxes(engine, ut, Snapshot(ut), Timeout);
                }

                var sent = (await DrainAllStreamDataAsync(client, Quiet)).Where(f => f.Topic == lane).Select(f => f.Meta.ValidAt).ToList();
                Assert.Contains(LinkLoss, sent);
                Assert.Contains(LinkRegained, sent);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>The delay quoted to where the craft was grows after its end. What it sent before that still lands at the delay it was sent under.</summary>
        [Theory]
        [InlineData(60.0)]
        [InlineData(300.0)]
        public async Task WhatADestroyedCraftSentIsNotHeldBackByALongerDelayQuotedAfterItsEnd(double quotedAfter)
        {
            const double lived = 60.0;
            const double end = LinkRegained + 5.0;
            var lane = ChannelEngine.CraftLanePrefix + Craft + "." + LinkTopic;
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var uplink = new FallingCraftUplink { OwnDelay = lived };
            engine.RegisterUplink(uplink);
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, lane, Timeout);
                for (var ut = Start; ut <= end + lived + 5.0; ut += 1.0)
                {
                    engine.SetVesselDelay(Craft, ut <= end ? lived : quotedAfter);
                    engine.TickAndWait(ut, Snapshot(ut, end), Timeout);
                    if (ut <= end)
                    {
                        uplink.Say(ut);
                    }
                }

                var regained = (await DrainAllStreamDataAsync(client, Quiet)).First(f => f.Topic == lane && f.Meta.ValidAt == LinkRegained);
                Assert.InRange(regained.Meta.DeliveredAt - regained.Meta.ValidAt, lived - 0.01, lived + 1.01);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task ATopicReadAtTheGroundIsNotKeptForNobody()
        {
            Assert.Empty(await JoinAfterTheImpact(GroundTopic));
        }

        private static async Task<List<StreamData<object?>>> JoinAfterTheImpact(string topic, double joinAt = Impact + 50.0, double until = Impact + Delay + 20.0, double? nextDelay = null)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var uplink = new FallingCraftUplink { NextDelay = nextDelay };
            engine.RegisterUplink(uplink);
            engine.Start();
            try
            {
                for (var ut = Start; ut <= joinAt; ut += 1.0)
                {
                    engine.SetVesselDelay(Craft, Delay);
                    engine.TickAndWait(ut, Snapshot(ut), Timeout);
                    uplink.Say(ut);
                }

                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, topic, Timeout);
                var frames = new List<StreamData<object?>>();
                for (var ut = joinAt + 1.0; ut <= until; ut += 1.0)
                {
                    TickAndWaitForOutboxes(engine, ut, Snapshot(ut), Timeout);
                }
                frames.AddRange(await DrainAllStreamDataAsync(client, Quiet));
                return frames.Where(f => f.Topic == topic && f.Payload != null && f.Meta.ValidAt <= Impact).ToList();
            }
            finally
            {
                engine.Stop();
            }
        }

        private static KspSnapshot Snapshot(double ut, double end = Impact)
        {
            var values = new Dictionary<string, object?> { ["scene"] = "FLIGHT" };
            if (ut <= end)
            {
                values["vessel"] = new Dictionary<string, object?>
                {
                    ["identity"] = new Dictionary<string, object?> { ["id"] = Craft, ["name"] = "Lander" },
                    ["reading"] = ut,
                };
            }
            else
            {
                values[VesselViewProvider.DestroyedActiveVesselKey] = Craft;
            }
            return new KspSnapshot { Ut = ut, Values = values };
        }

        /// <summary>One craft whose topics are built from the snapshot, and published, the way the bundled Uplinks do both.</summary>
        private sealed class FallingCraftUplink : ISitrepUplink
        {
            public double OwnDelay { get; set; } = Delay;

            /// <summary>The delay to the craft flown after this one is gone, or null with none flown.</summary>
            public double? NextDelay { get; set; }

            private IChannelPublisher? _link;
            private IChannelPublisher? _said;
            private IChannelPublisher? _crash;
            private IChannelPublisher? _ground;
            private IDynamicChannelSource? _fleet;

            public UplinkHealth Health() => UplinkHealth.Healthy;

            private static ChannelDeclaration Channel(string topic, SampleKind kind, Delivery delivery, DelayRole delay = DelayRole.Delayed) => new ChannelDeclaration
            {
                Kind = kind,
                Topic = topic,
                Requires = Requirement.None,
                Delivery = delivery,
                Delay = delay,
                Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                FollowsActiveCraft = topic == LinkTopic,
            };

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "late-join-test",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    Channel(LinkTopic, SampleKind.Discrete, Delivery.LossyLatest),
                    Channel(BuiltTopic, SampleKind.Continuous, Delivery.LossyLatest),
                    Channel(SaidTopic, SampleKind.Continuous, Delivery.LossyLatest),
                    Channel(CrashTopic, SampleKind.Event, Delivery.ReliableOrdered),
                    Channel(GroundTopic, SampleKind.Continuous, Delivery.LossyLatest, DelayRole.TrueNow),
                },
            };

            public void Register(IUplinkHost host)
            {
                _link = host.Publisher(LinkTopic);
                _said = host.Publisher(SaidTopic);
                _crash = host.Publisher(CrashTopic);
                _ground = host.Publisher(GroundTopic);
                _fleet = host.RegisterDynamicNamespace(FleetPrefix, new ChannelDeclaration
                {
                    Kind = SampleKind.Continuous,
                    Requires = Requirement.None,
                    Delivery = Delivery.LossyLatest,
                    Delay = DelayRole.Delayed,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    PerVesselNode = true,
                });
                host.AddChannelSource(BuiltTopic, snapshot =>
                    snapshot != null
                    && snapshot.Values.TryGetValue("vessel", out var vessel)
                    && vessel is Dictionary<string, object?> entry
                        ? entry["reading"]
                        : null);
                host.SetSignalDelaySource(snapshot =>
                    (snapshot != null && snapshot.Values.ContainsKey("vessel") ? OwnDelay : NextDelay) is double seconds
                        ? new CommsDelay { OneWaySeconds = seconds, Source = CommsDelaySource.SignalDelay }
                        : null);
            }

            /// <summary>What the craft says at <paramref name="ut"/>, and nothing once it is gone.</summary>
            public void Say(double ut)
            {
                if (ut > Impact)
                {
                    return;
                }
                _link!.Publish(new CommsLink { Connected = ut < LinkLoss || ut >= LinkRegained, Meta = new PayloadMeta { Source = "vessel:" + Craft } }, ut);
                _said!.Publish(ut, ut);
                _ground!.Publish(ut, ut);
                _fleet!.Publisher(Craft + ".link").Publish(ut, ut);
                if (ut == Impact)
                {
                    _crash!.Publish("crashed", ut);
                }
            }
        }
    }
}
