using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Core.StoreAndForward;
using Sitrep.Host;
using Sitrep.Host.Comms;
using Sitrep.Propagation.Contacts;
using Xunit;
using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A reading one command centre has and another does not: what each is shown
    /// after a save made then is loaded much later, and what still arrives once
    /// the craft that made it has left the game.
    /// </summary>
    public class PartDeliveredReadingsTests
    {
        private const string Home = ScriptedContactGame.Home;
        private const string Far = ScriptedContactGame.Far;
        private const string Craft = ScriptedContactGame.ActiveGuid;
        private const string Relay = ScriptedContactGame.RelayGuid;
        private const string Topic = SwitchAwayFromADarkCraftTests.Following;

        private sealed record Reading(double ValidAt, double DeliveredAt, bool Current);

        /// <summary>Every reading of <paramref name="topic"/> the screen has been sent since it was last asked.</summary>
        private static async Task<List<Reading>> ShownAsync(TestClient screen, string topic)
        {
            var shown = new List<Reading>();
            while (true)
            {
                string raw;
                try
                {
                    raw = await screen.ReceiveAsync(TestBudgets.Quiet);
                }
                catch (OperationCanceledException)
                {
                    return shown;
                }
                using var doc = JsonDocument.Parse(raw);
                var frame = doc.RootElement;
                if (frame.GetProperty("type").GetString() == "stream-data"
                    && frame.GetProperty("topic").GetString() == topic
                    && frame.GetProperty("payload").ValueKind == JsonValueKind.Number)
                {
                    var meta = frame.GetProperty("meta");
                    shown.Add(new Reading(
                        meta.GetProperty("validAt").GetDouble(),
                        meta.GetProperty("deliveredAt").GetDouble(),
                        meta.GetProperty("staleness").GetInt32() != (int)Staleness.Recorded));
                }
            }
        }

        private static KspSnapshot Of(string craft, double ut) => new KspSnapshot
        {
            Ut = ut,
            Values = new Dictionary<string, object?>
            {
                ["vessel"] = new Dictionary<string, object?> { ["identity"] = new Dictionary<string, object?> { ["id"] = craft } },
            },
        };

        private static async Task<ReckonedVantageWorld> StartAsync(ScriptedContactGame game, params PairPlan[] pairs)
        {
            var world = await ReckonedVantageWorld.StartAsync(
                game, beforeStart: engine => engine.RegisterUplink(new SwitchAwayFromADarkCraftTests.FlightUplink()));
            var plan = new ContactPlan(0.0, 100_000.0, 1000.0, pairs.ToList(), 0, 0);
            world.Engine.SetCentrePlans(_ => plan, () => 1);
            return world;
        }

        private static PairPlan Pair(string from, string to, double seconds, params ContactWindow[] windows) => new PairPlan(
            from, to, 100_000.0, windows, 0.0, 1000.0,
            Enumerable.Repeat(seconds / ScriptedContactGame.LightFactor * PairPlan.SpeedOfLight, 101).ToArray());

        /// <summary>
        /// The game says the craft has no link from 20 on. The home centre goes on
        /// hearing it ten seconds away, and the crew of a second craft, a command
        /// centre too, hear nothing. A save made at 300 is loaded once the readings of
        /// that time are no longer kept.
        /// </summary>
        [Fact]
        public async Task ALoadOfAnOldSaveMadeInALossNeverShowsACentreInContactTheReadingFromBeforeTheLoss()
        {
            const double lostAt = 20.0;
            const double savedAt = 300.0;
            const double loadedAt = 1400.0;
            var game = new ScriptedContactGame
            {
                ActiveSeconds = 10.0, FarLinkedToRelay = false, ActiveLinkedToHomeSeconds = 10.0,
                ActiveFromRelaySeconds = 10.0, RelayIsCentre = true, RelayIsEngineCentre = true,
            };
            await using var world = await StartAsync(
                game,
                Pair(ScriptedContactGame.Active, Home, 10.0, new ContactWindow(null, null)),
                Pair(ScriptedContactGame.Active, ScriptedContactGame.Relay, 10.0, new ContactWindow(null, lostAt), new ContactWindow(90_000.0, null)));
            var inContact = (await world.SitDownAtAsync(Home, Topic)).Client;
            var cutOff = (await world.SitDownAtAsync(ScriptedContactGame.Relay, Topic)).Client;

            for (var ut = 1.0; ut <= loadedAt; ut++)
            {
                game.ActiveConnected = game.RelayConnected = ut < lostAt;
                game.ActiveLinkedToRelaySeconds = ut < lostAt ? 10.0 : (double?)null;
                world.Tick(ut);
                if (ut == savedAt)
                {
                    world.Engine.NoteSaved(new DeliverySnapshot(), null, savedAt, token: "own-save");
                }
            }
            var before = await ShownAsync(inContact, Topic);
            Assert.Contains(before, reading => reading.ValidAt == savedAt - 10.0);
            Assert.InRange((await ShownAsync(cutOff, Topic)).Max(reading => reading.ValidAt), 1.0, lostAt);

            var engine = world.Engine;
            engine.SetGameState(GamePhase.Loading, "FLIGHT");
            engine.NoteLoadStarted();
            engine.NoteGameLoaded(new DeliverySnapshot(), savedUt: savedAt, token: "own-save");
            for (var i = 0; i < 3; i++)
            {
                TickAndWaitForOutboxes(engine, savedAt, new KspSnapshot { Ut = savedAt, Values = new Dictionary<string, object?>() }, TestBudgets.Op);
            }
            engine.SetGameState(GamePhase.Ready, "FLIGHT");
            for (var ut = savedAt + 1.0; ut <= savedAt + 5.0; ut++)
            {
                world.Tick(ut);
            }
            Assert.Equal(1, engine.TimelineResetsForTests);
            var openedAfter = (await world.SitDownAtAsync(Home, Topic)).Client;
            for (var ut = savedAt + 6.0; ut <= savedAt + 30.0; ut++)
            {
                world.Tick(ut);
            }

            foreach (var screen in new[] { inContact, openedAfter })
            {
                var after = await ShownAsync(screen, Topic);
                // What is handed over as recorded history fills a chart, and is never the reading shown.
                Assert.DoesNotContain(after, reading => reading.Current && reading.ValidAt < savedAt - 10.0);
                Assert.Contains(after, reading => reading.ValidAt > savedAt);
            }
        }

        /// <summary>
        /// The home centre is a second from the relay and the far one a thousand, so
        /// when the relay leaves the game all but the newest of its readings have
        /// reached home and none has reached the far centre. They still do, each once and
        /// in its own time, though the archive has long had no newer reading.
        /// </summary>
        private static async Task WhatIsOnItsWayStillArrivesAsync(CraftEnd? end)
        {
            const double step = 5.0;
            const double gone = 500.0;
            const double farSeconds = 1000.0;
            var game = new ScriptedContactGame { RelayFromHomeSeconds = 1.0, RelayFromFarSeconds = farSeconds };
            game.CraftSeconds[Relay] = new Dictionary<string, double> { [Home] = 1.0, [Far] = farSeconds };
            await using var world = await StartAsync(
                game,
                Pair(ScriptedContactGame.Relay, Home, 1.0, new ContactWindow(null, null)),
                Pair(ScriptedContactGame.Relay, Far, farSeconds, new ContactWindow(null, null)));
            world.Engine.WriteCraftSnapshot(Relay, Of(Relay, 0.0));
            world.Tick(0.0);
            var lane = "craft." + Relay + "." + Topic;
            var near = (await world.SitDownAtAsync(Home, lane)).Client;
            var far = (await world.SitDownAtAsync(Far, lane)).Client;

            for (var ut = step; ut <= gone + farSeconds + 100.0; ut += step)
            {
                if (ut == gone)
                {
                    game.DestroyRelay(end);
                    game.CraftSeconds.Remove(Relay);
                }
                if (ut < gone)
                {
                    world.Engine.WriteCraftSnapshot(Relay, Of(Relay, ut));
                }
                world.Tick(ut);
            }

            var made = Enumerable.Range(1, 98).Select(i => i * step).ToList();
            var atHome = (await ShownAsync(near, lane)).Where(reading => reading.ValidAt >= step && reading.ValidAt <= 490.0).ToList();
            var atFar = (await ShownAsync(far, lane)).Where(reading => reading.ValidAt >= step && reading.ValidAt <= 490.0).ToList();
            Assert.Equal(made, atHome.Select(reading => reading.ValidAt));
            Assert.Equal(made, atFar.Select(reading => reading.ValidAt));
            Assert.All(atFar, reading => Assert.Equal(farSeconds, reading.DeliveredAt - reading.ValidAt, 3));
        }

        /// <summary>
        /// The same with no link by the game's own word: the home centre is ten
        /// seconds from the craft and the crew of a second craft a thousand, and what
        /// is on its way to each when the craft leaves the game still lands.
        /// </summary>
        /// <param name="destroyed">Whether the craft is destroyed as the one flown, or gone from the game with another one flown.</param>
        private static async Task WhatIsOnItsWayInALossStillArrivesAsync(bool destroyed)
        {
            const double step = 5.0;
            const double lostAt = 20.0;
            const double gone = 500.0;
            const double farSeconds = 1000.0;
            var game = new ScriptedContactGame
            {
                ActiveSeconds = 10.0, FarLinkedToRelay = false, ActiveLinkedToHomeSeconds = 10.0, ActiveLinkedToRelaySeconds = farSeconds,
                ActiveFromRelaySeconds = farSeconds, RelayIsCentre = true, RelayIsEngineCentre = true,
            };
            await using var world = await StartAsync(
                game,
                Pair(ScriptedContactGame.Active, Home, 10.0, new ContactWindow(null, null)),
                Pair(ScriptedContactGame.Active, ScriptedContactGame.Relay, farSeconds, new ContactWindow(null, null)));
            world.Tick(0.0);
            var lane = "craft." + Craft + "." + Topic;
            var near = (await world.SitDownAtAsync(Home, lane)).Client;
            var far = (await world.SitDownAtAsync(ScriptedContactGame.Relay, lane)).Client;

            for (var ut = step; ut <= gone + farSeconds + 100.0; ut += step)
            {
                game.ActiveConnected = ut < lostAt;
                // The second craft has its own link back by then: one with no link to anything counts as switched off, and takes no light.
                game.RelayConnected = ut < lostAt || ut >= gone;
                if (ut == gone)
                {
                    game.ActiveDestroyed = true;
                    game.ActiveNow = destroyed ? Craft : Relay;
                    game.ActiveLinkedToHomeSeconds = game.ActiveLinkedToRelaySeconds = null;
                }
                world.Tick(ut);
            }

            var sent = Enumerable.Range(0, (int)(gone / step)).Select(at => at * step).ToList();
            Assert.Equal(sent, (await ShownAsync(near, lane)).Select(reading => reading.ValidAt).Where(ut => ut < gone));
            var atFar = (await ShownAsync(far, lane)).Where(reading => reading.ValidAt < gone).ToList();
            Assert.Equal(sent, atFar.Select(reading => reading.ValidAt));
            Assert.All(atFar, reading => Assert.True(reading.DeliveredAt >= reading.ValidAt + farSeconds, reading.ValidAt + " was shown at " + reading.DeliveredAt));
        }

        [Fact]
        public Task ReadingsOnTheirWayInALossStillArriveAfterTheCraftDeparts() => WhatIsOnItsWayInALossStillArrivesAsync(destroyed: false);

        [Fact]
        public Task ReadingsOnTheirWayInALossStillArriveAfterTheCraftIsDestroyed() => WhatIsOnItsWayInALossStillArrivesAsync(destroyed: true);

        [Fact]
        public Task ReadingsOnTheirWayToOneCentreStillArriveAfterTheCraftDeparts() => WhatIsOnItsWayStillArrivesAsync(null);

        [Fact]
        public Task ReadingsOnTheirWayToOneCentreStillArriveAfterTheCraftIsDestroyed() => WhatIsOnItsWayStillArrivesAsync(CraftEnd.Destroyed);
    }
}
