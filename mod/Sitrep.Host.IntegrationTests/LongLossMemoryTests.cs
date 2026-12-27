using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Text.Json;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Core;
using Sitrep.Host;
using Sitrep.Propagation.Contacts;
using Xunit;
using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A craft out of contact for ten minutes that goes on reporting twice a second.
    /// What is archived of it stays about the same size all through, and no screen
    /// reads anything different for it.
    /// </summary>
    public class LongLossMemoryTests
    {
        private const string Watched = "long-loss.watched";
        private const string Unwatched = "long-loss.unwatched";
        private const double Step = 0.5;
        private const double LostAt = 60;
        private const double BackAt = LostAt + 600;

        /// <summary>The most samples one topic may hold: what one prune interval lets by, and a returning screen's history at the unwatched rate.</summary>
        private const int Bound = 300;

        private static readonly string[] Archived =
        {
            Watched, Unwatched, Lane(Watched), Lane(Unwatched),
        };

        private static string Lane(string topic) => ChannelEngine.CraftLanePrefix + ScriptedContactGame.ActiveGuid + "." + topic;

        private static IReadOnlyList<ArchiveSample> Samples(ChannelEngine engine, string topic)
        {
            const BindingFlags hidden = BindingFlags.NonPublic | BindingFlags.Instance;
            var courier = typeof(ChannelEngine).GetField("_courier", hidden)!.GetValue(engine)!;
            var node = topic.StartsWith(ChannelEngine.CraftLanePrefix, StringComparison.Ordinal)
                ? ChannelEngine.FleetNodePrefix + ScriptedContactGame.ActiveGuid
                : ChannelEngine.NodeId;
            return ((Archive)courier.GetType().GetMethod("ArchiveFor", hidden)!.Invoke(courier, new object[] { node })!).Samples(topic);
        }

        /// <summary>Holds every archived topic to <see cref="Bound"/>, naming the one that is over it.</summary>
        private static void AssertBounded(ChannelEngine engine, double ut)
        {
            foreach (var topic in Archived)
            {
                var count = Samples(engine, topic).Count;
                Assert.True(count <= Bound, topic + " holds " + count + " samples at UT " + ut);
            }
        }

        private static async Task<ReckonedVantageWorld> StartAsync(ScriptedContactGame game, double linkFrom)
        {
            game.ActiveSeconds = 1;
            game.RelayConnected = false;
            game.FarLinkedToRelay = false;
            var world = await ReckonedVantageWorld.StartAsync(game, watchTelemetry: true, seatAboardActive: true, beforeStart: e => e.RegisterUplink(new Readings()));
            var plan = Plan(linkFrom);
            world.Engine.SetCentrePlans(_ => plan, () => 1);
            return world;
        }

        private static ContactPlan Plan(double linkFrom)
        {
            const double horizon = 100_000.0;
            var meters = 1.0 / ScriptedContactGame.LightFactor * PairPlan.SpeedOfLight;
            var pairs = new List<PairPlan>();
            foreach (var centre in new[] { ScriptedContactGame.Home, ScriptedContactGame.Far })
            {
                pairs.Add(new PairPlan(
                    ScriptedContactGame.Active, centre, horizon, new[] { new ContactWindow(linkFrom, null) },
                    0.0, 1000.0, Enumerable.Repeat(meters, 101).ToArray()));
            }
            return new ContactPlan(0.0, horizon, 1000.0, pairs, 0, 0);
        }

        private static void Fly(ReckonedVantageWorld world, double from, double until)
        {
            for (var ut = from; ut < until; ut += Step)
            {
                world.Tick(ut);
                if (ut % 30 == 0)
                {
                    AssertBounded(world.Engine, ut);
                }
            }
        }

        private static async Task<(double ValidAt, double DeliveredAt)> NextAsync(TestClient screen)
        {
            while (true)
            {
                using var doc = JsonDocument.Parse(await screen.ReceiveAsync(TestBudgets.Op));
                var root = doc.RootElement;
                if (root.GetProperty("type").GetString() != "stream-data" || root.GetProperty("topic").GetString() != Watched)
                {
                    continue;
                }
                var meta = root.GetProperty("meta");
                var validAt = meta.GetProperty("validAt").GetDouble();
                Assert.Equal(validAt, root.GetProperty("payload").GetDouble());
                return (validAt, meta.GetProperty("deliveredAt").GetDouble());
            }
        }

        /// <param name="carried">Whether what the craft records goes on reaching the command centres, as it does while only the game's own report says there is no link.</param>
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task TheArchiveStaysTheSameSizeThroughALossAndAfterIt(bool carried)
        {
            var game = new ScriptedContactGame();
            await using var world = await StartAsync(game, carried ? 0 : BackAt);
            var home = await world.SitDownAtAsync(ScriptedContactGame.Home, Watched);
            await using var _ = home.Client;
            if (carried)
            {
                game.ActiveLinkedToHomeSeconds = 1.0;
            }

            Fly(world, Step, LostAt);
            game.ActiveConnected = false;
            Fly(world, LostAt, BackAt);
            game.ActiveConnected = true;
            game.ActiveLinkedToHomeSeconds = 1.0;
            Fly(world, BackAt, BackAt + 300);
        }

        /// <summary>The home centre is shown nothing for the length of the loss, and then every reading there was, oldest first and each once.</summary>
        [Fact]
        public async Task TheGroundIsShownEveryReadingOnceAndInOrderAcrossALoss()
        {
            var game = new ScriptedContactGame();
            await using var world = await StartAsync(game, BackAt);
            var home = await world.SitDownAtAsync(ScriptedContactGame.Home, Watched);
            await using var _ = home.Client;

            Fly(world, Step, LostAt);
            game.ActiveConnected = false;
            Fly(world, LostAt, BackAt);
            game.ActiveConnected = true;
            game.ActiveLinkedToHomeSeconds = 1.0;
            Fly(world, BackAt, BackAt + 120);

            var expected = 0.0;
            for (var last = 0.0; last < BackAt + 60;)
            {
                var (validAt, deliveredAt) = await NextAsync(home.Client);
                if (validAt >= BackAt)
                {
                    // What is measured with the link up arrives as it always does, among what is still being handed over.
                    last = validAt;
                    continue;
                }
                Assert.Equal(expected, validAt);
                Assert.True(validAt < LostAt || deliveredAt >= BackAt, "the reading of UT " + validAt + " arrived at UT " + deliveredAt);
                expected += Step;
            }
            Assert.Equal(BackAt, expected);
        }

        /// <summary>The craft's own seat reads through the loss as it happens, and a screen that moves there from the ground is shown the newest reading at once.</summary>
        [Fact]
        public async Task TheSeatAboardReadsLiveAndAScreenThatMovesThereIsShownTheNewestReading()
        {
            var game = new ScriptedContactGame();
            await using var world = await StartAsync(game, BackAt);
            var seat = await world.SitDownAtAsync(ScriptedContactGame.Active, Watched);
            await using var _ = seat.Client;
            var mover = await world.SitDownAtAsync(ScriptedContactGame.Home, Watched);
            await using var __ = mover.Client;

            Fly(world, Step, LostAt);
            game.ActiveConnected = false;
            Fly(world, LostAt, LostAt + 300);
            await mover.Client.SendAsync(EnvelopeCodec.WriteSetVantage(new SetVantage { CentreId = ScriptedContactGame.Active }));
            await mover.Client.SendAsync(EnvelopeCodec.WriteUnsubscribe(new Unsubscribe { Topic = Watched }));
            Assert.Equal("subscribed", (await SubscribeAsync(mover.Client, Watched, TestBudgets.Op)).Name);

            var read = await NextAsync(seat.Client);
            while (read.ValidAt < LostAt)
            {
                read = await NextAsync(seat.Client);
            }
            for (var expected = LostAt; expected < LostAt + 300; expected += Step)
            {
                Assert.Equal((expected, expected), read);
                if (expected + Step < LostAt + 300)
                {
                    read = await NextAsync(seat.Client);
                }
            }
            var shown = await NextAsync(mover.Client);
            while (shown.ValidAt < LostAt)
            {
                shown = await NextAsync(mover.Client);
            }
            Assert.Equal(LostAt + 300 - Step, shown.ValidAt);
        }

        /// <summary>A reading that reached the seat aboard and two command centres is one sample, however many it reached.</summary>
        [Fact]
        public async Task AReadingCarriedToEveryCentreIsArchivedOnce()
        {
            var game = new ScriptedContactGame { ActiveLinkedToHomeSeconds = 1.0 };
            await using var world = await StartAsync(game, 0);

            Fly(world, Step, 10);
            game.ActiveConnected = false;
            Fly(world, 10, 40);

            var lane = Samples(world.Engine, Lane(Watched));
            Assert.Contains(lane, sample => sample.ValidAt > 10);
            Assert.Equal(lane.Select(sample => sample.ValidAt).Distinct(), lane.Select(sample => sample.ValidAt));
        }

        /// <summary>A load of an earlier save must not leave the trims waiting for the clock to pass where it had got to.</summary>
        [Fact]
        public async Task ACraftsRecordIsStillTrimmedAfterALoadOfAnEarlierInstant()
        {
            var game = new ScriptedContactGame();
            await using var world = await StartAsync(game, 100_000);
            for (var ut = 20_000.0; ut < 20_010; ut++)
            {
                world.Tick(ut);
            }

            for (var ut = 1.0; ut < 9_000; ut += 5)
            {
                world.Tick(ut);
            }

            var kept = Samples(world.Engine, Lane(Unwatched));
            Assert.True(kept[1].ValidAt > 5_000, "readings from UT " + kept[1].ValidAt + " are still kept");
        }

        /// <summary>Two topics that follow the active craft and read the instant they were taken at.</summary>
        private sealed class Readings : ISitrepUplink
        {
            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "long-loss",
                Version = "1.0.0",
                Channels = new[] { Watched, Unwatched }.Select(topic => new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Topic = topic,
                    Delivery = Delivery.LossyLatest,
                    Recordable = true,
                    Delay = DelayRole.Delayed,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                }).ToList(),
            };

            public void Register(IUplinkHost host)
            {
                foreach (var topic in new[] { Watched, Unwatched })
                {
                    host.AddChannelSource(topic, snapshot => snapshot?.Ut);
                    ((ICraftLaneHost)host).FollowActiveCraft(topic);
                }
            }
        }
    }
}
