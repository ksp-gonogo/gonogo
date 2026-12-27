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
    /// Saves, loads and switches around one loss of contact. A load undoes every
    /// arrival after its save: what the craft had recorded by the save and had not been
    /// heard is aboard again, and arrives once, under the craft that took it, when
    /// contact returns on the timeline the load starts.
    /// </summary>
    public class SaveAndLoadAroundALossTests
    {
        private const string Home = ScriptedContactGame.Home;
        private const string A = ScriptedContactGame.ActiveGuid;
        private const string B = ScriptedContactGame.RelayGuid;

        /// <summary>A topic that follows the active craft, as every reading of a craft on a screen does.</summary>
        internal const string Following = SwitchAwayFromADarkCraftTests.Following;

        /// <summary>A topic of whichever craft is active, with no lane for each craft.</summary>
        private const string ActiveOnly = ScriptedContactUplink.ActiveTelemetryTopic;

        /// <summary>Added to craft B's readings, so a reading says whose it is.</summary>
        private const double OfB = 1e6;

        private static double ReadingOf(string craft, double ut) => craft == A ? ut : OfB + ut;

        private static ContactPlan Plan(params (string From, string To, ContactWindow[] Windows)[] pairs) => Plan(1.0, pairs);

        private static ContactPlan Plan(double lightSeconds, params (string From, string To, ContactWindow[] Windows)[] pairs)
        {
            const double horizon = 100_000.0;
            var meters = lightSeconds / ScriptedContactGame.LightFactor * PairPlan.SpeedOfLight;
            return new ContactPlan(
                0.0, horizon, 1000.0,
                pairs.Select(p => new PairPlan(p.From, p.To, horizon, p.Windows, 0.0, 1000.0, Enumerable.Repeat(meters, 101).ToArray())).ToList(),
                0, 0);
        }

        private static ContactWindow[] LostBetween(double lost, double back) => new[] { new ContactWindow(null, lost), new ContactWindow(back, null) };

        private static readonly ContactWindow[] Never = { new ContactWindow(90_000, null) };

        /// <summary>Which craft is flown at each instant, and which links there are.</summary>
        private sealed class Flight
        {
            public Func<double, string> Flown { get; set; } = _ => A;

            public Func<double, bool> AHearsHome { get; set; } = _ => true;

            public Func<double, bool> BHearsHome { get; set; } = _ => true;

            public Func<double, bool> CraftHearEachOther { get; set; } = _ => false;

            /// <summary>Whether craft B is a command centre too, with screens of its own.</summary>
            public bool RelayIsCentre { get; set; }

            public double Step { get; set; } = 1.0;

            /// <summary>The light time between either craft and home, in seconds.</summary>
            public double LightSeconds { get; set; } = 1.0;

            public ContactPlan Plan { get; set; } = null!;
        }

        private readonly record struct Frame(double Value, double ValidAt, double DeliveredAt, Staleness Staleness);

        private sealed class Rig : IAsyncDisposable
        {
            private readonly Flight _flight;
            private double _ut;

            private Rig(ReckonedVantageWorld world, Flight flight)
            {
                World = world;
                _flight = flight;
            }

            public ReckonedVantageWorld World { get; }

            public ChannelEngine Engine => World.Engine;

            private readonly Dictionary<string, TestClient> _screens = new Dictionary<string, TestClient>();

            private readonly Dictionary<(string Centre, string Topic), List<Frame>> _frames = new Dictionary<(string, string), List<Frame>>();

            /// <summary>Every reading of <paramref name="topic"/> sent to the screen at <paramref name="centre"/>, in order.</summary>
            public List<Frame> At(string centre, string topic) => _frames[(centre, topic)];

            /// <summary>Every reading of the following topic the screen at home was sent, in order: the reading, the instant it describes, and the game time it arrived.</summary>
            public List<Frame> Shown => At(Home, Following);

            /// <summary>The instants of craft A shown at home.</summary>
            public double[] OfCraftA => Shown.Where(f => f.Value < OfB).Select(f => f.ValidAt).Distinct().OrderBy(v => v).ToArray();

            public double[] OfCraftB => Shown.Where(f => f.Value >= OfB).Select(f => f.ValidAt).Distinct().OrderBy(v => v).ToArray();

            public static async Task<Rig> StartAsync(Flight flight)
            {
                var game = new ScriptedContactGame
                {
                    ActiveSeconds = flight.LightSeconds, FarLinkedToRelay = false, ReportsActiveLink = false,
                    RelayIsCentre = flight.RelayIsCentre, RelayIsEngineCentre = flight.RelayIsCentre, ActiveFromRelaySeconds = 1.0,
                };
                SetLinks(game, flight, 0.0);
                var world = await ReckonedVantageWorld.StartAsync(
                    game, watchTelemetry: true, beforeStart: engine => engine.RegisterUplink(new SwitchAwayFromADarkCraftTests.FlightUplink()));
                world.Engine.SetCentrePlans(_ => flight.Plan, () => 1);
                var rig = new Rig(world, flight);
                var centres = flight.RelayIsCentre ? new[] { Home, ScriptedContactGame.Relay } : new[] { Home };
                foreach (var centre in centres)
                {
                    // A screen of this world takes the active craft's own topic without being asked.
                    rig._screens[centre] = (await world.SitDownAtAsync(centre, Following)).Client;
                    rig._frames[(centre, Following)] = new List<Frame>();
                    rig._frames[(centre, ActiveOnly)] = new List<Frame>();
                }
                return rig;
            }

            private static void SetLinks(ScriptedContactGame game, Flight flight, double ut)
            {
                game.ActiveNow = flight.Flown(ut);
                game.ActiveConnected = game.ActiveNow == A ? flight.AHearsHome(ut) : flight.BHearsHome(ut);
                game.ActiveLinkedToHomeSeconds = flight.AHearsHome(ut) ? flight.LightSeconds : (double?)null;
                game.ActiveLinkedToRelaySeconds = flight.CraftHearEachOther(ut) ? 1.0 : (double?)null;
                game.RelayFromHomeSeconds = flight.LightSeconds;
                game.RelayConnected = flight.BHearsHome(ut);
                game.CraftSeconds[A] = Delays(flight.AHearsHome(ut), flight.LightSeconds);
                if (flight.RelayIsCentre && flight.CraftHearEachOther(ut))
                {
                    game.CraftSeconds[A][ScriptedContactGame.Relay] = 1.0;
                }
                game.CraftSeconds[B] = Delays(flight.BHearsHome(ut), flight.LightSeconds);
            }

            private static Dictionary<string, double> Delays(bool heard, double seconds) => heard
                ? new Dictionary<string, double> { [Home] = seconds, [ScriptedContactGame.Far] = seconds }
                : new Dictionary<string, double>();

            private readonly Dictionary<double, string?> _saves = new Dictionary<double, string?>();

            /// <summary>The game is saved as the game's own save does it, with what the engine says it holds.</summary>
            public void Save(double ut)
            {
                var held = Engine.DeliverySnapshotNow();
                _saves[ut] = DeliverySnapshotCodec.Encode(held);
                Engine.NoteSaved(held, null, ut, token: "own-" + ut);
            }

            /// <summary>The save made at <paramref name="saved"/> is loaded, and the flight goes on from there.</summary>
            public async Task LoadAsync(double saved)
            {
                await DrainAsync();
                Engine.SetGameState(GamePhase.Loading, "FLIGHT");
                Engine.NoteLoadStarted();
                Engine.NoteGameLoaded(DeliverySnapshotCodec.Decode(_saves[saved]), savedUt: saved, token: "own-" + saved);
                for (var i = 0; i < 3; i++)
                {
                    TickAndWaitForOutboxes(Engine, saved, new KspSnapshot { Ut = saved, Values = new Dictionary<string, object?>() }, TestBudgets.Op);
                }
                Engine.SetGameState(GamePhase.Ready, "FLIGHT");
                _ut = saved;
            }

            public async Task RunToAsync(double end)
            {
                while (_ut + _flight.Step <= end + 1e-9)
                {
                    _ut += _flight.Step;
                    SetLinks(World.Game, _flight, _ut);
                    World.Game.ActiveValue = ReadingOf(World.Game.ActiveNow, _ut);
                    var other = World.Game.ActiveNow == A ? B : A;
                    Engine.WriteCraftSnapshot(other, new KspSnapshot
                    {
                        Ut = _ut,
                        Values = new Dictionary<string, object?>
                        {
                            ["vessel"] = new Dictionary<string, object?> { ["identity"] = new Dictionary<string, object?> { ["id"] = other } },
                        },
                    });
                    World.Tick(_ut);
                }
                await DrainAsync();
            }

            private async Task DrainAsync()
            {
                await World.SettleAsync();
                foreach (var screen in _screens)
                {
                    await DrainAsync(screen.Key, screen.Value);
                }
            }

            private async Task DrainAsync(string centre, TestClient screen)
            {
                while (true)
                {
                    string raw;
                    try
                    {
                        raw = await screen.ReceiveAsync(TestBudgets.Quiet);
                    }
                    catch (OperationCanceledException)
                    {
                        return;
                    }
                    using var doc = JsonDocument.Parse(raw);
                    var frame = doc.RootElement;
                    if (frame.GetProperty("type").GetString() != "stream-data"
                        || !_frames.TryGetValue((centre, frame.GetProperty("topic").GetString()!), out var into)
                        || frame.GetProperty("payload").ValueKind != JsonValueKind.Number)
                    {
                        continue;
                    }
                    var meta = frame.GetProperty("meta");
                    into.Add(new Frame(
                        frame.GetProperty("payload").GetDouble(), meta.GetProperty("validAt").GetDouble(), meta.GetProperty("deliveredAt").GetDouble(),
                        (Staleness)meta.GetProperty("staleness").GetInt32()));
                }
            }

            public async ValueTask DisposeAsync()
            {
                foreach (var screen in _screens.Values)
                {
                    await screen.DisposeAsync();
                }
                await World.DisposeAsync();
            }
        }

        private static string Holes(double[] instants, double step) => string.Join(
            "; ", Enumerable.Range(1, Math.Max(0, instants.Length - 1)).Where(i => instants[i] - instants[i - 1] > step + 1e-6).Select(i => instants[i - 1] + " to " + instants[i]));

        private static ContactPlan OneLoss(double lost, double back) => Plan(
            (ScriptedContactGame.Active, Home, LostBetween(lost, back)),
            (ScriptedContactGame.Active, ScriptedContactGame.Relay, LostBetween(lost, back)),
            (ScriptedContactGame.Relay, Home, new[] { new ContactWindow(null, null) }));

        /// <summary>Craft A heard by nobody from <paramref name="lost"/> to <paramref name="back"/>, with craft B a command centre in contact with home throughout.</summary>
        private static Flight LostToBothCentres(double lost, double back) => new Flight
        {
            AHearsHome = ut => ut < lost || ut >= back,
            CraftHearEachOther = ut => ut < lost || ut >= back,
            RelayIsCentre = true,
            Plan = OneLoss(lost, back),
        };

        /// <summary>
        /// Contact came back at 300 the first time, and the game was played on to 350. The
        /// save is loaded, once or twice, and this time contact comes back at 400. Only what
        /// arrives after the load counts.
        /// </summary>
        /// <param name="saved">When the save was made: before the loss, in it, or after it.</param>
        [Theory]
        [InlineData(90, 1)]
        [InlineData(200, 1)]
        [InlineData(200, 2)]
        [InlineData(330, 1)]
        public async Task EveryReadingTakenBeforeTheSaveArrivesOnceWhenContactReturnsOnTheNewTimeline(double saved, int loads)
        {
            var flight = LostToBothCentres(100, 300);
            await using var rig = await Rig.StartAsync(flight);
            await rig.RunToAsync(saved);
            rig.Save(saved);
            var heardAtSave = new Dictionary<(string, string), double>();
            foreach (var centre in new[] { Home, ScriptedContactGame.Relay })
            {
                foreach (var topic in new[] { Following, ActiveOnly })
                {
                    // The live reading taken as the save was made is due while the world settles, and a newer one can overtake it.
                    heardAtSave[(centre, topic)] = saved < 100 || saved > 300 ? saved : 99;
                }
            }
            await rig.RunToAsync(350);
            var before = new Dictionary<(string, string), int>();
            for (var load = 0; load < loads; load++)
            {
                await rig.LoadAsync(saved);
                foreach (var screen in heardAtSave.Keys)
                {
                    before[screen] = rig.At(screen.Item1, screen.Item2).Count;
                }
                var lost = saved > 300 ? 340.0 : 100.0;
                flight.AHearsHome = flight.CraftHearEachOther = ut => ut < lost || ut >= 400;
                flight.Plan = OneLoss(lost, 400);
                if (load < loads - 1)
                {
                    await rig.RunToAsync(420);
                }
            }
            await rig.RunToAsync(500);

            foreach (var ((centre, topic), heard) in heardAtSave)
            {
                var name = centre + " " + topic + ": ";
                var after = rig.At(centre, topic).Skip(before[(centre, topic)]).Where(f => f.ValidAt > heard).ToList();
                Assert.True(after.All(f => f.Value == f.ValidAt), name + "a reading of another craft");
                Assert.True(after.Select(f => f.ValidAt).Distinct().Count() == after.Count, name + "twice: " + string.Join(", ", after.GroupBy(f => f.ValidAt).Where(g => g.Count() > 1).Select(g => string.Join("/", g)).Take(4)));
                Assert.Equal(name, name + Holes(after.Select(f => f.ValidAt).Prepend(heard).OrderBy(v => v).ToArray(), 1.0));
                Assert.True(after.Max(f => f.ValidAt) >= 495, name + "stopped at " + after.Max(f => f.ValidAt));
                var lostAt = saved > 300 ? 340.0 : 100.0;
                var early = after.Where(f => f.ValidAt >= lostAt && f.ValidAt < 400 && f.DeliveredAt < 400).ToList();
                Assert.True(early.Count == 0, name + "before contact: " + string.Join(", ", early.Take(4)));
                Assert.All(after.Where(f => f.ValidAt >= lostAt && f.ValidAt < 398), f => Assert.Equal(Staleness.Recorded, f.Staleness));
            }
            Assert.Equal(rig.Engine.ReallyHeldBytesForTests, rig.Engine.RecordedBytes);
        }

        /// <summary>
        /// Home is 40 s away and contact comes back at 150, so what craft A recorded left at
        /// 150 and lands at 190. A save at 170 has it on its way. Contact is lost again for
        /// good at 171 on the timeline the load starts: it still lands at 190, once.
        /// </summary>
        /// <param name="loaded">When the save is loaded: with the light still on its way, or after it landed.</param>
        [Theory]
        [InlineData(180, 1)]
        [InlineData(180, 2)]
        [InlineData(230, 1)]
        [InlineData(230, 2)]
        public async Task WhatHadLeftTheCraftByTheSaveStillLandsWhenItWasDue(double loaded, int loads)
        {
            var flight = new Flight { AHearsHome = ut => ut < 100 || ut >= 150, LightSeconds = 40, Plan = LongLoss(150, null) };
            await using var rig = await Rig.StartAsync(flight);
            await rig.RunToAsync(170);
            rig.Save(170);
            for (var load = 0; load < loads; load++)
            {
                await rig.RunToAsync(loaded);
                await rig.LoadAsync(170);
                flight.AHearsHome = ut => ut < 100 || ut >= 150 && ut < 171;
                flight.Plan = LongLoss(150, 171);
            }
            var before = rig.Shown.Count;
            await rig.RunToAsync(260);

            var recorded = rig.Shown.Skip(before).Where(f => f.ValidAt >= 101 && f.ValidAt < 149).ToList();
            Assert.Equal(Enumerable.Range(101, 48).Select(ut => (double)ut), recorded.Select(f => f.ValidAt).OrderBy(ut => ut));
            Assert.All(recorded, f =>
            {
                Assert.InRange(f.DeliveredAt, 190, 192);
                Assert.Equal(Staleness.Recorded, f.Staleness);
            });
            Assert.Equal(rig.Engine.ReallyHeldBytesForTests, rig.Engine.RecordedBytes);

            static ContactPlan LongLoss(double back, double? lostAgain) => Plan(
                40,
                (ScriptedContactGame.Active, Home, new[] { new ContactWindow(null, 100), new ContactWindow(back, lostAgain) }),
                (ScriptedContactGame.Relay, Home, new[] { new ContactWindow(null, null) }));
        }

        /// <summary>
        /// The save at 200 is loaded after contact came back, and craft B is flown from 250.
        /// Craft A is heard again at 400: its own topic gets what it recorded, and the
        /// active craft's topic shows only craft B at either centre.
        /// </summary>
        [Fact]
        public async Task AReadingOwedAgainArrivesUnderTheCraftThatTookItWhenAnotherIsFlownByThen()
        {
            var flight = LostToBothCentres(100, 300);
            await using var rig = await Rig.StartAsync(flight);
            await rig.RunToAsync(200);
            rig.Save(200);
            await rig.RunToAsync(350);
            await rig.LoadAsync(200);
            flight.AHearsHome = flight.CraftHearEachOther = ut => ut >= 400;
            flight.Plan = OneLoss(100, 400);
            flight.Flown = ut => ut >= 250 ? B : A;
            var before = new[] { Home, ScriptedContactGame.Relay }.ToDictionary(c => c, c => (Lane: rig.At(c, Following).Count, Active: rig.At(c, ActiveOnly).Count));
            await rig.RunToAsync(500);

            foreach (var (centre, from) in before)
            {
                Assert.DoesNotContain(rig.At(centre, ActiveOnly).Skip(from.Active), f => f.Value < OfB && f.DeliveredAt > 252);
                var ofA = rig.At(centre, Following).Skip(from.Lane).Where(f => f.Value < OfB && f.ValidAt > 100).ToList();
                Assert.DoesNotContain(ofA, f => f.ValidAt > 100 && f.DeliveredAt < 400);
            }
            Assert.Equal(rig.Engine.ReallyHeldBytesForTests, rig.Engine.RecordedBytes);
        }

        /// <summary>What a load left owed counts towards what the recorder holds before the loaded world stands.</summary>
        [Fact]
        public async Task WhatIsOwedAgainIsCountedWhileTheLoadedWorldIsStillStanding()
        {
            await using var rig = await Rig.StartAsync(LostToBothCentres(100, 300));
            await rig.RunToAsync(200);
            rig.Save(200);
            await rig.RunToAsync(350);
            Assert.Equal(rig.Engine.ReallyHeldBytesForTests, rig.Engine.RecordedBytes);
            await rig.LoadAsync(200);
            Assert.True(rig.Engine.RecordedBytes > 0);
            Assert.Equal(rig.Engine.ReallyHeldBytesForTests, rig.Engine.RecordedBytes);
        }

        /// <summary>
        /// Out of contact from 100 to 300. The game is saved in the loss and loaded in
        /// the loss, or not loaded at all. The craft still holds what it recorded before the save.
        /// </summary>
        [Theory]
        [InlineData(0, 0)]
        [InlineData(90, 250)]
        [InlineData(200, 250)]
        [InlineData(200, 350)]
        public async Task WhatWasRecordedInALossBeforeASaveStillArrivesAfterALoadOfIt(double saved, double loaded)
        {
            await using var rig = await Rig.StartAsync(new Flight { AHearsHome = ut => ut < 100 || ut >= 300, Plan = OneLoss(100, 300) });
            if (saved > 0)
            {
                await rig.RunToAsync(saved);
                rig.Save(saved);
                await rig.RunToAsync(loaded);
                await rig.LoadAsync(saved);
                Assert.Equal(1, rig.Engine.TimelineResetsForTests);
            }
            await rig.RunToAsync(400);
            Assert.Equal("", Holes(rig.OfCraftA, 1.0));
        }

        /// <summary>
        /// Contact came back at 300 the first time. The save at 200 is loaded, and this
        /// time the craft turns so that it stays out of contact until 600.
        /// </summary>
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task AfterALoadNothingArrivesWhileTheCraftIsStillOutOfContact(bool switches)
        {
            var flight = new Flight { AHearsHome = ut => ut < 100 || ut >= 300, Plan = OneLoss(100, 300) };
            await using var rig = await Rig.StartAsync(flight);
            await rig.RunToAsync(200);
            rig.Save(200);
            await rig.RunToAsync(350);
            await rig.LoadAsync(200);
            var before = rig.Shown.Count;
            var activeBefore = rig.World.Home.Telemetry.Count();
            flight.AHearsHome = ut => ut >= 600;
            flight.Plan = OneLoss(100, 600);
            if (switches)
            {
                flight.Flown = ut => ut >= 250 ? B : A;
            }
            await rig.RunToAsync(590);

            var early = rig.Shown.Skip(before).Where(f => f.Value < OfB && f.ValidAt > 100).Select(f => f.ValidAt + " at " + f.DeliveredAt).ToList();
            var asB = rig.World.Home.Telemetry.Skip(activeBefore).Where(f => f.Value > 100 && f.Value < OfB && f.DeliveredAt > 201).Select(f => f.Value + " at " + f.DeliveredAt + " " + f.Staleness).ToList();
            Assert.True(early.Count == 0 && asB.Count == 0, "lane: " + early.Count + " " + string.Join(", ", early.Take(5)) + " | active: " + asB.Count + " " + string.Join(", ", asB.Take(5)));
        }

        /// <summary>
        /// Craft B, always heard, is flown from 250. Craft A comes back into contact at 300 with
        /// what it recorded. The active craft's topic says nothing of A from then on, loaded or not.
        /// </summary>
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task TheActiveCraftsTopicNeverShowsTheCraftSwitchedAwayFrom(bool loads)
        {
            var flight = new Flight { AHearsHome = ut => ut < 100 || ut >= 300, Plan = OneLoss(100, 300) };
            await using var rig = await Rig.StartAsync(flight);
            await rig.RunToAsync(200);
            if (loads)
            {
                rig.Save(200);
                await rig.RunToAsync(350);
                await rig.LoadAsync(200);
            }
            var before = rig.World.Home.Telemetry.Count();
            flight.Flown = ut => ut >= 250 ? B : A;
            await rig.RunToAsync(400);

            var ofA = rig.World.Home.Telemetry.Skip(before).Where(f => f.Value < OfB && f.DeliveredAt > 252).Select(f => f.Value + " at " + f.DeliveredAt + " " + f.Staleness).ToList();
            Assert.True(ofA.Count == 0, ofA.Count + " of A: " + string.Join(", ", ofA.Take(5)));
            Assert.Contains(rig.World.Home.Telemetry.Skip(before), f => f.Value >= OfB && f.DeliveredAt > 252 && f.DeliveredAt < 300);
        }

        /// <summary>
        /// A screen that sits down at a centre nobody was watching from is shown the newest
        /// reading that has reached that centre, not an older one.
        /// </summary>
        [Theory]
        [InlineData(5)]
        [InlineData(60)]
        public async Task AScreenOpenedWhileReadingsAreOnTheirWayIsShownTheNewestThatArrived(double light)
        {
            await using var rig = await Rig.StartAsync(new Flight
            {
                AHearsHome = _ => true, LightSeconds = light,
                Plan = Plan(light, (ScriptedContactGame.Active, Home, new[] { new ContactWindow(null, null) }), (ScriptedContactGame.Relay, Home, new[] { new ContactWindow(null, null) })),
            });
            await rig.RunToAsync(200);
            var far = await rig.World.SitDownAtAsync(ScriptedContactGame.Far, Following);
            while (true)
            {
                using var doc = JsonDocument.Parse(await far.Client.ReceiveAsync(TestBudgets.Op));
                var frame = doc.RootElement;
                if (frame.GetProperty("type").GetString() == "stream-data" && frame.GetProperty("topic").GetString() == Following)
                {
                    Assert.InRange(frame.GetProperty("payload").GetDouble(), 200 - light - 1, 200 - light);
                    return;
                }
            }
        }

        /// <summary>
        /// Away and back twice in one loss and on craft A again well before it is heard: what it
        /// recorded since the last return is accepted for the active craft's topic. The earlier
        /// stretches of that topic are not kept across a switch, by design.
        /// </summary>
        [Fact]
        public async Task BackBeforeContactTheActiveCraftsTopicGetsWhatWasRecordedSinceTheReturn()
        {
            string Flown(double ut) => ut >= 140 && ut < 170 || ut >= 210 && ut < 240 ? B : A;
            await using var rig = await Rig.StartAsync(new Flight { Flown = Flown, AHearsHome = ut => ut < 100 || ut >= 300, Plan = OneLoss(100, 300) });
            await rig.RunToAsync(400);
            Assert.Contains(rig.World.Home.Telemetry, f => f.Value > 240 && f.Value < 298);
            Assert.All(rig.World.Home.Telemetry, f => Assert.Equal(Flown(f.Value >= OfB ? f.Value - OfB : f.Value) == B, f.Value >= OfB));
        }

        /// <summary>
        /// Craft A is heard only through the relay: it hands over what it recorded between 60 and 150,
        /// and the relay is heard at 250. A save made while the relay holds it, and loaded before
        /// the relay is heard or after, still brings it home, and not before the relay is heard.
        /// </summary>
        /// <param name="loaded">When the save is loaded, or 0 for never.</param>
        /// <param name="loads">How many times.</param>
        [Theory]
        [InlineData(0, 0)]
        [InlineData(220, 1)]
        [InlineData(300, 1)]
        [InlineData(300, 2)]
        public async Task WhatARelayHoldsAtASaveStillArrivesAfterALoadOfIt(double loaded, int loads)
        {
            await using var rig = await Rig.StartAsync(new Flight
            {
                AHearsHome = ut => ut < 50, BHearsHome = ut => ut < 50 || ut >= 250, CraftHearEachOther = ut => ut >= 60 && ut < 150,
                Plan = Plan(
                    (ScriptedContactGame.Active, ScriptedContactGame.Relay, new[] { new ContactWindow(60, 150) }),
                    (ScriptedContactGame.Active, Home, Never),
                    (ScriptedContactGame.Relay, Home, new[] { new ContactWindow(250, null) })),
            });
            await rig.RunToAsync(200);
            rig.Save(200);
            for (var load = 0; load < loads; load++)
            {
                await rig.RunToAsync(loaded);
                await rig.LoadAsync(200);
            }
            var before = rig.Shown.Count;
            await rig.RunToAsync(350);
            var recorded = rig.Shown.Skip(before).Where(f => f.Value < OfB && f.ValidAt >= 60 && f.ValidAt < 140).ToList();
            Assert.Equal(Enumerable.Range(60, 80).Select(ut => (double)ut), recorded.Select(f => f.ValidAt).OrderBy(ut => ut));
            Assert.All(recorded, f => Assert.True(f.DeliveredAt >= 250, f.ValidAt + " at " + f.DeliveredAt));
            Assert.Equal(rig.Engine.ReallyHeldBytesForTests, rig.Engine.RecordedBytes);
        }

        /// <summary>A save from before the loss loaded three times over, from during the loss and after it: the record is whole and nothing lands early.</summary>
        [Fact]
        public async Task ThreeLoadsOfASaveFromBeforeTheLossLeaveTheRecordWhole()
        {
            await using var rig = await Rig.StartAsync(new Flight { AHearsHome = ut => ut < 100 || ut >= 300, Plan = OneLoss(100, 300) });
            await rig.RunToAsync(90);
            rig.Save(90);
            foreach (var end in new[] { 150.0, 350.0, 250.0 })
            {
                await rig.RunToAsync(end);
                await rig.LoadAsync(90);
            }
            Assert.Equal(3, rig.Engine.TimelineResetsForTests);
            var before = rig.Shown.Count;
            await rig.RunToAsync(299);
            Assert.DoesNotContain(rig.Shown.Skip(before), f => f.ValidAt > 100);
            await rig.RunToAsync(400);
            Assert.Equal("", Holes(rig.Shown.Skip(before).Select(f => f.ValidAt).Distinct().OrderBy(v => v).ToArray(), 1.0));
        }

        /// <summary>Away and back several times in one loss: once heard, the active craft's topics show only the craft flown, and say where a stretch is missing.</summary>
        [Theory]
        [InlineData(300, 1)]
        [InlineData(300, 5)]
        [InlineData(301, 5)]
        [InlineData(303, 5)]
        public async Task AwayAndBackSeveralTimesInOneLossShowsOnlyTheCraftFlown(double lastReturn, double light)
        {
            string Flown(double ut) => ut >= 120 && ut < 150 || ut >= 170 && ut < 200 || ut >= 220 && ut < lastReturn ? B : A;
            await using var rig = await Rig.StartAsync(new Flight
            {
                Flown = Flown, AHearsHome = ut => ut < 100 || ut >= 290, LightSeconds = light,
                Plan = Plan(light, (ScriptedContactGame.Active, Home, LostBetween(100, 290)), (ScriptedContactGame.Relay, Home, new[] { new ContactWindow(null, null) })),
            });
            await rig.RunToAsync(420);
            Assert.Equal("", Holes(rig.OfCraftA, 1.0));
            Assert.All(rig.World.Home.Telemetry, f =>
            {
                var made = f.Value >= OfB ? f.Value - OfB : f.Value;
                Assert.True(f.DeliveredAt >= made + light - 1e-6, f.Value + " at " + f.DeliveredAt);
                Assert.Equal(Flown(made) == B, f.Value >= OfB);
            });
            Assert.Equal(rig.Engine.ReallyHeldBytesForTests, rig.Engine.RecordedBytes);
        }
    }
}
