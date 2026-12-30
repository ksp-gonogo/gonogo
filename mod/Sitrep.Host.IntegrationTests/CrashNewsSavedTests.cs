using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Core.StoreAndForward;
using Sitrep.Host;
using Sitrep.Host.Comms;
using Sitrep.Host.Crash;
using Sitrep.Host.Flight;
using Sitrep.Propagation.Contacts;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;
using StreamData = Sitrep.Contract.StreamData<object?>;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A game saved while the news of a crash is still on its way home: the save
    /// keeps it, and a load delivers it once, at the time it was always due.
    /// </summary>
    public class CrashNewsSavedTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;
        private const double Delay = 100.0;
        private const double CrashUt = 1010.0;
        private const string Token = "own-save";

        private static readonly string[] Topics = { CrashTopics.LastCrashTopic, CrashTopics.HasRecentTopic, FlightTopics.EndedTopic };

        [Fact]
        public async Task ACrashStillOnItsWayAtTheSaveArrivesOnTimeAfterTheGameIsRestarted()
        {
            var saved = await SaveAsync(saveAt: 1020.0);

            using var engine = Start(out _);
            await using var client = await ListenAsync(engine);
            engine.NoteGameLoaded(saved, savedUt: 1020.0, token: Token);
            Run(engine, 1020.0, 1250.0);

            await ArrivedOnceAsync(client);
        }

        [Fact]
        public async Task ACrashStillOnItsWayAtTheSaveArrivesOnTimeAfterAQuickloadToThatSave()
        {
            using var engine = Start(out var uplink);
            await using var client = await ListenAsync(engine);
            var saved = PlayToSave(engine, uplink, saveAt: 1020.0);
            Run(engine, 1021.0, 1050.0);

            engine.NoteLoadStarted();
            engine.NoteGameLoaded(saved, savedUt: 1020.0, token: Token);
            Run(engine, 1020.0, 1250.0);

            await ArrivedOnceAsync(client);
        }

        [Fact]
        public async Task AQuickloadToBeforeTheCrashMeansItNeverHappened()
        {
            using var engine = Start(out var uplink);
            await using var client = await ListenAsync(engine);
            var saved = PlayToSave(engine, uplink, saveAt: 1005.0);
            Run(engine, 1006.0, 1050.0);

            engine.NoteLoadStarted();
            engine.NoteGameLoaded(saved, savedUt: 1005.0, token: Token);
            Run(engine, 1005.0, 1250.0);

            Assert.Empty(await NewsAsync(client));
        }

        [Fact]
        public async Task ACrashThatHadArrivedBeforeTheSaveIsNotSentAgain()
        {
            var saved = await SaveAsync(saveAt: 1130.0);

            using var engine = Start(out _);
            await using var client = await ListenAsync(engine);
            engine.NoteGameLoaded(saved, savedUt: 1130.0, token: Token);
            Run(engine, 1130.0, 1350.0);

            Assert.Empty(await NewsAsync(client));
        }

        [Fact]
        public async Task ALoadSendsTheCrashOnlyToTheCentreThatHadNotHeardIt()
        {
            var uninterrupted = await FlyFromTwoCentresAsync(saveAt: null);
            var first = uninterrupted.OrderBy(a => a.Value).First();
            var last = uninterrupted.OrderBy(a => a.Value).Last();
            Assert.True(last.Value - first.Value > 2.0, "the two centres heard at " + first.Value + " and " + last.Value);

            var loaded = await FlyFromTwoCentresAsync(saveAt: Math.Floor((first.Value + last.Value) / 2.0));

            Assert.Equal(new[] { (last.Key, last.Value) }, loaded.Select(a => (a.Key, a.Value)));
        }

        /// <summary>
        /// When each of two centres at different distances hears of a crash, either flying straight on, or saving
        /// at <paramref name="saveAt"/> and hearing only what a restarted game loading that save sends.
        /// </summary>
        private static async Task<Dictionary<string, double>> FlyFromTwoCentresAsync(double? saveAt)
        {
            const double crashUt = 2000.0;
            var uplink = new TestCrashUplink(signalDelay: false);
            (DeliverySnapshot Delivery, HeardSnapshot Heard)? saved = null;
            if (saveAt is double at)
            {
                await using var before = await ReckonedVantageWorld.StartAsync(beforeStart: engine => engine.RegisterUplink(uplink));
                await using var watching = await ListenAtAsync(before.Engine, ScriptedContactGame.Home);
                for (var ut = 1.0; ut <= at; ut += 1.0)
                {
                    TickAt(before, ut);
                    if (ut == crashUt)
                    {
                        uplink.Crash(ut, ScriptedContactGame.RelayGuid);
                    }
                }
                saved = (
                    DeliverySnapshotCodec.Decode(DeliverySnapshotCodec.Encode(before.Engine.DeliverySnapshotNow()))!,
                    before.Engine.HeardSnapshotNow()!);
                uplink = new TestCrashUplink(signalDelay: false);
            }

            await using var world = await ReckonedVantageWorld.StartAsync(beforeStart: engine => engine.RegisterUplink(uplink));
            await using var home = await ListenAtAsync(world.Engine, ScriptedContactGame.Home);
            await using var far = await ListenAtAsync(world.Engine, ScriptedContactGame.Far);
            var from = 1.0;
            if (saved is { } game)
            {
                world.Engine.NoteGameLoaded(game.Delivery, game.Heard, saveAt!.Value);
                from = saveAt.Value;
            }
            for (var ut = from; ut <= crashUt + 1000.0; ut += 1.0)
            {
                TickAt(world, ut);
                if (saveAt == null && ut == crashUt)
                {
                    uplink.Crash(ut, ScriptedContactGame.RelayGuid);
                }
            }

            var heard = new Dictionary<string, double>();
            foreach (var (centre, client) in new[] { (ScriptedContactGame.Home, home), (ScriptedContactGame.Far, far) })
            {
                var crashes = (await NewsAsync(client)).Where(f => f.Topic == CrashTopics.LastCrashTopic).ToList();
                if (crashes.Count > 0)
                {
                    heard[centre] = Assert.Single(crashes).Meta.DeliveredAt;
                }
            }
            return heard;
        }

        private static void TickAt(ReckonedVantageWorld world, double ut)
        {
            world.Game.ActiveValue = ut;
            world.Tick(ut);
        }

        private static async Task<TestClient> ListenAtAsync(ChannelEngine engine, string centre)
        {
            var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
            await client.SendAsync(EnvelopeCodec.WriteSetVantage(new SetVantage { CentreId = centre }));
            foreach (var topic in Topics)
            {
                await SubscribeAsync(client, topic, Timeout);
            }
            return client;
        }

        [Theory]
        [InlineData(true, 101.0)]
        [InlineData(true, 150.0)]
        [InlineData(true, 305.0)]
        [InlineData(false, 101.0)]
        [InlineData(false, 150.0)]
        [InlineData(false, 305.0)]
        public async Task ACrashWaitingAboardOrAtARelayStillArrivesAfterALoad(bool restart, double saveAt)
        {
            var news = await LoadWhileWaitingAsync(restart, saveAt);

            Assert.Equal(
                Topics.OrderBy(t => t).Select(t => (t, 100.0, 310.0)),
                news.OrderBy(f => f.Topic).Select(f => (f.Topic, f.Meta.ValidAt, f.Meta.DeliveredAt)));
        }

        [Fact]
        public async Task ASavedEntryThatIsNotWholeIsPassedOverAndTheRestStillArrive()
        {
            var saved = await SaveAsync(saveAt: 1020.0);
            var section = JsonNode.Parse(saved.Sections["newsInFlight"])!;
            var lastCrash = section["crossing"]!.AsArray().Single(e => (string?)e!["topic"] == CrashTopics.LastCrashTopic)!;
            lastCrash.AsObject().Remove("node");
            section["waiting"] = new JsonArray(new JsonObject { ["topic"] = CrashTopics.LastCrashTopic });
            saved.Sections["newsInFlight"] = section.ToJsonString();

            using var engine = Start(out _);
            await using var client = await ListenAsync(engine);
            engine.NoteGameLoaded(saved, savedUt: 1020.0, token: Token);
            Run(engine, 1020.0, 1250.0);

            Assert.Equal(
                new[] { CrashTopics.HasRecentTopic, FlightTopics.EndedTopic },
                (await NewsAsync(client)).Select(f => f.Topic).OrderBy(t => t));
        }

        /// <summary>
        /// A craft with no link home crashes at 100 within reach of a relay, which has its own link home from 300.
        /// Saves at <paramref name="saveAt"/>, loads that save in this run or a new one, and returns what home hears.
        /// </summary>
        private static async Task<List<StreamData>> LoadWhileWaitingAsync(bool restart, double saveAt)
        {
            var plan = new ContactPlan(0.0, 100_000.0, 1000.0, new List<PairPlan>
            {
                Contact(ScriptedContactGame.Active, ScriptedContactGame.Relay, 60.0, 200.0, 5.0),
                Contact(ScriptedContactGame.Relay, ScriptedContactGame.Home, 300.0, null, 10.0),
            }, 0, 0);
            async Task<(ReckonedVantageWorld World, TestClient Home, TestCrashUplink Uplink)> StartedAsync()
            {
                var uplink = new TestCrashUplink(signalDelay: false);
                var game = new ScriptedContactGame { RelayFromHomeSeconds = 10, RelayFromFarSeconds = 20, ActiveSeconds = 1, RelayConnected = false, FarLinkedToRelay = false };
                var world = await ReckonedVantageWorld.StartAsync(game, beforeStart: engine => engine.RegisterUplink(uplink));
                world.Engine.SetCentrePlans(_ => plan, () => 1);
                return (world, await ListenAtAsync(world.Engine, ScriptedContactGame.Home), uplink);
            }
            static void Step(ReckonedVantageWorld world, double ut)
            {
                world.Game.ActiveConnected = ut < 50;
                world.Game.ActiveLinkedToRelaySeconds = ut >= 60 && ut < 200 ? 5.0 : (double?)null;
                world.Game.RelayConnected = ut >= 300;
                TickAt(world, ut);
            }

            var first = await StartedAsync();
            await using var firstWorld = first.World;
            await using var firstHome = first.Home;
            for (var ut = 1.0; ut <= saveAt; ut += 1.0)
            {
                Step(first.World, ut);
                if (ut == 100.0)
                {
                    first.Uplink.Crash(ut);
                }
            }
            var saved = DeliverySnapshotCodec.Decode(DeliverySnapshotCodec.Encode(first.World.Engine.DeliverySnapshotNow()))!;
            var heard = first.World.Engine.HeardSnapshotNow()!;
            first.World.Engine.NoteSaved(saved, heard, saveAt, token: Token);

            var loaded = restart ? await StartedAsync() : first;
            await using var loadedWorld = restart ? loaded.World : null;
            await using var loadedHome = restart ? loaded.Home : null;
            if (!restart)
            {
                Step(loaded.World, saveAt + 1.0);
                loaded.World.Engine.NoteLoadStarted();
            }
            loaded.World.Engine.NoteGameLoaded(saved, heard, saveAt, token: Token);
            for (var ut = saveAt; ut <= 600.0; ut += 1.0)
            {
                Step(loaded.World, ut);
            }
            return await NewsAsync(loaded.Home);
        }

        private static PairPlan Contact(string a, string b, double open, double? close, double light) =>
            new PairPlan(
                a, b, 100_000.0, new[] { new ContactWindow(open, close) }, 0.0, 1000.0,
                Enumerable.Repeat(light / ScriptedContactGame.LightFactor * PairPlan.SpeedOfLight, 101).ToArray());

        private static async Task<DeliverySnapshot> SaveAsync(double saveAt)
        {
            using var engine = Start(out var uplink);
            await using var client = await ListenAsync(engine);
            return PlayToSave(engine, uplink, saveAt);
        }

        /// <summary>Flies to the save, crashing at <see cref="CrashUt"/> on the way, and returns what the save carries, read back from its string.</summary>
        private static DeliverySnapshot PlayToSave(ChannelEngine engine, TestCrashUplink uplink, double saveAt)
        {
            for (var ut = 1000.0; ut <= saveAt; ut += 1.0)
            {
                TickAndWaitForOutboxes(engine, ut, Snapshot(ut), Timeout);
                if (ut == CrashUt)
                {
                    uplink.Crash(ut);
                }
            }
            var saved = DeliverySnapshotCodec.Decode(DeliverySnapshotCodec.Encode(engine.DeliverySnapshotNow()))!;
            engine.NoteSaved(saved, null, saveAt, token: Token);
            return saved;
        }

        private static void Run(ChannelEngine engine, double from, double to)
        {
            for (var ut = from; ut <= to; ut += 1.0)
            {
                TickAndWaitForOutboxes(engine, ut, Snapshot(ut), Timeout);
            }
        }

        private static async Task ArrivedOnceAsync(TestClient client)
        {
            var news = await NewsAsync(client);
            Assert.Equal(
                Topics.OrderBy(t => t).Select(t => (t, CrashUt, CrashUt + Delay)),
                news.OrderBy(f => f.Topic).Select(f => (f.Topic, f.Meta.ValidAt, f.Meta.DeliveredAt)));
            var crash = Assert.IsType<Dictionary<string, object?>>(news.Single(f => f.Topic == CrashTopics.LastCrashTopic).Payload);
            Assert.Equal("Lost Probe", crash["vesselName"]);
        }

        private static async Task<List<StreamData>> NewsAsync(TestClient client) =>
            (await DrainAllStreamDataAsync(client, TestBudgets.Quiet))
            .Where(f => Topics.Contains(f.Topic) && f.Payload != null)
            .ToList();

        private static ChannelEngine Start(out TestCrashUplink uplink)
        {
            var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            uplink = new TestCrashUplink();
            engine.RegisterUplink(uplink);
            engine.Start();
            return engine;
        }

        private static async Task<TestClient> ListenAsync(ChannelEngine engine)
        {
            var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
            foreach (var topic in Topics)
            {
                await SubscribeAsync(client, topic, Timeout);
            }
            return client;
        }

        private static KspSnapshot Snapshot(double ut) => new KspSnapshot { Ut = ut, Values = new Dictionary<string, object?>() };

        private sealed class TestCrashUplink : ISitrepUplink
        {
            private readonly bool _signalDelay;
            private IChannelPublisher? _lastCrash;
            private IChannelPublisher? _hasRecent;
            private IChannelPublisher? _ended;

            public TestCrashUplink(bool signalDelay = true) => _signalDelay = signalDelay;

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "crash-news-saved-test",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    Channel(CrashTopics.LastCrashTopic, SampleKind.Event),
                    Channel(CrashTopics.HasRecentTopic, SampleKind.Discrete),
                    Channel(FlightTopics.EndedTopic, SampleKind.Event),
                },
            };

            private static ChannelDeclaration Channel(string topic, SampleKind kind) => new ChannelDeclaration
            {
                Kind = kind,
                Topic = topic,
                Delivery = Delivery.ReliableOrdered,
                Delay = DelayRole.Delayed,
                Emission = new EmissionPolicy(keyframeIntervalUt: 3600, quantum: EmissionQuantum.Absolute(0)),
            };

            public void Register(IUplinkHost host)
            {
                _lastCrash = host.Publisher(CrashTopics.LastCrashTopic);
                _hasRecent = host.Publisher(CrashTopics.HasRecentTopic);
                _ended = host.Publisher(FlightTopics.EndedTopic);
                if (_signalDelay)
                {
                    host.SetSignalDelaySource(_ => new CommsDelay { OneWaySeconds = Delay, Source = CommsDelaySource.SignalDelay });
                }
            }

            /// <param name="saidBy">The craft whose own link the record is sent over, or null for the one flown.</param>
            public void Crash(double ut, string? saidBy = null)
            {
                var record = new Dictionary<string, object?> { ["vesselName"] = "Lost Probe", ["ut"] = ut };
                if (saidBy == null)
                {
                    _lastCrash!.Publish(record, ut);
                }
                else
                {
                    ((ICraftSaidPublisher)_lastCrash!).PublishSaidBy(saidBy, record, ut);
                }
                _hasRecent!.Publish(CrashPayload.ToWire(new CrashRecent { Recent = true }), ut);
                _ended!.Publish(new FlightEnded { Reason = FlightEndReason.Destroyed }, ut);
            }
        }
    }
}
