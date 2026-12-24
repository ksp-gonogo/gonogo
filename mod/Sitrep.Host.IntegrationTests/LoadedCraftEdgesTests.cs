using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Core.StoreAndForward;
using Sitrep.Host.Comms;
using Xunit;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// After a load, a craft that was in the loaded game had been sending all
    /// along, so its edge at a centre is the present less the signal delay from
    /// the first look, where that instant lies before the load as well. The
    /// relay is six hundred light-seconds from the home station.
    /// </summary>
    public class LoadedCraftEdgesTests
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

        private static HeardSnapshot SavedAndReadBack(ReckonedVantageWorld world) =>
            HeardSnapshotCodec.Decode(HeardSnapshotCodec.Encode(world.Engine.HeardSnapshotNow()!))!;

        private static void TrailsThePresent(ReckonedVantageWorld world, params double[] uts)
        {
            foreach (var ut in uts)
            {
                Tick(world, ut);
                Assert.Equal((ut, (double?)(ut - 600)), (ut, world.Uplink.Edges.EdgeAt(Home, Relay)));
                Assert.Equal((ut, (double?)(ut - 300)), (ut, world.Uplink.Edges.EdgeAt(Far, Relay)));
            }
        }

        private static async Task<HeardSnapshot> SaveAt2000Async(ScriptedContactGame? game = null)
        {
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            Tick(world, 1, 2, 400, 1000, 1999, 2000);
            return SavedAndReadBack(world);
        }

        [Fact]
        public async Task AfterAQuickloadBackTheEdgeTrailsThePresentAtOnceAndNeverShowsTheAbandonedFuture()
        {
            await using var world = await ReckonedVantageWorld.StartAsync();
            Tick(world, 1, 2, 400, 1000, 1999, 2000);
            Assert.Equal(1400, world.Uplink.Edges.EdgeAt(Home, Relay));

            TrailsThePresent(world, 1500, 1501, 1502, 1600, 1800, 2099, 2100, 2101);
        }

        [Fact]
        public async Task AfterALoadInTheSameSessionTheEdgeTrailsThePresentAtOnce()
        {
            await using var world = await ReckonedVantageWorld.StartAsync();
            Tick(world, 1, 2, 400, 1000, 1999, 2000);
            var saved = SavedAndReadBack(world);
            Tick(world, 2100, 2500);

            world.Engine.NoteGameLoaded(new DeliverySnapshot(), saved, 2000);
            TrailsThePresent(world, 2000.5, 2001, 2002, 2300, 2599, 2601, 2602, 2700);
        }

        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task AfterALoadInANewSessionTheEdgeTrailsThePresentAtOnceWhateverTheSaveHadHeard(bool heardSaved)
        {
            var saved = await SaveAt2000Async();
            await using var world = await ReckonedVantageWorld.StartAsync();
            Tick(world, 1);

            world.Engine.NoteGameLoaded(new DeliverySnapshot(), heardSaved ? saved : null, 2000);
            TrailsThePresent(world, 2000.5, 2001, 2002, 2300, 2599, 2601, 2602, 2700);
        }

        [Fact]
        public async Task ACraftThatEnteredTheGameSinceTheLoadStillWaitsItsSignalDelay()
        {
            var game = new ScriptedContactGame();
            game.DestroyRelay(how: null);
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            var edges = world.Uplink.Edges;
            Tick(world, 1);
            world.Engine.NoteGameLoaded(new DeliverySnapshot(), null, 2000);
            Tick(world, 2000.5, 2001, 2300);
            Assert.Null(edges.EdgeAt(Home, Relay));

            game.LaunchRelay();
            Tick(world, 2301, 2302, 2600, 2900);
            Assert.Null(edges.EdgeAt(Home, Relay));

            Tick(world, 2902);
            Assert.Equal(2302, edges.EdgeAt(Home, Relay));
        }

        /// <summary>
        /// The relay loses its link after the tick at 1000 and home has the last
        /// of what it sent by 1600. The game is saved and loaded in the outage.
        /// </summary>
        [Fact]
        public async Task ACraftOutOfContactAtTheLoadKeepsTheLastInstantHomeHadHeard()
        {
            HeardSnapshot saved;
            await using (var before = await ReckonedVantageWorld.StartAsync())
            {
                Tick(before, 1, 2, 400, 1000);
                before.Game.RelayConnected = false;
                Tick(before, 1001, 1602, 1603, 2000);
                Assert.Equal(1000, before.Uplink.Edges.EdgeAt(Home, Relay));
                saved = SavedAndReadBack(before);
            }

            await using var world = await ReckonedVantageWorld.StartAsync(new ScriptedContactGame { RelayConnected = false });
            var edges = world.Uplink.Edges;
            Tick(world, 1);
            world.Engine.NoteGameLoaded(new DeliverySnapshot(), saved, 2000);
            foreach (var ut in new[] { 2000.5, 2001, 2300, 2700 })
            {
                Tick(world, ut);
                Assert.Equal((ut, (double?)1000), (ut, edges.EdgeAt(Home, Relay)));
            }

            world.Game.RelayConnected = true;
            Tick(world, 3000, 3001, 3599);
            Assert.Equal(1000, edges.EdgeAt(Home, Relay));
            Tick(world, 3602);
            Assert.Equal(3002, edges.EdgeAt(Home, Relay));
        }

        /// <summary>
        /// The game's links are still being worked out for the first looks after a
        /// load, when a craft in contact reads as having none.
        /// </summary>
        [Fact]
        public async Task ALinkStillSettlingAfterTheLoadIsNotAnOutage()
        {
            var saved = await SaveAt2000Async();
            var game = new ScriptedContactGame();
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            Tick(world, 1);
            game.RelayConnected = false;
            game.LinksSettling = true;
            world.Engine.NoteGameLoaded(new DeliverySnapshot(), saved, 2000);
            Tick(world, 2000.5, 2001);

            game.RelayConnected = true;
            TrailsThePresent(world, 2002, 2003);
            game.LinksSettling = false;
            TrailsThePresent(world, 2004, 2300, 2700);
        }

        /// <summary>
        /// For the first ticks after a load the active craft reads connected with
        /// no path to it measured. That is no signal delay at all, not one of
        /// nothing, so the loaded instant has not reached anyone.
        /// </summary>
        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task TheActiveCraftsEdgeIsNeverTheLoadedInstantWhileItsPathIsUnmeasured(bool heardSaved)
        {
            var saved = await SaveAt2000Async(new ScriptedContactGame { ActiveSeconds = 176 });
            var heard = saved.Centres.Single(c => c.Centre == Far).States.Single(s => s.Id == ScriptedContactGame.Active).CapturedUt;
            Assert.True(heard <= 2000 - 176, "the save holds a state home had not heard, of UT " + heard);
            var game = new ScriptedContactGame { ActiveSeconds = 176, UnmeasuredLeavesNoRows = true };
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            var edges = world.Uplink.Edges;
            Tick(world, 1);

            game.ActivePathMeasured = false;
            world.Engine.NoteGameLoaded(new DeliverySnapshot(), heardSaved ? saved : null, 2000);
            foreach (var ut in new[] { 2000.5, 2001 })
            {
                Tick(world, ut);
                Assert.True(!(edges.EdgeAt(Far, Active) > ut - 176), "at UT " + ut + " the edge was " + edges.EdgeAt(Far, Active));
            }

            game.ActivePathMeasured = true;
            foreach (var ut in new[] { 2002.0, 2003, 2100, 2177, 2300 })
            {
                Tick(world, ut);
                Assert.Equal((ut, (double?)(ut - 176)), (ut, edges.EdgeAt(Far, Active)));
            }
        }
    }
}
