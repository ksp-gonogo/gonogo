using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Core.StoreAndForward;
using Sitrep.Host.Comms;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// The readings of a craft have been arriving over a route all along, so a
    /// centre knows that route when the craft is put on screen: it is sent with
    /// the switch, as it was one delay ago.
    /// </summary>
    public class RouteAtACraftSwitchTests
    {
        private const string Left = "craft-left";
        private const string Taken = "craft-taken";
        private const string Ground = ScriptedContactGame.Home;
        private const double Delay = 60.0;
        private const double SwitchUt = 1000.0;

        private static readonly string[] RouteTopics =
        {
            ContactPlanSource.PathTopic, ContactPlanSource.NetworkTopic, ContactPlanSource.DelayTopic,
        };

        private static ScriptedContactGame Game()
        {
            var game = new ScriptedContactGame { RelayIsEngineCentre = true, ActiveNow = Left };
            game.CraftSeconds[Left] = From(Delay);
            game.CraftSeconds[Taken] = From(Delay);
            return game;
        }

        private static Dictionary<string, double> From(double seconds) => new Dictionary<string, double>
        {
            [Ground] = seconds,
            [ScriptedContactGame.Far] = seconds,
            [ScriptedContactGame.Relay] = seconds,
        };

        private static void Fly(ReckonedVantageWorld world, double from, double to)
        {
            for (var ut = from; ut <= to; ut++)
            {
                world.Tick(ut);
            }
        }

        private static async Task<List<(string Topic, double Ut, string Payload)>> SentSinceAsync(ChannelEngine engine, TestClient client, double ut) =>
            (await DrainAllStreamDataAsync(engine, client))
            .Where(frame => frame.Payload != null && frame.Meta.ValidAt >= ut && RouteTopics.Contains(frame.Topic))
            .Select(frame => (frame.Topic, frame.Meta.ValidAt, JsonSerializer.Serialize(frame.Payload)))
            .ToList();

        private static void AssertKnownFrom(IEnumerable<(string Topic, double Ut, string Payload)> sent, string craft, double ut)
        {
            foreach (var topic in RouteTopics)
            {
                var first = sent.FirstOrDefault(frame => frame.Topic == topic && frame.Payload.Contains(craft));
                Assert.True(first.Payload != null, topic + " was never sent for " + craft);
                Assert.True(first.Ut == ut, topic + " was first sent for " + craft + " at UT " + first.Ut + " and not at " + ut);
            }
        }

        [Fact]
        public async Task ASwitchToACraftNotYetShownSendsItsRouteAtOnce()
        {
            await using var world = await ReckonedVantageWorld.StartAsync(Game());
            var (client, _) = await world.SitDownAtAsync(Ground, ContactPlanSource.DelayTopic);
            await using var screen = client;
            Fly(world, 800.0, SwitchUt - 1.0);

            world.Game.ActiveNow = Taken;
            Fly(world, SwitchUt, SwitchUt + 3.0);

            AssertKnownFrom(await SentSinceAsync(world.Engine, client, SwitchUt), Taken, SwitchUt);
        }

        [Fact]
        public async Task ASwitchBackSendsTheRouteOfTheCraftComeBackToAtOnce()
        {
            await using var world = await ReckonedVantageWorld.StartAsync(Game());
            var (client, _) = await world.SitDownAtAsync(Ground, ContactPlanSource.DelayTopic);
            await using var screen = client;
            Fly(world, 800.0, SwitchUt - 1.0);
            world.Game.ActiveNow = Taken;
            Fly(world, SwitchUt, SwitchUt + 9.0);

            world.Game.ActiveNow = Left;
            Fly(world, SwitchUt + 10.0, SwitchUt + 13.0);

            AssertKnownFrom(await SentSinceAsync(world.Engine, client, SwitchUt + 10.0), Left, SwitchUt + 10.0);
        }

        /// <summary>A switch to a craft out of physics range loads the scene again, and the game's links take a few looks to come up after it.</summary>
        [Fact]
        public async Task ASwitchThatLoadsTheSceneKeepsTheRouteAndNeverLosesIt()
        {
            await using var world = await ReckonedVantageWorld.StartAsync(Game());
            var (client, _) = await world.SitDownAtAsync(Ground, ContactPlanSource.DelayTopic);
            await using var screen = client;
            Fly(world, 800.0, SwitchUt - 1.0);

            var save = world.Engine.DeliverySnapshotNow();
            world.Engine.NoteSaved(save, null, SwitchUt - 1.0, token: "scene");
            world.Engine.SetGameState(GamePhase.Loading, "FLIGHT");
            world.Engine.NoteSaveReloaded(save, null, SwitchUt - 1.0, token: "scene");
            world.Engine.SetGameState(GamePhase.Ready, "FLIGHT");
            var routed = world.Game.CraftSeconds[Taken];
            world.Game.CraftSeconds[Taken] = new Dictionary<string, double>();
            world.Game.LinksSettling = true;
            world.Game.ActiveNow = Taken;
            Fly(world, SwitchUt, SwitchUt + 2.0);
            world.Game.CraftSeconds[Taken] = routed;
            world.Game.LinksSettling = false;
            Fly(world, SwitchUt + 3.0, SwitchUt + Delay + 10.0);

            var sent = await SentSinceAsync(world.Engine, client, SwitchUt);
            AssertKnownFrom(sent, Taken, SwitchUt);
            Assert.DoesNotContain(sent, frame => frame.Topic == ContactPlanSource.PathTopic && frame.Payload.Contains("\"hops\":[]"));
            Assert.DoesNotContain(sent, frame => frame.Topic == ContactPlanSource.DelayTopic && frame.Payload.Contains("\"oneWaySeconds\":null"));
        }

        /// <summary>
        /// A quickload of the same craft: its readings from before the save carry on
        /// arriving, so each centre still has the route they came over as it was at
        /// the save, and the route the craft took after the save is not known.
        /// </summary>
        [Fact]
        public async Task AQuickloadKeepsTheRouteAndDelayEachCentreHadAtTheSave()
        {
            const double saveUt = SwitchUt - 50.0;
            await using var world = await ReckonedVantageWorld.StartAsync(Game());
            var (client, _) = await world.SitDownAtAsync(Ground, ContactPlanSource.DelayTopic);
            await using var screen = client;
            Fly(world, 700.0, saveUt);
            var load = Quicksave(world, saveUt);
            world.Game.CraftSeconds[Left] = From(Delay / 2.0);
            Fly(world, saveUt + 1.0, SwitchUt);
            world.Game.CraftSeconds[Left] = From(Delay);
            await DrainAllStreamDataAsync(world.Engine, client);

            load();
            Fly(world, saveUt + 1.0, saveUt + Delay + 10.0);

            var sent = await SentSinceAsync(world.Engine, client, 0.0);
            AssertKnownFrom(sent, Left, saveUt + 1.0);
            AssertEveryDelayIs(Delay, sent);
        }

        /// <summary>Every craft's route is kept through a quickload, so a switch right after it shows the craft taken up at once.</summary>
        [Fact]
        public async Task ASwitchAfterAQuickloadSendsTheRouteOfTheCraftTakenUpAtOnce()
        {
            const double saveUt = SwitchUt - 50.0;
            await using var world = await ReckonedVantageWorld.StartAsync(Game());
            var (client, _) = await world.SitDownAtAsync(Ground, ContactPlanSource.DelayTopic);
            await using var screen = client;
            Fly(world, 700.0, saveUt);
            var load = Quicksave(world, saveUt);
            Fly(world, saveUt + 1.0, SwitchUt);
            load();
            Fly(world, saveUt + 1.0, saveUt + 5.0);
            await DrainAllStreamDataAsync(world.Engine, client);

            world.Game.ActiveNow = Taken;
            Fly(world, saveUt + 6.0, saveUt + 9.0);

            AssertKnownFrom(await SentSinceAsync(world.Engine, client, saveUt + 6.0), Taken, saveUt + 6.0);
        }

        /// <summary>
        /// A save this run did not write has none of its past here, and the craft can
        /// stand anywhere in it. How far away it is can be worked out from the save, so
        /// the delay and route are sent at once and are never those of the game left.
        /// </summary>
        [Theory]
        [InlineData(SwitchUt - 50.0)]
        [InlineData(SwitchUt + 50_000.0)]
        public async Task ALoadOfAnotherSaveSendsTheDelayOfTheCraftWhereThatSaveHasIt(double saveUt)
        {
            await using var world = await ReckonedVantageWorld.StartAsync(Game());
            var (client, _) = await world.SitDownAtAsync(Ground, ContactPlanSource.DelayTopic);
            await using var screen = client;
            Fly(world, 700.0, SwitchUt);
            await DrainAllStreamDataAsync(world.Engine, client);

            LoadAnotherSave(world, saveUt);
            world.Game.CraftSeconds[Left] = From(Delay * 1.5);
            Fly(world, saveUt + 1.0, saveUt + (Delay * 1.5) + 10.0);

            var sent = await SentSinceAsync(world.Engine, client, 0.0);
            AssertKnownFrom(sent, Left, saveUt + 1.0);
            AssertEveryDelayIs(Delay * 1.5, sent);
        }

        /// <summary>
        /// A quickload to an earlier save leaves the timeline a later save was made on,
        /// so that later save is started afresh too when it is loaded: its delay is
        /// worked out from it, never taken from the routes known at either save.
        /// </summary>
        [Fact]
        public async Task ALoadForwardToASaveLeftBehindSendsTheDelayOfThatSave()
        {
            await using var world = await ReckonedVantageWorld.StartAsync(Game());
            var (client, _) = await world.SitDownAtAsync(Ground, ContactPlanSource.DelayTopic);
            await using var screen = client;
            Fly(world, 700.0, SwitchUt - 50.0);
            var loadEarlier = Quicksave(world, SwitchUt - 50.0);
            Fly(world, SwitchUt - 49.0, SwitchUt);
            var loadLater = Quicksave(world, SwitchUt);
            Fly(world, SwitchUt + 1.0, SwitchUt + 5.0);
            loadEarlier();
            Fly(world, SwitchUt - 49.0, SwitchUt - 40.0);
            await DrainAllStreamDataAsync(world.Engine, client);

            loadLater();
            world.Game.CraftSeconds[Left] = From(Delay * 1.5);
            Fly(world, SwitchUt + 1.0, SwitchUt + 20.0);

            var sent = await SentSinceAsync(world.Engine, client, 0.0);
            AssertKnownFrom(sent, Left, SwitchUt + 1.0);
            AssertEveryDelayIs(Delay * 1.5, sent);
        }

        /// <summary>Only the delay is known early. What the craft itself says after the load still arrives one delay after it was said.</summary>
        [Theory]
        [InlineData(SwitchUt - 50.0, true)]
        [InlineData(SwitchUt + 50_000.0, true)]
        [InlineData(SwitchUt + 50_000.0, false)]
        public async Task ALoadOfAnotherSaveLetsNoReadingOfTheCraftArriveEarly(double saveUt, bool flownBefore)
        {
            await using var world = await ReckonedVantageWorld.StartAsync(Game());
            var (client, _) = await world.SitDownAtAsync(Ground, ContactPlanSource.DelayTopic, ScriptedContactUplink.ActiveTelemetryTopic, ChannelEngine.ConnectivityMetaTopic);
            await using var screen = client;
            if (flownBefore)
            {
                Fly(world, 700.0, SwitchUt);
            }
            await DrainAllStreamDataAsync(world.Engine, client);

            LoadAnotherSave(world, saveUt);
            for (var ut = saveUt + 1.0; ut <= saveUt + Delay + 10.0; ut++)
            {
                world.Game.ActiveValue = ut;
                world.Tick(ut);
            }

            var readings = (await DrainAllStreamDataAsync(world.Engine, client))
                .Where(frame => frame.Payload != null && frame.Topic is ScriptedContactUplink.ActiveTelemetryTopic or ChannelEngine.ConnectivityMetaTopic)
                .ToList();
            Assert.Contains(readings, frame => frame.Topic == ScriptedContactUplink.ActiveTelemetryTopic);
            Assert.All(readings, frame => Assert.True(frame.Meta.DeliveredAt >= saveUt + Delay, frame.Topic + " of UT " + frame.Meta.ValidAt + " arrived at " + frame.Meta.DeliveredAt));
        }

        /// <summary>After KSP itself has restarted, no centre has heard anything, and the first game loaded is the same.</summary>
        [Fact]
        public async Task TheFirstGameLoadedSendsTheDelayAtOnce()
        {
            const double saveUt = 5_000.0;
            var game = Game();
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            var (client, _) = await world.SitDownAtAsync(Ground, ContactPlanSource.DelayTopic);
            await using var screen = client;

            LoadAnotherSave(world, saveUt);
            Fly(world, saveUt + 1.0, saveUt + 5.0);

            var sent = await SentSinceAsync(world.Engine, client, saveUt);
            AssertKnownFrom(sent, Left, saveUt + 1.0);
            AssertEveryDelayIs(Delay, sent);
        }

        /// <summary>The game's links come up a few looks after a load. The delay is sent with the first look that has a route.</summary>
        [Fact]
        public async Task ALoadWhoseLinksAreStillComingUpSendsTheDelayWithTheFirstRoute()
        {
            const double saveUt = SwitchUt + 50_000.0;
            await using var world = await ReckonedVantageWorld.StartAsync(Game());
            var (client, _) = await world.SitDownAtAsync(Ground, ContactPlanSource.DelayTopic);
            await using var screen = client;
            Fly(world, 700.0, SwitchUt);

            LoadAnotherSave(world, saveUt);
            world.Game.CraftSeconds[Left] = new Dictionary<string, double>();
            world.Game.LinksSettling = true;
            Fly(world, saveUt + 1.0, saveUt + 3.0);
            world.Game.CraftSeconds[Left] = From(Delay);
            Fly(world, saveUt + 4.0, saveUt + 4.0);
            world.Game.LinksSettling = false;
            Fly(world, saveUt + 5.0, saveUt + 9.0);

            var sent = await SentSinceAsync(world.Engine, client, saveUt);
            var first = sent.First(frame => frame.Topic == ContactPlanSource.DelayTopic && !frame.Payload.Contains("\"oneWaySeconds\":null"));
            Assert.Equal(saveUt + 4.0, first.Ut);
        }

        /// <summary>A craft out of contact in the save loaded has no delay to send, and a route it gets later is news that takes its time to cross.</summary>
        [Fact]
        public async Task ACraftOutOfContactInTheSaveLoadedIsSentNoDelayUntilItsFirstReadingLands()
        {
            const double saveUt = SwitchUt + 50_000.0;
            await using var world = await ReckonedVantageWorld.StartAsync(Game());
            var (client, _) = await world.SitDownAtAsync(Ground, ContactPlanSource.DelayTopic);
            await using var screen = client;
            Fly(world, 700.0, SwitchUt);

            LoadAnotherSave(world, saveUt);
            world.Game.CraftSeconds[Left] = new Dictionary<string, double>();
            Fly(world, saveUt + 1.0, saveUt + 20.0);
            world.Game.CraftSeconds[Left] = From(Delay);
            Fly(world, saveUt + 21.0, saveUt + 21.0 + Delay + 5.0);

            var known = (await SentSinceAsync(world.Engine, client, saveUt))
                .First(frame => frame.Topic == ContactPlanSource.PathTopic && frame.Payload.Contains("distanceMeters"));
            Assert.Equal(saveUt + 21.0 + Delay, known.Ut);
        }

        private static void AssertEveryDelayIs(double seconds, IEnumerable<(string Topic, double Ut, string Payload)> sent) =>
            Assert.All(
                sent.Where(frame => frame.Topic == ContactPlanSource.DelayTopic),
                frame => Assert.Equal(seconds, JsonDocument.Parse(frame.Payload).RootElement.GetProperty("oneWaySeconds").GetDouble(), 6));

        private static void LoadAnotherSave(ReckonedVantageWorld world, double ut)
        {
            world.Engine.SetGameState(GamePhase.Loading, "FLIGHT");
            world.Engine.NoteGameLoaded(new DeliverySnapshot(), new HeardSnapshot(new HeardAtCentre[0]), ut, token: "another run");
            world.Engine.SetGameState(GamePhase.Ready, "FLIGHT");
        }

        /// <summary>Saves the game at <paramref name="ut"/>, and returns what loads that save.</summary>
        private static Action Quicksave(ReckonedVantageWorld world, double ut)
        {
            var delivery = world.Engine.DeliverySnapshotNow();
            var heard = HeardSnapshotCodec.Encode(world.Engine.HeardSnapshotNow()!);
            world.Engine.NoteSaved(delivery, null, ut, token: "quicksave");
            return () =>
            {
                world.Engine.SetGameState(GamePhase.Loading, "FLIGHT");
                world.Engine.NoteGameLoaded(delivery, HeardSnapshotCodec.Decode(heard), ut, token: "quicksave");
                world.Engine.SetGameState(GamePhase.Ready, "FLIGHT");
            };
        }

        /// <summary>The first look after a scene load can find the game with no vessel list to read yet. The route each centre has of the craft taken up is known all the same.</summary>
        [Fact]
        public async Task ASwitchSeenBeforeTheSceneCanBeReadSendsTheRouteAlreadyKnown()
        {
            await using var world = await ReckonedVantageWorld.StartAsync(Game());
            var (client, _) = await world.SitDownAtAsync(Ground, ContactPlanSource.DelayTopic);
            await using var screen = client;
            Fly(world, 800.0, SwitchUt - 1.0);

            var routed = world.Game.CraftSeconds[Taken];
            world.Game.CraftSeconds[Taken] = new Dictionary<string, double>();
            world.Game.LinksSettling = true;
            world.Game.ListNotStanding = true;
            world.Game.ActiveNow = Taken;
            Fly(world, SwitchUt, SwitchUt + 2.0);
            world.Game.CraftSeconds[Taken] = routed;
            world.Game.ListNotStanding = false;
            Fly(world, SwitchUt + 3.0, SwitchUt + 5.0);

            var sent = await SentSinceAsync(world.Engine, client, SwitchUt);
            AssertKnownFrom(sent, Taken, SwitchUt);
            Assert.DoesNotContain(sent, frame => frame.Topic == ContactPlanSource.PathTopic && frame.Payload.Contains("\"hops\":[]"));
        }

        /// <summary>The strength over the route already known is sent while the scene is loading too, so CommNet Signal has no dash to show until the craft can be read.</summary>
        [Fact]
        public async Task ASwitchSeenBeforeTheSceneCanBeReadSendsTheStrengthAlreadyKnown()
        {
            const string relay = ScriptedContactGame.RelayGuid;
            const string lander = ScriptedContactGame.ActiveGuid;
            var game = new ScriptedContactGame { ActiveNow = lander, LinkStrengths = (_, _) => 0.8 };
            game.CraftSeconds[lander] = From(Delay);
            game.CraftSeconds[relay] = From(Delay);
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            var (client, _) = await world.SitDownAtAsync(Ground, ContactPlanSource.SignalTopic);
            await using var screen = client;
            Fly(world, 700.0, SwitchUt - 1.0);

            game.LinksSettling = true;
            game.ListNotStanding = true;
            game.ActiveNow = relay;
            Fly(world, SwitchUt, SwitchUt + 2.0);

            var signals = (await DrainAllStreamDataAsync(world.Engine, client))
                .Where(frame => frame.Topic == ContactPlanSource.SignalTopic && frame.Meta.ValidAt >= SwitchUt)
                .Select(frame => (frame.Meta.ValidAt, Payload: JsonSerializer.Serialize(frame.Payload)))
                .ToList();
            Assert.NotEmpty(signals);
            Assert.Equal(SwitchUt, signals[0].ValidAt);
            Assert.Contains("\"strength\":0.8", signals[0].Payload);
        }

        /// <summary>A craft no centre has a route of has nothing known to send while the scene is loading.</summary>
        [Fact]
        public async Task ACraftNeverHeardIsSentNoRouteWhileTheSceneLoads()
        {
            await using var world = await ReckonedVantageWorld.StartAsync(Game());
            var (client, _) = await world.SitDownAtAsync(Ground, ContactPlanSource.DelayTopic);
            await using var screen = client;
            Fly(world, 800.0, SwitchUt - 1.0);

            world.Game.LinksSettling = true;
            world.Game.ListNotStanding = true;
            world.Game.ActiveNow = "craft-just-launched";
            Fly(world, SwitchUt, SwitchUt + 2.0);

            Assert.Empty(await SentSinceAsync(world.Engine, client, SwitchUt));
        }

        /// <summary>The strength of a craft's link is worked out for its route where the centre has heard no report of its radio, and so is there with the route.</summary>
        [Fact]
        public async Task TheSignalStrengthComesWithTheRoute()
        {
            const string relay = ScriptedContactGame.RelayGuid;
            var game = new ScriptedContactGame { ActiveNow = Left, LinkStrengths = (_, _) => 0.8 };
            game.CraftSeconds[Left] = From(Delay);
            game.CraftSeconds[relay] = From(Delay);
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            var (client, _) = await world.SitDownAtAsync(Ground, ContactPlanSource.SignalTopic);
            await using var screen = client;
            Fly(world, 700.0, SwitchUt - 1.0);

            game.ActiveNow = relay;
            Fly(world, SwitchUt, SwitchUt + 3.0);

            var signals = (await DrainAllStreamDataAsync(world.Engine, client))
                .Where(frame => frame.Topic == ContactPlanSource.SignalTopic && frame.Meta.ValidAt >= SwitchUt)
                .Select(frame => (frame.Meta.ValidAt, Payload: JsonSerializer.Serialize(frame.Payload)))
                .ToList();
            Assert.NotEmpty(signals);
            Assert.Equal(SwitchUt, signals[0].ValidAt);
            Assert.Contains("\"strength\":0.8", signals[0].Payload);
        }

        /// <summary>Two craft with the same strength to the nearest hundredth are two readings: the second is sent with the switch and not when the figure is next repeated.</summary>
        [Fact]
        public async Task TheSignalStrengthIsSentAtTheSwitchWhenBothCraftHaveTheSame()
        {
            const string relay = ScriptedContactGame.RelayGuid;
            const string lander = ScriptedContactGame.ActiveGuid;
            var game = new ScriptedContactGame { ActiveNow = lander, LinkStrengths = (_, _) => 0.8 };
            game.CraftSeconds[lander] = From(Delay);
            game.CraftSeconds[relay] = From(Delay);
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            var (client, _) = await world.SitDownAtAsync(Ground, ContactPlanSource.SignalTopic);
            await using var screen = client;
            Fly(world, 700.0, SwitchUt + 9.0);

            foreach (var (craft, at) in new[] { (relay, SwitchUt + 10.0), (lander, SwitchUt + 20.0) })
            {
                game.ActiveNow = craft;
                Fly(world, at, at + 9.0);
            }

            var sentAt = (await DrainAllStreamDataAsync(world.Engine, client))
                .Where(frame => frame.Topic == ContactPlanSource.SignalTopic)
                .Select(frame => frame.Meta.ValidAt)
                .ToList();
            Assert.Contains(SwitchUt + 10.0, sentAt);
            Assert.Contains(SwitchUt + 20.0, sentAt);
        }

        /// <summary>The route sent is the one the newest reading to arrive came over, so a craft that took another route 20 s ago is shown on its old one until that news lands.</summary>
        [Fact]
        public async Task TheRouteSentIsAsOldAsTheReadings()
        {
            await using var world = await ReckonedVantageWorld.StartAsync(Game());
            var (client, _) = await world.SitDownAtAsync(Ground, ContactPlanSource.DelayTopic);
            await using var screen = client;
            Fly(world, 800.0, SwitchUt - 21.0);
            world.Game.CraftSeconds[Taken] = From(Delay * 1.5);
            Fly(world, SwitchUt - 20.0, SwitchUt - 1.0);

            world.Game.ActiveNow = Taken;
            Fly(world, SwitchUt, SwitchUt + 100.0);

            var delays = (await SentSinceAsync(world.Engine, client, SwitchUt))
                .Where(frame => frame.Topic == ContactPlanSource.DelayTopic)
                .Select(frame => (frame.Ut, Seconds: JsonDocument.Parse(frame.Payload).RootElement.GetProperty("oneWaySeconds").GetDouble()))
                .ToList();
            Assert.All(delays.Where(delay => delay.Ut < SwitchUt + 69.0), delay => Assert.Equal(Delay, delay.Seconds, 6));
            Assert.All(delays.Where(delay => delay.Ut > SwitchUt + 91.0), delay => Assert.Equal(Delay * 1.5, delay.Seconds, 6));
        }

        /// <summary>A craft with no route has none shown for it: the switch says so and does not show the route of the craft left.</summary>
        [Fact]
        public async Task ACraftThatLostItsRouteLongAgoIsSentNoRoute()
        {
            await using var world = await ReckonedVantageWorld.StartAsync(Game());
            var (client, _) = await world.SitDownAtAsync(Ground, ContactPlanSource.DelayTopic);
            await using var screen = client;
            Fly(world, 700.0, SwitchUt - 201.0);
            world.Game.CraftSeconds[Taken] = new Dictionary<string, double>();
            Fly(world, SwitchUt - 200.0, SwitchUt - 1.0);

            world.Game.ActiveNow = Taken;
            Fly(world, SwitchUt, SwitchUt + 3.0);

            Assert.DoesNotContain(
                await SentSinceAsync(world.Engine, client, SwitchUt),
                frame => frame.Topic == ContactPlanSource.PathTopic && frame.Payload.Contains("distanceMeters"));
        }
    }
}
