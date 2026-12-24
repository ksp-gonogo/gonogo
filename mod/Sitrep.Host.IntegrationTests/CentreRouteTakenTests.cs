using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Host.Comms;
using Sitrep.Propagation;
using Xunit;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// At a centre the game routes the active craft's samples to, comms.path
    /// and comms.delay describe that route, the one the delay ledger times the
    /// samples by, even where the centre's own plan has a different and
    /// shorter path: a backend picks its route by its own measure, such as
    /// link strength or data rate, not by signal delay.
    /// </summary>
    public class CentreRouteTakenTests
    {
        private const string Far = ScriptedContactGame.Far;
        private const string Home = ScriptedContactGame.Home;

        /// <summary>The craft to the relay to the far station, about 50 s of light as the game models it.</summary>
        private static List<CommsHop> FarRoute() => new List<CommsHop>
        {
            new CommsHop { From = ScriptedContactGame.ActiveGuid, To = ScriptedContactGame.RelayGuid, Kind = CommsHopKind.Relay, DistanceMeters = 150_000.0 },
            new CommsHop { From = ScriptedContactGame.RelayGuid, To = ScriptedContactGame.FarHopId, ToIsHome = true, Kind = CommsHopKind.Home, DistanceMeters = 84_000.0 },
        };

        /// <summary>The craft to the relay to the home station, by way of a ground leg the plan never draws.</summary>
        private static List<CommsHop> HomeRoute() => new List<CommsHop>
        {
            new CommsHop { From = ScriptedContactGame.ActiveGuid, To = ScriptedContactGame.RelayGuid, Kind = CommsHopKind.Relay, DistanceMeters = 120_000.0 },
            new CommsHop { From = ScriptedContactGame.RelayGuid, To = ScriptedContactGame.HomeHopId, ToIsHome = true, Kind = CommsHopKind.Home, DistanceMeters = 40_000.0 },
        };

        [Fact]
        public async Task ANonHomeCentresDelayIsHowOldItsSamplesAreWhenTheyArrive()
        {
            var plan = await PlannedDelayAsync(Far);

            var game = new ScriptedContactGame();
            game.GameRoutes[Far] = FarRoute();
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            var seated = await SeatedAsync(world, Far);

            var quoted = Delay(seated.Latest(ContactPlanSource.DelayTopic));
            var age = Age(seated);
            Assert.Equal(ScriptedContactGame.SecondsOver(FarRoute()), quoted!.Value, 6);
            Assert.Equal(quoted.Value, age, 6);
            Assert.NotEqual(plan, quoted);
            Assert.Equal(
                new[] { (ScriptedContactGame.ActiveGuid, ScriptedContactGame.RelayGuid), (ScriptedContactGame.RelayGuid, ScriptedContactGame.FarHopId) },
                Hops(seated.Path));
        }

        [Fact]
        public async Task TheHomeCentresDelayIsHowOldItsSamplesAreOverTheCraftsOwnPathToTheGround()
        {
            var plan = await PlannedDelayAsync(Home);

            var game = new ScriptedContactGame();
            game.GameRoutes[Home] = HomeRoute();
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            var seated = await SeatedAsync(world, Home);

            var quoted = Delay(seated.Latest(ContactPlanSource.DelayTopic));
            Assert.Equal(ScriptedContactGame.SecondsOver(HomeRoute()), quoted!.Value, 6);
            Assert.Equal(quoted.Value, Age(seated), 6);
            Assert.NotEqual(plan, quoted);
            Assert.Equal(
                new[] { ScriptedContactGame.RelayGuid, ScriptedContactGame.HomeHopId },
                Hops(seated.Path).Select(h => h.To).ToArray());
        }

        [Fact]
        public async Task TheNetworkAndTerminusAtACentreAreTheRouteItsSamplesTake()
        {
            // By way of the home station, which the far centre's plan never routes through.
            var game = new ScriptedContactGame();
            game.GameRoutes[Far] = new List<CommsHop>
            {
                new CommsHop { From = ScriptedContactGame.ActiveGuid, To = ScriptedContactGame.HomeHopId, ToIsHome = true, Kind = CommsHopKind.Home, DistanceMeters = 90_000.0 },
                new CommsHop { From = ScriptedContactGame.HomeHopId, To = ScriptedContactGame.FarHopId, FromIsHome = true, ToIsHome = true, Kind = CommsHopKind.Home, DistanceMeters = 60_000.0 },
            };
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            var seated = await SeatedAsync(world, Far);

            using var network = JsonDocument.Parse(seated.Network!);
            Assert.Equal(
                new[] { ScriptedContactGame.ActiveGuid, ScriptedContactGame.HomeHopId, ScriptedContactGame.FarHopId },
                network.RootElement.GetProperty("nodes").EnumerateArray().Select(n => n.GetProperty("id").GetString()).ToArray());
            using var terminus = JsonDocument.Parse(seated.CommandCentre!);
            Assert.Equal(Far, terminus.RootElement.GetProperty("id").GetString());
        }

        [Fact]
        public async Task EachHopOfTheRouteTakenCarriesWhatTheCentreCanWorkOutOfItsStrength()
        {
            var game = new ScriptedContactGame { LinkStrengths = (a, b) => 0.7 };
            game.GameRoutes[Far] = FarRoute();
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            var seated = await SeatedAsync(world, Far);

            using var path = JsonDocument.Parse(seated.Path!);
            var strengths = path.RootElement.GetProperty("hops").EnumerateArray()
                .Select(h => h.TryGetProperty("strength", out var s) && s.ValueKind == JsonValueKind.Number ? s.GetDouble() : (double?)null)
                .ToArray();
            Assert.Equal(new double?[] { 0.7, 0.7 }, strengths);
        }

        [Fact]
        public async Task ACentreTheGameHasNoRouteForKeepsItsPlansPathAndNeverGetsAZero()
        {
            var game = new ScriptedContactGame();
            game.GameRoutes[Far] = FarRoute();
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            var seated = await SeatedAsync(world, Home);

            Assert.Equal(
                new[] { ScriptedContactGame.RelayGuid, ScriptedContactGame.HomeHopId },
                Hops(seated.Path).Select(h => h.To).ToArray());
            Assert.NotEqual(0.0, Delay(seated.Latest(ContactPlanSource.DelayTopic)));
        }

        /// <summary>
        /// The game reroutes the craft by way of the home station. The far
        /// centre learns of it from the samples that travel the new route, so
        /// until the first of them could have arrived, the new route's own
        /// signal delay after the reroute, it is still shown the route its
        /// samples were arriving over, and its delay is that route's.
        /// </summary>
        [Fact]
        public async Task ARerouteReachesACentreOnlyWithTheFirstSampleSentOverIt()
        {
            var rerouted = new List<CommsHop>
            {
                new CommsHop { From = ScriptedContactGame.ActiveGuid, To = ScriptedContactGame.HomeHopId, ToIsHome = true, Kind = CommsHopKind.Home, DistanceMeters = 90_000.0 },
                new CommsHop { From = ScriptedContactGame.HomeHopId, To = ScriptedContactGame.FarHopId, FromIsHome = true, ToIsHome = true, Kind = CommsHopKind.Home, DistanceMeters = 60_000.0 },
            };
            var game = new ScriptedContactGame();
            game.GameRoutes[Far] = FarRoute();
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            var (client, view) = await world.SitDownAtAsync(Far, ContactPlanSource.DelayTopic, ScriptedContactUplink.ActiveTelemetryTopic);
            await using var _ = client;

            void TickThrough(IEnumerable<double> uts)
            {
                foreach (var ut in uts)
                {
                    world.Game.ActiveValue = ut;
                    world.Tick(ut);
                }
            }

            TickThrough(new[] { 1.0, 2.0, 700.0 }.Concat(Enumerable.Range(701, 40).Select(s => (double)s)));
            await Task.WhenAll(world.SettleAsync(), ReckonedVantageWorld.SettleAsync(client, view));
            game.GameRoutes[Far] = rerouted;
            var reroutedAt = 741.0;
            var before = ScriptedContactGame.SecondsOver(FarRoute());
            var after = ScriptedContactGame.SecondsOver(rerouted);
            TickThrough(Enumerable.Range(741, (int)after - 2).Select(s => (double)s));
            await Task.WhenAll(world.SettleAsync(), ReckonedVantageWorld.SettleAsync(client, view));

            Assert.True(view.Stamps[ContactPlanSource.PathTopic].ValidAt > reroutedAt);
            Assert.Equal(ScriptedContactGame.RelayGuid, Hops(view.Path)[0].To);
            Assert.Equal(before, Delay(view.Latest(ContactPlanSource.DelayTopic))!.Value, 6);

            TickThrough(Enumerable.Range(741 + (int)after - 2, 6).Select(s => (double)s));
            await Task.WhenAll(world.SettleAsync(), ReckonedVantageWorld.SettleAsync(client, view));

            Assert.Equal(ScriptedContactGame.HomeHopId, Hops(view.Path)[0].To);
            Assert.Equal(after, Delay(view.Latest(ContactPlanSource.DelayTopic))!.Value, 6);
        }

        /// <summary>
        /// Straight after a scene load the centre has heard nothing of the
        /// route the game takes its samples over, so it is shown no path and
        /// no delay rather than the one hop its plan would draw.
        /// </summary>
        [Fact]
        public async Task ACentreThatHasNotYetHeardTheGamesRouteIsShownNeitherAPlanPathNorADelay()
        {
            var game = new ScriptedContactGame();
            game.GameRoutes[Far] = FarRoute();
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            var (client, view) = await world.SitDownAtAsync(Far, ContactPlanSource.DelayTopic, ScriptedContactUplink.ActiveTelemetryTopic);
            await using var _ = client;
            foreach (var ut in Enumerable.Range(700, 11).Select(s => (double)s))
            {
                world.Game.ActiveValue = ut;
                world.Tick(ut);
            }
            await Task.WhenAll(world.SettleAsync(), ReckonedVantageWorld.SettleAsync(client, view));

            Assert.True(view.Path == null || Hops(view.Path).Length == 0);
            var delay = view.Latest(ContactPlanSource.DelayTopic);
            Assert.True(delay == null || Delay(delay) == null);
        }

        /// <summary>
        /// The craft passes behind a body and the game drops its route home,
        /// while the home centre's plan still holds an open route through the
        /// relay. From the moment the centre learns the route is gone until it
        /// hears the new one, its delay reports no path, so a screen holds the
        /// figure it had rather than taking the plan route's as the signal
        /// delay. Run with no radio reading at all and with one saying the link
        /// is down.
        /// </summary>
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task TheHomeCentresDelayReportsNoPathThroughALossWhileThePlanStillHoldsARoute(bool radioReportsTheLoss)
        {
            Assert.NotNull(await PlannedDelayAsync(Home));

            var game = new ScriptedContactGame();
            game.GameRoutes[Home] = HomeRoute();
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            var (client, view) = await world.SitDownAtAsync(Home, ContactPlanSource.DelayTopic, ScriptedContactUplink.ActiveTelemetryTopic);
            await using var _ = client;

            async Task TickThrough(IEnumerable<int> uts)
            {
                foreach (var ut in uts)
                {
                    world.Game.ActiveValue = ut;
                    world.Tick(ut);
                }
                await Task.WhenAll(world.SettleAsync(), ReckonedVantageWorld.SettleAsync(client, view));
            }

            var seconds = ScriptedContactGame.SecondsOver(HomeRoute());
            await TickThrough(new[] { 1, 2 }.Concat(Enumerable.Range(700, 80)));
            Assert.Equal(seconds, view.Delays[view.Delays.Count - 1].OneWaySeconds!.Value, 6);

            const int lostAt = 780;
            const int returnAt = 900;
            game.GameRoutes.Remove(Home);
            if (radioReportsTheLoss)
            {
                game.Radio = new ContactRadio(
                    ScriptedContactGame.Active,
                    false,
                    0.0,
                    new CommsDegrade { ModelId = "test", ModelName = "Test grading", Level = 1.0 },
                    new RadioHop[0]);
            }
            var before = view.Delays.Count;
            await TickThrough(Enumerable.Range(lostAt, returnAt - lostAt));
            var heardFrom = lostAt + seconds;
            var inTheLoss = view.Delays.Skip(before).Where(d => d.ValidAt >= heardFrom).ToList();
            Assert.NotEmpty(inTheLoss);
            Assert.All(inTheLoss, d => Assert.Null(d.OneWaySeconds));

            game.GameRoutes[Home] = HomeRoute();
            game.Radio = null;
            await TickThrough(Enumerable.Range(returnAt, (int)seconds + 5));
            Assert.Equal(seconds, view.Delays[view.Delays.Count - 1].OneWaySeconds!.Value, 6);
        }

        /// <summary>
        /// The active craft is destroyed in full contact with the home station,
        /// and the game stays in flight with no craft flown. A word sent
        /// straight to the station from where the craft would have been still
        /// crosses until 45 s after the loss arrives, and from then on the plan
        /// has only the longer way by the relay. From the moment the loss
        /// arrives the delay reports no path, and no other figure ever follows
        /// it. Run with the craft gone from the game's vessel list, so the plan
        /// drops it, and with the list still naming it, so the plan never does.
        /// </summary>
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task ADestroyedCraftsDelayReportsNoPathOnceItsLossArrivesAndNeverTakesALongerRoute(bool staysListed)
        {
            const int seconds = 166;
            const int destroyedAt = 900;
            const int lineClosesAt = destroyedAt + seconds + 45 + seconds;
            const double radius = 1_000_000.0;
            const double kerbinRate = 2.0 * System.Math.PI / ScriptedContactGame.KerbinSiderealDay;
            var rate = System.Math.Sqrt(ScriptedContactGame.KerbinMu / (radius * radius * radius)) - kerbinRate;
            var horizon = System.Math.Acos(ScriptedContactGame.KerbinRadius / radius);

            var game = new ScriptedContactGame
            {
                ActiveOrbit = new OrbitElements(radius, 0.0, 0.0, 0.0, 0.0, horizon - rate * lineClosesAt, 0.0, ScriptedContactGame.KerbinMu),
                ActiveSeconds = seconds,
                DestroyedStaysListed = staysListed,
                Radio = new ContactRadio(
                    ScriptedContactGame.Active,
                    true,
                    0.8,
                    new CommsDegrade { ModelId = "test", ModelName = "Test grading", Level = 0.0 },
                    new RadioHop[0]),
            };
            game.GameRoutes[Home] = ScriptedContactGame.RouteOf(ScriptedContactGame.ActiveGuid, Home, seconds);
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            var (client, view) = await world.SitDownAtAsync(Home, ContactPlanSource.DelayTopic, ScriptedContactUplink.ActiveTelemetryTopic);
            await using var _ = client;

            async Task TickThrough(IEnumerable<int> uts)
            {
                foreach (var ut in uts)
                {
                    world.Game.ActiveValue = ut;
                    world.Tick(ut);
                }
                await Task.WhenAll(world.SettleAsync(), ReckonedVantageWorld.SettleAsync(client, view));
            }

            await TickThrough(new[] { 1, 2 }.Concat(Enumerable.Range(700, destroyedAt - 700)));
            Assert.Equal(seconds, view.Delays[view.Delays.Count - 1].OneWaySeconds!.Value, 6);
            Assert.True(view.PlansPair(ScriptedContactGame.Active, ScriptedContactGame.Relay));
            Assert.True(view.PlansContactAt(ScriptedContactGame.Active, Home, lineClosesAt - 10));
            Assert.False(view.PlansContactAt(ScriptedContactGame.Active, Home, lineClosesAt + 10));

            game.ActiveDestroyed = true;
            game.ActiveConnected = false;
            game.Radio = null;
            game.GameRoutes.Remove(Home);
            var before = view.Delays.Count;
            await TickThrough(Enumerable.Range(destroyedAt, seconds + 150));

            var sent = view.Delays.Skip(before).ToList();
            var trail = string.Join(", ", sent.Select(d => d.ValidAt + ": " + (d.OneWaySeconds?.ToString() ?? "none")));
            var afterTheLoss = sent.Where(d => d.ValidAt >= destroyedAt + seconds).ToList();
            Assert.True(afterTheLoss.Count > 0, "nothing was sent after the loss arrived: " + trail);
            Assert.True(afterTheLoss.All(d => d.OneWaySeconds == null), "a figure was sent after the loss arrived: " + trail);
            Assert.True(sent.All(d => d.OneWaySeconds == null || System.Math.Abs(d.OneWaySeconds.Value - seconds) < 1e-6), "a figure other than the craft's own was sent: " + trail);
        }

        /// <summary>The delay a centre is quoted in a world where the game states no route, which is its plan's.</summary>
        private static async Task<double?> PlannedDelayAsync(string centre)
        {
            await using var world = await ReckonedVantageWorld.StartAsync();
            var seated = await SeatedAsync(world, centre);
            return Delay(seated.Latest(ContactPlanSource.DelayTopic));
        }

        /// <summary>
        /// Ticks the world past the plan's first light and on long enough for
        /// a sample to cross the route, the craft's reading changing each
        /// second, and returns what a session seated at <paramref name="centre"/>
        /// was sent.
        /// </summary>
        private static async Task<CentreView> SeatedAsync(ReckonedVantageWorld world, string centre)
        {
            var (client, view) = await world.SitDownAtAsync(centre, ContactPlanSource.DelayTopic, ScriptedContactUplink.ActiveTelemetryTopic);
            await using var _ = client;
            foreach (var ut in new[] { 1.0, 2.0, 700.0 }.Concat(Enumerable.Range(701, 80).Select(s => (double)s)))
            {
                world.Game.ActiveValue = ut;
                world.Tick(ut);
            }
            await Task.WhenAll(world.SettleAsync(), ReckonedVantageWorld.SettleAsync(client, view));
            return view;
        }

        /// <summary>How old the newest sample of the craft's telemetry was when it reached the screen.</summary>
        private static double Age(CentreView view)
        {
            Assert.NotEmpty(view.Telemetry);
            var newest = view.Telemetry[view.Telemetry.Count - 1];
            return newest.DeliveredAt - newest.ValidAt;
        }

        private static double? Delay(string? payload)
        {
            Assert.NotNull(payload);
            using var doc = JsonDocument.Parse(payload!);
            var value = doc.RootElement.GetProperty("oneWaySeconds");
            return value.ValueKind == JsonValueKind.Null ? (double?)null : value.GetDouble();
        }

        private static (string From, string To)[] Hops(string? path)
        {
            Assert.NotNull(path);
            using var doc = JsonDocument.Parse(path!);
            return doc.RootElement.GetProperty("hops").EnumerateArray()
                .Select(h => (h.GetProperty("from").GetString()!, h.GetProperty("to").GetString()!))
                .ToArray();
        }
    }
}
