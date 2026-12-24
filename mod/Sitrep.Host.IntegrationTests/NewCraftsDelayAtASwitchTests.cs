using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Host.Comms;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// Every craft sends its readings all along, so a switch only changes which
    /// craft a centre is shown. What the new craft sent before the switch has
    /// been arriving, and it arrived under that craft's own delay, so a centre
    /// is sent that delay with the switch rather than one delay after it. A
    /// screen's clock runs on the figure, and stands still without one.
    /// </summary>
    public class NewCraftsDelayAtASwitchTests
    {
        private const string Left = "craft-left";
        private const string Taken = "craft-taken";
        private const double SwitchUt = 1000.0;

        private const string Ground = ScriptedContactGame.Home;
        private const string EngineHome = ScriptedContactGame.Far;
        private const string Crewed = ScriptedContactGame.Relay;

        /// <summary>One engine flying two craft, and one more screen at each centre asked for that takes its delay.</summary>
        private sealed class Flight : IAsyncDisposable
        {
            private readonly List<(string Centre, TestClient Client, CentreView View)> _screens = new List<(string, TestClient, CentreView)>();
            private readonly HashSet<string> _recorded = new HashSet<string> { Left, Taken };

            private Flight(ReckonedVantageWorld world) => World = world;

            public ReckonedVantageWorld World { get; }

            public CentreView At(string centre) => _screens.Single(screen => screen.Centre == centre).View;

            public static Task<Flight> StartAsync(ScriptedContactGame game, params string[] centres) => StartAsync(game, _ => { }, centres);

            public static async Task<Flight> StartAsync(ScriptedContactGame game, Action<ChannelEngine> beforeStart, params string[] centres)
            {
                var world = await ReckonedVantageWorld.StartAsync(
                    game,
                    seatAboardActive: true,
                    beforeStart: engine =>
                    {
                        engine.FollowActiveCraft(ScriptedContactUplink.ActiveTelemetryTopic);
                        beforeStart(engine);
                    });
                var flight = new Flight(world);
                foreach (var centre in centres)
                {
                    await flight.SitDownAtAsync(centre);
                }
                return flight;
            }

            public async Task SitDownAtAsync(string centre)
            {
                var (client, view) = await World.SitDownAtAsync(centre, ContactPlanSource.DelayTopic, ScriptedContactUplink.ActiveTelemetryTopic);
                _screens.Add((centre, client, view));
            }

            /// <summary>Holds back a craft's own recording, as before it was launched.</summary>
            public void NotYetFlown(string craft) => _recorded.Remove(craft);

            public void Launched(string craft) => _recorded.Add(craft);

            /// <summary>The craft on screen records its reading through its own topics, and the other into its lane, as the game records a craft in the background.</summary>
            public void Tick(double ut)
            {
                foreach (var craft in _recorded.Where(craft => craft != World.Game.ActiveNow))
                {
                    World.Engine.WriteCraftSnapshot(craft, new KspSnapshot
                    {
                        Ut = ut,
                        Values = new Dictionary<string, object?> { ["activeValue"] = ut },
                    });
                }
                World.Game.ActiveValue = ut;
                World.Tick(ut);
            }

            public void Fly(double from, double to, double step = 1.0)
            {
                for (var ut = from; ut <= to; ut += step)
                {
                    Tick(ut);
                }
            }

            public Task SettleAsync() => Task.WhenAll(_screens.Select(screen => ReckonedVantageWorld.SettleAsync(screen.Client, screen.View)));

            public async ValueTask DisposeAsync()
            {
                foreach (var screen in _screens)
                {
                    await screen.Client.DisposeAsync();
                }
                await World.DisposeAsync();
            }
        }

        /// <summary>Two craft and their delays from every centre; the pilot's own seat is aboard <see cref="ScriptedContactGame.ActiveGuid"/>, which neither is unless a test says so.</summary>
        private static ScriptedContactGame Game(double left, double taken)
        {
            var game = new ScriptedContactGame { RelayIsEngineCentre = true, ActiveNow = Left };
            game.CraftSeconds[Left] = From(left);
            game.CraftSeconds[Taken] = From(taken);
            return game;
        }

        private static Dictionary<string, double> From(double seconds) => new Dictionary<string, double>
        {
            [Ground] = seconds,
            [EngineHome] = seconds,
            [Crewed] = seconds,
        };

        private static List<(double? OneWaySeconds, double ValidAt)> Since(CentreView view, double ut) =>
            view.Delays.Where(delay => delay.ValidAt >= ut).ToList();

        private static string Listed(IEnumerable<(double? OneWaySeconds, double ValidAt)> delays) =>
            string.Join("; ", delays.Select(delay => "UT " + delay.ValidAt + ": " + (delay.OneWaySeconds?.ToString() ?? "none")).DefaultIfEmpty("nothing"));

        private static string? Source(CentreView view)
        {
            using var delay = JsonDocument.Parse(view.Latest(ContactPlanSource.DelayTopic)!);
            return delay.RootElement.GetProperty("meta").GetProperty("source").GetString();
        }

        /// <summary>The delay from the switch's own tick on, and never a second in which the centre holds none or another.</summary>
        private static void AssertSentFrom(CentreView view, double ut, double seconds)
        {
            var sent = Since(view, ut);
            Assert.True(sent.Count > 0 && sent[0].ValidAt == ut, "the delay was not sent with the switch at UT " + ut + ": " + Listed(sent));
            Assert.All(sent, delay => Assert.Equal(seconds, delay.OneWaySeconds!.Value, 6));
        }

        [Theory]
        [InlineData(240.0, 240.0, Ground)]
        [InlineData(240.0, 10.0, Ground)]
        [InlineData(10.0, 240.0, Ground)]
        [InlineData(240.0, 240.0, EngineHome)]
        [InlineData(240.0, 10.0, EngineHome)]
        [InlineData(10.0, 240.0, EngineHome)]
        [InlineData(240.0, 240.0, Crewed)]
        [InlineData(240.0, 10.0, Crewed)]
        [InlineData(10.0, 240.0, Crewed)]
        public async Task ACentreIsSentTheNewCraftsDelayWithTheSwitch(double left, double taken, string centre)
        {
            await using var flight = await Flight.StartAsync(Game(left, taken), centre);
            flight.Fly(600.0, SwitchUt - 1.0, 7.0);

            flight.World.Game.ActiveNow = Taken;
            flight.Fly(SwitchUt, SwitchUt + taken + 5.0);
            await flight.SettleAsync();

            AssertSentFrom(flight.At(centre), SwitchUt, taken);
            Assert.Equal("vessel:" + Taken, Source(flight.At(centre)));
        }

        /// <summary>Which craft the game is flying, said to every centre at once as the game's own Uplink says it.</summary>
        private sealed class NamesTheActiveCraft : ISitrepUplink
        {
            private readonly ScriptedContactGame _game;

            public NamesTheActiveCraft(ScriptedContactGame game) => _game = game;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "names-the-active-craft",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    new ChannelDeclaration
                    {
                        Kind = SampleKind.Discrete,
                        Requires = Requirement.None,
                        Topic = SystemViewProvider.ActiveVesselTopic,
                        Delivery = Delivery.LossyLatest,
                        Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                        Delay = DelayRole.TrueNow,
                    },
                },
            };

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public void Register(IUplinkHost host) => host.AddChannelSource(
                SystemViewProvider.ActiveVesselTopic,
                _ => new Dictionary<string, object?> { ["vesselId"] = _game.ActiveNow, ["name"] = _game.ActiveNow });
        }

        /// <summary>So little wall time a tick that no look falls due on its own.</summary>
        private const float BetweenLooks = 0.0001f;

        /// <summary>
        /// The game is looked at every half second and a switch can fall anywhere
        /// between two looks. The new craft's delay is on the wire before the word
        /// that it is active, so no screen names a craft it has no delay for.
        /// </summary>
        [Theory]
        [InlineData(240.0, 240.0)]
        [InlineData(240.0, 10.0)]
        [InlineData(10.0, 240.0)]
        public async Task ASwitchBetweenTwoLooksSendsTheNewCraftsDelayBeforeItsName(double left, double taken)
        {
            var game = Game(left, taken);
            await using var flight = await Flight.StartAsync(game, engine => engine.RegisterUplink(new NamesTheActiveCraft(game)));
            var (client, _) = await flight.World.SitDownAtAsync(Ground, ContactPlanSource.DelayTopic, SystemViewProvider.ActiveVesselTopic);
            await using var screen = client;
            flight.Fly(600.0, SwitchUt - 2.0, 7.0);

            flight.World.Uplink.WallPerTick = BetweenLooks;
            // Takes the look the clock already owes, so the switch falls between two.
            flight.Tick(SwitchUt - 1.0);
            game.ActiveNow = Taken;
            flight.Fly(SwitchUt, SwitchUt + 3.0);

            var sent = new List<string>();
            await foreach (var (topic, payload, validAt) in FramesAsync(client))
            {
                if (validAt < SwitchUt)
                {
                    continue;
                }
                if (topic == ContactPlanSource.DelayTopic)
                {
                    sent.Add("delay of " + payload.GetProperty("meta").GetProperty("source").GetString() + ": " + Math.Round(payload.GetProperty("oneWaySeconds").GetDouble(), 6));
                }
                if (topic == SystemViewProvider.ActiveVesselTopic)
                {
                    sent.Add("name of " + payload.GetProperty("vesselId").GetString());
                }
            }
            Assert.Equal(new[] { "delay of vessel:" + Taken + ": " + taken, "name of " + Taken }, sent.Take(2));
        }

        /// <summary>A switch is one more look and not one a frame, whether the clock is racing or the scene has yet to fill its vessel list.</summary>
        [Theory]
        [InlineData(1000.0, false)]
        [InlineData(0.02, true)]
        public async Task ASwitchLooksAtTheGameOnce(double utPerTick, bool loading)
        {
            await using var flight = await Flight.StartAsync(Game(240.0, 240.0));
            flight.Fly(600.0, SwitchUt - 1.0, 7.0);
            var game = flight.World.Game;
            flight.World.Uplink.WallPerTick = BetweenLooks;
            flight.Tick(SwitchUt);
            var before = game.LooksTaken;

            game.ActiveNow = Taken;
            game.ListNotStanding = loading;
            for (var tick = 1; tick <= 30; tick++)
            {
                flight.Tick(SwitchUt + (tick * utPerTick));
            }

            Assert.Equal(1, game.LooksTaken - before);
        }

        private static async IAsyncEnumerable<(string Topic, JsonElement Payload, double ValidAt)> FramesAsync(TestClient client)
        {
            while (true)
            {
                string raw;
                try
                {
                    raw = await client.ReceiveAsync(TestBudgets.Quiet);
                }
                catch (OperationCanceledException)
                {
                    yield break;
                }
                using var frame = JsonDocument.Parse(raw);
                if (frame.RootElement.TryGetProperty("payload", out var payload) && frame.RootElement.TryGetProperty("topic", out var topic)
                    && payload.ValueKind == JsonValueKind.Object)
                {
                    yield return (topic.GetString()!, payload.Clone(), frame.RootElement.GetProperty("meta").GetProperty("validAt").GetDouble());
                }
            }
        }

        [Theory]
        [InlineData(240.0, 240.0)]
        [InlineData(240.0, 10.0)]
        [InlineData(10.0, 240.0)]
        public async Task TheCraftLeftIsStillHeardWhenItIsPutBackOnScreen(double left, double taken)
        {
            await using var flight = await Flight.StartAsync(Game(left, taken), Ground);
            flight.Fly(600.0, SwitchUt - 1.0, 7.0);
            flight.World.Game.ActiveNow = Taken;
            flight.Fly(SwitchUt, SwitchUt + 19.0);

            flight.World.Game.ActiveNow = Left;
            flight.Fly(SwitchUt + 20.0, SwitchUt + 20.0 + left + 5.0);
            await flight.SettleAsync();

            AssertSentFrom(flight.At(Ground), SwitchUt + 20.0, left);
            Assert.Equal("vessel:" + Left, Source(flight.At(Ground)));
        }

        /// <summary>The crew aboard are no distance from the craft they are in, whatever the craft they left was from it.</summary>
        [Theory]
        [InlineData(240.0)]
        [InlineData(10.0)]
        public async Task AScreenAboardTheNewCraftReadsItLiveFromTheSwitch(double left)
        {
            const string aboard = ScriptedContactGame.ActiveGuid;
            var game = Game(left, left);
            game.CraftSeconds.Remove(Taken);
            game.CraftSeconds[aboard] = From(left);
            game.CraftSeconds[aboard][ScriptedContactGame.Active] = 0.0;
            game.CraftSeconds[Left][ScriptedContactGame.Active] = left;
            await using var flight = await Flight.StartAsync(game, ScriptedContactGame.Active);
            flight.NotYetFlown(Taken);
            flight.Launched(aboard);
            flight.Fly(600.0, SwitchUt - 1.0, 7.0);

            flight.World.Game.ActiveNow = aboard;
            flight.Fly(SwitchUt, SwitchUt + left + 5.0);
            await flight.SettleAsync();

            var seat = flight.At(ScriptedContactGame.Active);
            Assert.DoesNotContain(Since(seat, SwitchUt), delay => delay.OneWaySeconds > 0.0);
            var made = seat.Telemetry.Where(reading => reading.ValidAt >= SwitchUt).ToList();
            Assert.Equal(SwitchUt, made[0].ValidAt);
            Assert.All(made, reading => Assert.Equal(reading.ValidAt, reading.DeliveredAt));
        }

        [Fact]
        public async Task AScreenThatSitsDownAfterTheSwitchIsSentTheDelayAtOnce()
        {
            await using var flight = await Flight.StartAsync(Game(240.0, 240.0));
            flight.Fly(600.0, SwitchUt - 1.0, 7.0);
            flight.World.Game.ActiveNow = Taken;
            flight.Fly(SwitchUt, SwitchUt + 4.0);

            await flight.SitDownAtAsync(Ground);
            flight.Fly(SwitchUt + 5.0, SwitchUt + 30.0);
            await flight.SettleAsync();

            AssertSentFrom(flight.At(Ground), SwitchUt + 5.0, 240.0);
        }

        /// <summary>
        /// A centre is sent what it can know: the delay the newest reading to
        /// reach it came by. The new craft took a shorter route 50 s before the
        /// switch, and the centre hears of it when the first reading over it lands.
        /// </summary>
        [Fact]
        public async Task TheDelaySentIsTheOneTheNewestReadingToArriveCameByAndNotTheRouteOfNow()
        {
            await using var flight = await Flight.StartAsync(Game(240.0, 240.0), Ground, Crewed);
            flight.Fly(600.0, SwitchUt - 51.0);
            flight.World.Game.CraftSeconds[Taken] = From(100.0);
            flight.Fly(SwitchUt - 50.0, SwitchUt - 1.0);

            flight.World.Game.ActiveNow = Taken;
            flight.Fly(SwitchUt, SwitchUt + 110.0);
            await flight.SettleAsync();

            foreach (var centre in new[] { Ground, Crewed })
            {
                var sent = Since(flight.At(centre), SwitchUt);
                Assert.Equal(SwitchUt, sent[0].ValidAt);
                Assert.All(sent.Where(delay => delay.ValidAt < SwitchUt + 50.0), delay => Assert.Equal(240.0, delay.OneWaySeconds!.Value, 6));
                // A look or two after the reading lands, never before it.
                Assert.All(sent.Where(delay => delay.ValidAt > SwitchUt + 52.0), delay => Assert.Equal(100.0, delay.OneWaySeconds!.Value, 6));
            }
        }

        /// <summary>A reading made after the switch still crosses the new craft's whole delay, however soon the figure is sent.</summary>
        [Theory]
        [InlineData(240.0, 10.0)]
        [InlineData(10.0, 240.0)]
        public async Task NoReadingOfTheNewCraftArrivesSoonerForTheDelayBeingSent(double left, double taken)
        {
            await using var flight = await Flight.StartAsync(Game(left, taken), Ground, EngineHome, Crewed);
            flight.Fly(600.0, SwitchUt - 1.0, 7.0);
            flight.World.Game.ActiveNow = Taken;
            flight.Fly(SwitchUt, SwitchUt + taken + 5.0);
            await flight.SettleAsync();

            foreach (var centre in new[] { Ground, EngineHome, Crewed })
            {
                var made = flight.At(centre).Telemetry.Where(reading => reading.ValidAt >= SwitchUt).ToList();
                Assert.NotEmpty(made);
                Assert.All(made, reading => Assert.True(
                    reading.DeliveredAt - reading.ValidAt >= taken - 0.001,
                    "a reading made at " + reading.ValidAt + " reached " + centre + " at " + reading.DeliveredAt));
            }
        }

        [Fact]
        public async Task ACentreWithNoRouteToTheNewCraftIsSentNoDelayAndToldThereIsNoRoute()
        {
            var game = Game(240.0, 240.0);
            game.CraftSeconds[Taken].Remove(Ground);
            await using var flight = await Flight.StartAsync(game);
            var (client, view) = await flight.World.SitDownAtAsync(Ground, ContactPlanSource.DelayTopic, ContactPlanSource.ActiveVesselDelayTopic);
            await using var _ = client;
            flight.Fly(600.0, SwitchUt - 1.0, 7.0);

            game.NoRouteToActive.Add(Ground);
            game.ActiveNow = Taken;
            flight.Fly(SwitchUt, SwitchUt + 250.0);
            await ReckonedVantageWorld.SettleAsync(client, view);

            Assert.DoesNotContain(Since(view, SwitchUt), delay => delay.OneWaySeconds != null);
            using var told = JsonDocument.Parse(view.Latest(ContactPlanSource.ActiveVesselDelayTopic)!);
            Assert.True(told.RootElement.GetProperty("noRoute").GetBoolean());
        }

        /// <summary>The new craft lost its route 100 s before the switch, and what it sent until then is still landing for 140 s after it.</summary>
        [Fact]
        public async Task ACraftWhoseRouteIsGoneIsStillHeardUntilTheLastOfItsReadingsLands()
        {
            await using var flight = await Flight.StartAsync(Game(240.0, 240.0), Ground);
            flight.Fly(600.0, SwitchUt - 101.0);
            flight.World.Game.CraftSeconds[Taken] = new Dictionary<string, double>();
            flight.World.Game.NoRouteToActive.Add(Ground);
            flight.Fly(SwitchUt - 100.0, SwitchUt - 1.0);

            flight.World.Game.ActiveNow = Taken;
            flight.Fly(SwitchUt, SwitchUt + 180.0);
            await flight.SettleAsync();

            var sent = Since(flight.At(Ground), SwitchUt);
            Assert.Equal(SwitchUt, sent[0].ValidAt);
            Assert.All(sent.Where(delay => delay.ValidAt < SwitchUt + 140.0), delay => Assert.Equal(240.0, delay.OneWaySeconds!.Value, 6));
            Assert.Null(sent[sent.Count - 1].OneWaySeconds);
        }

        /// <summary>A craft launched 100 s before the switch has said nothing that can have arrived, so its delay is sent when the first of it does.</summary>
        [Fact]
        public async Task ACraftRecordedForLessThanItsDelayIsWaitedForUntilItsFirstReadingArrives()
        {
            var game = Game(10.0, 240.0);
            game.CraftSeconds.Remove(Taken);
            await using var flight = await Flight.StartAsync(game, Ground, Crewed);
            flight.NotYetFlown(Taken);
            flight.Fly(600.0, SwitchUt - 101.0, 7.0);
            flight.Launched(Taken);
            game.CraftSeconds[Taken] = From(240.0);
            flight.Fly(SwitchUt - 100.0, SwitchUt - 1.0);

            flight.World.Game.ActiveNow = Taken;
            flight.Fly(SwitchUt, SwitchUt + 160.0);
            await flight.SettleAsync();

            foreach (var centre in new[] { Ground, Crewed })
            {
                var sent = Since(flight.At(centre), SwitchUt).Where(delay => delay.OneWaySeconds != null).ToList();
                Assert.InRange(sent[0].ValidAt, SwitchUt + 140.0, SwitchUt + 141.0);
                Assert.All(sent, delay => Assert.Equal(240.0, delay.OneWaySeconds!.Value, 6));
            }
        }

        /// <summary>
        /// A switch to a craft that is not loaded loads the scene again. The
        /// game saves and reads back the same moment, and has no route to the
        /// craft for the first looks after it, while its links come up.
        /// </summary>
        [Fact]
        public async Task ASwitchThatLoadsTheSceneAgainIsSentTheDelayAtOnce()
        {
            await using var flight = await Flight.StartAsync(Game(240.0, 240.0), Ground, EngineHome);
            flight.Fly(600.0, SwitchUt - 1.0, 7.0);

            var engine = flight.World.Engine;
            var save = engine.DeliverySnapshotNow();
            engine.NoteSaved(save, null, SwitchUt - 1.0, token: "scene");
            engine.SetGameState(GamePhase.Loading, "FLIGHT");
            engine.NoteSaveReloaded(save, null, SwitchUt - 1.0, token: "scene");
            engine.SetGameState(GamePhase.Ready, "FLIGHT");
            var routed = flight.World.Game.CraftSeconds[Taken];
            flight.World.Game.CraftSeconds[Taken] = new Dictionary<string, double>();
            flight.World.Game.LinksSettling = true;
            flight.World.Game.ActiveNow = Taken;
            flight.Fly(SwitchUt, SwitchUt + 2.0);
            flight.World.Game.LinksSettling = false;
            flight.World.Game.CraftSeconds[Taken] = routed;
            flight.Fly(SwitchUt + 3.0, SwitchUt + 250.0);
            await flight.SettleAsync();

            AssertSentFrom(flight.At(Ground), SwitchUt, 240.0);
            AssertSentFrom(flight.At(EngineHome), SwitchUt, 240.0);
        }

        /// <summary>A load starts every centre with nothing arrived since, so the craft on screen is waited for as it was before. A revert is the clock going back with no save named.</summary>
        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task ALoadStillWaitsOneDelayForTheCraftOnScreen(bool another)
        {
            await using var flight = await Flight.StartAsync(Game(240.0, 240.0), Ground);
            flight.Fly(400.0, SwitchUt - 1.0, 7.0);

            var engine = flight.World.Engine;
            if (another)
            {
                engine.NoteLoadStarted();
                engine.NoteGameLoaded(engine.DeliverySnapshotNow(), savedUt: 900.0, token: "quicksave");
            }
            flight.Fly(900.0, 1150.0);
            await flight.SettleAsync();

            var reload = flight.At(Ground).Delays.FindLastIndex(delay => delay.ValidAt < 899.0);
            var after = flight.At(Ground).Delays.Skip(reload + 1).Where(delay => delay.ValidAt >= 900.0 && delay.ValidAt <= 1150.0).ToList();
            Assert.DoesNotContain(after, delay => delay.ValidAt > 999.5 && delay.ValidAt < 1139.5 && delay.OneWaySeconds != null);
            Assert.Contains(after, delay => delay.ValidAt >= 1139.5 && delay.OneWaySeconds != null);
        }
    }
}
