using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Host;
using Sitrep.Host.CommandCentres;
using Xunit;
using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A kept namespace, the delivery part shapes use: each connection is sent a
    /// kept value once per subscription, from the source's own copy, whatever
    /// the timeline or the Courier's archive did in between.
    /// </summary>
    public class KeptNamespaceTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;
        private static readonly TimeSpan Quiet = TestBudgets.Quiet;

        private const string Topic = KeptTestUplink.Prefix + "fuelTank";

        private static KspSnapshot At(double ut) => new KspSnapshot { Ut = ut };

        private static async Task<List<StreamData<object?>>> CopiesAsync(ChannelEngine engine, WsTestHarness.TestClient client) =>
            (await DrainAllStreamDataAsync(engine, client)).Where(d => d.Topic == Topic).ToList();

        [Fact]
        public async Task ASecondConnectionGetsOneCopyAndTheFirstGetsNoneExtra()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var uplink = new KeptTestUplink();
            engine.RegisterUplink(uplink);
            engine.Start();
            try
            {
                await using var first = await WsTestHarness.TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(first, Topic, Timeout);
                uplink.KeepOnNextTick("fuelTank", "shape");
                engine.TickAndWait(1.0, At(1.0), Timeout);
                Assert.Single(await CopiesAsync(engine, first));

                await using var second = await WsTestHarness.TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(second, Topic, Timeout);
                engine.TickAndWait(2.0, At(2.0), Timeout);
                engine.TickAndWait(3.0, At(3.0), Timeout);

                var copy = Assert.Single(await CopiesAsync(engine, second));
                Assert.Equal("shape", copy.Payload?.ToString());
                Assert.Empty(await CopiesAsync(engine, first));
                Assert.Equal(new[] { Topic, Topic }, uplink.Subscribed);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task AfterAQuickloadEachSubscriberGetsOneCopyOnTheNewTimelineAndALateOneGetsItToo()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var uplink = new KeptTestUplink();
            engine.RegisterUplink(uplink);
            engine.Start();
            try
            {
                await using var watching = await WsTestHarness.TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(watching, Topic, Timeout);
                uplink.KeepOnNextTick("fuelTank", "shape");
                engine.TickAndWait(5.0, At(5.0), Timeout);
                Assert.Single(await CopiesAsync(engine, watching));

                engine.TickAndWait(2.0, At(2.0), Timeout);

                var resent = Assert.Single(await CopiesAsync(engine, watching));
                Assert.Equal(1, resent.Meta.TimelineEpoch);

                await using var late = await WsTestHarness.TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(late, Topic, Timeout);
                var copy = Assert.Single(await CopiesAsync(engine, late));
                Assert.Equal(1, copy.Meta.TimelineEpoch);
                Assert.Equal("shape", copy.Payload?.ToString());
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task AfterTheTopicIsTrimmedALateSubscriberStillGetsOneCopy()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var uplink = new KeptTestUplink();
            engine.RegisterUplink(uplink);
            engine.Start();
            try
            {
                await using var first = await WsTestHarness.TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(first, Topic, Timeout);
                uplink.KeepOnNextTick("fuelTank", "shape");
                engine.TickAndWait(1.0, At(1.0), Timeout);
                Assert.Single(await CopiesAsync(engine, first));
                await first.SendAsync(EnvelopeCodec.WriteUnsubscribe(new Unsubscribe { Topic = Topic }));

                uplink.TrimOnNextTick(engine, Topic);
                engine.TickAndWait(500.0, At(500.0), Timeout);
                engine.TickAndWait(1000.0, At(1000.0), Timeout);

                await using var late = await WsTestHarness.TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(late, Topic, Timeout);
                Assert.Equal("shape", Assert.Single(await CopiesAsync(engine, late)).Payload?.ToString());
                Assert.Empty(await CopiesAsync(engine, first));
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public void AKeptNamespaceRefusesAViewerFilterItWouldNeverApply()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.Start();
            try
            {
                Assert.Throws<ArgumentException>(() => engine.RegisterKeptNamespace("filtered.", new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Delay = DelayRole.TrueNow,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    ViewerFilter = (payload, _) => payload,
                }));
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task AnOpaqueKeptValueReachesEachSubscriberAsOneBinaryFrame()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var uplink = new KeptTestUplink(opaque: true);
            engine.RegisterUplink(uplink);
            engine.Start();
            try
            {
                var map = new byte[] { 0x89, 0x50, 0x4E, 0x47, 1, 2, 3 };
                await using var first = await WsTestHarness.TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(first, Topic, Timeout);
                uplink.KeepOnNextTick("fuelTank", new[] { map });
                engine.TickAndWait(1.0, At(1.0), Timeout);
                AssertMap(await first.ReceiveBinaryAsync(Timeout), map);

                await using var late = await WsTestHarness.TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(late, Topic, Timeout);
                AssertMap(await late.ReceiveBinaryAsync(Timeout), map);
                await first.AssertNoBinaryFrameArrivesAsync(Quiet);
            }
            finally
            {
                engine.Stop();
            }

            static void AssertMap(byte[] frame, byte[] map)
            {
                Assert.True(BinaryFrameCodec.TryParseStreamBinary(frame, 0, frame.Length, out var header, out var segments, out var reason), reason);
                Assert.Equal(Topic, header.Topic);
                Assert.Equal(map, Assert.Single(segments));
            }
        }

        [Fact]
        public async Task ABurstOfLargeValuesKeptFromAnyThreadReachesTheSubscriberWholeWithNoTick()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var uplink = new KeptTestUplink(opaque: true);
            engine.RegisterUplink(uplink);
            engine.Start();
            try
            {
                const int Bodies = 12;
                await using var client = await WsTestHarness.TestClient.ConnectAsync(engine.BoundPort, Timeout);
                for (var i = 0; i < Bodies; i++)
                {
                    await SubscribeAsync(client, KeptTestUplink.Prefix + "body" + i, Timeout);
                }

                /* Twelve 5 MB maps at once are 60 MB, past the 32 MiB a connection may hold unwritten. */
                for (var i = 0; i < Bodies; i++)
                {
                    var map = new byte[5 * 1024 * 1024];
                    map[0] = (byte)i;
                    uplink.KeepNow("body" + i, new[] { map });
                }

                var received = new List<string>();
                for (var i = 0; i < Bodies; i++)
                {
                    var frame = await client.ReceiveBinaryAsync(Timeout);
                    Assert.True(BinaryFrameCodec.TryParseStreamBinary(frame, 0, frame.Length, out var header, out var segments, out var reason), reason);
                    var map = Assert.Single(segments);
                    Assert.Equal(5 * 1024 * 1024, map.Length);
                    received.Add(header.Topic);
                }
                Assert.Equal(Enumerable.Range(0, Bodies).Select(i => KeptTestUplink.Prefix + "body" + i), received);
            }
            finally
            {
                engine.Stop();
            }
        }

        private const string HomeCentre = "ground:home";
        private const string FarCentre = "ground:far";
        private const string HeldTopic = KeptTestUplink.HeldPrefix + "body";

        private static async Task<List<StreamData<object?>>> HeldCopiesAsync(ChannelEngine engine, WsTestHarness.TestClient client) =>
            (await DrainAllStreamDataAsync(engine, client)).Where(d => d.Topic == HeldTopic).ToList();

        private static ChannelEngine StartedAtCentres(KeptTestUplink uplink)
        {
            var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(uplink);
            engine.RegisterCommandCentreSource(new Centres(HomeCentre, FarCentre));
            engine.Start();
            engine.TickAndWait(0.0, At(0.0), Timeout);
            return engine;
        }

        private static async Task<WsTestHarness.TestClient> ConnectedAtAsync(ChannelEngine engine, string centre)
        {
            var client = await WsTestHarness.TestClient.ConnectAsync(engine.BoundPort, Timeout);
            await client.SendAsync(EnvelopeCodec.WriteSetVantage(new SetVantage { CentreId = centre }));
            await SubscribeAsync(client, HeldTopic, Timeout);
            return client;
        }

        [Fact]
        public async Task AHeldAtHomeValueIsHeldFromACentreWithNoPathHome()
        {
            var uplink = new KeptTestUplink();
            using var engine = StartedAtCentres(uplink);
            try
            {
                engine.SetHomeCommandDelays(new Dictionary<string, double> { [HomeCentre] = 0.0 });
                uplink.KeepOnNextTick("body", "map");
                await using var far = await ConnectedAtAsync(engine, FarCentre);
                engine.TickAndWait(1.0, At(1.0), Timeout);
                engine.TickAndWait(2.0, At(2.0), Timeout);
                Assert.Empty(await HeldCopiesAsync(engine, far));
            }
            finally
            {
                engine.Stop();
            }
        }

        private static void TickThrough(ChannelEngine engine, int from, int to)
        {
            for (var ut = from; ut <= to; ut++)
            {
                engine.TickAndWait(ut, At(ut), Timeout);
            }
        }

        [Fact]
        public async Task AHeldAtHomeValueReachesACentreOneDelayAfterTheKeepOrAfterItGainsAPathHome()
        {
            var uplink = new KeptTestUplink();
            using var engine = StartedAtCentres(uplink);
            try
            {
                engine.SetHomeCommandDelays(new Dictionary<string, double> { [HomeCentre] = 0.0, [FarCentre] = 4.0 });
                uplink.KeepOnNextTick("body", "map");
                await using var far = await ConnectedAtAsync(engine, FarCentre);
                TickThrough(engine, 1, 4);
                Assert.Empty(await HeldCopiesAsync(engine, far));

                TickThrough(engine, 5, 5);
                var copy = Assert.Single(await HeldCopiesAsync(engine, far));
                Assert.Equal("map", copy.Payload?.ToString());
                Assert.Equal(1.0, copy.Meta.ValidAt);
                Assert.Equal(5.0, copy.Meta.DeliveredAt);

                engine.SetHomeCommandDelays(new Dictionary<string, double> { [HomeCentre] = 0.0 });
                await using var lost = await ConnectedAtAsync(engine, FarCentre);
                TickThrough(engine, 6, 12);
                Assert.Empty(await HeldCopiesAsync(engine, lost));

                engine.SetHomeCommandDelays(new Dictionary<string, double> { [HomeCentre] = 0.0, [FarCentre] = 4.0 });
                TickThrough(engine, 13, 16);
                Assert.Empty(await HeldCopiesAsync(engine, lost));

                TickThrough(engine, 17, 17);
                var regained = Assert.Single(await HeldCopiesAsync(engine, lost));
                Assert.Equal(1.0, regained.Meta.ValidAt);
                Assert.Equal(17.0, regained.Meta.DeliveredAt);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task ALateSubscriberAtACentreTheValueHasReachedIsSentItAtOnce()
        {
            var uplink = new KeptTestUplink();
            using var engine = StartedAtCentres(uplink);
            try
            {
                engine.SetHomeCommandDelays(new Dictionary<string, double> { [HomeCentre] = 0.0, [FarCentre] = 4.0 });
                uplink.KeepOnNextTick("body", "map");
                TickThrough(engine, 1, 10);

                await using var late = await ConnectedAtAsync(engine, FarCentre);
                var copy = Assert.Single(await HeldCopiesAsync(engine, late));
                Assert.Equal(1.0, copy.Meta.ValidAt);
                Assert.Equal(10.0, copy.Meta.DeliveredAt);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task ACentreThatNeverHasAPathHomeIsNeverSentAHeldAtHomeValue()
        {
            var uplink = new KeptTestUplink();
            using var engine = StartedAtCentres(uplink);
            try
            {
                engine.SetHomeCommandDelays(new Dictionary<string, double> { [HomeCentre] = 0.0 });
                uplink.KeepOnNextTick("body", "map");
                await using var far = await ConnectedAtAsync(engine, FarCentre);
                await using var home = await ConnectedAtAsync(engine, HomeCentre);
                TickThrough(engine, 1, 3);
                engine.TickAndWait(100_000.0, At(100_000.0), Timeout);
                engine.TickAndWait(100_001.0, At(100_001.0), Timeout);

                Assert.Single(await HeldCopiesAsync(engine, home));
                Assert.Empty(await HeldCopiesAsync(engine, far));
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task AfterAQuickloadToBeforeTheKeepACentreWaitsItsDelayAgain()
        {
            var uplink = new KeptTestUplink();
            using var engine = StartedAtCentres(uplink);
            try
            {
                engine.SetHomeCommandDelays(new Dictionary<string, double> { [HomeCentre] = 0.0, [FarCentre] = 4.0 });
                await using var far = await ConnectedAtAsync(engine, FarCentre);
                TickThrough(engine, 1, 19);
                uplink.KeepOnNextTick("body", "map");
                TickThrough(engine, 20, 24);
                Assert.Single(await HeldCopiesAsync(engine, far));

                TickThrough(engine, 10, 13);
                Assert.Empty(await HeldCopiesAsync(engine, far));

                TickThrough(engine, 14, 14);
                var again = Assert.Single(await HeldCopiesAsync(engine, far));
                Assert.Equal(10.0, again.Meta.ValidAt);
                Assert.Equal(14.0, again.Meta.DeliveredAt);
                Assert.Equal(1, again.Meta.TimelineEpoch);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task AHeldAtHomeValueIsHeldFromACentreWhosePathHomeIsNotKnownYet()
        {
            var uplink = new KeptTestUplink();
            using var engine = StartedAtCentres(uplink);
            try
            {
                uplink.KeepOnNextTick("body", "map");
                await using var client = await ConnectedAtAsync(engine, HomeCentre);
                engine.TickAndWait(1.0, At(1.0), Timeout);
                engine.TickAndWait(2.0, At(2.0), Timeout);
                Assert.Empty(await HeldCopiesAsync(engine, client));
            }
            finally
            {
                engine.Stop();
            }
        }

        private sealed class Centres : ICommandCentreSource
        {
            private readonly string[] _ids;

            public Centres(params string[] ids) => _ids = ids;

            public string ProviderId => "kept-test-centres";

            public IEnumerable<ICommandCentre> Enumerate() => _ids.Select(id => (ICommandCentre)new Centre(id));

            private sealed class Centre : ICommandCentre
            {
                public Centre(string id) => Id = id;

                public string Id { get; }
                public string DisplayName => Id;
                public CommandCentreKind Kind => CommandCentreKind.GroundStation;
                public int? BodyIndex => null;
                public double? Latitude => null;
                public double? Longitude => null;
                public bool IsActiveNow() => true;
            }
        }

        /// <summary>A kept namespace whose values are trimmed, on the Courier thread from a sampled source, as part shapes are.</summary>
        private sealed class KeptTestUplink : ISitrepUplink
        {
            public const string Prefix = "kepttest.";
            public const string HeldPrefix = "keptheld.";

            private IKeptChannelSource? _source;
            private IKeptChannelSource? _heldSource;
            private readonly ConcurrentQueue<(string SubTopic, object Payload)> _toKeep = new ConcurrentQueue<(string, object)>();
            private readonly ConcurrentQueue<(ChannelEngine Engine, string Topic)> _toTrim = new ConcurrentQueue<(ChannelEngine, string)>();
            private readonly ConcurrentQueue<string> _subscribed = new ConcurrentQueue<string>();

            private readonly bool _opaque;

            public KeptTestUplink(bool opaque = false)
            {
                _opaque = opaque;
            }

            public UplinkManifest Manifest { get; } = new UplinkManifest { Id = "kept-test", Version = "1.0.0" };

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public string[] Subscribed => _subscribed.ToArray();

            public void KeepOnNextTick(string subTopic, object payload) => _toKeep.Enqueue((subTopic, payload));

            public void KeepNow(string subTopic, object payload) => _source!.KeepFromAnyThread(subTopic, payload);

            public void TrimOnNextTick(ChannelEngine engine, string topic) => _toTrim.Enqueue((engine, topic));

            public void Register(IUplinkHost host)
            {
                _source = ((ChannelEngine)host).RegisterKeptNamespace(Prefix, new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Delivery = Delivery.LossyLatest,
                    Delay = DelayRole.TrueNow,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 3600, quantum: EmissionQuantum.Absolute(0)),
                    OpaquePayload = _opaque,
                });
                _source.OnSubscribed(topic => _subscribed.Enqueue(topic));
                _heldSource = ((ChannelEngine)host).RegisterKeptNamespace(HeldPrefix, new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Delivery = Delivery.LossyLatest,
                    Delay = DelayRole.Delayed,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 3600, quantum: EmissionQuantum.Absolute(0)),
                    HeldAtHome = true,
                });
                host.AddSampledSource(_ => new object(), _ =>
                {
                    while (_toKeep.TryDequeue(out var keep))
                    {
                        (keep.SubTopic == "body" ? _heldSource! : _source).Keep(keep.SubTopic, keep.Payload);
                    }
                    while (_toTrim.TryDequeue(out var trim))
                    {
                        trim.Engine.TrimTopicForTests(trim.Topic);
                    }
                });
            }
        }
    }
}
