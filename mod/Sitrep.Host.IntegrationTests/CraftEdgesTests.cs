using System.Collections.Generic;
using System.Text.Json;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Host.Comms;
using Xunit;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A craft's edge at a command centre is the newest instant of the craft's
    /// own telemetry to have reached that centre: the far station three hundred
    /// light-seconds from the relay, the home station six hundred.
    /// </summary>
    public class CraftEdgesTests
    {
        private const string Home = ScriptedContactGame.Home;
        private const string Far = ScriptedContactGame.Far;
        private const string Relay = ScriptedContactGame.RelayGuid;
        private const string Active = ScriptedContactGame.ActiveGuid;

        private static void Tick(ReckonedVantageWorld world, params double[] uts)
        {
            foreach (var ut in uts)
            {
                world.Game.ActiveValue = ut;
                world.Tick(ut);
            }
        }

        private static ICraftEdges EdgesOf(ReckonedVantageWorld world) => world.Uplink.Edges;

        [Fact]
        public async Task EachCentresEdgeTrailsThePresentByItsOwnSignalDelayToTheCraft()
        {
            await using var world = await ReckonedVantageWorld.StartAsync();
            var edges = EdgesOf(world);
            Tick(world, 1, 2, 299);
            Assert.Null(edges.EdgeAt(Far, Relay));
            Assert.Null(edges.EdgeAt(Home, Relay));

            Tick(world, 400);
            Assert.Equal(100, edges.EdgeAt(Far, Relay));
            Assert.Null(edges.EdgeAt(Home, Relay));

            Tick(world, 1000);
            Assert.Equal(700, edges.EdgeAt(Far, Relay));
            Assert.Equal(400, edges.EdgeAt(Home, Relay));
        }

        /// <summary>
        /// The game reports a state of the relay only when it changes or every
        /// ten minutes, so the last instant a centre knows the craft's state for
        /// lags the edge, which follows everything the craft sends.
        /// </summary>
        [Fact]
        public async Task TheEdgeRunsAheadOfTheLastStateTheCentreHeard()
        {
            await using var world = await ReckonedVantageWorld.StartAsync();
            Tick(world, 1, 2, 400, 1000);
            var known = world.Uplink.Knowledge.KnowledgeAt(Far, Relay, 1000).LastKnownUt;
            Reckoned.True(known < 700, "the far station knew the relay's state as of " + known + ", which this test needs to be older than its edge");
            Assert.Equal(700, EdgesOf(world).EdgeAt(Far, Relay));
        }

        [Fact]
        public async Task WithScreensAtTwoCentresTheEdgeOfACraftIsTheOlderOfTheirs()
        {
            await using var world = await ReckonedVantageWorld.StartAsync();
            var edges = EdgesOf(world);
            Tick(world, 1, 2, 400);
            Assert.Null(edges.EdgeOf(Relay));

            Tick(world, 1000);
            Assert.Equal(400, edges.EdgeOf(Relay));
        }

        [Fact]
        public async Task WithEveryScreenAtACentreThatIsNotHomeTheEdgeOfACraftIsThatCentres()
        {
            await using var world = await ReckonedVantageWorld.StartAsync();
            var edges = EdgesOf(world);
            await world.HomeScreenViewsFromAsync(Far);
            Tick(world, 1, 2, 400);
            Assert.Equal(100, edges.EdgeOf(Relay));

            Tick(world, 1000);
            Assert.Equal(700, edges.EdgeOf(Relay));
            Assert.Equal(400, edges.EdgeAt(Home, Relay));
        }

        /// <summary>
        /// The relay loses its link at 1001. What it sent up to then is still on
        /// its way, so each centre's edge runs on to the last instant the link
        /// stood and stops there, the nearer centre first.
        /// </summary>
        [Fact]
        public async Task InABlackoutTheEdgeStopsAtTheLastInstantSentBeforeIt()
        {
            await using var world = await ReckonedVantageWorld.StartAsync();
            var edges = EdgesOf(world);
            Tick(world, 1, 2, 400, 1000);

            world.Game.RelayConnected = false;
            Tick(world, 1001, 1200);
            Assert.Equal(900, edges.EdgeAt(Far, Relay));
            Assert.Equal(600, edges.EdgeAt(Home, Relay));

            Tick(world, 1302, 1400);
            Assert.Equal(1000, edges.EdgeAt(Far, Relay));
            Assert.Equal(800, edges.EdgeAt(Home, Relay));

            Tick(world, 1602, 5000);
            Assert.Equal(1000, edges.EdgeAt(Far, Relay));
            Assert.Equal(1000, edges.EdgeAt(Home, Relay));
            Assert.Equal(1000, edges.EdgeOf(Relay));
        }

        /// <summary>
        /// The relay is destroyed after the tick at 1000. Each centre still
        /// receives what it had sent, and its edge stays at that last instant
        /// for as long as the game goes on.
        /// </summary>
        [Fact]
        public async Task ADestroyedCraftKeepsAnEdgeAtTheLastInstantItSent()
        {
            await using var world = await ReckonedVantageWorld.StartAsync();
            var edges = EdgesOf(world);
            Tick(world, 1, 2, 400, 1000);

            world.Game.DestroyRelay();
            Tick(world, 1001, 1200);
            Assert.Equal(900, edges.EdgeAt(Far, Relay));
            Assert.Equal(600, edges.EdgeAt(Home, Relay));

            Tick(world, 1302, 1602, 1700);
            Assert.Equal(1000, edges.EdgeAt(Far, Relay));
            Assert.Equal(1000, edges.EdgeAt(Home, Relay));

            Tick(world, 5000, 50_000);
            Assert.Equal(1000, edges.EdgeAt(Far, Relay));
            Assert.Equal(1000, edges.EdgeAt(Home, Relay));
            Assert.Equal(1000, edges.EdgeOf(Relay));
        }

        [Fact]
        public async Task AfterABlackoutTheEdgeHoldsUntilWhatTheCraftSendsAgainHasArrived()
        {
            await using var world = await ReckonedVantageWorld.StartAsync();
            var edges = EdgesOf(world);
            Tick(world, 1, 2, 400, 1000);
            world.Game.RelayConnected = false;
            Tick(world, 1001, 1700);

            world.Game.RelayConnected = true;
            Tick(world, 2000, 2001, 2299);
            Assert.Equal(1000, edges.EdgeAt(Far, Relay));

            Tick(world, 2302);
            Assert.Equal(2002, edges.EdgeAt(Far, Relay));
            Assert.Equal(1000, edges.EdgeAt(Home, Relay));

            Tick(world, 2602);
            Assert.Equal(2002, edges.EdgeAt(Home, Relay));
        }

        /// <summary>
        /// Home can see the relay a hundred seconds away in a straight line, so
        /// it goes on learning where the relay is through the blackout. The edge
        /// is of what the craft sent, and stays where the blackout left it.
        /// </summary>
        [Fact]
        public async Task SeeingACraftThroughABlackoutDoesNotMoveItsEdge()
        {
            await using var world = await ReckonedVantageWorld.StartAsync(new ScriptedContactGame { RelaySeenFromHomeSeconds = 100.0 });
            var edges = EdgesOf(world);
            Tick(world, 1, 2, 400, 1000);
            world.Game.RelayConnected = false;
            Tick(world, 1001, 1602, 1700);
            world.Game.BurnRelay(1800);
            Tick(world, 1800, 1801, 2000, 2001);

            var known = world.Uplink.Knowledge.KnowledgeAt(Home, Relay, 2001);
            Reckoned.True(known.LastKnownUt > 1000, "home was to have seen the relay after its link was lost, and knew it only as of " + known.LastKnownUt);
            Assert.Equal(1000, edges.EdgeAt(Home, Relay));
        }

        /// <summary>
        /// The active craft is destroyed after the tick at 1000, thirty
        /// light-seconds away, and the game goes on quoting a delay to where it
        /// was, now longer. What it sent while it lived still arrives thirty
        /// seconds late, and the edge stops at the last of it, whether the
        /// player stays or flies the relay instead.
        /// </summary>
        [Theory]
        [InlineData(false, false)]
        [InlineData(false, true)]
        [InlineData(true, false)]
        [InlineData(true, true)]
        public async Task ADestroyedActiveCraftsEdgeRunsOnAtItsLastDelayAndStopsAtItsEnd(bool switchedAway, bool linkStillReported)
        {
            var game = new ScriptedContactGame { ActiveSeconds = 30, ReportsActiveLink = linkStillReported };
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            var edges = EdgesOf(world);
            Tick(world, 1, 2, 400, 999, 1000);
            Assert.Equal(970, edges.EdgeAt(Home, Active));

            game.ActiveDestroyed = true;
            game.ActiveSeconds = 90;
            Tick(world, 1001, 1010);
            Assert.Equal(980, edges.EdgeAt(Home, Active));

            if (switchedAway)
            {
                game.ActiveNow = Relay;
            }
            Tick(world, 1011, 1020);
            Assert.Equal(990, edges.EdgeAt(Home, Active));

            Tick(world, 1031, 1100, 1200, 2000);
            Assert.Equal(1000, edges.EdgeAt(Home, Active));
            Assert.Equal(1000, edges.EdgeAt(Far, Active));
        }

        private static List<CommsHop> FarRoute() => new List<CommsHop>
        {
            new CommsHop { From = Active, To = Relay, Kind = CommsHopKind.Relay, DistanceMeters = 150_000.0 },
            new CommsHop { From = Relay, To = ScriptedContactGame.FarHopId, ToIsHome = true, Kind = CommsHopKind.Home, DistanceMeters = 84_000.0 },
        };

        private static List<CommsHop> HomeRoute() => new List<CommsHop>
        {
            new CommsHop { From = Active, To = Relay, Kind = CommsHopKind.Relay, DistanceMeters = 120_000.0 },
            new CommsHop { From = Relay, To = ScriptedContactGame.HomeHopId, ToIsHome = true, Kind = CommsHopKind.Home, DistanceMeters = 40_000.0 },
        };

        private static double Quoted(CentreView view) =>
            JsonDocument.Parse(view.Latest(ContactPlanSource.DelayTopic)!).RootElement.GetProperty("oneWaySeconds").GetDouble();

        /// <summary>
        /// The active craft reaches each station by a route of its own, by way
        /// of the relay. Each screen is sent its centre's signal delay on
        /// comms.delay and holds the craft's telemetry by it; the craft's edge at
        /// that centre is the present less that same delay, and no telemetry the
        /// screen has been sent is newer than it.
        /// </summary>
        [Fact]
        public async Task TheActiveCraftsEdgeAtACentreIsThePresentLessTheDelayThatCentreIsSent()
        {
            var game = new ScriptedContactGame();
            game.GameRoutes[Far] = FarRoute();
            game.GameRoutes[Home] = HomeRoute();
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            var edges = EdgesOf(world);
            var far = await world.SitDownAtAsync(Far, ContactPlanSource.DelayTopic, ScriptedContactUplink.ActiveTelemetryTopic);
            await using var farClient = far.Client;
            var home = await world.SitDownAtAsync(Home, ContactPlanSource.DelayTopic, ScriptedContactUplink.ActiveTelemetryTopic);
            await using var homeClient = home.Client;

            async Task TickAsync(params double[] uts)
            {
                Tick(world, uts);
                await Task.WhenAll(
                    world.SettleAsync(),
                    ReckonedVantageWorld.SettleAsync(far.Client, far.View),
                    ReckonedVantageWorld.SettleAsync(home.Client, home.View));
                foreach (var (centre, view) in new[] { (Far, far.View), (Home, home.View) })
                {
                    if (!view.Stamps.TryGetValue(ScriptedContactUplink.ActiveTelemetryTopic, out var sent))
                    {
                        continue;
                    }
                    var edge = edges.EdgeAt(centre, Active);
                    Reckoned.True(
                        edge >= sent.ValidAt,
                        "at UT " + uts[uts.Length - 1] + " the screen at " + centre + " held telemetry of UT " + sent.ValidAt + ", newer than the craft's edge there of " + edge);
                }
            }

            await TickAsync(1, 2, 30);
            await TickAsync(100, 700, 730);
            await TickAsync(759);
            var farDelay = Quoted(far.View);
            var homeDelay = Quoted(home.View);
            Assert.Equal(ScriptedContactGame.SecondsOver(FarRoute()), farDelay, 6);
            Assert.Equal(ScriptedContactGame.SecondsOver(HomeRoute()), homeDelay, 6);
            Assert.Equal(759 - farDelay, edges.EdgeAt(Far, Active)!.Value, 6);
            Assert.Equal(759 - homeDelay, edges.EdgeAt(Home, Active)!.Value, 6);
            Assert.Equal(759 - farDelay, edges.EdgeOf(Active)!.Value, 6);

            game.ActiveConnected = false;
            await TickAsync(760, 780);
            await TickAsync(800, 839);
            Assert.Equal(759, edges.EdgeAt(Far, Active));
            Assert.Equal(759, edges.EdgeAt(Home, Active));

            game.ActiveConnected = true;
            await TickAsync(840, 841, 880);
            Assert.Equal(759, edges.EdgeAt(Far, Active));
            await TickAsync(919);
            Assert.Equal(919 - farDelay, edges.EdgeAt(Far, Active)!.Value, 6);
            Assert.Equal(919 - homeDelay, edges.EdgeAt(Home, Active)!.Value, 6);
        }
    }
}
