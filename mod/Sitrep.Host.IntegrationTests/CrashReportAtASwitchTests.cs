using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Core.StoreAndForward;
using Sitrep.Host;
using Sitrep.Host.Comms;
using Sitrep.Host.Crash;
using Sitrep.Host.Flight;
using Sitrep.Host.Recovery;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;
using StreamData = Sitrep.Contract.StreamData<object?>;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// The game moves to another craft as the flown one is lost, while the report of
    /// the loss is still on its way. The report is a record of what happened, so a
    /// switch takes nothing back: each centre hears it when its signal arrives, and
    /// hears nothing on its topics before that.
    /// </summary>
    public class CrashReportAtASwitchTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;
        private const double Delay = 100.0;
        private const string First = "aaaaaaaa-0000-0000-0000-000000000000";
        private const string Second = "bbbbbbbb-0000-0000-0000-000000000000";
        private const string Third = "cccccccc-0000-0000-0000-000000000000";
        private const string Token = "own-save";

        private static readonly string[] CrashTopicsSent = { CrashTopics.LastCrashTopic, CrashTopics.HasRecentTopic, FlightTopics.EndedTopic };

        [Fact]
        public async Task TwoReportsStillOnTheirWayArriveWhenTheGameHasMovedOnTwice()
        {
            using var engine = Start(out var crashes);
            await using var client = await ListenAsync(engine, CrashTopicsSent);

            FlyThroughBothCrashes(engine, crashes, until: 1060.0);
            Assert.Empty(await FramesAsync(engine, client, CrashTopicsSent));

            Run(engine, 1061.0, 1250.0, Third);
            AssertBothHeard(await FramesAsync(engine, client, CrashTopicsSent));
        }

        [Fact]
        public async Task AScreenOpenedAfterTheReportsArrivedIsGivenTheLastOne()
        {
            using var engine = Start(out var crashes);
            await using var first = await ListenAsync(engine, CrashTopicsSent);
            FlyThroughBothCrashes(engine, crashes, until: 1250.0);

            await using var late = await ListenAsync(engine, CrashTopicsSent);
            Run(engine, 1251.0, 1252.0, Third);

            Assert.Equal(
                CrashTopicsSent.OrderBy(t => t).Select(t => (t, 1020.0)),
                (await FramesAsync(engine, late, CrashTopicsSent)).OrderBy(f => f.Topic).Select(f => (f.Topic, f.Meta.ValidAt)));
        }

        /// <summary>A report that has been heard stays heard when the player moves to another craft afterwards.</summary>
        [Fact]
        public async Task ASwitchAfterTheReportHasArrivedLeavesItStanding()
        {
            using var engine = Start(out var crashes);
            await using var client = await ListenAsync(engine, CrashTopicsSent);
            Run(engine, 1000.0, 1010.0, First);
            crashes.Crash(1010.0);
            Run(engine, 1011.0, 1150.0, First);
            await FramesAsync(engine, client, CrashTopicsSent);

            Run(engine, 1151.0, 1300.0, Second);
            Assert.Empty(await FramesAsync(engine, client, CrashTopicsSent));
        }

        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task ASaveMadeAfterTheSwitchStillBringsTheReportsHomeOnce(bool restart)
        {
            using var flown = Start(out var crashes);
            await using var flownClient = await ListenAsync(flown, CrashTopicsSent);
            FlyThroughBothCrashes(flown, crashes, until: 1040.0);
            var saved = DeliverySnapshotCodec.Decode(DeliverySnapshotCodec.Encode(flown.DeliverySnapshotNow()))!;
            flown.NoteSaved(saved, null, 1040.0, token: Token);

            using var restarted = restart ? Start(out _) : null;
            await using var restartedClient = restarted == null ? null : await ListenAsync(restarted, CrashTopicsSent);
            var engine = restarted ?? flown;
            if (!restart)
            {
                Run(engine, 1041.0, 1050.0, Third);
                engine.NoteLoadStarted();
            }
            engine.NoteGameLoaded(saved, savedUt: 1040.0, token: Token);
            Run(engine, 1040.0, 1250.0, Third);

            AssertBothHeard(await FramesAsync(engine, restartedClient ?? flownClient, CrashTopicsSent));
        }

        [Fact]
        public async Task AQuickloadToBeforeTheCrashMeansItsReportNeverArrives()
        {
            using var engine = Start(out var crashes);
            await using var client = await ListenAsync(engine, CrashTopicsSent);
            Run(engine, 1000.0, 1005.0, First);
            var saved = engine.DeliverySnapshotNow();
            engine.NoteSaved(saved, null, 1005.0, token: Token);
            Run(engine, 1006.0, 1010.0, First);
            crashes.Crash(1010.0);
            Run(engine, 1011.0, 1030.0, Second);

            engine.NoteLoadStarted();
            engine.NoteGameLoaded(saved, savedUt: 1005.0, token: Token);
            Run(engine, 1005.0, 1250.0, First);

            Assert.DoesNotContain(await FramesAsync(engine, client, CrashTopicsSent), f => f.Payload != null);
        }

        /// <summary>A recovery is the home command's own news, and no craft on screen changes it.</summary>
        [Fact]
        public async Task ASwitchLeavesTheLastRecoveryStanding()
        {
            var topics = new[] { RecoveryTopics.LastSummaryTopic, RecoveryTopics.HasRecentTopic };
            var recoveries = new RecoveryTestUplink();
            using var engine = Start(out _, recoveries);
            await using var client = await ListenAsync(engine, topics);
            Run(engine, 1000.0, 1010.0, First);
            recoveries.Recover(1010.0);
            Run(engine, 1011.0, 1015.0, First);
            Assert.Equal(topics.OrderBy(t => t), (await FramesAsync(engine, client, topics)).Select(f => f.Topic).OrderBy(t => t));

            Run(engine, 1016.0, 1250.0, Second);
            Assert.Empty(await FramesAsync(engine, client, topics));
        }

        /// <summary>The first craft is lost at 1010 and the second at 1020, and the game moves on a second after each.</summary>
        private static void FlyThroughBothCrashes(ChannelEngine engine, CrashNewsSavedTests.TestCrashUplink crashes, double until)
        {
            Run(engine, 1000.0, 1010.0, First);
            crashes.Crash(1010.0);
            Run(engine, 1011.0, 1020.0, Second);
            crashes.Crash(1020.0);
            Run(engine, 1021.0, until, Third);
        }

        private static void AssertBothHeard(IReadOnlyList<StreamData> frames)
        {
            foreach (var topic in CrashTopicsSent)
            {
                var ofTopic = frames.Where(f => f.Topic == topic).ToList();
                Assert.DoesNotContain(ofTopic, f => f.Payload == null);
                Assert.Equal(
                    new[] { (1010.0, 1010.0 + Delay), (1020.0, 1020.0 + Delay) },
                    ofTopic.Select(f => (f.Meta.ValidAt, f.Meta.DeliveredAt)));
            }
        }

        private static ChannelEngine Start(out CrashNewsSavedTests.TestCrashUplink crashes, ISitrepUplink? other = null)
        {
            var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            crashes = new CrashNewsSavedTests.TestCrashUplink();
            engine.RegisterUplink(crashes);
            if (other != null)
            {
                engine.RegisterUplink(other);
            }
            engine.Start();
            return engine;
        }

        private static async Task<TestClient> ListenAsync(ChannelEngine engine, IEnumerable<string> topics)
        {
            var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
            foreach (var topic in topics)
            {
                await SubscribeAsync(client, topic, Timeout);
            }
            return client;
        }

        private static async Task<List<StreamData>> FramesAsync(ChannelEngine engine, TestClient client, string[] topics) =>
            (await DrainAllStreamDataAsync(engine, client)).Where(f => topics.Contains(f.Topic)).ToList();

        private static void Run(ChannelEngine engine, double from, double to, string vessel)
        {
            for (var ut = from; ut <= to; ut += 1.0)
            {
                var snapshot = new KspSnapshot
                {
                    Ut = ut,
                    Values = new Dictionary<string, object?>
                    {
                        ["vessel"] = new Dictionary<string, object?>
                        {
                            ["identity"] = new Dictionary<string, object?> { ["id"] = vessel, ["name"] = vessel },
                        },
                    },
                };
                TickAndWaitForOutboxes(engine, ut, snapshot, Timeout);
            }
        }

        private sealed class RecoveryTestUplink : ISitrepUplink
        {
            private IChannelPublisher? _summary;
            private IChannelPublisher? _hasRecent;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "recovery-at-a-switch-test",
                Version = "1.0.0",
                Channels = RecoveryChannels.Declarations(),
            };

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public void Register(IUplinkHost host)
            {
                _summary = host.Publisher(RecoveryTopics.LastSummaryTopic);
                _hasRecent = host.Publisher(RecoveryTopics.HasRecentTopic);
            }

            public void Recover(double ut)
            {
                _summary!.Publish(new Dictionary<string, object?> { ["vesselName"] = "Home Again" }, ut);
                _hasRecent!.Publish(new Dictionary<string, object?> { ["recent"] = true }, ut);
            }
        }
    }
}
