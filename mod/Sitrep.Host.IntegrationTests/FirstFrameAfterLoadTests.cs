using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Host;
using Xunit;
using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// What a subscriber receives on a topic after a timeline reset. A load drops
    /// the clock while the game is still building its scene, so a reading taken
    /// then describes nothing, and what the archive retained was written before
    /// the load.
    /// </summary>
    public class FirstFrameAfterLoadTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;
        private static readonly TimeSpan Quiet = TestBudgets.Quiet;

        [Fact]
        public async Task ASampledChannelsFirstFrameAfterALoadIsReadFromTheLoadedWorld()
        {
            using var engine = NewEngine(out _);
            try
            {
                await using var client = await Subscribed(engine, LoadWorldUplink.Sampled);
                await PlayUntilTheLoad(engine, client);

                engine.SetGameState(GamePhase.Loading, "FLIGHT");
                Tick(engine, 2.0, value: null);
                Tick(engine, 2.1, value: null);
                Assert.Empty(await DrainAllStreamDataAsync(client, Quiet));

                engine.SetGameState(GamePhase.Ready, "FLIGHT");
                Tick(engine, 2.2, value: "saved");

                var frames = await DrainAllStreamDataAsync(client, Quiet);
                var frame = Assert.Single(frames);
                Assert.Equal("saved", frame.Payload);
                Assert.Equal(1, frame.Meta.TimelineEpoch);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>
        /// A revert to the editor: the load is marked, the clock goes back, and the
        /// reset comes only when the editor stands. The ticks in between belong to
        /// the timeline the reset starts, so nothing of them goes out under the old epoch.
        /// </summary>
        [Fact]
        public async Task NothingOfTheLoadedWorldGoesOutUnderTheOldEpochWhileAMarkedLoadsResetIsOwed()
        {
            using var engine = NewEngine(out var uplink);
            try
            {
                await using var client = await Subscribed(engine, LoadWorldUplink.Sampled);
                await SubscribeAsync(client, LoadWorldUplink.Pushed, Timeout);
                await PlayUntilTheLoad(engine, client);

                engine.NoteLoadStarted();
                engine.SetGameState(GamePhase.Loading, "EDITOR");
                Tick(engine, 2.0, value: "editor");
                uplink.Push("editor", 2.0);
                Tick(engine, 2.0, value: "editor");
                Assert.Empty(await DrainAllStreamDataAsync(client, Quiet));

                engine.NoteLoadAbandoned();
                Tick(engine, 1.5, value: "editor");
                engine.SetGameState(GamePhase.Ready, "EDITOR");
                Tick(engine, 1.5, value: "editor");
                Tick(engine, 1.5, value: "editor");

                var frames = await DrainAllStreamDataAsync(client, Quiet);
                Assert.All(frames, frame => Assert.Equal(1, frame.Meta.TimelineEpoch));
                Assert.All(frames, frame => Assert.Equal(1.5, frame.Meta.ValidAt));
                Assert.All(frames, frame => Assert.Equal("editor", frame.Payload));
                Assert.Contains(frames, frame => frame.Topic == LoadWorldUplink.Sampled);
                Assert.Contains(frames, frame => frame.Topic == LoadWorldUplink.Pushed);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>What a push said while the reset was owed goes out when the game passes the old clock and no reset comes.</summary>
        [Fact]
        public async Task APushHeldForAResetThatNeverComesGoesOutWhenTheLoadEnds()
        {
            using var engine = NewEngine(out var uplink);
            try
            {
                await using var client = await Subscribed(engine, LoadWorldUplink.Pushed);
                await PlayUntilTheLoad(engine, client);

                engine.NoteLoadStarted();
                engine.SetGameState(GamePhase.Loading, "FLIGHT");
                Tick(engine, 2.0, value: null);
                uplink.Push("loaded", 2.0);
                Tick(engine, 2.0, value: null);
                Assert.Empty(await DrainAllStreamDataAsync(client, Quiet));
                engine.SetGameState(GamePhase.Ready, "FLIGHT");
                Tick(engine, 50.0, value: null);
                Tick(engine, 51.0, value: null);

                Assert.Equal("loaded", Assert.Single(await DrainAllStreamDataAsync(client, Quiet)).Payload);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task ASampledChannelsRealNullStillGoesOutOnceTheWorldStands()
        {
            using var engine = NewEngine(out _);
            try
            {
                await using var client = await Subscribed(engine, LoadWorldUplink.Sampled);
                await PlayUntilTheLoad(engine, client);

                engine.SetGameState(GamePhase.Loading, "FLIGHT");
                Tick(engine, 2.0, value: null);
                engine.SetGameState(GamePhase.Ready, "FLIGHT");
                Tick(engine, 2.2, value: null);

                var frame = Assert.Single(await DrainAllStreamDataAsync(client, Quiet));
                Assert.Null(frame.Payload);
                Assert.Equal(1, frame.Meta.TimelineEpoch);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task AQuietPushedChannelGetsItsSurvivingValueOnlyOnceTheWorldStands()
        {
            using var engine = NewEngine(out var uplink);
            try
            {
                await using var client = await Subscribed(engine, LoadWorldUplink.Pushed);
                uplink.Push("survivor", 1.0);
                await PlayUntilTheLoad(engine, client);

                engine.SetGameState(GamePhase.Loading, "FLIGHT");
                Tick(engine, 2.0, value: null);
                Tick(engine, 2.1, value: null);
                Assert.Empty(await DrainAllStreamDataAsync(client, Quiet));

                engine.SetGameState(GamePhase.Ready, "FLIGHT");
                Tick(engine, 2.2, value: "saved");
                Tick(engine, 2.3, value: "saved");

                var frame = Assert.Single(await DrainAllStreamDataAsync(client, Quiet));
                Assert.Equal("survivor", frame.Payload);
                Assert.Equal(1, frame.Meta.TimelineEpoch);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task APushedChannelThatReadsTheLoadedWorldIsNotPrecededByItsRetainedValue()
        {
            using var engine = NewEngine(out var uplink);
            try
            {
                await using var client = await Subscribed(engine, LoadWorldUplink.Pushed);
                uplink.Push("survivor", 1.0);
                await PlayUntilTheLoad(engine, client);

                engine.SetGameState(GamePhase.Loading, "FLIGHT");
                Tick(engine, 2.0, value: null);
                engine.SetGameState(GamePhase.Ready, "FLIGHT");
                Tick(engine, 2.2, value: "saved");
                uplink.Push("loaded", 2.2);
                Tick(engine, 2.3, value: "saved");

                var frame = Assert.Single(await DrainAllStreamDataAsync(client, Quiet));
                Assert.Equal("loaded", frame.Payload);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task OnlyTheLastValuePushedDuringTheLoadGoesOutAndOnlyOnceTheWorldStands()
        {
            using var engine = NewEngine(out var uplink);
            try
            {
                await using var client = await Subscribed(engine, LoadWorldUplink.Pushed);
                uplink.Push("survivor", 1.0);
                await PlayUntilTheLoad(engine, client);

                engine.SetGameState(GamePhase.Loading, "FLIGHT");
                Tick(engine, 2.0, value: null);
                uplink.Push("half built", 2.0);
                uplink.Push("built", 2.0);
                Tick(engine, 2.1, value: null);
                Assert.Empty(await DrainAllStreamDataAsync(client, Quiet));

                engine.SetGameState(GamePhase.Ready, "FLIGHT");
                Tick(engine, 2.2, value: "saved");
                Tick(engine, 2.3, value: "saved");

                var frame = Assert.Single(await DrainAllStreamDataAsync(client, Quiet));
                Assert.Equal("built", frame.Payload);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task AnEventPushedDuringTheLoadIsNotHeld()
        {
            using var engine = NewEngine(out var uplink);
            try
            {
                await using var client = await Subscribed(engine, LoadWorldUplink.Notice);
                await PlayUntilTheLoad(engine, client);

                engine.SetGameState(GamePhase.Loading, "FLIGHT");
                Tick(engine, 2.0, value: null);
                uplink.PushNotice("mid load", 2.0);
                Tick(engine, 2.1, value: null);

                var frame = Assert.Single(await DrainAllStreamDataAsync(client, Quiet));
                Assert.Equal("mid load", frame.Payload);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task ASampledChannelIsNotSentItsRetainedValueWhenTheClockGoesBackWithNoLoad()
        {
            using var engine = NewEngine(out _);
            try
            {
                await using var client = await Subscribed(engine, LoadWorldUplink.Sampled);
                await PlayUntilTheLoad(engine, client);

                Tick(engine, 2.0, value: "rewound");

                var frame = Assert.Single(await DrainAllStreamDataAsync(client, Quiet));
                Assert.Equal("rewound", frame.Payload);
                Assert.Equal(1, frame.Meta.TimelineEpoch);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task WithADelayAboveZeroASampledChannelIsServedWhatWasHeardAtTheSaveBeforeTheLoadedWorldsFrameArrives()
        {
            using var engine = NewEngine(out _, delaySeconds: 1);
            try
            {
                await using var client = await Subscribed(engine, LoadWorldUplink.Sampled);
                Tick(engine, 0.5, value: "before the save");
                Tick(engine, 1.0, value: "at the save");
                Tick(engine, 5.0, value: "abandoned");
                await DrainAllStreamDataAsync(client, Quiet);

                engine.SetGameState(GamePhase.Loading, "FLIGHT");
                Tick(engine, 2.0, value: null);
                engine.SetGameState(GamePhase.Ready, "FLIGHT");
                Tick(engine, 2.1, value: "loaded world");
                Tick(engine, 2.2, value: "loaded world");

                var heard = Assert.Single(await DrainAllStreamDataAsync(client, Quiet));
                Assert.Equal("at the save", heard.Payload);
                Assert.Equal(1, heard.Meta.TimelineEpoch);

                Tick(engine, 4.0, value: "loaded world");
                var later = await DrainAllStreamDataAsync(client, Quiet);
                Assert.Contains(later, f => (string?)f.Payload == "loaded world" && f.Meta.TimelineEpoch == 1);
                Assert.DoesNotContain(later, f => (string?)f.Payload == "abandoned");
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>
        /// A screen that starts reading a topic after a load is sent what survived
        /// the load as a reading of the timeline the load began. A screen refuses a
        /// reading of an older timeline, so under the epoch it was made in a topic
        /// that speaks only on change would stay blank until it next changed.
        /// </summary>
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task AScreenThatSubscribesAfterALoadIsSentWhatSurvivedItUnderTheNewEpoch(bool whileLoading)
        {
            using var engine = NewEngine(out var uplink);
            try
            {
                await using var other = await Subscribed(engine, LoadWorldUplink.Pushed);
                uplink.Push("survivor", 1.0);
                await PlayUntilTheLoad(engine, other);

                engine.SetGameState(GamePhase.Loading, "FLIGHT");
                Tick(engine, 2.0, value: null);
                await using var late = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                if (whileLoading)
                {
                    await AskFor(late, LoadWorldUplink.Pushed);
                }
                Tick(engine, 2.1, value: null);
                engine.SetGameState(GamePhase.Ready, "FLIGHT");
                Tick(engine, 2.2, value: "saved");
                Tick(engine, 2.3, value: "saved");
                if (!whileLoading)
                {
                    await AskFor(late, LoadWorldUplink.Pushed);
                }
                Tick(engine, 2.4, value: "saved");

                var frames = await DrainAllStreamDataAsync(late, Quiet);
                Assert.NotEmpty(frames);
                Assert.All(frames, frame =>
                {
                    Assert.Equal("survivor", frame.Payload);
                    Assert.Equal(1, frame.Meta.TimelineEpoch);
                });
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>
        /// A load to before the history the archive still holds leaves a topic's
        /// first value as the only one from before the load. When later values
        /// said before the save were dropped, it is not what was current at the
        /// save, so a screen that subscribes is not sent it, and is sent what the
        /// topic says next. When nothing else had been said by the save it was
        /// current, and the screen is sent it.
        /// </summary>
        [Theory]
        [InlineData(1002.0, false)]
        [InlineData(2.0, true)]
        public async Task AScreenThatSubscribesAfterALoadIntoDroppedHistoryIsSentTheFirstValueOnlyIfItWasCurrent(double savedAt, bool wasCurrent)
        {
            using var engine = NewEngine(out var uplink);
            try
            {
                await using var other = await Subscribed(engine, LoadWorldUplink.Pushed);
                uplink.Push("first", 1.0);
                Tick(engine, 1.0, value: "first");
                for (var ut = 5.0; ut <= 4000.0; ut += 5.0)
                {
                    Tick(engine, ut, value: "abandoned");
                    uplink.Push("abandoned " + ut, ut);
                }
                Tick(engine, 4001.0, value: "abandoned");
                await DrainAllStreamDataAsync(other, Quiet);

                engine.SetGameState(GamePhase.Loading, "FLIGHT");
                Tick(engine, savedAt, value: null);
                Tick(engine, savedAt + 0.1, value: null);
                engine.SetGameState(GamePhase.Ready, "FLIGHT");
                Tick(engine, savedAt + 0.2, value: "saved");
                Tick(engine, savedAt + 0.3, value: "saved");
                await using var late = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await AskFor(late, LoadWorldUplink.Pushed);
                Tick(engine, savedAt + 0.4, value: "saved");
                var onSubscribing = await DrainAllStreamDataAsync(late, Quiet);
                Assert.Equal(wasCurrent, onSubscribing.Count > 0);
                Assert.All(onSubscribing, frame =>
                {
                    Assert.Equal("first", frame.Payload);
                    Assert.Equal(1, frame.Meta.TimelineEpoch);
                });

                uplink.Push("said again", savedAt + 0.5);
                Tick(engine, savedAt + 0.5, value: "saved");
                var said = Assert.Single(await DrainAllStreamDataAsync(late, Quiet));
                Assert.Equal("said again", said.Payload);
                Assert.Equal(1, said.Meta.TimelineEpoch);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>
        /// With a delay above zero, a value sent before the save and still on its
        /// way at the save reaches a screen when its own delay is up, on the
        /// timeline the load began. It is not sent early with what the load
        /// re-sends, to a screen that read the topic throughout or to one that
        /// starts after the load.
        /// </summary>
        [Fact]
        public async Task WithADelayAboveZeroAValueStillOnItsWayAtTheSaveArrivesAfterItsOwnDelay()
        {
            using var engine = NewEngine(out var uplink, delaySeconds: 5);
            try
            {
                await using var throughout = await Subscribed(engine, LoadWorldUplink.Pushed);
                Tick(engine, 1.0, value: "played");
                uplink.Push("heard by the save", 1.0);
                Tick(engine, 9.0, value: "played");
                uplink.Push("on its way at the save", 9.0);
                Tick(engine, 15.0, value: "abandoned");
                uplink.Push("abandoned", 15.0);
                Tick(engine, 25.0, value: "abandoned");
                await DrainAllStreamDataAsync(throughout, Quiet);

                engine.SetGameState(GamePhase.Loading, "FLIGHT");
                Tick(engine, 10.0, value: null);
                Tick(engine, 10.1, value: null);
                engine.SetGameState(GamePhase.Ready, "FLIGHT");
                Tick(engine, 10.2, value: "saved");
                Tick(engine, 10.3, value: "saved");
                await using var late = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await AskFor(late, LoadWorldUplink.Pushed);
                Tick(engine, 13.9, value: "saved");

                foreach (var screen in new[] { throughout, late })
                {
                    var early = await DrainAllStreamDataAsync(screen, Quiet);
                    Assert.NotEmpty(early);
                    Assert.All(early, frame =>
                    {
                        Assert.Equal("heard by the save", frame.Payload);
                        Assert.Equal(1.0, frame.Meta.ValidAt);
                        Assert.Equal(1, frame.Meta.TimelineEpoch);
                    });
                }

                Tick(engine, 14.1, value: "saved");

                foreach (var screen in new[] { throughout, late })
                {
                    var arrived = Assert.Single(await DrainAllStreamDataAsync(screen, Quiet));
                    Assert.Equal("on its way at the save", arrived.Payload);
                    Assert.Equal(9.0, arrived.Meta.ValidAt);
                    Assert.Equal(1, arrived.Meta.TimelineEpoch);
                }
            }
            finally
            {
                engine.Stop();
            }
        }

        private static ChannelEngine NewEngine(out LoadWorldUplink uplink, double delaySeconds = 0)
        {
            var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: delaySeconds);
            uplink = new LoadWorldUplink();
            engine.RegisterUplink(uplink);
            engine.Start();
            return engine;
        }

        private static async Task<TestClient> Subscribed(ChannelEngine engine, string topic)
        {
            var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
            await SubscribeAsync(client, topic, Timeout);
            return client;
        }

        /// <summary>Subscribes without reading the answer, so the reading sent with it is still there to be read.</summary>
        private static Task AskFor(TestClient client, string topic) =>
            client.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = topic }));

        private static async Task PlayUntilTheLoad(ChannelEngine engine, TestClient client)
        {
            Tick(engine, 1.0, value: "before the save");
            Tick(engine, 5.0, value: "abandoned");
            await DrainAllStreamDataAsync(client, Quiet);
        }

        private static void Tick(ChannelEngine engine, double ut, string? value)
        {
            var values = new Dictionary<string, object?>();
            if (value != null)
            {
                values[LoadWorldUplink.SnapshotKey] = value;
            }
            engine.TickAndWait(ut, new KspSnapshot { Ut = ut, Values = values }, Timeout);
        }

        private sealed class LoadWorldUplink : ISitrepUplink
        {
            public const string SnapshotKey = "load-world";
            public const string Sampled = "load-world-test.sampled";
            public const string Pushed = "load-world-test.pushed";
            public const string Notice = "load-world-test.notice";

            private IChannelPublisher? _pushed;
            private IChannelPublisher? _notice;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "load-world-test",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    State(Sampled),
                    State(Pushed),
                    new ChannelDeclaration
                    {
                        Kind = SampleKind.Event,
                        Topic = Notice,
                        Delivery = Delivery.ReliableOrdered,
                        Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                    },
                },
            };

            private static ChannelDeclaration State(string topic) => new ChannelDeclaration
            {
                Kind = SampleKind.Discrete,
                Topic = topic,
                Delivery = Delivery.LossyLatest,
                Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
            };

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public void Register(IUplinkHost host)
            {
                host.AddChannelSource(Sampled, snapshot => snapshot != null && snapshot.Values.TryGetValue(SnapshotKey, out var value) ? value : null);
                _pushed = host.Publisher(Pushed);
                _notice = host.Publisher(Notice);
            }

            public void Push(object? value, double ut) => _pushed!.Publish(value, ut);

            public void PushNotice(object? value, double ut) => _notice!.Publish(value, ut);
        }
    }
}
