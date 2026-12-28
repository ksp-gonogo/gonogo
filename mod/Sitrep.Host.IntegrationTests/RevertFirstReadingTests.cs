using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Core;
using Sitrep.Core.StoreAndForward;
using Sitrep.Host;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A revert to launch loads a save made before the craft had been read. The
    /// reading taken just after that save is what stood there, and every screen
    /// is owed it while the game is still loading.
    /// </summary>
    public class RevertFirstReadingTests
    {
        private static readonly System.TimeSpan Timeout = TestBudgets.Op;
        private const string CraftTopic = "revert-test.craft";
        private const string LinkTopic = "revert-test.link";
        private const double Launch = 1000.0;
        private const double Tick = 0.02;

        [Fact]
        public async Task AScreenOpenedAfterTheLaunchIsSentTheCraftAtTheInstantRevertedTo()
        {
            using var engine = NewEngine();
            try
            {
                Launched(engine);
                Fly(engine, Launch + 10.0);
                await using var screen = await Screen(engine, CraftTopic);

                var whileLoading = await Revert(engine, screen, "launch", Launch);

                Assert.Contains((CraftTopic, Launch), whileLoading);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>The game saves the reverted flight again a third of a second into it, so each revert goes back to a later instant.</summary>
        [Fact]
        public async Task ASecondRevertSendsTheCraftAtItsOwnLaterInstant()
        {
            using var engine = NewEngine();
            try
            {
                await using var screen = await Screen(engine, CraftTopic);
                Launched(engine);
                Fly(engine, Launch + 10.0);
                await Revert(engine, screen, "launch", Launch);
                const double resaved = Launch + 0.32;
                engine.NoteSaved(new DeliverySnapshot(), null, resaved, token: "launch-again");
                engine.SetGameState(GamePhase.Ready, "FLIGHT");
                Fly(engine, Launch + 1.02);
                Fly(engine, Launch + 10.0);

                var whileLoading = await Revert(engine, screen, "launch-again", resaved);

                Assert.Contains((CraftTopic, resaved), whileLoading);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>A reading that first exists some seconds into the flight, as a signal path does once the game has measured it.</summary>
        [Fact]
        public async Task AReadingFirstTakenAFewSecondsAfterTheLaunchSaveIsSentAtARevert()
        {
            using var engine = NewEngine();
            try
            {
                await using var screen = await Screen(engine, LinkTopic);
                Launched(engine);
                Fly(engine, Launch + 2.0, link: true);
                Fly(engine, Launch + 10.0, link: true);

                var whileLoading = await Revert(engine, screen, "launch", Launch);

                Assert.Contains((LinkTopic, Launch), whileLoading);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task AReadingFirstTakenLongAfterTheSaveIsNotStatedAsStandingAtIt()
        {
            using var engine = NewEngine();
            try
            {
                await using var screen = await Screen(engine, LinkTopic);
                Launched(engine);
                Fly(engine, Launch + 6.0, link: true);

                var whileLoading = await Revert(engine, screen, "launch", Launch);

                Assert.Empty(whileLoading);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>A save made in flight holds a craft already read, and the history up to it is what stands there.</summary>
        [Fact]
        public async Task ASaveMadeAfterTheCraftWasReadIsOwedNothing()
        {
            using var engine = NewEngine();
            try
            {
                Launched(engine);
                Fly(engine, Launch + 2.0);
                engine.NoteSaved(new DeliverySnapshot(), null, Launch + 2.0, token: "quicksave");
                Fly(engine, Launch + 3.0, link: true);
                await using var screen = await Screen(engine, LinkTopic);

                var whileLoading = await Revert(engine, screen, "quicksave", Launch + 2.0);

                Assert.Empty(whileLoading);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task ADistantScreenIsSentTheOwedReadingOnlyOneDelayAfterTheInstantRevertedTo()
        {
            using var engine = NewEngine(delaySeconds: 3.0);
            try
            {
                await using var screen = await Screen(engine, CraftTopic);
                Launched(engine);
                for (var ut = Launch + 1.0; ut <= Launch + 10.0; ut += 1.0)
                {
                    Fly(engine, ut);
                }

                var whileLoading = await Revert(engine, screen, "launch", Launch);
                Assert.Empty(whileLoading);

                TickAndWaitForOutboxes(engine, Launch + 3.0, Snapshot(Launch + 3.0, craft: false, link: false), Timeout);
                var arrived = await DrainAllStreamDataAsync(screen, TestBudgets.Quiet);
                Assert.Contains(arrived, frame => frame.Meta.ValidAt == Launch && frame.Meta.DeliveredAt == Launch + 3.0);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>The editor hands over no flight save, so only the clock going back tells of the revert.</summary>
        [Fact]
        public async Task ARevertToTheEditorIsSentNoCraft()
        {
            using var engine = NewEngine();
            try
            {
                await using var screen = await Screen(engine, CraftTopic);
                Launched(engine);
                Fly(engine, Launch + 10.0);
                await DrainAllStreamDataAsync(screen, TestBudgets.Quiet);

                engine.SetGameState(GamePhase.Loading, "EDITOR");
                engine.NoteLoadStarted();
                engine.NoteLoadAbandoned();
                for (var i = 0; i < 3; i++)
                {
                    TickAndWaitForOutboxes(engine, Launch, Snapshot(Launch, craft: false, link: false), Timeout);
                }

                var frames = await DrainAllStreamDataAsync(screen, TestBudgets.Quiet);
                Assert.Equal(Launch, engine.LastTimelineResetUtForTests);
                Assert.DoesNotContain(frames, frame => JsonSerializer.Serialize(frame.Payload) != "null");
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task AReadingLargerThanTheKeptReadingsMayHoldIsNotKept()
        {
            using var engine = NewEngine();
            try
            {
                await using var screen = await Screen(engine, LinkTopic);
                await SubscribeAsync(screen, CraftTopic, Timeout);
                Launched(engine);
                var huge = Snapshot(Launch + 1.0, craft: true, link: false);
                huge.Values["link"] = new string('x', (int)ChannelEngine.OwedFirstCapBytes);
                TickAndWaitForOutboxes(engine, Launch + 1.0, huge, Timeout);

                var whileLoading = await Revert(engine, screen, "launch", Launch);

                Assert.Equal(new[] { (CraftTopic, Launch) }, whileLoading);
            }
            finally
            {
                engine.Stop();
            }
        }

        private static ChannelEngine NewEngine(double delaySeconds = 0)
        {
            var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: delaySeconds);
            engine.RegisterUplink(new CraftUplink());
            engine.Start();
            return engine;
        }

        private static async Task<TestClient> Screen(ChannelEngine engine, string topic)
        {
            var screen = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
            await SubscribeAsync(screen, topic, Timeout);
            return screen;
        }

        private static void Launched(ChannelEngine engine)
        {
            engine.SetGameState(GamePhase.Ready, "FLIGHT");
            TickAndWaitForOutboxes(engine, Launch, Snapshot(Launch, craft: false, link: false), Timeout);
            engine.NoteSaved(new DeliverySnapshot(), null, Launch, token: "launch");
            Fly(engine, Launch + Tick);
        }

        private static void Fly(ChannelEngine engine, double ut, bool link = false) =>
            TickAndWaitForOutboxes(engine, ut, Snapshot(ut, craft: true, link), Timeout);

        /// <summary>Loads the named save and returns what the screen was sent before the game had finished loading.</summary>
        private static async Task<List<(string, double)>> Revert(ChannelEngine engine, TestClient screen, string token, double savedUt)
        {
            await DrainAllStreamDataAsync(screen, TestBudgets.Quiet);
            engine.SetGameState(GamePhase.Loading, "FLIGHT");
            engine.NoteLoadStarted();
            engine.NoteGameLoaded(new DeliverySnapshot(), savedUt: savedUt, token: token);
            for (var i = 0; i < 3; i++)
            {
                TickAndWaitForOutboxes(engine, savedUt, Snapshot(savedUt, craft: false, link: false), Timeout);
            }
            // A rewind that kept history, not a fresh timeline.
            Assert.Equal(savedUt, engine.LastTimelineResetUtForTests);
            // Only what each Topic was left showing: a reading followed by an absence leaves nothing on screen.
            return (await DrainAllStreamDataAsync(screen, TestBudgets.Quiet))
                .GroupBy(frame => frame.Topic)
                .Select(frames => frames.Last())
                .Where(frame => JsonSerializer.Serialize(frame.Payload) != "null")
                .Select(frame => (frame.Topic, frame.Meta.ValidAt))
                .ToList();
        }

        private static KspSnapshot Snapshot(double ut, bool craft, bool link)
        {
            var values = new Dictionary<string, object?>();
            if (craft)
            {
                values["vessel"] = new Dictionary<string, object?>
                {
                    ["identity"] = new Dictionary<string, object?> { ["id"] = "aaaaaaaa-0000-0000-0000-000000000000", ["name"] = "LFV-1b" },
                };
                values["craft"] = "LFV-1b";
            }
            if (link)
            {
                values["link"] = "connected";
            }
            return new KspSnapshot { Ut = ut, Values = values };
        }

        private sealed class CraftUplink : ISitrepUplink
        {
            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "revert-test",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration> { Declare(CraftTopic), Declare(LinkTopic) },
            };

            public void Register(IUplinkHost host)
            {
                host.AddChannelSource(CraftTopic, snapshot => Value(snapshot, "craft"));
                host.AddChannelSource(LinkTopic, snapshot => Value(snapshot, "link"));
            }

            private static object? Value(KspSnapshot? snapshot, string key) =>
                snapshot != null && snapshot.Values.TryGetValue(key, out var value) ? value : null;

            private static ChannelDeclaration Declare(string topic) => new ChannelDeclaration
            {
                Kind = SampleKind.Continuous,
                Topic = topic,
                Delivery = Delivery.LossyLatest,
                Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                Delay = DelayRole.Delayed,
                Recordable = true,
                AbsenceIsData = true,
            };
        }
    }
}
