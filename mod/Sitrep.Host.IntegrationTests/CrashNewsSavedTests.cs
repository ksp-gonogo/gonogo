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

            await ArrivedOnceAsync(engine, client);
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

            await ArrivedOnceAsync(engine, client);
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

            Assert.Empty(await NewsAsync(engine, client));
        }

        [Fact]
        public async Task ACrashThatHadArrivedBeforeTheSaveIsNotSentAgain()
        {
            var saved = await SaveAsync(saveAt: 1130.0);

            using var engine = Start(out _);
            await using var client = await ListenAsync(engine);
            engine.NoteGameLoaded(saved, savedUt: 1130.0, token: Token);
            Run(engine, 1130.0, 1350.0);

            Assert.Empty(await NewsAsync(engine, client));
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
        /// A relay destroyed while stations 300 and 600 seconds away hear it,
        /// and the game saved five seconds later. Home reads it in contact
        /// until its crash report reaches the nearer station, then gone.
        /// </summary>
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task ACraftDestroyedInContactJustBeforeASaveReadsInContactAtHomeUntilItsCrashReportArrives(bool intoAFreshStart)
        {
            const string relay = ScriptedContactGame.RelayGuid;
            var uplink = new TestCrashUplink(signalDelay: false);
            var game = new ScriptedContactGame { TracksBySight = false };
            await using var before = await ReckonedVantageWorld.StartAsync(game, beforeStart: engine => engine.RegisterUplink(uplink));
            var world = before;
            foreach (var ut in new[] { 1.0, 2.0, 700.0, 702.0, 1400.0, 1402.0, 1999.0, 2000.0 })
            {
                TickAt(world, ut);
            }
            uplink.Crash(2000.0, relay);
            game.DestroyRelay();
            foreach (var ut in new[] { 2001.0, 2002.0, 2005.0 })
            {
                TickAt(world, ut);
            }
            Assert.Equal(CentreContactState.InContact, world.Uplink.HomeView(relay)?.Contact);
            var delivery = DeliverySnapshotCodec.Decode(DeliverySnapshotCodec.Encode(world.Engine.DeliverySnapshotNow()))!;
            var heard = HeardSnapshotCodec.Decode(HeardSnapshotCodec.Encode(world.Engine.HeardSnapshotNow()!))!;

            var gone = new ScriptedContactGame { TracksBySight = false };
            gone.DestroyRelay(how: null);
            await using var fresh = await ReckonedVantageWorld.StartAsync(gone, beforeStart: engine => engine.RegisterUplink(new TestCrashUplink(signalDelay: false)));
            if (intoAFreshStart)
            {
                world = fresh;
            }

            world.Engine.NoteGameLoaded(delivery, heard, 2005.0);
            for (var ut = 2006.0; ut <= 2298.0; ut += 1.0)
            {
                TickAt(world, ut);
                Assert.True(CentreContactState.InContact == world.Uplink.HomeView(relay)?.Contact, "at " + ut + " home read " + world.Uplink.HomeView(relay)?.Contact);
            }

            for (var ut = 2299.0; ut <= 2306.0; ut += 1.0)
            {
                TickAt(world, ut);
            }

            Assert.Equal(CentreContactState.Gone, world.Uplink.HomeView(relay)?.Contact);
            Assert.Equal(HomeVerdictState.Gone, world.Uplink.HomeView(relay)?.Verdict);
            Assert.Equal(0, world.Uplink.HomeView(relay)?.LostSeq);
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
                var crashes = (await NewsAsync(world.Engine, client)).Where(f => f.Topic == CrashTopics.LastCrashTopic).ToList();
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

        [Theory]
        [InlineData(true, 101.0)]
        [InlineData(true, 150.0)]
        [InlineData(true, 305.0)]
        [InlineData(false, 101.0)]
        [InlineData(false, 150.0)]
        [InlineData(false, 305.0)]
        public async Task ACrashTheDestroyedCraftHandedToARelayStillArrivesAfterALoad(bool restart, double saveAt)
        {
            var news = await LoadWhileWaitingAsync(restart, saveAt, saidBy: ScriptedContactGame.ActiveGuid);

            Assert.Equal(
                Topics.OrderBy(t => t).Select(t => (t, 100.0, 310.0)),
                news.OrderBy(f => f.Topic).Select(f => (f.Topic, f.Meta.ValidAt, f.Meta.DeliveredAt)));
        }

        [Fact]
        public async Task ACrashSaidOnceTheCraftHasLeftTheGameStillGoesByTheRelayItCouldReach()
        {
            var news = await FlyAsync(new CrashFlight { SaidAfterUt = 101.0 });

            AssertHeard(news, 310.0);
        }

        [Fact]
        public async Task ADestroyedCraftGoesByTheRelayAndNotByAWindowOfItsOwnItNeverLivesToUse()
        {
            var news = await FlyAsync(new CrashFlight { OwnWindowHomeUt = 150.0 });

            AssertHeard(news, 310.0);
        }

        /// <summary>
        /// News waiting at a relay is noted every tick for a save to carry, and the relay may wait
        /// for its link for good. What a tick looks at is the news, however much else is held.
        /// </summary>
        [Fact]
        public async Task ATickLooksAtNoMoreForWaitingNewsWhenFarMoreElseIsHeld()
        {
            var looked = new Dictionary<double, long>();
            var held = new Dictionary<double, int>();
            var news = await FlyAsync(new CrashFlight
            {
                AfterTick = (engine, ut) =>
                {
                    looked[ut] = engine.CopiesLookedAtForTests;
                    held[ut] = engine.HeldSpansForTests.Sum(span => span.Samples.Count);
                },
            });

            AssertHeard(news, 310.0);
            var early = looked[130] - looked[120];
            Assert.True(early > 0, "no news was waiting");
            Assert.True(held[290] > 2 * held[130], "only " + held[130] + " then " + held[290] + " readings were held, too few to tell");
            Assert.Equal(early, looked[290] - looked[280]);
        }

        [Fact]
        public async Task ACraftWithNoLinkToAnythingTellsNoCentreOfItsCrash()
        {
            var news = await FlyAsync(new CrashFlight { RelayFromUt = null, OwnWindowHomeUt = 150.0 });

            Assert.Empty(news);
        }

        [Theory]
        [InlineData(150.0, 200.0)]
        [InlineData(60.0, 90.0)]
        public async Task ACraftDestroyedOutsideItsContactWithTheRelayTellsNoCentreOfItsCrash(double from, double until)
        {
            var news = await FlyAsync(new CrashFlight { RelayFromUt = from, RelayUntilUt = until });

            Assert.Empty(news);
        }

        [Fact]
        public async Task ACrashACentreHearsDirectlyIsNotHeardAgainByTheRelay()
        {
            var news = await FlyAsync(new CrashFlight { LinkedHome = true });

            AssertHeard(news, 101.0);
        }

        [Fact]
        public async Task ACrashWaitingAtARelayArrivesWhenAnotherCraftIsFlownByThen()
        {
            var news = await FlyAsync(new CrashFlight { SwitchToRelayUt = 150.0 });

            AssertHeard(news, 310.0);
        }

        [Theory]
        [InlineData(null)]
        [InlineData(150.0)]
        [InlineData(305.0)]
        public async Task ACrashOfACraftThatIsNotFlownIsFiledUnderThatCraft(double? loadUt)
        {
            var saves = new List<string>();
            var news = await FlyAsync(new CrashFlight { CrashedIsFlown = false, LoadUt = loadUt, Saved = saves });

            AssertHeard(news, 310.0);
            if (loadUt != null)
            {
                Assert.All(CraftNamedBy(Assert.Single(saves)), craft => Assert.Equal(ScriptedContactGame.Relay, craft));
            }
        }

        [Fact]
        public async Task ALoadToBeforeTheCrashArrivedSendsItAgain()
        {
            var news = await FlyAsync(new CrashFlight { LoadUt = 150.0, LoadedAtUt = 400.0 });

            Assert.Equal(
                Topics.OrderBy(t => t).SelectMany(t => new[] { (t, 100.0, 310.0), (t, 100.0, 310.0) }),
                news.OrderBy(f => f.Topic).Select(f => (f.Topic, f.Meta.ValidAt, f.Meta.DeliveredAt)));
        }

        [Theory]
        [InlineData(60.0)]
        [InlineData(null)]
        public async Task TheCrewOfTheCraftSeeItsCrashAtOnceAndOnceWhetherOrNotARelayTakesIt(double? relayFromUt)
        {
            var news = await FlyAsync(new CrashFlight { RelayFromUt = relayFromUt, Listener = ScriptedContactGame.Active });

            AssertHeard(news, 100.0);
        }

        private static void AssertHeard(IEnumerable<StreamData> news, double deliveredAt) =>
            Assert.Equal(
                Topics.OrderBy(t => t).Select(t => (t, 100.0, deliveredAt)),
                news.OrderBy(f => f.Topic).Select(f => (f.Topic, f.Meta.ValidAt, f.Meta.DeliveredAt)));

        /// <summary>Every craft a save's waiting crash news is kept under.</summary>
        private static List<string> CraftNamedBy(string section)
        {
            var crafts = new List<string>();
            void Walk(JsonNode? node)
            {
                if (node is JsonArray array)
                {
                    foreach (var child in array)
                    {
                        Walk(child);
                    }
                    return;
                }
                if (node is not JsonObject obj)
                {
                    return;
                }
                if (Topics.Contains((string?)(obj["topic"] as JsonValue)))
                {
                    crafts.Add((string)obj["craft"]!);
                }
                foreach (var child in obj)
                {
                    Walk(child.Value);
                }
            }
            Walk(JsonNode.Parse(section));
            Assert.NotEmpty(crafts);
            return crafts;
        }

        /// <summary>
        /// A craft that is destroyed at 100, says so itself and is gone a second later. Another craft beside it
        /// carries word home from 300, ten seconds away.
        /// </summary>
        private sealed class CrashFlight
        {
            /// <summary>Whether the lost craft is the one flown, with the relay carrying its word, or the relay, with the one flown carrying it.</summary>
            public bool CrashedIsFlown { get; set; } = true;

            /// <summary>When the lost craft's link to the other opens, five seconds long, or null for never.</summary>
            public double? RelayFromUt { get; set; } = 60.0;

            public double RelayUntilUt { get; set; } = 200.0;

            /// <summary>When the lost craft would have had a direct link home of its own, had it lived.</summary>
            public double? OwnWindowHomeUt { get; set; }

            /// <summary>Whether the lost craft has a direct link home, a second away, when it is destroyed.</summary>
            public bool LinkedHome { get; set; }

            /// <summary>The tick after which the news is said, still dated 100.</summary>
            public double SaidAfterUt { get; set; } = 100.0;

            /// <summary>When the player moves to the relay.</summary>
            public double? SwitchToRelayUt { get; set; }

            /// <summary>When the game is saved, and what a load brings back.</summary>
            public double? LoadUt { get; set; }

            /// <summary>When that save is loaded: a second after it is made unless set.</summary>
            public double? LoadedAtUt { get; set; }

            /// <summary>Called after each tick, with the instant of it.</summary>
            public Action<ChannelEngine, double>? AfterTick { get; set; }

            /// <summary>Filled with the saved news on its way.</summary>
            public List<string>? Saved { get; set; }

            public string Listener { get; set; } = ScriptedContactGame.Home;
        }

        /// <summary>Flies <paramref name="flight"/> to 600 and returns the news its listener heard.</summary>
        private static async Task<List<StreamData>> FlyAsync(CrashFlight flight)
        {
            var (lost, carrier) = flight.CrashedIsFlown
                ? (ScriptedContactGame.Active, ScriptedContactGame.Relay)
                : (ScriptedContactGame.Relay, ScriptedContactGame.Active);
            var pairs = new List<PairPlan> { Contact(carrier, ScriptedContactGame.Home, 300.0, null, 10.0) };
            if (flight.RelayFromUt is double opens)
            {
                pairs.Add(Contact(lost, carrier, opens, flight.RelayUntilUt, 5.0));
            }
            if (flight.OwnWindowHomeUt is double own)
            {
                pairs.Add(Contact(lost, ScriptedContactGame.Home, own, null, 1.0));
            }
            if (flight.LinkedHome)
            {
                pairs.Add(Contact(lost, ScriptedContactGame.Home, 0.0, null, 1.0));
            }
            var plan = new ContactPlan(0.0, 100_000.0, 1000.0, pairs, 0, 0);

            var uplink = new TestCrashUplink(signalDelay: false);
            var game = new ScriptedContactGame { RelayFromHomeSeconds = 10, RelayFromFarSeconds = 20, ActiveSeconds = flight.CrashedIsFlown ? 1 : 10, FarLinkedToRelay = false };
            await using var world = await ReckonedVantageWorld.StartAsync(game, seatAboardActive: flight.Listener == ScriptedContactGame.Active, beforeStart: engine => engine.RegisterUplink(uplink));
            world.Engine.SetCentrePlans(_ => plan, () => 1);
            void Step(double ut)
            {
                var gone = ut > 100.0;
                var carrierHome = ut >= 300.0;
                var lostHome = ut < 50.0 || (flight.LinkedHome && !gone);
                if (flight.CrashedIsFlown)
                {
                    game.ActiveDestroyed = gone;
                    game.ActiveNow = ut >= flight.SwitchToRelayUt ? ScriptedContactGame.RelayGuid : ScriptedContactGame.ActiveGuid;
                    game.ActiveConnected = lostHome || (ut >= flight.SwitchToRelayUt && carrierHome);
                    game.ActiveLinkedToHomeSeconds = lostHome ? 1.0 : (double?)null;
                    game.RelayConnected = carrierHome;
                }
                else
                {
                    if (gone && game.RelayExists)
                    {
                        game.DestroyRelay();
                    }
                    if (!gone && !game.RelayExists)
                    {
                        game.LaunchRelay();
                    }
                    game.RelayConnected = lostHome;
                    game.ActiveConnected = ut < 50.0 || carrierHome;
                    game.ActiveLinkedToHomeSeconds = carrierHome ? 10.0 : (double?)null;
                }
                game.ActiveLinkedToRelaySeconds = !gone && ut >= flight.RelayFromUt && ut < flight.RelayUntilUt ? 5.0 : (double?)null;
                TickAt(world, ut);
            }

            // A seat is there to sit at once the first tick has read the craft.
            Step(1.0);
            await using var client = await ListenAtAsync(world.Engine, flight.Listener);

            (DeliverySnapshot Delivery, HeardSnapshot Heard)? saved = null;
            var loadAt = flight.LoadedAtUt ?? flight.LoadUt + 1.0;
            for (var ut = 2.0; ut <= 600.0; ut += 1.0)
            {
                Step(ut);
                flight.AfterTick?.Invoke(world.Engine, ut);
                if (ut == flight.SaidAfterUt)
                {
                    uplink.Crash(100.0, lost.Substring("vessel:".Length));
                }
                if (saved == null && ut == flight.LoadUt)
                {
                    var delivery = DeliverySnapshotCodec.Decode(DeliverySnapshotCodec.Encode(world.Engine.DeliverySnapshotNow()))!;
                    saved = (delivery, world.Engine.HeardSnapshotNow()!);
                    world.Engine.NoteSaved(delivery, saved.Value.Heard, ut, token: Token);
                    flight.Saved?.Add(delivery.Sections["newsInFlight"]);
                }
                if (saved is { } game1 && ut == loadAt)
                {
                    loadAt = null;
                    world.Engine.NoteLoadStarted();
                    world.Engine.NoteGameLoaded(game1.Delivery, game1.Heard, flight.LoadUt!.Value, token: Token);
                    ut = flight.LoadUt.Value - 1.0;
                }
            }
            return await NewsAsync(world.Engine, client);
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
                (await NewsAsync(engine, client)).Select(f => f.Topic).OrderBy(t => t));
        }

        /// <summary>
        /// A craft with no link home crashes at 100 within reach of a relay, which has its own link home from 300.
        /// Saves at <paramref name="saveAt"/>, loads that save in this run or a new one, and returns what home hears.
        /// </summary>
        /// <param name="saidBy">The craft that says the news itself and is gone a second later, or null for news of a craft still there.</param>
        private static async Task<List<StreamData>> LoadWhileWaitingAsync(bool restart, double saveAt, string? saidBy = null)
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
            void Step(ReckonedVantageWorld world, double ut)
            {
                var gone = saidBy != null && ut > 100.0;
                world.Game.ActiveDestroyed = gone;
                world.Game.ActiveConnected = ut < 50;
                world.Game.ActiveLinkedToRelaySeconds = ut >= 60 && ut < 200 && !gone ? 5.0 : (double?)null;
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
                    first.Uplink.Crash(ut, saidBy);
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
            return await NewsAsync(loaded.World.Engine, loaded.Home);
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

        private static async Task ArrivedOnceAsync(ChannelEngine engine, TestClient client)
        {
            var news = await NewsAsync(engine, client);
            Assert.Equal(
                Topics.OrderBy(t => t).Select(t => (t, CrashUt, CrashUt + Delay)),
                news.OrderBy(f => f.Topic).Select(f => (f.Topic, f.Meta.ValidAt, f.Meta.DeliveredAt)));
            var crash = Assert.IsType<Dictionary<string, object?>>(news.Single(f => f.Topic == CrashTopics.LastCrashTopic).Payload);
            Assert.Equal("Lost Probe", crash["vesselName"]);
        }

        private static async Task<List<StreamData>> NewsAsync(ChannelEngine engine, TestClient client) =>
            (await DrainAllStreamDataAsync(engine, client))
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

        internal sealed class TestCrashUplink : ISitrepUplink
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

            /// <param name="saidBy">The craft whose own link the news is sent over, or null for the one flown.</param>
            public void Crash(double ut, string? saidBy = null)
            {
                void Say(IChannelPublisher publisher, object payload)
                {
                    if (saidBy == null)
                    {
                        publisher.Publish(payload, ut);
                    }
                    else
                    {
                        ((ICraftSaidPublisher)publisher).PublishSaidBy(saidBy, payload, ut);
                    }
                }
                Say(_lastCrash!, new Dictionary<string, object?> { ["vesselName"] = "Lost Probe", ["ut"] = ut });
                Say(_hasRecent!, CrashPayload.ToWire(new CrashRecent { Recent = true })!);
                Say(_ended!, new FlightEnded { Reason = FlightEndReason.Destroyed });
            }
        }
    }
}
