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
    /// A centre knows that its route to the active craft was lost or regained when
    /// the signal, or its absence, reaches it. The header reads that from
    /// <c>commandCentre.activeVesselDelay</c> and the CommNet widget from
    /// <c>comms.link</c> and <c>comms.delay</c>, so at each centre the three say the
    /// same thing at every moment.
    /// </summary>
    public class RouteNewsReachesEachCentreTests
    {
        private const string Flown = ScriptedContactGame.ActiveGuid;
        private const string Other = "craft-two";

        private const string Near = ScriptedContactGame.Relay;
        private const string Distant = ScriptedContactGame.Home;

        /// <summary>The centre the engine takes for home.</summary>
        private const string HomeCentre = ScriptedContactGame.Far;

        private const double NearSeconds = 20.0;
        private const double DistantSeconds = 60.0;
        private const double HomeSeconds = 40.0;

        private const string Delay = "delay";
        private const string Disconnected = "disconnected";
        private const string Awaiting = "awaiting";
        private const string NotReported = "not reported";

        private static Dictionary<string, double> Routed() => new Dictionary<string, double>
        {
            [Near] = NearSeconds,
            [Distant] = DistantSeconds,
            [HomeCentre] = HomeSeconds,
        };

        private static Dictionary<string, double> OutOfContact() => new Dictionary<string, double>();

        [Fact]
        public async Task ALostRouteAndARegainedOneAreEachKnownOneDelayLater()
        {
            await using var flight = await Flight.StartAsync();
            flight.Fly(1, 199);
            flight.Game.CraftSeconds[Flown] = OutOfContact();
            flight.Fly(200, 399);
            flight.Game.CraftSeconds[Flown] = Routed();
            flight.Fly(400, 480);

            var said = await flight.SaidAsync();
            Assert.Equal(new[] { (100.0, Delay), (200.0 + NearSeconds, Disconnected), (400.0 + NearSeconds, Delay) }, said[Near].HeaderFrom(100.0));
            Assert.Equal(new[] { (100.0, Delay), (200.0 + DistantSeconds, Disconnected), (400.0 + DistantSeconds, Delay) }, said[Distant].HeaderFrom(100.0));
        }

        /// <summary>An outage shorter than the delay is over before the centre hears it began.</summary>
        [Fact]
        public async Task AnOutageShorterThanTheDelayIsHeardWholeOneDelayLater()
        {
            await using var flight = await Flight.StartAsync();
            flight.Fly(1, 199);
            flight.Game.CraftSeconds[Flown] = OutOfContact();
            flight.Fly(200, 209);
            flight.Game.CraftSeconds[Flown] = Routed();
            flight.Fly(210, 290);

            var said = await flight.SaidAsync();
            Assert.Equal(new[] { (100.0, Delay), (200.0 + NearSeconds, Disconnected), (210.0 + NearSeconds, Delay) }, said[Near].HeaderFrom(100.0));
            Assert.Equal(new[] { (100.0, Delay), (200.0 + DistantSeconds, Disconnected), (210.0 + DistantSeconds, Delay) }, said[Distant].HeaderFrom(100.0));
        }

        /// <summary>The craft is still linked to another centre, so its own report never says the link went down.</summary>
        [Fact]
        public async Task ARouteThroughARelayLostToOneCentreIsKnownThereOneDelayLater()
        {
            await using var flight = await Flight.StartAsync(relayed: true);
            flight.Fly(1, 199);
            flight.Game.GameRoutes.Remove(Distant);
            flight.Game.NoRouteToActive.Add(Distant);
            flight.Fly(200, 399);
            flight.Game.GameRoutes[Distant] = ThroughTheRelay();
            flight.Game.NoRouteToActive.Remove(Distant);
            flight.Fly(400, 480);

            var said = await flight.SaidAsync();
            Assert.Equal(new[] { (100.0, Delay) }, said[Near].HeaderFrom(100.0));
            Assert.Equal(new[] { (100.0, Delay), (200.0 + DistantSeconds, Disconnected), (400.0 + DistantSeconds, Delay) }, said[Distant].HeaderFrom(100.0));
        }

        /// <summary>A craft that changes from a relay to a longer direct route never drops out.</summary>
        [Fact]
        public async Task ARerouteIsNoLossAndItsDelayIsListedWhenItArrives()
        {
            const double direct = 90.0;
            await using var flight = await Flight.StartAsync(relayed: true);
            flight.Fly(1, 199);
            flight.Game.GameRoutes[Distant] = ScriptedContactGame.RouteOf(Flown, Distant, direct);
            flight.Fly(200, 320);

            var said = await flight.SaidAsync();
            Assert.Equal(new[] { (100.0, Delay) }, said[Distant].HeaderFrom(100.0));
            Assert.Equal(DistantSeconds, said[Distant].OwnSecondsAt(200.0 + direct - 1.0)!.Value, 3);
            Assert.Equal(direct, said[Distant].OwnSecondsAt(200.0 + direct)!.Value, 3);
        }

        [Fact]
        public async Task ACentreThatNeverHadARouteSaysSoAtOnceAndUntilTheFirstOneArrives()
        {
            await using var flight = await Flight.StartAsync(OutOfContact());
            flight.Fly(1, 99);
            flight.Game.CraftSeconds[Flown] = Routed();
            flight.Fly(100, 180);

            var said = await flight.SaidAsync();
            Assert.Equal(new[] { (1.0, Disconnected), (100.0 + NearSeconds, Delay) }, said[Near].HeaderFrom(1.0));
            Assert.Equal(new[] { (1.0, Disconnected), (100.0 + DistantSeconds, Delay) }, said[Distant].HeaderFrom(1.0));
        }

        [Fact]
        public async Task ADestroyedCraftIsLostToEachCentreOneDelayLater()
        {
            await using var flight = await Flight.StartAsync();
            flight.Fly(1, 199);
            flight.Game.CraftSeconds[Flown] = OutOfContact();
            flight.Game.ActiveDestroyed = true;
            flight.Fly(200, 300);

            var said = await flight.SaidAsync();
            Assert.Equal(new[] { (100.0, Delay), (200.0 + NearSeconds, Disconnected) }, said[Near].HeaderFrom(100.0));
            Assert.Equal(new[] { (100.0, Delay), (200.0 + DistantSeconds, Disconnected) }, said[Distant].HeaderFrom(100.0));
        }

        [Fact]
        public async Task ASwitchToACraftWhoseLossIsStillCrossingSaysNothingOfTheLoss()
        {
            await using var flight = await Flight.StartAsync();
            flight.Fly(1, 199);
            flight.Game.CraftSeconds[Other] = OutOfContact();
            flight.Fly(200, 209);
            flight.Game.ActiveNow = Other;
            flight.Fly(210, 300);

            var said = await flight.SaidAsync();
            Assert.Equal(new[] { (100.0, Delay), (200.0 + NearSeconds, Disconnected) }, said[Near].HeaderFrom(100.0));
            Assert.Equal(new[] { (100.0, Delay), (200.0 + DistantSeconds, Disconnected) }, said[Distant].HeaderFrom(100.0));
        }

        [Fact]
        public async Task ASwitchAwayFromACraftWhoseLossIsStillCrossingSaysNothingOfTheLoss()
        {
            await using var flight = await Flight.StartAsync();
            flight.Fly(1, 199);
            flight.Game.CraftSeconds[Flown] = OutOfContact();
            flight.Fly(200, 209);
            flight.Game.ActiveNow = Other;
            flight.Fly(210, 300);

            var said = await flight.SaidAsync();
            Assert.Equal(new[] { (100.0, Delay) }, said[Near].HeaderFrom(100.0));
            Assert.Equal(new[] { (100.0, Delay) }, said[Distant].HeaderFrom(100.0));
        }

        /// <summary>The save was made with a loss still on its way: loading it puts the loss back on its way.</summary>
        [Fact]
        public async Task ALossCrossingAtAQuicksaveArrivesWhenItWouldHaveAfterTheLoad()
        {
            await using var flight = await Flight.StartAsync();
            flight.Fly(1, 199);
            flight.Game.CraftSeconds[Flown] = OutOfContact();
            flight.Fly(200, 230);
            var load = flight.Quicksave(230);
            flight.Fly(231, 300);
            await flight.SaidAsync();

            load();
            flight.Fly(231, 300);

            var said = await flight.SaidAsync();
            Assert.Equal(new[] { (231.0, true) }, said[Near].NoRouteFrom(231.0));
            Assert.Equal(new[] { (231.0, false), (200.0 + DistantSeconds, true) }, said[Distant].NoRouteFrom(231.0));
        }

        [Fact]
        public async Task ALossMadeAfterAQuicksaveIsNotKnownAfterTheLoad()
        {
            await using var flight = await Flight.StartAsync();
            flight.Fly(1, 199);
            var load = flight.Quicksave(199);
            flight.Game.CraftSeconds[Flown] = OutOfContact();
            flight.Fly(200, 300);
            await flight.SaidAsync();

            flight.Game.CraftSeconds[Flown] = Routed();
            load();
            flight.Fly(200, 280);

            var said = await flight.SaidAsync();
            foreach (var (centre, seconds) in new[] { (Near, NearSeconds), (Distant, DistantSeconds) })
            {
                Assert.Equal(new[] { (200.0, false) }, said[centre].NoRouteFrom(200.0));
                Assert.Equal(seconds, said[centre].OwnSecondsAt(200.0)!.Value, 3);
            }
        }

        [Fact]
        public async Task TheHomeCentreIsSentWhatItWas()
        {
            await using var flight = await Flight.StartAsync();
            flight.Fly(1, 199);
            flight.Game.CraftSeconds[Flown] = OutOfContact();
            flight.Fly(200, 299);
            flight.Game.CraftSeconds[Flown] = Routed();
            flight.Fly(300, 360);

            var home = (await flight.SaidAsync())[HomeCentre];
            Assert.Equal(new[] { (100.0, false), (200.0, true), (300.0, false) }, home.NoRouteFrom(100.0));
            Assert.All(home.Moments, moment => Assert.Null(moment.OwnSeconds));
        }

        /// <summary>The craft to the relay, and the relay on to the distant centre.</summary>
        private static IReadOnlyList<CommsHop> ThroughTheRelay()
        {
            var up = ScriptedContactGame.RouteOf(Flown, Near, NearSeconds)[0];
            var down = ScriptedContactGame.RouteOf(up.To, Distant, DistantSeconds - NearSeconds)[0];
            return new[] { up, down };
        }

        /// <summary>What a centre had been sent by one moment.</summary>
        private sealed record Moment(double Ut, bool? Linked, bool? NoRoute, double? OwnSeconds, bool DelaySent, double? DelaySeconds)
        {
            /// <summary>What the header draws at a centre that is not home.</summary>
            public string Header =>
                NoRoute == true || Linked == false ? Disconnected
                : Linked == null ? Awaiting
                : OwnSeconds == null ? NotReported
                : Delay;

            /// <summary>The same question answered as the CommNet widget answers it, from the link's report and the delay.</summary>
            public string Widget =>
                Linked == false || (DelaySent && DelaySeconds == null) ? Disconnected
                : Linked == null ? Awaiting
                : Delay;
        }

        private sealed class Said
        {
            public Said(string centre, IReadOnlyList<Moment> moments)
            {
                Centre = centre;
                Moments = moments;
            }

            private string Centre { get; }

            public IReadOnlyList<Moment> Moments { get; }

            /// <summary>What the header drew from <paramref name="ut"/> on, by when it began to, having checked it against the widget at every moment.</summary>
            public (double Ut, string Header)[] HeaderFrom(double ut)
            {
                var since = Since(ut);
                Assert.All(since, moment => Assert.True(moment.Header == moment.Widget, $"{Centre} at {moment.Ut}: header {moment.Header}, widget {moment.Widget}"));
                return Changes(since, moment => moment.Header);
            }

            public (double Ut, bool NoRoute)[] NoRouteFrom(double ut) => Changes(Since(ut), moment => moment.NoRoute == true);

            public double? OwnSecondsAt(double ut) => Since(ut)[0].OwnSeconds;

            private List<Moment> Since(double ut)
            {
                var since = Moments.Where(moment => moment.Ut >= ut).ToList();
                Assert.NotEmpty(since);
                return since;
            }

            private static (double, T)[] Changes<T>(IEnumerable<Moment> moments, Func<Moment, T> read)
            {
                var changes = new List<(double, T)>();
                foreach (var moment in moments)
                {
                    if (changes.Count == 0 || !Equals(changes[changes.Count - 1].Item2, read(moment)))
                    {
                        changes.Add((moment.Ut, read(moment)));
                    }
                }
                return changes.ToArray();
            }
        }

        /// <summary>Two craft and a screen at each of three centres, each its own distance from the craft.</summary>
        private sealed class Flight : IAsyncDisposable
        {
            private readonly ReckonedVantageWorld _world;
            private readonly Dictionary<string, TestClient> _screens = new Dictionary<string, TestClient>();

            private Flight(ReckonedVantageWorld world) => _world = world;

            public ScriptedContactGame Game => _world.Game;

            /// <param name="flown">The signal delays of the craft on screen, or null for <see cref="Routed"/>.</param>
            /// <param name="relayed">Whether the craft on screen reaches the distant centre through the relay instead.</param>
            public static async Task<Flight> StartAsync(Dictionary<string, double>? flown = null, bool relayed = false)
            {
                var game = new ScriptedContactGame { RelayIsEngineCentre = true, RelayIsCentre = true, TracksBySight = false };
                game.CraftSeconds[Other] = Routed();
                if (relayed)
                {
                    game.GameRoutes[Near] = ScriptedContactGame.RouteOf(Flown, Near, NearSeconds);
                    game.GameRoutes[Distant] = ThroughTheRelay();
                    game.GameRoutes[HomeCentre] = ScriptedContactGame.RouteOf(Flown, HomeCentre, HomeSeconds);
                }
                else
                {
                    game.CraftSeconds[Flown] = flown ?? Routed();
                    NoteLinks(game);
                }
                var flight = new Flight(await ReckonedVantageWorld.StartAsync(game, beforeStart: engine =>
                {
                    engine.FollowActiveCraft(ChannelEngine.ConnectivityMetaTopic);
                    engine.FollowActiveCraft(ScriptedContactUplink.ActiveTelemetryTopic);
                }));
                foreach (var centre in new[] { Near, Distant, HomeCentre })
                {
                    var (client, _) = await flight._world.SitDownAtAsync(
                        centre, ChannelEngine.ConnectivityMetaTopic, ContactPlanSource.ActiveVesselDelayTopic, ContactPlanSource.DelayTopic);
                    flight._screens[centre] = client;
                }
                return flight;
            }

            public void Fly(double from, double to)
            {
                for (var ut = from; ut <= to; ut++)
                {
                    NoteLinks(Game);
                    foreach (var craft in Game.CraftSeconds.Where(craft => craft.Key != Game.ActiveNow))
                    {
                        _world.Engine.WriteCraftSnapshot(craft.Key, new KspSnapshot
                        {
                            Ut = ut,
                            Values = new Dictionary<string, object?> { ["activeValue"] = ut, [ScriptedContactUplink.CraftLinkKey] = craft.Value.Count > 0 },
                        });
                    }
                    Game.ActiveValue = ut;
                    _world.Tick(ut);
                }
            }

            /// <summary>Saves the game at <paramref name="ut"/>, and returns what loads that save.</summary>
            public Action Quicksave(double ut)
            {
                var delivery = _world.Engine.DeliverySnapshotNow();
                var heard = HeardSnapshotCodec.Encode(_world.Engine.HeardSnapshotNow()!);
                _world.Engine.NoteSaved(delivery, null, ut, token: "quicksave");
                return () =>
                {
                    _world.Engine.SetGameState(GamePhase.Loading, "FLIGHT");
                    _world.Engine.NoteGameLoaded(delivery, HeardSnapshotCodec.Decode(heard), ut, token: "quicksave");
                    _world.Engine.SetGameState(GamePhase.Ready, "FLIGHT");
                };
            }

            /// <summary>What each centre was sent since the last call, moment by moment.</summary>
            public async Task<Dictionary<string, Said>> SaidAsync()
            {
                var said = await Task.WhenAll(_screens.Select(async screen =>
                    (screen.Key, Said: Read(screen.Key, await DrainAllStreamDataAsync(screen.Value, TestBudgets.Quiet)))));
                return said.ToDictionary(centre => centre.Key, centre => centre.Said);
            }

            public async ValueTask DisposeAsync()
            {
                foreach (var screen in _screens.Values)
                {
                    await screen.DisposeAsync();
                }
                await _world.DisposeAsync();
            }

            /// <summary>Sets the plain link and route figures of the game from the table of the craft on screen, where it has one.</summary>
            private static void NoteLinks(ScriptedContactGame game)
            {
                if (!game.CraftSeconds.TryGetValue(game.ActiveNow, out var seconds))
                {
                    return;
                }
                game.ActiveConnected = seconds.Count > 0;
                game.NoRouteToActive.Clear();
                foreach (var centre in Routed().Keys.Where(centre => !seconds.ContainsKey(centre)))
                {
                    game.NoRouteToActive.Add(centre);
                }
            }

            private static Said Read(string centre, IEnumerable<StreamData<object?>> frames)
            {
                var moments = new List<Moment>();
                var now = new Moment(0.0, null, null, null, false, null);
                foreach (var together in frames.Where(frame => frame.Payload != null).GroupBy(frame => frame.Meta.DeliveredAt))
                {
                    now = now with { Ut = together.Key };
                    foreach (var frame in together)
                    {
                        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(frame.Payload));
                        var payload = doc.RootElement;
                        now = frame.Topic switch
                        {
                            ChannelEngine.ConnectivityMetaTopic => now with { Linked = payload.GetProperty("connected").GetBoolean() },
                            ContactPlanSource.DelayTopic => now with { DelaySent = true, DelaySeconds = SecondsOf(payload) },
                            ContactPlanSource.ActiveVesselDelayTopic => now with
                            {
                                NoRoute = payload.GetProperty("noRoute").GetBoolean(),
                                OwnSeconds = payload.GetProperty("centres").EnumerateArray()
                                    .Where(entry => entry.GetProperty("id").GetString() == centre)
                                    .Select(SecondsOf)
                                    .FirstOrDefault(),
                            },
                            _ => now,
                        };
                    }
                    moments.Add(now);
                }
                return new Said(centre, moments);
            }

            private static double? SecondsOf(JsonElement payload)
            {
                var seconds = payload.GetProperty("oneWaySeconds");
                return seconds.ValueKind == JsonValueKind.Null ? null : seconds.GetDouble();
            }
        }
    }
}
